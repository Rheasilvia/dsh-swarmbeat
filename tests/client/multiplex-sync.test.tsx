import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBoardSyncStore, createFetchBoardTransport } from '@client/sync'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createMemoryBoardTransport } from './helpers/memory-board-transport.ts'
import { createClientTranslator } from './helpers/translator.ts'

interface StreamControl {
  enqueue(chunk: string): void
  close(): void
}

function makeStream(): {
  readonly stream: ReadableStream<Uint8Array>
  readonly control: StreamControl
} {
  const encoder = new TextEncoder()
  let inner: ReadableStreamDefaultController<Uint8Array> | null = null
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      inner = controller
    },
  })
  return {
    stream,
    control: {
      enqueue(chunk) {
        inner?.enqueue(encoder.encode(chunk))
      },
      close() {
        inner?.close()
      },
    },
  }
}

async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

describe('multiplexed board stream & leader coordination', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('demultiplexes multi-swarm SSE frames, reports keepalive activity, and resumes with vector Last-Event-ID', async () => {
    vi.useFakeTimers()
    const requests: Array<{ readonly url: string; readonly lastEventId: string | null }> = []
    const streams: StreamControl[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      requests.push({ url, lastEventId: headers.get('last-event-id') })
      const created = makeStream()
      streams.push(created.control)
      return new Response(created.stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      })
    })

    const transport = createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl })
    const log: string[] = []
    let activityCount = 0

    const unsub = transport.subscribeMultiplexed!(['s-1', 's-2'], {
      onOpen: () => log.push('open'),
      onActivity: () => {
        activityCount += 1
      },
      onFrame: (swarmId, event, rawData, id) => {
        log.push(`${swarmId}:${event}:${id ?? ''}:${rawData}`)
      },
      onError: (info) => log.push(`error:${info?.message ?? ''}`),
    })

    await flush()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toEqual({
      url: '/api/agy-swarm/events?swarmIds=s-1%2Cs-2',
      lastEventId: null,
    })

    streams[0]!.enqueue(': keepalive\n\n')
    streams[0]!.enqueue('event: message\nid: s-1:2\ndata: {"swarmId":"s-1","data":{"seq":2}}\n\n')
    streams[0]!.enqueue('event: message\nid: s-2:5\ndata: {"swarmId":"s-2","data":{"seq":5}}\n\n')
    streams[0]!.enqueue('event: stage\ndata: {"swarmId":"other","data":{"head":9}}\n\n')
    streams[0]!.close()
    await flush()

    expect(activityCount).toBe(4)
    expect(log).toEqual([
      'open',
      's-1:message:s-1:2:{"seq":2}',
      's-2:message:s-2:5:{"seq":5}',
      'error:Stream closed by server',
    ])

    await vi.advanceTimersByTimeAsync(1_000)
    await flush()
    expect(requests).toHaveLength(2)
    expect(requests[1]!.lastEventId).toBe('s-1:2,s-2:5')

    unsub()
  })

  it('keeps split frames and reconnect cursors independent when one subscription ends', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const a = makeStream()
    const b = makeStream()
    const nextA = makeStream()
    const nextB = makeStream()
    const fetchImpl = vi.fn<typeof fetch>()
    for (const { stream } of [a, b, nextA, nextB])
      fetchImpl.mockResolvedValueOnce(new Response(stream))
    const transport = createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl })
    const frames: string[] = []
    const subscribe = (id: string) =>
      transport.subscribeEvents(id, {
        onOpen: () => {},
        onError: () => {},
        onFrame: (_event, data) => frames.push(`${id}:${data}`),
      })
    const stopA = subscribe('a')
    const stopB = subscribe('b')
    await flush()
    a.control.enqueue('event: message\nid: a:2\ndata: {"swarmId":"a","data":')
    b.control.enqueue('event: message\nid: b:5\ndata: {"swarmId":"b","data":')
    await flush()
    expect(frames).toEqual([])
    a.control.enqueue('2}\n\n')
    b.control.enqueue('5}\n\n')
    await flush()
    expect(frames).toEqual(['a:2', 'b:5'])
    a.control.close()
    b.control.close()
    await flush()
    await vi.advanceTimersByTimeAsync(1_000)
    const reconnects = fetchImpl.mock.calls
      .slice(2)
      .map(([url, init]) => [url, new Headers(init?.headers).get('Last-Event-ID')])
    expect(reconnects).toEqual([
      ['/api/agy-swarm/events?swarmIds=a', 'a:2'],
      ['/api/agy-swarm/events?swarmIds=b', 'b:5'],
    ])
    stopA()
    nextB.control.enqueue('event: message\nid: b:6\ndata: {"swarmId":"b","data":6}\n\n')
    await flush()
    expect(frames).toEqual(['a:2', 'b:5', 'b:6'])
    stopB()
  })

  it('multiplexes active swarms over one debounced ?swarmIds= stream, carries vector Last-Event-ID, and honors lingerMs with immediate LRU eviction', async () => {
    vi.useFakeTimers()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const activeSnapshot = (id: string, head: number) => ({
      ...fixture.snapshot,
      swarmId: id,
      head,
      finished: false,
      counts: { ...fixture.snapshot.counts, working: 1 },
    })

    const eventRequests: Array<{
      readonly url: string
      readonly lastEventId: string | null
      readonly aborted: () => boolean
    }> = []
    const streams: StreamControl[] = []

    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      const swarmId = parsed.searchParams.get('swarmId') ?? 's-a'
      if (parsed.pathname.endsWith('/events')) {
        let aborted = false
        init?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true
          },
          { once: true },
        )
        eventRequests.push({
          url,
          lastEventId: new Headers(init?.headers).get('last-event-id'),
          aborted: () => aborted,
        })
        const created = makeStream()
        streams.push(created.control)
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot(swarmId, 2)), { status: 200 })
      }
      if (parsed.pathname.endsWith('/messages')) {
        const since = Number(parsed.searchParams.get('since') ?? '0')
        const messages = since === 0 ? fixture.messages.slice(0, 2) : []
        return new Response(
          JSON.stringify({ messages, head: 2, tail_from_seq: 2, trimmed: false, note: null }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: 2, artifacts: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 2 }), { status: 200 })
    })

    const transport = createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl })
    const store = createBoardSyncStore({ transport, maxSwarms: 2, lingerMs: 4_000 })

    const unsubA = store.subscribe('s-a', () => {})
    const unsubB = store.subscribe('s-b', () => {})
    await vi.advanceTimersByTimeAsync(100)
    await flush()

    expect(eventRequests).toHaveLength(1)
    expect(eventRequests[0]!.url).toBe('/api/agy-swarm/events?swarmIds=s-a%2Cs-b')

    const msgA = { ...fixture.messages[2]!, seq: 3, text: 'for A' }
    const msgB = { ...fixture.messages[3]!, seq: 3, text: 'for B' }
    streams[0]!.enqueue(
      `event: message\nid: s-a:3\ndata: ${JSON.stringify({ swarmId: 's-a', data: msgA })}\n\n`,
    )
    streams[0]!.enqueue(
      `event: message\nid: s-b:3\ndata: ${JSON.stringify({ swarmId: 's-b', data: msgB })}\n\n`,
    )
    await flush()

    const snapA = store.getSnapshot('s-a')
    const snapB = store.getSnapshot('s-b')
    expect(snapA.status === 'ready' && snapA.data.messages.some((m) => m.text === 'for A')).toBe(
      true,
    )
    expect(snapA.status === 'ready' && snapA.data.messages.some((m) => m.text === 'for B')).toBe(
      false,
    )
    expect(snapB.status === 'ready' && snapB.data.messages.some((m) => m.text === 'for B')).toBe(
      true,
    )

    unsubB()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(eventRequests).toHaveLength(1)
    const unsubB2 = store.subscribe('s-b', () => {})
    await vi.advanceTimersByTimeAsync(3_000)
    expect(eventRequests).toHaveLength(1)
    expect(eventRequests[0]!.aborted()).toBe(false)

    unsubB2()
    const unsubC = store.subscribe('s-c', () => {})
    await vi.advanceTimersByTimeAsync(10)
    const unsubD = store.subscribe('s-d', () => {})
    unsubC()
    await vi.advanceTimersByTimeAsync(79)
    expect(eventRequests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10)
    await flush()

    expect(eventRequests).toHaveLength(2)
    expect(eventRequests[0]!.aborted()).toBe(true)
    expect(eventRequests[1]!.url).toBe('/api/agy-swarm/events?swarmIds=s-a%2Cs-d')
    expect(eventRequests[1]!.lastEventId).toBe('s-a:3,s-d:2')
    expect(store.getSnapshot('s-b').status).toBe('loading')

    unsubA()
    unsubD()
    await vi.advanceTimersByTimeAsync(3_999)
    expect(eventRequests[1]!.aborted()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(eventRequests[1]!.aborted()).toBe(true)

    store.dispose()
  })

  it('elects one BroadcastChannel leader for union of tabs, relays frames, fails over on unload and lease expiry, and falls back without BroadcastChannel', async () => {
    vi.useFakeTimers()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const activeSnapshot = (id: string, head: number) => ({
      ...fixture.snapshot,
      swarmId: id,
      head,
      finished: false,
      counts: { ...fixture.snapshot.counts, working: 1 },
    })

    const channels = new Set<FakeChannel>()
    let dropTab1Posts = false
    let nextChannelIdx = 0

    class FakeChannel {
      readonly name: string
      readonly index: number
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null
      closed = false
      constructor(name: string) {
        this.name = name
        this.index = nextChannelIdx
        nextChannelIdx += 1
        channels.add(this)
      }
      postMessage(data: unknown): void {
        if (this.closed) return
        if (dropTab1Posts && this.index === 0) return
        for (const peer of channels) {
          if (peer === this || peer.closed || peer.name !== this.name) continue
          peer.onmessage?.({ data } as MessageEvent<unknown>)
        }
      }
      close(): void {
        this.closed = true
        channels.delete(this)
      }
    }

    vi.stubGlobal('BroadcastChannel', FakeChannel)

    const makeTabFetch = (
      tab: string,
      out: Array<{
        readonly tab: string
        readonly url: string
        readonly lastEventId: string | null
      }>,
      streamOut: StreamControl[],
    ) =>
      vi.fn<typeof fetch>(async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const parsed = new URL(url, 'http://localhost')
        const swarmId = parsed.searchParams.get('swarmId') ?? 's-a'
        if (parsed.pathname.endsWith('/events')) {
          const created = makeStream()
          streamOut.push(created.control)
          out.push({ tab, url, lastEventId: null })
          return new Response(created.stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          })
        }
        if (parsed.pathname.endsWith('/snapshot')) {
          return new Response(JSON.stringify(activeSnapshot(swarmId, 2)), { status: 200 })
        }
        if (parsed.pathname.endsWith('/messages')) {
          const since = Number(parsed.searchParams.get('since') ?? '0')
          const messages = since === 0 ? fixture.messages.slice(0, 2) : []
          return new Response(
            JSON.stringify({ messages, head: 2, tail_from_seq: 2, trimmed: false, note: null }),
            { status: 200 },
          )
        }
        if (parsed.pathname.endsWith('/stage')) {
          return new Response(JSON.stringify({ swarmId, head: 2, artifacts: [] }), { status: 200 })
        }
        return new Response(JSON.stringify({ ok: true, view: null, head: 2 }), { status: 200 })
      })

    const allEvents: Array<{
      readonly tab: string
      readonly url: string
      readonly lastEventId: string | null
    }> = []
    const captureInit =
      (tab: string, base: typeof fetch): typeof fetch =>
      async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const res = await base(input, init)
        if (url.includes('/events')) {
          const last = allEvents[allEvents.length - 1]
          if (last !== undefined && last.tab === tab) {
            allEvents[allEvents.length - 1] = {
              ...last,
              lastEventId: new Headers(init?.headers).get('last-event-id'),
            }
          }
        }
        return res
      }

    const tab1Streams: StreamControl[] = []
    const tab2Streams: StreamControl[] = []
    const store1 = createBoardSyncStore({
      transport: createFetchBoardTransport({
        basePath: '/api/agy-swarm',
        fetchImpl: captureInit('tab1', makeTabFetch('tab1', allEvents, tab1Streams)),
      }),
      channelName: 'test-board-channel',
      debounceMs: 80,
      heartbeatMs: 500,
      leaseMs: 1_500,
    })
    const store2 = createBoardSyncStore({
      transport: createFetchBoardTransport({
        basePath: '/api/agy-swarm',
        fetchImpl: captureInit('tab2', makeTabFetch('tab2', allEvents, tab2Streams)),
      }),
      channelName: 'test-board-channel',
      debounceMs: 80,
      heartbeatMs: 500,
      leaseMs: 1_500,
    })

    const u1 = store1.subscribe('s-a', () => {})
    await vi.advanceTimersByTimeAsync(100)
    await flush()
    expect(allEvents).toHaveLength(1)
    expect(allEvents[0]!.tab).toBe('tab1')
    expect(allEvents[0]!.url).toBe('/api/agy-swarm/events?swarmIds=s-a')

    const u2 = store2.subscribe('s-b', () => {})
    await vi.advanceTimersByTimeAsync(100)
    await flush()
    expect(allEvents.filter((e) => e.tab === 'tab2')).toHaveLength(0)
    expect(allEvents).toHaveLength(2)
    expect(allEvents[1]!.url).toBe('/api/agy-swarm/events?swarmIds=s-a%2Cs-b')

    const msgB4 = { ...fixture.messages[3]!, seq: 4, text: 'relayed to tab2' }
    tab1Streams[1]!.enqueue(
      `event: message\nid: s-b:4\ndata: ${JSON.stringify({ swarmId: 's-b', data: msgB4 })}\n\n`,
    )
    await flush()

    const snapB = store2.getSnapshot('s-b')
    expect(
      snapB.status === 'ready' && snapB.data.messages.some((m) => m.text === 'relayed to tab2'),
    ).toBe(true)
    expect(snapB.status === 'ready' && snapB.stream.status).toBe('live')

    dropTab1Posts = true
    await vi.advanceTimersByTimeAsync(1_600)
    await vi.advanceTimersByTimeAsync(120)
    await flush()

    const tab2Failovers = allEvents.filter((e) => e.tab === 'tab2')
    expect(tab2Failovers).toHaveLength(1)
    expect(tab2Failovers[0]!.url).toBe('/api/agy-swarm/events?swarmIds=s-b')
    expect(tab2Failovers[0]!.lastEventId).toBe('s-b:4')

    u1()
    u2()
    store1.dispose()
    store2.dispose()

    vi.stubGlobal('BroadcastChannel', undefined)
    const fallbackEvents: Array<{
      readonly tab: string
      readonly url: string
      readonly lastEventId: string | null
    }> = []
    const fallbackStreams: StreamControl[] = []
    const fallbackStore = createBoardSyncStore({
      transport: createFetchBoardTransport({
        basePath: '/api/agy-swarm',
        fetchImpl: makeTabFetch('fallback', fallbackEvents, fallbackStreams),
      }),
      channelName: 'test-board-channel',
    })
    const uf = fallbackStore.subscribe('s-fallback', () => {})
    await vi.advanceTimersByTimeAsync(100)
    await flush()
    expect(fallbackEvents).toHaveLength(1)
    expect(fallbackEvents[0]!.url).toBe('/api/agy-swarm/events?swarmIds=s-fallback')
    uf()
    fallbackStore.dispose()
    vi.unstubAllGlobals()
  })

  it('supports setPaused/probeNow hooks for connection bridge and fails over cleanly on leader unload', async () => {
    vi.useFakeTimers()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const activeSnapshot = (id: string) => ({
      ...fixture.snapshot,
      swarmId: id,
      head: 2,
      finished: false,
      counts: { ...fixture.snapshot.counts, working: 1 },
    })

    const requests: Array<{ readonly url: string; readonly aborted: () => boolean }> = []
    const streams: StreamControl[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      const swarmId = parsed.searchParams.get('swarmId') ?? 's-p'
      if (parsed.pathname.endsWith('/events')) {
        let aborted = false
        init?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true
          },
          { once: true },
        )
        requests.push({ url, aborted: () => aborted })
        const created = makeStream()
        streams.push(created.control)
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot(swarmId)), { status: 200 })
      }
      if (parsed.pathname.endsWith('/messages')) {
        return new Response(
          JSON.stringify({
            messages: fixture.messages.slice(0, 2),
            head: 2,
            tail_from_seq: 2,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: 2, artifacts: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 2 }), { status: 200 })
    })

    const store = createBoardSyncStore({
      transport: createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl }),
      channelName: null,
    })
    const unsub = store.subscribe('s-p', () => {})
    await flush()
    expect(requests).toHaveLength(1)

    store.probeNow(false)
    expect(requests).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(20_001)
    store.probeNow(false)
    await flush()
    expect(requests).toHaveLength(2)
    expect(requests[0]!.aborted()).toBe(true)

    store.setPaused(true)
    expect(requests[1]!.aborted()).toBe(true)
    store.probeNow(true)
    expect(requests).toHaveLength(2)

    store.setPaused(false)
    await flush()
    expect(requests).toHaveLength(3)

    unsub()
    store.dispose()
  })

  it('loads settled swarms with zero SSE connections and auto-upgrades to live stream on command-event Reopen', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const swarmId = 'sess-settled-1'
    const settledSnap = {
      ...fixture.snapshot,
      swarmId,
      head: 4,
      finished: true,
      counts: { ...fixture.snapshot.counts, working: 0 },
    }
    const reopenedSnap = {
      ...settledSnap,
      head: 5,
      finished: false,
      counts: { ...fixture.snapshot.counts, working: 1 },
    }
    let currentList: SessionListSnapshot = {
      projectionsBySession: {
        [swarmId]: { values: { agySwarm: settledSnap, agySwarmActivation: 2 } },
      },
    }
    const openedEvents: Array<{ readonly url: string; readonly lastEventId: string | null }> = []
    let sseController: StreamControl | null = null
    let currentHttpSnap = settledSnap

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/events')) {
        openedEvents.push({ url, lastEventId: new Headers(init?.headers).get('last-event-id') })
        const created = makeStream()
        sseController = created.control
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/snapshot')) {
        return new Response(JSON.stringify(currentHttpSnap), { status: 200 })
      }
      if (parsed.pathname.endsWith('/messages')) {
        const since = Number(parsed.searchParams.get('since') ?? '0')
        const msgs =
          since === 0
            ? fixture.messages.slice(0, 4)
            : [{ ...fixture.messages[4]!, seq: 5, text: 'Reopened progress' }]
        return new Response(
          JSON.stringify({
            messages: msgs,
            head: currentHttpSnap.head,
            tail_from_seq: currentHttpSnap.head,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(
          JSON.stringify({ swarmId, head: currentHttpSnap.head, artifacts: [] }),
          {
            status: 200,
          },
        )
      }
      return new Response(JSON.stringify({ ok: true, view: fixture.overview, head: 4 }), {
        status: 200,
      })
    })

    const { registeredSlots, notifySessionList, disposeEffects } = applyClientPlugin({
      getSessionList: () => currentList,
    })

    try {
      const sidebarSlot = registeredSlots.find(
        (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
      )!
      render(
        createElement(sidebarSlot.component, {
          sessionId: swarmId,
          useTabInfo: () => ({
            tab: {
              navigation: { address: `dsh-resource://agy-swarm/session/${swarmId}` },
              actions: { openResource: vi.fn() },
            },
          }),
          t: createClientTranslator('en'),
        }),
      )

      await waitFor(() => {
        expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
          'aria-selected',
          'true',
        )
      })
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(openedEvents).toHaveLength(0)

      currentHttpSnap = reopenedSnap
      currentList = {
        projectionsBySession: {
          [swarmId]: { values: { agySwarm: settledSnap, agySwarmActivation: 9 } },
        },
      }
      act(() => {
        notifySessionList()
      })

      await waitFor(() => {
        expect(openedEvents).toHaveLength(1)
      })
      expect(openedEvents[0]).toEqual({
        url: `/api/agy-swarm/events?swarmIds=${swarmId}`,
        lastEventId: `${swarmId}:4`,
      })

      act(() => {
        sseController?.enqueue(
          `event: snapshot\ndata: ${JSON.stringify({ swarmId, data: reopenedSnap })}\n\n`,
        )
      })
      await waitFor(() => {
        const runningBadge = screen
          .getAllByRole('status')
          .find((el) => el.textContent === 'Running')
        expect(runningBadge).toHaveAttribute('data-finished', 'false')
        expect(screen.getByRole('tab', { name: 'Board' })).toHaveTextContent('5')
      })
      expect(
        screen
          .getAllByRole('status')
          .some((el) => el.getAttribute('data-stream') === 'reconnecting'),
      ).toBe(false)
    } finally {
      disposeEffects()
    }
  })

  it('fails over immediately on leader unload release without waiting for lease expiry', async () => {
    vi.useFakeTimers()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const activeSnapshot = (id: string) => ({
      ...fixture.snapshot,
      swarmId: id,
      head: 2,
      finished: false,
      counts: { ...fixture.snapshot.counts, working: 1 },
    })

    const channels = new Set<FakeChannel>()
    class FakeChannel {
      readonly name: string
      onmessage: ((event: MessageEvent<unknown>) => void) | null = null
      closed = false
      constructor(name: string) {
        this.name = name
        channels.add(this)
      }
      postMessage(data: unknown): void {
        if (this.closed) return
        for (const peer of channels) {
          if (peer === this || peer.closed || peer.name !== this.name) continue
          peer.onmessage?.({ data } as MessageEvent<unknown>)
        }
      }
      close(): void {
        this.closed = true
        channels.delete(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', FakeChannel)

    const opened: Array<{ readonly tab: string; readonly lastEventId: string | null }> = []
    const streams: StreamControl[] = []
    const makeFetch =
      (tab: string): typeof fetch =>
      async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const parsed = new URL(url, 'http://localhost')
        const swarmId = parsed.searchParams.get('swarmId') ?? 's-u'
        if (parsed.pathname.endsWith('/events')) {
          opened.push({ tab, lastEventId: new Headers(init?.headers).get('last-event-id') })
          const created = makeStream()
          streams.push(created.control)
          return new Response(created.stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          })
        }
        if (parsed.pathname.endsWith('/snapshot')) {
          return new Response(JSON.stringify(activeSnapshot(swarmId)), { status: 200 })
        }
        if (parsed.pathname.endsWith('/messages')) {
          return new Response(
            JSON.stringify({
              messages: fixture.messages.slice(0, 2),
              head: 2,
              tail_from_seq: 2,
              trimmed: false,
              note: null,
            }),
            { status: 200 },
          )
        }
        if (parsed.pathname.endsWith('/stage')) {
          return new Response(JSON.stringify({ swarmId, head: 2, artifacts: [] }), { status: 200 })
        }
        return new Response(JSON.stringify({ ok: true, view: null, head: 2 }), { status: 200 })
      }

    const s1 = createBoardSyncStore({
      transport: createFetchBoardTransport({
        basePath: '/api/agy-swarm',
        fetchImpl: makeFetch('t1'),
      }),
      channelName: 'test-unload-channel',
      debounceMs: 80,
      leaseMs: 10_000,
    })
    const s2 = createBoardSyncStore({
      transport: createFetchBoardTransport({
        basePath: '/api/agy-swarm',
        fetchImpl: makeFetch('t2'),
      }),
      channelName: 'test-unload-channel',
      debounceMs: 80,
      leaseMs: 10_000,
    })

    const u1 = s1.subscribe('s-u', () => {})
    await vi.advanceTimersByTimeAsync(100)
    await flush()
    const u2 = s2.subscribe('s-u', () => {})
    await vi.advanceTimersByTimeAsync(100)
    await flush()
    expect(opened.filter((e) => e.tab === 't2')).toHaveLength(0)

    const msg3 = { ...fixture.messages[2]!, seq: 3, text: 'before unload' }
    streams[0]!.enqueue(
      `event: message\nid: s-u:3\ndata: ${JSON.stringify({ swarmId: 's-u', data: msg3 })}\n\n`,
    )
    await flush()

    u1()
    s1.dispose()
    await vi.advanceTimersByTimeAsync(120)
    await flush()

    const t2Opens = opened.filter((e) => e.tab === 't2')
    expect(t2Opens).toHaveLength(1)
    expect(t2Opens[0]!.lastEventId).toBe('s-u:3')

    u2()
    s2.dispose()
    vi.unstubAllGlobals()
  })

  it('does not interrupt an in-flight connecting handshake on probeNow(false)', async () => {
    vi.useFakeTimers()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const activeSnapshot = (id: string) => ({
      ...fixture.snapshot,
      swarmId: id,
      head: 2,
      finished: false,
      counts: { ...fixture.snapshot.counts, working: 1 },
    })

    let releaseHeaders: () => void = () => {}
    const requests: Array<{ readonly aborted: () => boolean }> = []
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      const swarmId = parsed.searchParams.get('swarmId') ?? 's-conn'
      if (parsed.pathname.endsWith('/events')) {
        let aborted = false
        init?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true
          },
          { once: true },
        )
        requests.push({ aborted: () => aborted })
        await new Promise<void>((resolve) => {
          releaseHeaders = resolve
        })
        return new Response(makeStream().stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/snapshot')) {
        return new Response(JSON.stringify(activeSnapshot(swarmId)), { status: 200 })
      }
      if (parsed.pathname.endsWith('/messages')) {
        return new Response(
          JSON.stringify({
            messages: fixture.messages.slice(0, 2),
            head: 2,
            tail_from_seq: 2,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId, head: 2, artifacts: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 2 }), { status: 200 })
    })

    const store = createBoardSyncStore({
      transport: createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl }),
      channelName: null,
    })
    const unsub = store.subscribe('s-conn', () => {})
    await flush()
    expect(requests).toHaveLength(1)

    store.probeNow(false)
    await flush()
    expect(requests).toHaveLength(1)
    expect(requests[0]!.aborted()).toBe(false)

    releaseHeaders()
    await flush()
    unsub()
    store.dispose()
  })

  it.each([
    { status: 'live', killed: false, retired: false, closes: 0 },
    { status: 'killed', killed: true, retired: false, closes: 1 },
    { status: 'retired', killed: false, retired: true, closes: 1 },
  ])(
    'settles the initial stream according to the $status working narrator on a finished swarm',
    async ({ killed, retired, closes }) => {
      vi.useFakeTimers()
      const fixture = SWARM_SCENARIO_FIXTURES.default
      const snapshot = {
        ...fixture.snapshot,
        finished: true,
        counts: { ...fixture.snapshot.counts, working: 0 },
        members: [
          {
            ...fixture.snapshot.members[0]!,
            name: 'narrator',
            role: 'narrator' as const,
            state: 'working' as const,
            killed,
            retired,
          },
        ],
      }
      const { swarmId } = snapshot
      const transport = createMemoryBoardTransport({
        swarms: { [swarmId]: { ...fixture, snapshot } },
      })
      const pending = transport.deferNext('snapshot')
      const close = vi.fn()
      const subscribeMultiplexed = vi.fn(() => close)
      const store = createBoardSyncStore({
        transport: { ...transport, subscribeMultiplexed },
        channelName: null,
      })
      try {
        store.subscribe(swarmId, () => {})
        await vi.advanceTimersByTimeAsync(120)
        expect(subscribeMultiplexed).toHaveBeenCalledTimes(1)
        expect(close).not.toHaveBeenCalled()
        pending.resolve()
        await vi.advanceTimersByTimeAsync(120)
        expect(store.getSnapshot(swarmId).status).toBe('ready')
        expect(close).toHaveBeenCalledTimes(closes)
      } finally {
        store.dispose()
      }
    },
  )

  it('keeps SSE open for a finished swarm when counts.working > 0 even without a live narrator, and settles only once working reaches 0 with no working narrator', async () => {
    vi.useFakeTimers()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const nonNarratorMembers = fixture.snapshot.members.filter((m) => m.role !== 'narrator')
    const finishedStillWorking = {
      ...fixture.snapshot,
      swarmId: 's-fin-work',
      head: 4,
      finished: true,
      counts: { ...fixture.snapshot.counts, working: 1 },
      members: nonNarratorMembers,
    }
    const finishedWorkingNarrator = {
      ...finishedStillWorking,
      head: 5,
      counts: { ...fixture.snapshot.counts, working: 0 },
      members: [
        ...nonNarratorMembers,
        {
          ...fixture.snapshot.members[0]!,
          name: 'narrator',
          role: 'narrator' as const,
          state: 'working' as const,
          killed: false,
          retired: false,
        },
      ],
    }
    const finishedSettled = {
      ...finishedWorkingNarrator,
      head: 6,
      counts: { ...fixture.snapshot.counts, working: 0 },
      members: finishedWorkingNarrator.members.map((m) =>
        m.role === 'narrator' ? { ...m, state: 'waiting' as const } : m,
      ),
    }

    const eventRequests: Array<{ readonly aborted: () => boolean }> = []
    const streams: StreamControl[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/events')) {
        let aborted = false
        init?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true
          },
          { once: true },
        )
        eventRequests.push({ aborted: () => aborted })
        const created = makeStream()
        streams.push(created.control)
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/snapshot')) {
        return new Response(JSON.stringify(finishedStillWorking), { status: 200 })
      }
      if (parsed.pathname.endsWith('/messages')) {
        return new Response(
          JSON.stringify({
            messages: fixture.messages.slice(0, 4),
            head: 4,
            tail_from_seq: 4,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (parsed.pathname.endsWith('/stage')) {
        return new Response(JSON.stringify({ swarmId: 's-fin-work', head: 4, artifacts: [] }), {
          status: 200,
        })
      }
      return new Response(JSON.stringify({ ok: true, view: null, head: 4 }), { status: 200 })
    })

    const store = createBoardSyncStore({
      transport: createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl }),
      channelName: null,
    })
    const unsub = store.subscribe('s-fin-work', () => {})
    await vi.advanceTimersByTimeAsync(120)
    await flush()

    expect(eventRequests).toHaveLength(1)
    expect(eventRequests[0]!.aborted()).toBe(false)

    streams[0]!.enqueue(
      `event: snapshot\ndata: ${JSON.stringify({ swarmId: 's-fin-work', data: finishedStillWorking })}\n\n`,
    )
    await vi.advanceTimersByTimeAsync(120)
    await flush()
    expect(eventRequests[0]!.aborted()).toBe(false)

    streams[0]!.enqueue(
      `event: snapshot\ndata: ${JSON.stringify({ swarmId: 's-fin-work', data: finishedWorkingNarrator })}\n\n`,
    )
    await vi.advanceTimersByTimeAsync(120)
    await flush()
    expect(eventRequests[0]!.aborted()).toBe(false)

    streams[0]!.enqueue(
      `event: snapshot\ndata: ${JSON.stringify({ swarmId: 's-fin-work', data: finishedSettled })}\n\n`,
    )
    await vi.advanceTimersByTimeAsync(120)
    await flush()
    expect(eventRequests[0]!.aborted()).toBe(true)

    unsub()
    store.dispose()
  })
})
