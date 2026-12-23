import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { StageArtifactView, StageSnapshot } from '@shared'
import {
  createBoardSyncStore,
  createFetchBoardTransport,
  createStaticBoardSyncState,
  DEFAULT_BOARD_SYNC_MAX_SWARMS,
  IDLE_BOARD_SYNC_STATE,
  SWARM_BOARD_VIEW_TABS,
  useBoardSync,
  type BoardSyncStore,
} from '@client/sync'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { createMemoryBoardTransport } from './helpers/memory-board-transport.ts'

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function HookHarness({
  store,
  swarmId,
}: {
  readonly store: BoardSyncStore
  readonly swarmId: string | null
}) {
  const state = useBoardSync(store, swarmId)
  if (state.status === 'idle') {
    return <div data-testid="hook-status">idle</div>
  }
  if (state.status === 'loading') {
    return <div data-testid="hook-status">{`loading:${state.swarmId}`}</div>
  }
  if (state.status === 'error') {
    return <div data-testid="hook-status">{`error:${state.error.message}`}</div>
  }
  return (
    <div data-testid="hook-status">
      {`ready:${state.swarmId}:${String(state.data.messages.length)}:${state.stream.status}`}
    </div>
  )
}

describe('Board Sync Store & BoardTransport seam', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
  })

  it('keeps getSnapshot pure and referentially stable with zero cross-swarm flash', () => {
    const transport = createMemoryBoardTransport()
    const store = createBoardSyncStore({ transport })

    expect(store.getSnapshot(null)).toBe(IDLE_BOARD_SYNC_STATE)
    const snapA1 = store.getSnapshot('swarm-a')
    const snapA2 = store.getSnapshot('swarm-a')
    expect(snapA1).toBe(snapA2)
    expect(snapA1.status).toBe('loading')
    expect(transport.getRequestLog()).toHaveLength(0)

    const snapB = store.getSnapshot('swarm-b')
    expect(snapB.status).toBe('loading')
    if (snapB.status === 'loading') {
      expect(snapB.swarmId).toBe('swarm-b')
    }
    expect(localStorage.length).toBe(0)
    store.dispose()
  })

  it('paints first page immediately, merges concurrent SSE by seq without overwrite, and preserves contiguousSeq', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const messages = fixture.messages
    expect(messages.length).toBeGreaterThanOrEqual(6)

    const transport = createMemoryBoardTransport({
      swarms: {
        'swarm-1': {
          snapshot: { ...fixture.snapshot, swarmId: 'swarm-1', head: 6 },
          messages: messages.slice(0, 4),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    const page2 = transport.deferNext(
      'messages',
      (req) => req.endpoint === 'messages' && req.since > 0,
    )
    const store = createBoardSyncStore({ transport, pageLimit: 2 })

    const unsub = store.subscribe('swarm-1', () => {})
    await flushMicrotasks()

    const firstPaint = store.getSnapshot('swarm-1')
    expect(firstPaint.status).toBe('ready')
    if (firstPaint.status === 'ready') {
      expect(firstPaint.data.messages.map((m) => m.seq)).toEqual([1, 2])
      expect(firstPaint.refresh).toBe('paginating')
      expect(firstPaint.data.hasMoreHistory).toBe(true)
    }

    const liveMsg = {
      ...messages[4]!,
      seq: 7,
      text: '[checkpoint] concurrent live post',
    }
    transport.emitMessage('swarm-1', liveMsg)
    await flushMicrotasks()

    const unsubMidPagination = unsub
    unsubMidPagination()

    const unsubReopen = store.subscribe('swarm-1', () => {})
    await flushMicrotasks()

    const reopened = store.getSnapshot('swarm-1')
    expect(reopened.status).toBe('ready')
    if (reopened.status === 'ready') {
      expect(reopened.data.messages.some((m) => m.seq === 7)).toBe(true)
    }

    page2.resolve()
    await flushMicrotasks()

    const afterPage2 = store.getSnapshot('swarm-1')
    expect(afterPage2.status).toBe('ready')
    if (afterPage2.status === 'ready') {
      expect(afterPage2.data.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 7])
      expect(afterPage2.refresh).toBe('idle')
      expect(afterPage2.data.hasMoreHistory).toBe(false)
    }

    expect(localStorage.length).toBe(0)
    unsubReopen()
    store.dispose()
  })

  it('guards against out-of-order responses, control-record head loops, and redundant graph/view fetches', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        'swarm-ctl': {
          snapshot: { ...fixture.snapshot, swarmId: 'swarm-ctl', head: 10 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
        },
        'swarm-empty': {
          snapshot: { ...fixture.snapshot, swarmId: 'swarm-empty', head: 0 },
          messages: [],
          graph: fixture.graph,
          overview: null,
        },
      },
    })

    const store = createBoardSyncStore({ transport, pageLimit: 50 })

    const deferredStaleSnap = transport.deferNext('snapshot', (req) => req.swarmId === 'swarm-ctl')
    transport.setRawOverride('snapshot', () => ({
      ok: true,
      payload: { ...fixture.snapshot, swarmId: 'swarm-ctl', head: 1 },
    }))
    const unsubOld = store.subscribe('swarm-ctl', () => {})
    unsubOld()

    transport.setRawOverride('snapshot', null)
    const unsubCurrent = store.subscribe('swarm-ctl', () => {})
    await flushMicrotasks()
    deferredStaleSnap.resolve()
    await flushMicrotasks()

    const ready = store.getSnapshot('swarm-ctl')
    expect(ready.status).toBe('ready')
    if (ready.status === 'ready') {
      expect(ready.data.snapshot.head).toBe(10)
    }

    expect(transport.countRequests('graph', 'swarm-ctl')).toBe(0)
    const viewsAfterInitial = transport.countRequests('view', 'swarm-ctl')
    expect(viewsAfterInitial).toBe(2)

    const beforeCatchupCount = transport.countRequests('messages', 'swarm-ctl')
    transport.emitSnapshot('swarm-ctl', { ...fixture.snapshot, swarmId: 'swarm-ctl', head: 10 })
    await flushMicrotasks()
    expect(transport.countRequests('view', 'swarm-ctl')).toBe(viewsAfterInitial)
    expect(transport.countRequests('messages', 'swarm-ctl')).toBe(beforeCatchupCount)

    const view11 = transport.deferNext('view', (req) => req.swarmId === 'swarm-ctl')
    transport.emitSnapshot('swarm-ctl', { ...fixture.snapshot, swarmId: 'swarm-ctl', head: 11 })
    transport.emitSnapshot('swarm-ctl', { ...fixture.snapshot, swarmId: 'swarm-ctl', head: 12 })
    transport.emitSnapshot('swarm-ctl', { ...fixture.snapshot, swarmId: 'swarm-ctl', head: 13 })
    await flushMicrotasks()
    view11.resolve()
    await flushMicrotasks()

    expect(transport.countRequests('view', 'swarm-ctl')).toBe(viewsAfterInitial + 2)

    unsubCurrent()

    const unsubEmpty = store.subscribe('swarm-empty', () => {})
    await flushMicrotasks()
    expect(transport.countRequests('graph', 'swarm-empty')).toBe(1)
    unsubEmpty()
    store.dispose()
  })

  it('implements tiered error handling, reconnect catch-up, and manual retry stream rebuild', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        'swarm-err': {
          snapshot: { ...fixture.snapshot, swarmId: 'swarm-err', head: 3 },
          messages: fixture.messages.slice(0, 3),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })

    transport.setRawOverride('messages', () => ({
      ok: false,
      kind: 'http',
      status: 503,
      message: 'Service unavailable',
    }))

    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('swarm-err', () => {})
    await flushMicrotasks()

    const errState = store.getSnapshot('swarm-err')
    expect(errState.status).toBe('error')
    if (errState.status === 'error') {
      expect(errState.error.kind).toBe('http')
      expect(errState.error.message).toContain('Service unavailable')
    }

    transport.setRawOverride('messages', null)
    const streamsBeforeRetry = transport.openedStreamCount('swarm-err')
    store.retry('swarm-err')
    await flushMicrotasks()

    expect(transport.openedStreamCount('swarm-err')).toBe(streamsBeforeRetry + 1)
    expect(store.getSnapshot('swarm-err').status).toBe('ready')

    transport.setRawOverride('view', () => ({
      ok: true,
      payload: { ok: false, error: 'Broken view.json', view: null, head: 4 },
    }))
    transport.emitSnapshot('swarm-err', { ...fixture.snapshot, swarmId: 'swarm-err', head: 4 })
    await flushMicrotasks()

    const overviewIsolated = store.getSnapshot('swarm-err')
    expect(overviewIsolated.status).toBe('ready')
    if (overviewIsolated.status === 'ready') {
      expect(overviewIsolated.data.overview).toEqual({
        status: 'error',
        error: 'Broken view.json',
      })
    }

    transport.emitRawFrame('swarm-err', 'message', '{corrupt-json')
    transport.emitRawFrame('swarm-err', 'message', JSON.stringify({ seq: 'bad' }))
    const degraded = store.getSnapshot('swarm-err')
    expect(degraded.status).toBe('ready')
    if (degraded.status === 'ready') {
      expect(degraded.stream.degraded).toBe(true)
      expect(degraded.stream.malformedFrameCount).toBe(2)
    }

    transport.emitError('swarm-err')
    const reconnecting = store.getSnapshot('swarm-err')
    expect(reconnecting.status).toBe('ready')
    if (reconnecting.status === 'ready') {
      expect(reconnecting.stream.status).toBe('reconnecting')
    }

    transport.setRawOverride('view', null)
    transport.setSnapshot('swarm-err', { ...fixture.snapshot, swarmId: 'swarm-err', head: 5 })
    transport.setMessages('swarm-err', fixture.messages.slice(0, 5))
    transport.emitOpen('swarm-err')
    await flushMicrotasks()

    const recovered = store.getSnapshot('swarm-err')
    expect(recovered.status).toBe('ready')
    if (recovered.status === 'ready') {
      expect(recovered.stream.status).toBe('live')
      expect(recovered.stream.degraded).toBe(false)
      expect(recovered.data.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5])
    }

    unsub()
    store.dispose()
  })

  it('evicts inactive LRU entries with tabRequests while pinning active swarms', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        s1: {
          snapshot: { ...fixture.snapshot, swarmId: 's1', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: null,
        },
        s2: {
          snapshot: { ...fixture.snapshot, swarmId: 's2', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: null,
        },
        s3: {
          snapshot: { ...fixture.snapshot, swarmId: 's3', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: null,
        },
      },
    })

    expect(DEFAULT_BOARD_SYNC_MAX_SWARMS).toBe(8)
    expect(() => createBoardSyncStore({ transport, maxSwarms: 0 })).toThrow(RangeError)

    const store = createBoardSyncStore({ transport, maxSwarms: 2 })
    store.requestTab('s1', 'graph')
    const unsub1 = store.subscribe('s1', () => {})
    await flushMicrotasks()

    const s1Snap = store.getSnapshot('s1')
    expect(s1Snap.status).toBe('ready')
    if (s1Snap.status === 'ready') {
      expect(s1Snap.tabRequest?.tab).toBe('graph')
    }

    const unsub2 = store.subscribe('s2', () => {})
    await flushMicrotasks()
    unsub2()

    const unsub3 = store.subscribe('s3', () => {})
    await flushMicrotasks()
    unsub3()

    expect(store.getSnapshot('s1').status).toBe('ready')

    unsub1()

    store.requestTab('s2', 'board')
    const s1Evicted = store.getSnapshot('s1')
    expect(s1Evicted.status).toBe('loading')
    if (s1Evicted.status === 'loading') {
      expect(s1Evicted.tabRequest).toBeUndefined()
    }
    store.dispose()

    const singleCapacity = createBoardSyncStore({ transport, maxSwarms: 1 })
    const pin1 = singleCapacity.subscribe('s1', () => {})
    const pin2 = singleCapacity.subscribe('s2', () => {})
    await flushMicrotasks()
    expect(singleCapacity.getSnapshot('s1').status).toBe('ready')
    expect(singleCapacity.getSnapshot('s2').status).toBe('ready')
    pin1()
    expect(singleCapacity.getSnapshot('s1').status).toBe('loading')
    expect(singleCapacity.getSnapshot('s2').status).toBe('ready')
    pin2()
    singleCapacity.dispose()
  })

  it('handles synchronous openStream emissions and does not jump contiguousSeq over missing seq gaps', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const baseTransport = createMemoryBoardTransport({
      swarms: {
        'sync-stream': {
          snapshot: { ...fixture.snapshot, swarmId: 'sync-stream', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    const syncTransport = {
      fetch: (
        request: Parameters<typeof baseTransport.fetch>[0],
        signal: Parameters<typeof baseTransport.fetch>[1],
      ) => baseTransport.fetch(request, signal),
      subscribeEvents(
        swarmId: string,
        observer: Parameters<typeof baseTransport.subscribeEvents>[1],
      ) {
        const unsub = baseTransport.subscribeEvents(swarmId, observer)
        observer.onOpen()
        observer.onFrame(
          'message',
          JSON.stringify({ ...fixture.messages[3]!, seq: 5, text: 'gap message #5' }),
        )
        return unsub
      },
    }

    const store = createBoardSyncStore({ transport: syncTransport })
    const unsub = store.subscribe('sync-stream', () => {})
    await flushMicrotasks()

    const snap = store.getSnapshot('sync-stream')
    expect(snap.status).toBe('ready')
    if (snap.status === 'ready') {
      expect(snap.stream.status).toBe('live')
      expect(snap.data.messages.map((m) => m.seq)).toEqual([1, 2, 5])
    }

    const sinceCalls = baseTransport
      .getRequestLog()
      .filter((entry) => entry.endpoint === 'messages')
      .map((entry) => entry.since)
    expect(sinceCalls).toEqual([0, 2])
    unsub()
    store.dispose()
  })

  it('binds useBoardSync to React 19 useSyncExternalStore and cleans up streams on unmount', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        'hook-1': {
          snapshot: { ...fixture.snapshot, swarmId: 'hook-1', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
        },
        'hook-2': {
          snapshot: { ...fixture.snapshot, swarmId: 'hook-2', head: 3 },
          messages: fixture.messages.slice(0, 3),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })

    const store = createBoardSyncStore({ transport })
    const { rerender, unmount } = render(<HookHarness store={store} swarmId="hook-1" />)

    await waitFor(() => {
      expect(screen.getByTestId('hook-status')).toHaveTextContent('ready:hook-1:2')
    })

    act(() => {
      transport.emitMessage('hook-1', { ...fixture.messages[2]!, seq: 9 })
    })
    await waitFor(() => {
      expect(screen.getByTestId('hook-status')).toHaveTextContent('ready:hook-1:3:live')
    })

    rerender(<HookHarness store={store} swarmId="hook-2" />)
    expect(screen.getByTestId('hook-status')).toHaveTextContent('loading:hook-2')
    await waitFor(() => {
      expect(screen.getByTestId('hook-status')).toHaveTextContent('ready:hook-2:3')
    })
    expect(transport.activeStreamCount('hook-1')).toBe(0)

    unmount()
    expect(transport.activeStreamCount('hook-2')).toBe(0)

    const staticReady = createStaticBoardSyncState({
      snapshot: fixture.snapshot,
      messages: fixture.messages,
      graph: fixture.graph,
    })
    expect(staticReady.status).toBe('ready')
    store.dispose()
  })

  it('executes createFetchBoardTransport HTTP and fetch SSE contract without globals', async () => {
    const calls: Array<{ readonly url: string; readonly cache?: RequestCache }> = []
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
    let streamCancelled = false
    const encoder = new TextEncoder()

    let capturedEventUrl = ''
    const transport = createFetchBoardTransport({
      basePath: '/api/agy-swarm',
      fetchImpl: async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('/events')) {
          capturedEventUrl = url
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller
            },
            cancel() {
              streamCancelled = true
            },
          })
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          })
        }
        calls.push({ url, ...(init?.cache !== undefined ? { cache: init.cache } : {}) })
        if (url.includes('/graph')) {
          return new Response(JSON.stringify({ error: 'nope' }), { status: 500 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    })

    const controller = new AbortController()
    const okRes = await transport.fetch(
      { endpoint: 'messages', swarmId: 's-1', since: 4, limit: 100 },
      controller.signal,
    )
    expect(okRes).toEqual({ ok: true, payload: { ok: true } })
    expect(calls[0]).toEqual({
      url: '/api/agy-swarm/messages?swarmId=s-1&since=4&limit=100',
      cache: 'no-store',
    })

    const errRes = await transport.fetch({ endpoint: 'graph', swarmId: 's-1' }, controller.signal)
    expect(errRes).toEqual({
      ok: false,
      kind: 'http',
      status: 500,
      message: '/api/agy-swarm/graph?swarmId=s-1: HTTP 500',
    })

    const networkTransport = createFetchBoardTransport({
      fetchImpl: async () => {
        throw new TypeError('network down')
      },
    })
    const networkRes = await networkTransport.fetch(
      { endpoint: 'snapshot', swarmId: 's-1' },
      controller.signal,
    )
    expect(networkRes).toEqual({
      ok: false,
      kind: 'network',
      message: 'network down',
    })

    const abortErrorTransport = createFetchBoardTransport({
      fetchImpl: async () => {
        throw new DOMException('Aborted', 'AbortError')
      },
    })
    const abortErrorRes = await abortErrorTransport.fetch(
      { endpoint: 'snapshot', swarmId: 's-1' },
      controller.signal,
    )
    expect(abortErrorRes).toEqual({ ok: false, kind: 'aborted' })

    controller.abort()
    const abortedRes = await transport.fetch(
      { endpoint: 'snapshot', swarmId: 's-1' },
      controller.signal,
    )
    expect(abortedRes).toEqual({ ok: false, kind: 'aborted' })

    const events: string[] = []
    const unsub = transport.subscribeEvents('s-1', {
      onOpen: () => events.push('open'),
      onFrame: (ev, data) => events.push(`${ev}:${data}`),
      onError: () => events.push('error'),
    })
    await flushMicrotasks()
    expect(capturedEventUrl).toBe('/api/agy-swarm/events?swarmIds=s-1')

    streamController!.enqueue(
      encoder.encode('event: message\nid: s-1:1\ndata: {"swarmId":"s-1","data":{"seq":1}}\n\n'),
    )
    streamController!.close()
    await flushMicrotasks()
    expect(events).toEqual(['open', 'message:{"seq":1}', 'error'])

    unsub()
    expect(streamCancelled || streamController !== null).toBe(true)

    const noopTransport = createFetchBoardTransport()
    const originalFetch = globalThis.fetch
    Object.defineProperty(globalThis, 'fetch', { value: undefined, configurable: true })
    try {
      const noopUnsub = noopTransport.subscribeEvents('s-1', {
        onOpen: () => {},
        onFrame: () => {},
        onError: () => {},
      })
      noopUnsub()
    } finally {
      Object.defineProperty(globalThis, 'fetch', { value: originalFetch, configurable: true })
    }
  })

  it('clears stale pre-error live messages and restarts a clean full load on SSE reopen from error', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const staleFirstMessage = fixture.messages[0]!
    const freshMessages = fixture.messages.slice(1, 3)
    const transport = createMemoryBoardTransport({
      swarms: {
        's-machine': {
          snapshot: { ...fixture.snapshot, swarmId: 's-machine', head: 3 },
          messages: freshMessages,
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })

    const deferredSnapshot = transport.deferNext('snapshot')
    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-machine', () => {})
    await flushMicrotasks()

    transport.emitMessage('s-machine', staleFirstMessage)
    deferredSnapshot.reject(new Error('offline'))
    await flushMicrotasks()

    const errored = store.getSnapshot('s-machine')
    expect(errored.status).toBe('error')

    transport.emitError('s-machine')
    const reconnecting = store.getSnapshot('s-machine')
    expect(reconnecting.status).toBe('error')
    if (reconnecting.status === 'error') {
      expect(reconnecting.stream.status).toBe('reconnecting')
    }

    transport.emitOpen('s-machine')
    const reopened = store.getSnapshot('s-machine')
    expect(reopened.status).toBe('loading')
    if (reopened.status === 'loading') {
      expect(reopened.stream.status).toBe('live')
    }

    await flushMicrotasks()
    const recovered = store.getSnapshot('s-machine')
    expect(recovered.status).toBe('ready')
    if (recovered.status === 'ready') {
      expect(recovered.stream.status).toBe('live')
      expect(recovered.data.messages.some((msg) => msg.seq === staleFirstMessage.seq)).toBe(false)
      expect(recovered.data.messages.map((msg) => msg.seq)).toEqual(freshMessages.map((m) => m.seq))
    }

    unsub()
    store.dispose()
  })

  it('syncs stage snapshots via HTTP load, live event: stage SSE, catch-up, and requestTab artifactId', async () => {
    expect(SWARM_BOARD_VIEW_TABS).toContain('stage')

    const fixture = SWARM_SCENARIO_FIXTURES.default
    const initialArtifact: StageArtifactView = {
      id: 'art-preview',
      dedupeKey: 'ws-alice::http://localhost:4173',
      kind: 'localhost',
      title: 'Live App',
      target: 'http://localhost:4173',
      member: 'Alice',
      workspaceMode: 'share',
      revision: 1,
      seq: 3,
      updatedAt: '2026-04-12T10:00:00.000Z',
      workspaceReleased: false,
    }
    const updatedArtifact: StageArtifactView = {
      ...initialArtifact,
      revision: 2,
      seq: 4,
      updatedAt: '2026-04-12T10:05:00.000Z',
    }
    const catchUpStage: StageSnapshot = {
      swarmId: 's-stage',
      head: fixture.snapshot.head,
      artifacts: [updatedArtifact],
    }

    const transport = createMemoryBoardTransport({
      swarms: {
        's-stage': {
          snapshot: { ...fixture.snapshot, swarmId: 's-stage' },
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          stage: {
            swarmId: 's-stage',
            head: fixture.snapshot.head,
            artifacts: [initialArtifact],
          },
        },
      },
    })

    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-stage', () => {})
    await flushMicrotasks()

    const initialState = store.getSnapshot('s-stage')
    expect(initialState.status).toBe('ready')
    if (initialState.status === 'ready') {
      expect(initialState.data.stage.artifacts).toEqual([initialArtifact])
    }
    expect(transport.countRequests('stage', 's-stage')).toBe(1)

    transport.emitStage('s-stage', {
      swarmId: 's-stage',
      head: fixture.snapshot.head,
      artifacts: [{ ...initialArtifact, revision: 2 }],
    })
    const liveState = store.getSnapshot('s-stage')
    expect(liveState.status).toBe('ready')
    if (liveState.status === 'ready') {
      expect(liveState.data.stage.artifacts[0]?.revision).toBe(2)
    }

    transport.emitRawFrame('s-stage', 'stage', '{"bad":true}')
    const degradedState = store.getSnapshot('s-stage')
    expect(degradedState.status).toBe('ready')
    if (degradedState.status === 'ready') {
      expect(degradedState.stream.malformedFrameCount).toBe(1)
    }

    transport.setStage('s-stage', catchUpStage)
    transport.emitError('s-stage')
    transport.emitOpen('s-stage')
    await flushMicrotasks()

    const caughtUpState = store.getSnapshot('s-stage')
    expect(caughtUpState.status).toBe('ready')
    if (caughtUpState.status === 'ready') {
      expect(caughtUpState.data.stage.artifacts[0]?.updatedAt).toBe(updatedArtifact.updatedAt)
    }
    expect(transport.countRequests('stage', 's-stage')).toBe(2)

    store.requestTab('s-stage', 'stage', 'art-preview')
    const tabbedState = store.getSnapshot('s-stage')
    expect(tabbedState.status).toBe('ready')
    if (tabbedState.status === 'ready') {
      expect(tabbedState.tabRequest).toEqual({
        tab: 'stage',
        nonce: 1,
        artifactId: 'art-preview',
      })
    }

    let stageStreamController: ReadableStreamDefaultController<Uint8Array> | null = null
    const fetchCalls: string[] = []
    const fetchTransport = createFetchBoardTransport({
      fetchImpl: async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('/events')) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              stageStreamController = controller
            },
          })
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          })
        }
        fetchCalls.push(url)
        return new Response(JSON.stringify({ swarmId: 's-http', head: 0, artifacts: [] }), {
          status: 200,
        })
      },
    })
    const stageFetchRes = await fetchTransport.fetch(
      { endpoint: 'stage', swarmId: 's-http' },
      new AbortController().signal,
    )
    expect(stageFetchRes.ok).toBe(true)
    expect(fetchCalls[0]).toBe('/api/agy-swarm/stage?swarmId=s-http')

    const observedFrames: string[] = []
    const sseUnsub = fetchTransport.subscribeEvents('s-http', {
      onOpen: () => {},
      onFrame: (event, data) => observedFrames.push(`${event}:${data}`),
      onError: () => {},
    })
    await flushMicrotasks()
    stageStreamController!.enqueue(
      new TextEncoder().encode(
        'event: stage\ndata: {"swarmId":"s-http","data":{"artifacts":[]}}\n\n',
      ),
    )
    await flushMicrotasks()
    expect(observedFrames).toEqual(['stage:{"artifacts":[]}'])
    sseUnsub()

    unsub()
    store.dispose()
  })

  it('refreshes view at unchanged head when narrator state transitions on snapshot SSE', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const workingNarratorSnapshot = {
      ...fixture.snapshot,
      swarmId: 'swarm-narrator-same-head',
      head: 3,
      members: fixture.snapshot.members.map((member) =>
        member.role === 'narrator'
          ? {
              ...member,
              state: 'working' as const,
              status: 'working' as const,
              parked_on: '',
              read: 0,
            }
          : member,
      ),
    }
    const parkedNarratorSnapshot = {
      ...fixture.snapshot,
      swarmId: 'swarm-narrator-same-head',
      head: 3,
      members: fixture.snapshot.members.map((member) =>
        member.role === 'narrator'
          ? {
              ...member,
              state: 'waiting' as const,
              status: 'waiting' as const,
              parked_on: 'anything',
              read: 3,
            }
          : member,
      ),
    }
    if (fixture.overview === null) {
      throw new Error('Expected default fixture overview')
    }
    const updatedOverview = {
      ...fixture.overview,
      as_of_seq: 3,
      suggested_prompt: 'Inspect narrator overview update at head 3',
    }

    const transport = createMemoryBoardTransport({
      swarms: {
        'swarm-narrator-same-head': {
          snapshot: workingNarratorSnapshot,
          messages: fixture.messages.slice(0, 3),
          graph: fixture.graph,
          overview: null,
        },
      },
    })

    const store = createBoardSyncStore({ transport, pageLimit: 50 })
    const unsub = store.subscribe('swarm-narrator-same-head', () => {})
    await flushMicrotasks()

    expect(transport.countRequests('view', 'swarm-narrator-same-head')).toBe(1)
    const initialState = store.getSnapshot('swarm-narrator-same-head')
    expect(initialState.status).toBe('ready')
    if (initialState.status === 'ready') {
      expect(initialState.data.overview).toEqual({ status: 'empty' })
    }

    transport.setOverview('swarm-narrator-same-head', updatedOverview)
    transport.emitSnapshot('swarm-narrator-same-head', parkedNarratorSnapshot)
    await flushMicrotasks()

    expect(transport.countRequests('view', 'swarm-narrator-same-head')).toBe(2)
    const refreshedState = store.getSnapshot('swarm-narrator-same-head')
    expect(refreshedState.status).toBe('ready')
    if (refreshedState.status === 'ready') {
      expect(refreshedState.data.overview).toEqual({ status: 'ready', view: updatedOverview })
    }

    const inFlightView = transport.deferNext(
      'view',
      (req) => req.swarmId === 'swarm-narrator-same-head',
    )
    const nextOverview = {
      ...updatedOverview,
      suggested_prompt: 'Follow-up narrator suggestion after in-flight view',
    }
    transport.emitSnapshot('swarm-narrator-same-head', {
      ...parkedNarratorSnapshot,
      head: 4,
    })
    await flushMicrotasks()
    transport.setOverview('swarm-narrator-same-head', nextOverview)
    transport.emitSnapshot('swarm-narrator-same-head', {
      ...parkedNarratorSnapshot,
      head: 4,
      members: parkedNarratorSnapshot.members.map((member) =>
        member.role === 'narrator' ? { ...member, read: 4 } : member,
      ),
    })
    await flushMicrotasks()
    inFlightView.resolve()
    await flushMicrotasks()

    expect(transport.countRequests('view', 'swarm-narrator-same-head')).toBe(4)
    const followUpState = store.getSnapshot('swarm-narrator-same-head')
    expect(followUpState.status).toBe('ready')
    if (followUpState.status === 'ready') {
      expect(followUpState.data.overview).toEqual({ status: 'ready', view: nextOverview })
    }

    unsub()
    store.dispose()
  })

  it('merges stage snapshots monotonically across full_load_ok and catch_up_ok, preserves same-head snapshots, and reports GET /stage errors except 404', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const baseArt1: StageArtifactView = {
      id: 'art-1',
      dedupeKey: 'share:@api::dist/a.html',
      member: 'api',
      workspaceMode: 'share',
      target: 'dist/a.html',
      title: 'App A',
      kind: 'html',
      revision: 1,
      seq: 3,
      updatedAt: '2026-12-18T10:00:00.000Z',
      workspaceReleased: false,
    }
    const newerArt1: StageArtifactView = {
      ...baseArt1,
      revision: 3,
      seq: 4,
      updatedAt: '2026-12-18T10:03:00.000Z',
    }
    const sseArt2: StageArtifactView = {
      id: 'art-2',
      dedupeKey: 'inherit::charts/plot.svg',
      member: 'web',
      workspaceMode: 'inherit',
      target: 'charts/plot.svg',
      title: 'Plot',
      kind: 'svg',
      revision: 1,
      seq: 4,
      updatedAt: '2026-12-18T10:04:00.000Z',
      workspaceReleased: false,
    }
    const httpOnlyArt3: StageArtifactView = {
      id: 'art-3',
      dedupeKey: 'inherit::docs/spec.md',
      member: 'web',
      workspaceMode: 'inherit',
      target: 'docs/spec.md',
      title: 'Spec',
      kind: 'markdown',
      revision: 1,
      seq: 3,
      updatedAt: '2026-12-18T10:01:00.000Z',
      workspaceReleased: false,
    }

    const transport = createMemoryBoardTransport({
      swarms: {
        's-mono': {
          snapshot: {
            ...fixture.snapshot,
            swarmId: 's-mono',
            head: 5,
            finished: false,
            prompt_suggestion: { text: 'Initial HTTP prompt', seq: 5 },
          },
          messages: fixture.messages.slice(0, 3),
          graph: fixture.graph,
          overview: fixture.overview,
          stage: {
            swarmId: 's-mono',
            head: 5,
            artifacts: [baseArt1, httpOnlyArt3],
          },
        },
        's-404': {
          snapshot: { ...fixture.snapshot, swarmId: 's-404', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
        },
        's-err-stage': {
          snapshot: { ...fixture.snapshot, swarmId: 's-err-stage', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })

    const store = createBoardSyncStore({ transport })
    const deferredFullStage = transport.deferNext('stage', (req) => req.swarmId === 's-mono')
    const unsubMono = store.subscribe('s-mono', () => {})
    await flushMicrotasks()

    transport.emitSnapshot('s-mono', {
      ...fixture.snapshot,
      swarmId: 's-mono',
      head: 5,
      finished: false,
      prompt_suggestion: { text: 'First SSE same-head', seq: 5 },
    })
    transport.emitSnapshot('s-mono', {
      ...fixture.snapshot,
      swarmId: 's-mono',
      head: 5,
      finished: true,
      round_start_seq: 4,
      prompt_suggestion: { text: 'Finished SSE same-head', seq: 5 },
    })
    transport.emitStage('s-mono', {
      swarmId: 's-mono',
      head: 5,
      artifacts: [newerArt1, sseArt2],
    })

    deferredFullStage.resolve()
    await flushMicrotasks()

    const afterFull = store.getSnapshot('s-mono')
    expect(afterFull.status).toBe('ready')
    if (afterFull.status === 'ready') {
      expect(afterFull.data.snapshot.finished).toBe(true)
      expect(afterFull.data.snapshot.round_start_seq).toBe(4)
      expect(afterFull.data.snapshot.prompt_suggestion?.text).toBe('Finished SSE same-head')
      expect(afterFull.data.stage.artifacts.map((a) => `${a.id}:v${String(a.revision)}`)).toEqual([
        'art-1:v3',
        'art-3:v1',
        'art-2:v1',
      ])
    }

    const deferredCatchUpStage = transport.deferNext('stage', (req) => req.swarmId === 's-mono')
    transport.setStage('s-mono', {
      swarmId: 's-mono',
      head: 5,
      artifacts: [baseArt1],
    })
    transport.setSnapshot('s-mono', {
      ...fixture.snapshot,
      swarmId: 's-mono',
      head: 5,
      finished: false,
      prompt_suggestion: { text: 'Stale catch-up snapshot', seq: 5 },
    })
    transport.emitRawFrame('s-mono', 'message', '{bad')
    transport.emitError('s-mono')
    transport.emitOpen('s-mono')
    await flushMicrotasks()

    transport.emitSnapshot('s-mono', {
      ...fixture.snapshot,
      swarmId: 's-mono',
      head: 5,
      finished: true,
      round_start_seq: 5,
      prompt_suggestion: { text: 'Fresh SSE during catch-up', seq: 5 },
    })
    transport.emitStage('s-mono', {
      swarmId: 's-mono',
      head: 5,
      artifacts: [{ ...newerArt1, revision: 4, updatedAt: '2026-12-18T10:05:00.000Z' }, sseArt2],
    })
    deferredCatchUpStage.resolve()
    await flushMicrotasks()

    const afterCatchUp = store.getSnapshot('s-mono')
    expect(afterCatchUp.status).toBe('ready')
    if (afterCatchUp.status === 'ready') {
      expect(afterCatchUp.data.snapshot.finished).toBe(true)
      expect(afterCatchUp.data.snapshot.round_start_seq).toBe(5)
      expect(afterCatchUp.data.snapshot.prompt_suggestion?.text).toBe('Fresh SSE during catch-up')
      expect(
        afterCatchUp.data.stage.artifacts.map((a) => `${a.id}:v${String(a.revision)}`),
      ).toEqual(['art-1:v4', 'art-3:v1', 'art-2:v1'])
    }
    unsubMono()

    transport.setRawOverride('stage', (req) =>
      req.swarmId === 's-404'
        ? { ok: false, kind: 'http', status: 404, message: 'Not Found' }
        : { ok: false, kind: 'http', status: 500, message: 'Stage DB error' },
    )

    const unsub404 = store.subscribe('s-404', () => {})
    await flushMicrotasks()
    const state404 = store.getSnapshot('s-404')
    expect(state404.status).toBe('ready')
    if (state404.status === 'ready') {
      expect(state404.refreshError).toBeUndefined()
      expect(state404.data.stage.artifacts).toEqual([])
    }
    unsub404()

    const unsubErr = store.subscribe('s-err-stage', () => {})
    await flushMicrotasks()
    const stateErr = store.getSnapshot('s-err-stage')
    expect(stateErr.status).toBe('ready')
    if (stateErr.status === 'ready') {
      expect(stateErr.refreshError).toMatchObject({
        kind: 'http',
        endpoint: 'stage',
        status: 500,
      })
    }
    unsubErr()
    store.dispose()
  })

  it('replaces stage snapshots authoritatively by stageVersion across live SSE, full load, catch-up, empty lists, and explicit promotion', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const keepArt: StageArtifactView = {
      id: 'art-keep',
      dedupeKey: 'inherit:keep.md',
      member: 'coordinator',
      workspaceMode: 'inherit',
      target: 'keep.md',
      title: 'Keep',
      kind: 'markdown',
      source: 'discovery',
      revision: 1,
      seq: 2,
      updatedAt: '2026-12-20T10:00:00.000Z',
      workspaceReleased: false,
    }
    const tempArt: StageArtifactView = {
      id: 'art-temp',
      dedupeKey: 'inherit:temp.webp',
      member: 'coordinator',
      workspaceMode: 'inherit',
      target: 'temp.webp',
      title: 'Temp',
      kind: 'image',
      source: 'discovery',
      revision: 1,
      seq: 3,
      updatedAt: '2026-12-20T10:01:00.000Z',
      workspaceReleased: false,
    }

    const transport = createMemoryBoardTransport({
      swarms: {
        's-ver': {
          snapshot: { ...fixture.snapshot, swarmId: 's-ver', head: 5 },
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          stage: {
            swarmId: 's-ver',
            head: 5,
            stageVersion: 2,
            artifacts: [keepArt, tempArt],
          },
        },
        's-ver-race': {
          snapshot: { ...fixture.snapshot, swarmId: 's-ver-race', head: 5 },
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          stage: {
            swarmId: 's-ver-race',
            head: 5,
            stageVersion: 2,
            artifacts: [keepArt, tempArt],
          },
        },
      },
    })

    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-ver', () => {})
    await flushMicrotasks()

    const initial = store.getSnapshot('s-ver')
    expect(initial.status).toBe('ready')
    if (initial.status === 'ready') {
      expect(initial.data.stage.stageVersion).toBe(2)
      expect(initial.data.stage.artifacts.map((a) => a.id)).toEqual(['art-keep', 'art-temp'])
    }

    transport.emitStage('s-ver', {
      swarmId: 's-ver',
      head: 5,
      stageVersion: 3,
      artifacts: [keepArt],
    })
    const afterDelete = store.getSnapshot('s-ver')
    expect(afterDelete.status).toBe('ready')
    if (afterDelete.status === 'ready') {
      expect(afterDelete.data.stage.stageVersion).toBe(3)
      expect(afterDelete.data.stage.artifacts.map((a) => a.id)).toEqual(['art-keep'])
    }

    transport.emitStage('s-ver', {
      swarmId: 's-ver',
      head: 5,
      stageVersion: 4,
      artifacts: [{ ...keepArt, explicit: true }],
    })
    const afterPromote = store.getSnapshot('s-ver')
    expect(afterPromote.status).toBe('ready')
    if (afterPromote.status === 'ready') {
      expect(afterPromote.data.stage.stageVersion).toBe(4)
      expect(afterPromote.data.stage.artifacts[0]?.explicit).toBe(true)
    }

    transport.emitStage('s-ver', {
      swarmId: 's-ver',
      head: 5,
      stageVersion: 2,
      artifacts: [keepArt, tempArt],
    })
    const afterStale = store.getSnapshot('s-ver')
    expect(afterStale.status).toBe('ready')
    if (afterStale.status === 'ready') {
      expect(afterStale.data.stage.stageVersion).toBe(4)
      expect(afterStale.data.stage.artifacts.map((a) => a.id)).toEqual(['art-keep'])
    }

    const stageCountBeforeRace = transport.countRequests('stage', 's-ver')
    const deferredCatchUp = transport.deferNext('stage', (req) => req.swarmId === 's-ver')
    transport.setStage('s-ver', {
      swarmId: 's-ver',
      head: 5,
      stageVersion: 3,
      artifacts: [keepArt],
    })
    transport.emitRawFrame('s-ver', 'message', '{bad')
    transport.emitError('s-ver')
    transport.emitOpen('s-ver')
    transport.emitStage('s-ver', {
      swarmId: 's-ver',
      head: 5,
      stageVersion: 5,
      artifacts: [],
    })
    deferredCatchUp.resolve()
    await flushMicrotasks()
    expect(transport.countRequests('stage', 's-ver')).toBe(stageCountBeforeRace + 1)

    const afterCatchUpRace = store.getSnapshot('s-ver')
    expect(afterCatchUpRace.status).toBe('ready')
    if (afterCatchUpRace.status === 'ready') {
      expect(afterCatchUpRace.data.stage.stageVersion).toBe(5)
      expect(afterCatchUpRace.data.stage.artifacts).toEqual([])
    }

    transport.setStage('s-ver', {
      swarmId: 's-ver',
      head: 6,
      stageVersion: 6,
      artifacts: [keepArt],
    })
    transport.emitRawFrame('s-ver', 'message', '{bad')
    transport.emitError('s-ver')
    transport.emitOpen('s-ver')
    await flushMicrotasks()
    expect(transport.countRequests('stage', 's-ver')).toBe(stageCountBeforeRace + 2)

    const afterCatchUpRestore = store.getSnapshot('s-ver')
    expect(afterCatchUpRestore.status).toBe('ready')
    if (afterCatchUpRestore.status === 'ready') {
      expect(afterCatchUpRestore.data.stage.stageVersion).toBe(6)
      expect(afterCatchUpRestore.data.stage.artifacts.map((a) => a.id)).toEqual(['art-keep'])
    }

    transport.setStage('s-ver', {
      swarmId: 's-ver',
      head: 6,
      stageVersion: 7,
      artifacts: [],
    })
    transport.emitRawFrame('s-ver', 'message', '{bad')
    transport.emitError('s-ver')
    transport.emitOpen('s-ver')
    await flushMicrotasks()
    expect(transport.countRequests('stage', 's-ver')).toBe(stageCountBeforeRace + 3)

    const afterCatchUpEmpty = store.getSnapshot('s-ver')
    expect(afterCatchUpEmpty.status).toBe('ready')
    if (afterCatchUpEmpty.status === 'ready') {
      expect(afterCatchUpEmpty.data.stage.stageVersion).toBe(7)
      expect(afterCatchUpEmpty.data.stage.artifacts).toEqual([])
    }
    unsub()

    const deferredFull = transport.deferNext('stage', (req) => req.swarmId === 's-ver-race')
    const unsubRace = store.subscribe('s-ver-race', () => {})
    await flushMicrotasks()
    transport.emitStage('s-ver-race', {
      swarmId: 's-ver-race',
      head: 5,
      stageVersion: 3,
      artifacts: [keepArt],
    })
    deferredFull.resolve()
    await flushMicrotasks()

    const afterFullRace = store.getSnapshot('s-ver-race')
    expect(afterFullRace.status).toBe('ready')
    if (afterFullRace.status === 'ready') {
      expect(afterFullRace.data.stage.stageVersion).toBe(3)
      expect(afterFullRace.data.stage.artifacts.map((a) => a.id)).toEqual(['art-keep'])
    }
    unsubRace()
    store.dispose()
  })

  it('handles equal-stageVersion head ordering, mixed versioned/unversioned frames, and antisymmetric legacy tie-breaks', async () => {
    const baseArt: StageArtifactView = {
      id: 'art-1',
      dedupeKey: 'inherit:renders/a.png',
      member: 'worker-a',
      workspaceMode: 'inherit',
      target: 'renders/a.png',
      title: 'Frame A',
      kind: 'image',
      revision: 1,
      seq: 1,
      updatedAt: '2026-12-20T00:00:00.000Z',
      workspaceReleased: false,
    }
    const baseFixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        's-eq': {
          snapshot: { ...baseFixture.snapshot, swarmId: 's-eq' },
          messages: baseFixture.messages,
          graph: baseFixture.graph,
          overview: baseFixture.overview,
          stage: { swarmId: 's-eq', head: 10, stageVersion: 3, artifacts: [] },
        },
        's-mix-a': {
          snapshot: { ...baseFixture.snapshot, swarmId: 's-mix-a' },
          messages: baseFixture.messages,
          graph: baseFixture.graph,
          overview: baseFixture.overview,
          stage: { swarmId: 's-mix-a', head: 4, stageVersion: 2, artifacts: [] },
        },
        's-mix-b': {
          snapshot: { ...baseFixture.snapshot, swarmId: 's-mix-b' },
          messages: baseFixture.messages,
          graph: baseFixture.graph,
          overview: baseFixture.overview,
          stage: { swarmId: 's-mix-b', head: 5, artifacts: [baseArt] },
        },
        's-tie-1': {
          snapshot: { ...baseFixture.snapshot, swarmId: 's-tie-1' },
          messages: baseFixture.messages,
          graph: baseFixture.graph,
          overview: baseFixture.overview,
          stage: { swarmId: 's-tie-1', head: 1, artifacts: [{ ...baseArt, explicit: true }] },
        },
        's-tie-2': {
          snapshot: { ...baseFixture.snapshot, swarmId: 's-tie-2' },
          messages: baseFixture.messages,
          graph: baseFixture.graph,
          overview: baseFixture.overview,
          stage: {
            swarmId: 's-tie-2',
            head: 1,
            artifacts: [{ ...baseArt, workspaceReleased: true }],
          },
        },
      },
    })
    const store = createBoardSyncStore({ transport })
    const unsubs = ['s-eq', 's-mix-a', 's-mix-b', 's-tie-1', 's-tie-2'].map((id) =>
      store.subscribe(id, () => {}),
    )
    await flushMicrotasks()

    transport.emitStage('s-eq', { swarmId: 's-eq', head: 8, stageVersion: 3, artifacts: [baseArt] })
    const eqState = store.getSnapshot('s-eq')
    expect(eqState.status === 'ready' ? eqState.data.stage.head : -1).toBe(10)
    expect(eqState.status === 'ready' ? eqState.data.stage.artifacts : null).toEqual([])

    transport.emitStage('s-mix-a', { swarmId: 's-mix-a', head: 5, artifacts: [baseArt] })
    const mixA = store.getSnapshot('s-mix-a')
    expect(mixA.status === 'ready' ? mixA.data.stage.stageVersion : undefined).toBe(2)
    expect(mixA.status === 'ready' ? mixA.data.stage.artifacts : null).toEqual([])

    transport.emitStage('s-mix-b', {
      swarmId: 's-mix-b',
      head: 4,
      stageVersion: 2,
      artifacts: [],
    })
    const mixB = store.getSnapshot('s-mix-b')
    expect(mixB.status === 'ready' ? mixB.data.stage.stageVersion : undefined).toBe(2)
    expect(mixB.status === 'ready' ? mixB.data.stage.artifacts : null).toEqual([])

    transport.emitStage('s-tie-1', {
      swarmId: 's-tie-1',
      head: 1,
      artifacts: [{ ...baseArt, workspaceReleased: true }],
    })
    const tie1 = store.getSnapshot('s-tie-1')
    expect(tie1.status === 'ready' ? tie1.data.stage.artifacts[0]?.explicit : undefined).toBe(true)

    transport.emitStage('s-tie-2', {
      swarmId: 's-tie-2',
      head: 1,
      artifacts: [{ ...baseArt, explicit: true }],
    })
    const tie2 = store.getSnapshot('s-tie-2')
    expect(tie2.status === 'ready' ? tie2.data.stage.artifacts[0]?.explicit : undefined).toBe(true)

    for (const unsub of unsubs) unsub()
    store.dispose()
  })
})
