import type {
  ConnectionGeneration,
  ConnectionState,
} from '@deepseek-ai/dsh-client-connection/client'
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { applyClientPlugin } from './helpers/client-slot-harness.ts'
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

function createFakeConnection(
  initialState: ConnectionState | undefined,
  initialGen: ConnectionGeneration | undefined,
) {
  let state = initialState
  let gen = initialGen
  const stateListeners = new Set<() => void>()
  const genListeners = new Set<() => void>()
  const reconnect = vi.fn()
  const start = vi.fn()
  const registerGenerationSource = vi.fn(() => () => {})

  return {
    service: {
      state: {
        getSnapshot: () => state,
        subscribe: (listener: () => void) => {
          stateListeners.add(listener)
          return () => {
            stateListeners.delete(listener)
          }
        },
      },
      generation: {
        getSnapshot: () => gen,
        subscribe: (listener: () => void) => {
          genListeners.add(listener)
          return () => {
            genListeners.delete(listener)
          }
        },
      },
      reconnect,
      start,
      registerGenerationSource,
    },
    reconnect,
    start,
    registerGenerationSource,
    getStateListenerCount: () => stateListeners.size,
    getGenListenerCount: () => genListeners.size,
    setState(next: ConnectionState | undefined) {
      state = next
      for (const listener of [...stateListeners]) listener()
    },
    setGen(next: ConnectionGeneration | undefined) {
      gen = next
      for (const listener of [...genListeners]) listener()
    },
  }
}

async function flush(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

function mountSidebarSwarm(
  harness: ReturnType<typeof applyClientPlugin>,
  swarmId: string,
): () => void {
  const sidebarEntry = harness.registeredSlots.find(
    (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
  )
  if (sidebarEntry === undefined) {
    throw new Error('Expected sidebar.right.pane.tab slot to be registered')
  }
  const rendered = render(
    createElement(sidebarEntry.component, {
      sessionId: swarmId,
      useTabInfo: () => ({
        tab: {
          navigation: { address: `dsh-resource://agy-swarm/session/${swarmId}` },
          actions: { openResource: () => {} },
        },
      }),
      t: createClientTranslator('en'),
    }),
  )
  return rendered.unmount
}

function makeMockFetch(swarmId: string, onEvents?: (headers: Headers) => Response) {
  const fixture = SWARM_SCENARIO_FIXTURES.default
  const activeSnap = {
    ...fixture.snapshot,
    swarmId,
    head: 2,
    finished: false,
    counts: { ...fixture.snapshot.counts, working: 1 },
  }
  const eventOpens: Array<{ readonly headers: Headers; readonly signal: AbortSignal | undefined }> =
    []
  const streams: StreamControl[] = []

  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const parsed = new URL(url, 'http://localhost')
    if (parsed.pathname.endsWith('/events')) {
      const headers = new Headers(init?.headers)
      eventOpens.push({ headers, signal: init?.signal ?? undefined })
      if (onEvents !== undefined) return onEvents(headers)
      const created = makeStream()
      streams.push(created.control)
      return new Response(created.stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      })
    }
    if (parsed.pathname.endsWith('/snapshot')) {
      return new Response(JSON.stringify(activeSnap), { status: 200 })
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

  return { fetchImpl, eventOpens, streams, activeSnap }
}

describe('passive DSH connection bridge', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('pauses SSE retries while DSH is disconnected or browser is offline and resumes once without calling reconnect', async () => {
    vi.useFakeTimers()
    const swarmId = 'bridge-s1'
    const mock = makeMockFetch(swarmId)
    vi.stubGlobal('fetch', mock.fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    const conn = createFakeConnection('connected', { id: 1, host: { home: '/tmp' } })
    const harness = applyClientPlugin({ connection: conn.service })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      mock.streams[0]!.close()
      await flush()

      act(() => {
        conn.setState('disconnected')
      })
      await vi.advanceTimersByTimeAsync(20_000)
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      act(() => {
        conn.setState('connected')
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(2)

      mock.streams[1]!.close()
      await flush()
      act(() => {
        globalThis.dispatchEvent(new Event('offline'))
      })
      await vi.advanceTimersByTimeAsync(20_000)
      await flush()
      expect(mock.eventOpens).toHaveLength(2)

      act(() => {
        globalThis.dispatchEvent(new Event('online'))
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(3)

      expect(conn.reconnect).not.toHaveBeenCalled()
      expect(conn.start).not.toHaveBeenCalled()
      expect(conn.registerGenerationSource).not.toHaveBeenCalled()
    } finally {
      unmount()
      harness.disposeEffects()
    }
  })

  it('ignores cold-start connection/reset on healthy streams and reconnects once immediately when generation.id advances', async () => {
    vi.useFakeTimers()
    const swarmId = 'bridge-s2'
    const mock = makeMockFetch(swarmId)
    vi.stubGlobal('fetch', mock.fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    const conn = createFakeConnection('connecting', undefined)
    const harness = applyClientPlugin({ connection: conn.service })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      act(() => {
        conn.setGen({ id: 1, host: { home: '/tmp' } })
        conn.setState('connected')
        harness.emitConnectionReset()
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      act(() => {
        harness.emitConnectionReset()
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      mock.streams[0]!.close()
      await flush()
      act(() => {
        conn.setGen({ id: 2, host: { home: '/tmp' } })
        harness.emitConnectionReset()
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(2)

      act(() => {
        conn.setGen(undefined)
        conn.setGen({ id: 3, host: { home: '/tmp' } })
        harness.emitConnectionReset()
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(3)

      expect(conn.reconnect).not.toHaveBeenCalled()
    } finally {
      unmount()
      harness.disposeEffects()
    }
  })

  it('ignores cold-start connection/reset when plugin mounts with an existing generation.id', async () => {
    vi.useFakeTimers()
    const swarmId = 'bridge-s2b'
    const mock = makeMockFetch(swarmId)
    vi.stubGlobal('fetch', mock.fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    const conn = createFakeConnection('connected', { id: 4, host: { home: '/tmp' } })
    const harness = applyClientPlugin({ connection: conn.service })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      act(() => {
        harness.emitConnectionReset()
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      act(() => {
        harness.emitConnectionReset()
        conn.setGen({ id: 5, host: { home: '/tmp' } })
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(2)
      expect(conn.reconnect).not.toHaveBeenCalled()
    } finally {
      unmount()
      harness.disposeEffects()
    }
  })

  it('wakes paused terminal 401/403/initial-404 errors and reconnecting streams on generation advance or connection/reset', async () => {
    vi.useFakeTimers()
    for (const status of [401, 403, 404] as const) {
      let eventsStatus: number = status
      const swarmId = `bridge-term-${String(status)}`
      const mock = makeMockFetch(swarmId, () => {
        if (eventsStatus !== 200) {
          return new Response('denied', { status: eventsStatus })
        }
        return new Response(makeStream().stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      })
      vi.stubGlobal('fetch', mock.fetchImpl)
      vi.stubGlobal('BroadcastChannel', undefined)

      const conn = createFakeConnection('connected', { id: 1, host: { home: '/tmp' } })
      const harness = applyClientPlugin({ connection: conn.service })
      const unmount = mountSidebarSwarm(harness, swarmId)

      try {
        await flush()
        expect(mock.eventOpens).toHaveLength(1)

        await vi.advanceTimersByTimeAsync(20_000)
        await flush()
        expect(mock.eventOpens).toHaveLength(1)

        eventsStatus = 200
        act(() => {
          if (status === 401) conn.setGen({ id: 2, host: { home: '/tmp' } })
          else harness.emitConnectionReset()
        })
        await flush()
        expect(mock.eventOpens).toHaveLength(2)
      } finally {
        unmount()
        harness.disposeEffects()
      }
    }
  })

  it('wakes a session stuck in full_load_error on connection/reset even when the SSE stream stayed open', async () => {
    vi.useFakeTimers()
    const swarmId = 'bridge-http-err'
    const fixture = SWARM_SCENARIO_FIXTURES.default
    let snapshotStatus = 500
    let releaseSnapshot: (() => void) | null = null
    const eventOpens: number[] = []
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(url, 'http://localhost')
      if (parsed.pathname.endsWith('/events')) {
        eventOpens.push(eventOpens.length + 1)
        const created = makeStream()
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/snapshot')) {
        if (snapshotStatus !== 200) {
          await new Promise<void>((resolve) => {
            releaseSnapshot = resolve
          })
          return new Response('err', { status: snapshotStatus })
        }
        return new Response(
          JSON.stringify({
            ...fixture.snapshot,
            swarmId,
            head: 2,
            finished: false,
            counts: { ...fixture.snapshot.counts, working: 1 },
          }),
          { status: 200 },
        )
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
    vi.stubGlobal('fetch', fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    const conn = createFakeConnection('connected', { id: 1, host: { home: '/tmp' } })
    const harness = applyClientPlugin({ connection: conn.service })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush(12)
      expect(eventOpens).toHaveLength(1)
      expect(releaseSnapshot).not.toBeNull()
      await act(async () => {
        releaseSnapshot?.()
        await flush(12)
      })
      expect(document.querySelector('[data-testid="swarm-board-error"]')).not.toBeNull()

      snapshotStatus = 200
      await act(async () => {
        harness.emitConnectionReset()
        await flush(12)
      })
      expect(eventOpens).toHaveLength(2)
      expect(document.querySelector('[data-testid="swarm-board-error"]')).toBeNull()
      expect(document.querySelector('[role="tablist"]')).not.toBeNull()
    } finally {
      unmount()
      harness.disposeEffects()
    }
  })

  it('probes on visibilitychange to visible or online only after more than 20s of silence', async () => {
    vi.useFakeTimers()
    const swarmId = 'bridge-vis'
    const mock = makeMockFetch(swarmId)
    vi.stubGlobal('fetch', mock.fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    let visibilityState: DocumentVisibilityState = 'hidden'
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibilityState,
    })

    const conn = createFakeConnection('connected', { id: 1, host: { home: '/tmp' } })
    const harness = applyClientPlugin({ connection: conn.service })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(15_000)
      visibilityState = 'visible'
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      visibilityState = 'hidden'
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await vi.advanceTimersByTimeAsync(6_000)
      visibilityState = 'visible'
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(2)

      await vi.advanceTimersByTimeAsync(21_000)
      act(() => {
        globalThis.dispatchEvent(new Event('online'))
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(3)
    } finally {
      unmount()
      harness.disposeEffects()
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      })
    }
  })

  it('resets backoff immediately on connection/reset while reconnecting and handles minimal ctx without on plus scope disposal', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(1)
    const swarmId = 'bridge-backoff'
    let failEvents = true
    const mock = makeMockFetch(swarmId, () => {
      if (failEvents) {
        return new Response('unavailable', { status: 503 })
      }
      return new Response(makeStream().stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      })
    })
    vi.stubGlobal('fetch', mock.fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    const conn = createFakeConnection('connected', { id: 1, host: { home: '/tmp' } })
    const harness = applyClientPlugin({ connection: conn.service, omitOn: true })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush()
      expect(mock.eventOpens).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(500)
      await flush()
      expect(mock.eventOpens).toHaveLength(2)

      failEvents = false
      act(() => {
        conn.setGen({ id: 2, host: { home: '/tmp' } })
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(3)

      act(() => {
        conn.setState('disconnected')
      })
      expect(conn.getStateListenerCount()).toBe(1)
      expect(conn.getGenListenerCount()).toBe(1)

      act(() => {
        harness.disposeConnectionScope()
      })
      expect(conn.getStateListenerCount()).toBe(0)
      expect(conn.getGenListenerCount()).toBe(0)
      await flush()
      expect(mock.eventOpens).toHaveLength(4)
    } finally {
      unmount()
      harness.disposeEffects()
    }
  })

  it('starts paused when navigator.onLine is false and resumes on online event', async () => {
    vi.useFakeTimers()
    const swarmId = 'bridge-init-offline'
    const mock = makeMockFetch(swarmId)
    vi.stubGlobal('fetch', mock.fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    const prevOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    const conn = createFakeConnection('connected', { id: 1, host: { home: '/tmp' } })
    const harness = applyClientPlugin({ connection: conn.service })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(mock.eventOpens).toHaveLength(0)

      act(() => {
        globalThis.dispatchEvent(new Event('online'))
      })
      await flush()
      expect(mock.eventOpens).toHaveLength(1)
    } finally {
      unmount()
      harness.disposeEffects()
      if (prevOnLine !== undefined) {
        Object.defineProperty(navigator, 'onLine', prevOnLine)
      } else {
        Reflect.deleteProperty(navigator, 'onLine')
      }
    }
  })

  it('ignores malformed connection services lacking getSnapshot/subscribe guards', async () => {
    vi.useFakeTimers()
    const swarmId = 'bridge-malformed'
    const mock = makeMockFetch(swarmId)
    vi.stubGlobal('fetch', mock.fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    const harness = applyClientPlugin({
      connection: {
        state: { getSnapshot: () => 'disconnected' },
        generation: { subscribe: () => () => {} },
      },
    })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush()
      expect(mock.eventOpens).toHaveLength(1)
      expect(() => {
        harness.emitConnectionReset()
      }).not.toThrow()
    } finally {
      unmount()
      harness.disposeEffects()
    }
  })

  it('does not abort an in-flight connecting handshake or silent live stream on cold-start connection/reset, but wakes reconnecting streams', async () => {
    vi.useFakeTimers()
    const swarmId = 'bridge-cold-connecting'
    let releaseFirstHeaders: (() => void) | null = null
    const eventOpens: Array<{ readonly aborted: () => boolean }> = []
    const streams: StreamControl[] = []
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const activeSnap = {
      ...fixture.snapshot,
      swarmId,
      head: 2,
      finished: false,
      counts: { ...fixture.snapshot.counts, working: 1 },
    }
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
        const idx = eventOpens.length
        eventOpens.push({ aborted: () => aborted })
        if (idx === 0) {
          await new Promise<void>((resolve) => {
            releaseFirstHeaders = resolve
          })
        }
        const created = makeStream()
        streams.push(created.control)
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (parsed.pathname.endsWith('/snapshot')) {
        return new Response(JSON.stringify(activeSnap), { status: 200 })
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
    vi.stubGlobal('fetch', fetchImpl)
    vi.stubGlobal('BroadcastChannel', undefined)

    const conn = createFakeConnection('connected', { id: 1, host: { home: '/tmp' } })
    const harness = applyClientPlugin({ connection: conn.service })
    const unmount = mountSidebarSwarm(harness, swarmId)

    try {
      await flush()
      expect(eventOpens).toHaveLength(1)
      expect(releaseFirstHeaders).not.toBeNull()

      act(() => {
        harness.emitConnectionReset()
      })
      await flush()
      expect(eventOpens).toHaveLength(1)
      expect(eventOpens[0]!.aborted()).toBe(false)

      await act(async () => {
        releaseFirstHeaders?.()
        await flush()
      })

      await vi.advanceTimersByTimeAsync(25_000)
      act(() => {
        harness.emitConnectionReset()
      })
      await flush()
      expect(eventOpens).toHaveLength(1)
      expect(eventOpens[0]!.aborted()).toBe(false)

      streams[0]!.close()
      await flush()
      act(() => {
        harness.emitConnectionReset()
      })
      await flush()
      expect(eventOpens).toHaveLength(2)
    } finally {
      unmount()
      harness.disposeEffects()
    }
  })
})
