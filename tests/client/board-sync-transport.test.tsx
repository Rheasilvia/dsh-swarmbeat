import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StageArtifactView } from '@shared'
import {
  createBoardSyncStore,
  createFetchBoardTransport,
  createStaticBoardSyncState,
} from '@client/sync'
import { SwarmBoardTab } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { createMemoryBoardTransport } from './helpers/memory-board-transport.ts'
import { createClientTranslator } from './helpers/translator.ts'

interface SseStreamController {
  enqueue(chunk: string | Uint8Array): void
  close(): void
  error(err: unknown): void
}

function createControllableSseStream(): {
  readonly stream: ReadableStream<Uint8Array>
  readonly control: SseStreamController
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
        if (inner === null) throw new Error('Stream not started')
        inner.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      },
      close() {
        inner?.close()
      },
      error(err) {
        inner?.error(err)
      },
    },
  }
}

async function flushAsync(turns = 10): Promise<void> {
  for (let idx = 0; idx < turns; idx += 1) {
    await Promise.resolve()
  }
}

describe('fetch + ReadableStream SSE transport', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('streams ?swarmIds= over fetch, parses arbitrary split chunks and UTF-8, unwraps envelopes, forwards malformed payloads, ignores other swarms, and sends Last-Event-ID on EOF reconnect', async () => {
    vi.useFakeTimers()
    const requests: Array<{
      readonly url: string
      readonly accept: string | null
      readonly lastEventId: string | null
      readonly cache: RequestCache | undefined
    }> = []
    const streams: SseStreamController[] = []

    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      requests.push({
        url,
        accept: headers.get('accept'),
        lastEventId: headers.get('last-event-id'),
        cache: init?.cache,
      })
      const created = createControllableSseStream()
      streams.push(created.control)
      return new Response(created.stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      })
    })

    const transport = createFetchBoardTransport({
      basePath: '/api/agy-swarm',
      fetchImpl,
    })

    const events: string[] = []
    const unsub = transport.subscribeEvents('s-1', {
      onOpen: () => events.push('open'),
      onFrame: (event, data, id) => events.push(`${event}:${id ?? ''}:${data}`),
      onError: (info) => events.push(`error:${info?.message ?? ''}`),
    })

    await flushAsync()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toEqual({
      url: '/api/agy-swarm/events?swarmIds=s-1',
      accept: 'text/event-stream',
      lastEventId: null,
      cache: 'no-store',
    })
    expect(events).toEqual(['open'])

    const encoder = new TextEncoder()
    const fullBurst = [
      ': keepalive\r\n\r\n',
      'event: snapshot\r\n',
      'data: {"swarmId":"s-1","data":{"head":2}}\r\n\r\n',
      'event: message\n',
      'id: s-1:2\n',
      'data: {"swarmId":"s-1",',
      '"data":{"seq":2,"text":"你好🐝"}}\n\n',
      'event: stage\n',
      'data: {"swarmId":"other","data":{"head":99}}\n\n',
      'event: message\n',
      'data: {broken-json\n\n',
      'event: ping\n',
      'data: ignored\n\n',
      'event: stage\n',
      'data: {"seq":"no-envelope"}\n\n',
    ].join('')
    const encoded = encoder.encode(fullBurst)
    for (let idx = 0; idx < encoded.length; idx += 3) {
      streams[0]!.enqueue(encoded.subarray(idx, idx + 3))
      await flushAsync(2)
    }

    streams[0]!.enqueue('event: message\nid: s-1:9\ndata: {"swarmId":"s-1","data":{"seq":9}}')
    streams[0]!.close()
    await flushAsync()

    expect(events).toEqual([
      'open',
      'snapshot::{"head":2}',
      'message:s-1:2:{"seq":2,"text":"你好🐝"}',
      'message::{broken-json',
      'stage::{"seq":"no-envelope"}',
      'error:Stream closed by server',
    ])

    await vi.advanceTimersByTimeAsync(1_000)
    await flushAsync()
    expect(requests).toHaveLength(2)
    expect(requests[1]!.url).toBe('/api/agy-swarm/events?swarmIds=s-1')
    expect(requests[1]!.url).not.toContain('afterSeq')
    expect(requests[1]!.lastEventId).toBe('s-1:2')

    unsub()
    await flushAsync()
  })

  it('cancels an open reader exactly once on unsubscribe without events or reconnects', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({ cancel })
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(stream))
    const transport = createFetchBoardTransport({ fetchImpl })
    const events: string[] = []
    const unsubscribe = transport.subscribeEvents('s-cancel', {
      onOpen: () => events.push('open'),
      onFrame: (event) => events.push(event),
      onError: () => events.push('error'),
    })
    await flushAsync()
    expect(events).toEqual(['open'])
    expect(cancel).not.toHaveBeenCalled()
    unsubscribe()
    expect(cancel).toHaveBeenCalledTimes(1)
    unsubscribe()
    await vi.advanceTimersByTimeAsync(61_000)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['open'])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('keeps stream alive on : keepalive bytes, expires watchdog after 60s silence, and enforces 15s HTTP timeouts on headers and body', async () => {
    vi.useFakeTimers()
    const streams: SseStreamController[] = []
    let sseCalls = 0
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/events')) {
        sseCalls += 1
        const created = createControllableSseStream()
        streams.push(created.control)
        init?.signal?.addEventListener(
          'abort',
          () => {
            try {
              created.control.error(new DOMException('Aborted', 'AbortError'))
            } catch {
              return
            }
          },
          { once: true },
        )
        return new Response(created.stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        })
      }
      if (url.includes('/snapshot')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          )
        })
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () =>
          new Promise<unknown>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            )
          }),
      } as Response
    })

    const transport = createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl })
    const events: string[] = []
    const unsub = transport.subscribeEvents('s-watch', {
      onOpen: () => events.push('open'),
      onFrame: (event, data) => events.push(`${event}:${data}`),
      onError: (info) => events.push(`error:${info?.message ?? ''}`),
    })

    await flushAsync()
    expect(sseCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(50_000)
    streams[0]!.enqueue(': keepalive\n\n')
    await flushAsync()
    await vi.advanceTimersByTimeAsync(50_000)
    expect(events).toEqual(['open'])

    await vi.advanceTimersByTimeAsync(10_000)
    await flushAsync()
    expect(events).toEqual(['open', 'error:Stream watchdog timeout'])

    await vi.advanceTimersByTimeAsync(1_000)
    await flushAsync()
    expect(sseCalls).toBe(2)

    const headersPromise = transport.fetch(
      { endpoint: 'snapshot', swarmId: 's-watch' },
      new AbortController().signal,
    )
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await headersPromise).toEqual({
      ok: false,
      kind: 'network',
      message: '/api/agy-swarm/snapshot?swarmId=s-watch: timeout after 15000ms',
    })

    const bodyPromise = transport.fetch(
      { endpoint: 'graph', swarmId: 's-watch' },
      new AbortController().signal,
    )
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await bodyPromise).toEqual({
      ok: false,
      kind: 'network',
      message: '/api/agy-swarm/graph?swarmId=s-watch: timeout after 15000ms',
    })

    unsub()
  })

  it('applies 50-100% jittered exponential backoff capped at 15s and honors Retry-After', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const callTimes: number[] = []
    let responseIndex = 0
    const responses: ReadonlyArray<{ readonly status: number; readonly retryAfter?: string }> = [
      { status: 503 },
      { status: 503 },
      { status: 503, retryAfter: '4' },
      { status: 503 },
      { status: 503 },
      { status: 503 },
      { status: 503 },
      { status: 503 },
    ]
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      callTimes.push(Date.now())
      const spec = responses[responseIndex] ?? { status: 503 }
      responseIndex += 1
      const headers = new Headers()
      if (spec.retryAfter !== undefined) headers.set('Retry-After', spec.retryAfter)
      return new Response('err', { status: spec.status, headers })
    })
    const transport = createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl })
    const errors: Array<{
      readonly status?: number
      readonly terminal?: boolean
      readonly retryAfterMs?: number
    }> = []
    const unsub = transport.subscribeEvents('s-backoff', {
      onOpen: () => {},
      onFrame: () => {},
      onError: (info) => {
        if (info !== undefined) {
          errors.push({
            ...(info.status !== undefined ? { status: info.status } : {}),
            ...(info.terminal !== undefined ? { terminal: info.terminal } : {}),
            ...(info.retryAfterMs !== undefined ? { retryAfterMs: info.retryAfterMs } : {}),
          })
        }
      },
    })

    await flushAsync()
    for (let idx = 0; idx < 7; idx += 1) {
      await vi.advanceTimersByTimeAsync(20_000)
      await flushAsync()
    }
    const gaps = callTimes.slice(1).map((time, idx) => time - callTimes[idx]!)
    expect(gaps.slice(0, 7)).toEqual([250, 500, 4_000, 2_000, 4_000, 7_500, 7_500])
    expect(errors[2]).toEqual({ status: 503, terminal: false, retryAfterMs: 4_000 })

    vi.spyOn(Math, 'random').mockReturnValue(1)
    const beforeCapIdx = callTimes.length
    await vi.advanceTimersByTimeAsync(25_000)
    await flushAsync()
    expect(callTimes[beforeCapIdx + 1]! - callTimes[beforeCapIdx]!).toBe(15_000)

    unsub()
    const countAfterUnsub = fetchImpl.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    await flushAsync()
    expect(fetchImpl.mock.calls.length).toBe(countAfterUnsub)

    vi.setSystemTime(new Date('2026-12-23T12:00:00.000Z'))
    const httpDateBase = Date.now()
    const httpDateFetch = vi.fn<typeof fetch>(async () => {
      if (httpDateFetch.mock.calls.length === 1) {
        return new Response('slow', {
          status: 429,
          headers: { 'Retry-After': new Date(httpDateBase + 3_000).toUTCString() },
        })
      }
      return new Response('err', { status: 503 })
    })
    const dateTransport = createFetchBoardTransport({
      basePath: '/api/agy-swarm',
      fetchImpl: httpDateFetch,
    })
    const unsubDate = dateTransport.subscribeEvents('s-date', {
      onOpen: () => {},
      onFrame: () => {},
      onError: () => {},
    })
    await flushAsync()
    expect(httpDateFetch.mock.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    await flushAsync()
    expect(httpDateFetch.mock.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_100)
    await flushAsync()
    expect(httpDateFetch.mock.calls).toHaveLength(2)
    unsubDate()
  })

  it('pauses automatic retries on 401, 403, and initial 404, while retrying 404 when ready state exists', async () => {
    vi.useFakeTimers()
    for (const status of [401, 403, 404] as const) {
      const fetchImpl = vi.fn<typeof fetch>(async () => new Response('denied', { status }))
      const transport = createFetchBoardTransport({ basePath: '/api/agy-swarm', fetchImpl })
      const errors: Array<{ readonly status?: number; readonly terminal?: boolean }> = []
      const unsub = transport.subscribeEvents('s-term', {
        onOpen: () => {},
        onFrame: () => {},
        onError: (info) =>
          errors.push({
            ...(info?.status !== undefined ? { status: info.status } : {}),
            ...(info?.terminal !== undefined ? { terminal: info.terminal } : {}),
          }),
        hasReadyState: () => false,
      })
      await flushAsync()
      await vi.advanceTimersByTimeAsync(60_000)
      await flushAsync()
      expect(fetchImpl.mock.calls).toHaveLength(1)
      expect(errors).toEqual([{ status, terminal: true }])
      unsub()
    }

    const readyFetch = vi.fn<typeof fetch>(async () => new Response('missing', { status: 404 }))
    const readyTransport = createFetchBoardTransport({
      basePath: '/api/agy-swarm',
      fetchImpl: readyFetch,
    })
    const readyErrors: Array<{ readonly status?: number; readonly terminal?: boolean }> = []
    const unsubReady = readyTransport.subscribeEvents('s-ready-404', {
      onOpen: () => {},
      onFrame: () => {},
      onError: (info) =>
        readyErrors.push({
          ...(info?.status !== undefined ? { status: info.status } : {}),
          ...(info?.terminal !== undefined ? { terminal: info.terminal } : {}),
        }),
      hasReadyState: () => true,
    })
    await flushAsync()
    await vi.advanceTimersByTimeAsync(1_000)
    await flushAsync()
    expect(readyFetch.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(readyErrors[0]).toEqual({ status: 404, terminal: false })
    unsubReady()
  })

  it('recovers from full_load_error when stream_open arrives directly from connecting', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        's-init-err': {
          snapshot: { ...fixture.snapshot, swarmId: 's-init-err', head: 3 },
          messages: fixture.messages.slice(0, 3),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    transport.setRawOverride('snapshot', () => ({
      ok: false,
      kind: 'http',
      status: 503,
      message: 'temporarily down',
    }))
    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-init-err', () => {})
    await flushAsync()

    const errored = store.getSnapshot('s-init-err')
    expect(errored.status).toBe('error')
    if (errored.status === 'error') {
      expect(errored.stream.status).toBe('connecting')
    }

    transport.setRawOverride('snapshot', null)
    transport.emitOpen('s-init-err')
    expect(store.getSnapshot('s-init-err').status).toBe('loading')
    await flushAsync()

    const recovered = store.getSnapshot('s-init-err')
    expect(recovered.status).toBe('ready')
    if (recovered.status === 'ready') {
      expect(recovered.stream.status).toBe('live')
      expect(recovered.data.messages.map((m) => m.seq)).toEqual([1, 2, 3])
    }
    unsub()
    store.dispose()
  })

  it('preserves catchUpQueued and pending live snapshots/stage across catch_up_error and retries with backoff', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const freshArtifact: StageArtifactView = {
      id: 'art-fresh',
      dedupeKey: 'inherit:fresh.html',
      member: 'api',
      workspaceMode: 'inherit',
      target: 'fresh.html',
      title: 'Fresh',
      kind: 'html',
      revision: 3,
      seq: 6,
      updatedAt: '2026-12-23T12:00:00.000Z',
      workspaceReleased: false,
    }
    const transport = createMemoryBoardTransport({
      swarms: {
        's-catch-retry': {
          snapshot: { ...fixture.snapshot, swarmId: 's-catch-retry', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
          stage: { swarmId: 's-catch-retry', head: 2, stageVersion: 1, artifacts: [] },
        },
      },
    })
    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-catch-retry', () => {})
    await flushAsync()

    let failCatchUp = true
    transport.setRawOverride('messages', (req) => {
      if (req.endpoint !== 'messages') {
        return { ok: false, kind: 'http', status: 400, message: 'unexpected endpoint' }
      }
      if (failCatchUp && req.since >= 2) {
        return { ok: false, kind: 'http', status: 503, message: 'busy' }
      }
      return {
        ok: true,
        payload: {
          messages: fixture.messages.slice(req.since, 5),
          head: 5,
          tail_from_seq: 5,
          trimmed: false,
          note: null,
        },
      }
    })
    const deferredCatchUp = transport.deferNext(
      'messages',
      (req) => req.endpoint === 'messages' && req.since === 2,
    )
    transport.emitSnapshot('s-catch-retry', {
      ...fixture.snapshot,
      swarmId: 's-catch-retry',
      head: 4,
    })
    await flushAsync()
    transport.emitSnapshot('s-catch-retry', {
      ...fixture.snapshot,
      swarmId: 's-catch-retry',
      head: 5,
      prompt_suggestion: { text: 'Kept live snapshot', seq: 5 },
    })
    transport.emitStage('s-catch-retry', {
      swarmId: 's-catch-retry',
      head: 5,
      stageVersion: 3,
      artifacts: [freshArtifact],
    })
    deferredCatchUp.resolve()
    await flushAsync()

    const afterFail = store.getSnapshot('s-catch-retry')
    expect(afterFail.status).toBe('ready')
    if (afterFail.status === 'ready') {
      expect(afterFail.refreshError?.message).toBe('busy')
      expect(afterFail.data.snapshot.prompt_suggestion?.text).toBe('Kept live snapshot')
      expect(afterFail.data.stage.stageVersion).toBe(3)
    }

    failCatchUp = false
    await vi.advanceTimersByTimeAsync(500)
    await flushAsync()

    const afterRetry = store.getSnapshot('s-catch-retry')
    expect(afterRetry.status).toBe('ready')
    if (afterRetry.status === 'ready') {
      expect(afterRetry.refreshError).toBeUndefined()
      expect(afterRetry.data.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5])
      expect(afterRetry.data.snapshot.prompt_suggestion?.text).toBe('Kept live snapshot')
      expect(afterRetry.data.stage.stageVersion).toBe(3)
    }
    unsub()
    store.dispose()
  })

  it('keeps pagination recoverable after page_error via retry and reconnect', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        's-page-err': {
          snapshot: { ...fixture.snapshot, swarmId: 's-page-err', head: 4 },
          messages: fixture.messages.slice(0, 4),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    let failPage2 = true
    transport.setRawOverride('messages', (req) => {
      if (req.endpoint !== 'messages') {
        return { ok: false, kind: 'http', status: 400, message: 'unexpected endpoint' }
      }
      if (req.since > 0 && failPage2) {
        return { ok: false, kind: 'http', status: 502, message: 'page failed' }
      }
      const filtered = fixture.messages.slice(req.since, 4).slice(0, req.limit)
      const last = filtered[filtered.length - 1]
      return {
        ok: true,
        payload: {
          messages: filtered,
          head: 4,
          tail_from_seq: last?.seq ?? req.since,
          trimmed: false,
          note: null,
        },
      }
    })
    const store = createBoardSyncStore({ transport, pageLimit: 2 })
    const unsub = store.subscribe('s-page-err', () => {})
    await flushAsync()

    const failedPage = store.getSnapshot('s-page-err')
    expect(failedPage.status).toBe('ready')
    if (failedPage.status === 'ready') {
      expect(failedPage.data.hasMoreHistory).toBe(true)
      expect(failedPage.refresh).toBe('idle')
      expect(failedPage.refreshError?.message).toBe('page failed')
      expect(failedPage.data.messages.map((m) => m.seq)).toEqual([1, 2])
    }

    failPage2 = false
    transport.emitError('s-page-err')
    transport.emitOpen('s-page-err')
    await flushAsync()

    const recovered = store.getSnapshot('s-page-err')
    expect(recovered.status).toBe('ready')
    if (recovered.status === 'ready') {
      expect(recovered.data.hasMoreHistory).toBe(false)
      expect(recovered.refreshError).toBeUndefined()
      expect(recovered.data.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4])
    }
    unsub()
    store.dispose()
  })

  it('surfaces terminal 403 stream error without entering reconnecting and clears on retry', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const base = createMemoryBoardTransport({
      swarms: {
        's-term-ui': {
          snapshot: { ...fixture.snapshot, swarmId: 's-term-ui', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    let currentObserver: Parameters<typeof base.subscribeEvents>[1] | null = null
    const transport = {
      fetch: base.fetch.bind(base),
      subscribeEvents(swarmId: string, observer: Parameters<typeof base.subscribeEvents>[1]) {
        currentObserver = observer
        return base.subscribeEvents(swarmId, observer)
      },
    }
    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-term-ui', () => {})
    await flushAsync()

    currentObserver!.onError({ status: 403, message: 'HTTP 403', terminal: true })
    const denied = store.getSnapshot('s-term-ui')
    expect(denied.status).toBe('ready')
    if (denied.status === 'ready') {
      expect(denied.stream.status).toBe('idle')
      expect(denied.stream.terminalStatus).toBe(403)
      expect(denied.refreshError).toMatchObject({ kind: 'http', status: 403 })
    }

    store.retry('s-term-ui')
    await flushAsync()
    const retried = store.getSnapshot('s-term-ui')
    expect(retried.status).toBe('ready')
    if (retried.status === 'ready') {
      expect(retried.stream.terminalStatus).toBeUndefined()
      expect(retried.refreshError).toBeUndefined()
    }
    unsub()
    store.dispose()
  })

  it('skips redundant 3-GET catch-up when reconnect snapshot and Last-Event-ID replay close the gap, but catches up on large gaps', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        's-zero-get': {
          snapshot: { ...fixture.snapshot, swarmId: 's-zero-get', head: 3 },
          messages: fixture.messages.slice(0, 3),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-zero-get', () => {})
    await flushAsync()

    const catchUpEndpoints = new Set(['snapshot', 'messages', 'stage'])
    const countCatchUpRequests = (): number =>
      transport.getRequestLog().filter((entry) => catchUpEndpoints.has(entry.endpoint)).length

    const beforeReconnect = countCatchUpRequests()
    transport.emitError('s-zero-get')
    transport.emitOpen('s-zero-get')
    transport.emitSnapshot('s-zero-get', { ...fixture.snapshot, swarmId: 's-zero-get', head: 3 })
    await flushAsync()
    expect(countCatchUpRequests()).toBe(beforeReconnect)

    transport.emitError('s-zero-get')
    transport.emitOpen('s-zero-get')
    transport.emitSnapshot('s-zero-get', { ...fixture.snapshot, swarmId: 's-zero-get', head: 5 })
    transport.emitMessage('s-zero-get', { ...fixture.messages[3]!, seq: 4 })
    transport.emitMessage('s-zero-get', { ...fixture.messages[4]!, seq: 5 })
    await flushAsync()
    expect(countCatchUpRequests()).toBe(beforeReconnect)
    const replayed = store.getSnapshot('s-zero-get')
    expect(replayed.status).toBe('ready')
    if (replayed.status === 'ready') {
      expect(replayed.data.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5])
    }

    transport.setSnapshot('s-zero-get', { ...fixture.snapshot, swarmId: 's-zero-get', head: 6 })
    transport.setMessages('s-zero-get', fixture.messages.slice(0, 6))
    transport.emitError('s-zero-get')
    transport.emitOpen('s-zero-get')
    transport.emitSnapshot('s-zero-get', { ...fixture.snapshot, swarmId: 's-zero-get', head: 6 })
    await flushAsync()
    expect(countCatchUpRequests()).toBe(beforeReconnect + 3)

    unsub()
    store.dispose()
  })

  it('resolves Board API and Swarm Stage URLs relative to document.baseURI unless basePath is explicitly overridden', async () => {
    const base = document.createElement('base')
    base.href = `${window.location.origin}/subpath/dsh/`
    document.head.appendChild(base)
    try {
      const requestedUrls: string[] = []
      const fetchImpl = vi.fn<typeof fetch>(async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        requestedUrls.push(url)
        if (url.includes('/events')) {
          const created = createControllableSseStream()
          return new Response(created.stream, { status: 200 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      })
      const transport = createFetchBoardTransport({ fetchImpl })
      await transport.fetch(
        { endpoint: 'snapshot', swarmId: 's-sub' },
        new AbortController().signal,
      )
      const unsub = transport.subscribeEvents('s-sub', {
        onOpen: () => {},
        onFrame: () => {},
        onError: () => {},
      })
      await flushAsync()
      unsub()
      expect(requestedUrls[0]).toBe('/subpath/dsh/api/agy-swarm/snapshot?swarmId=s-sub')
      expect(requestedUrls[1]).toBe('/subpath/dsh/api/agy-swarm/events?swarmIds=s-sub')

      const overrideUrls: string[] = []
      const overrideTransport = createFetchBoardTransport({
        basePath: '/custom-api',
        fetchImpl: async (input) => {
          overrideUrls.push(
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
          )
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        },
      })
      await overrideTransport.fetch(
        { endpoint: 'snapshot', swarmId: 's-sub' },
        new AbortController().signal,
      )
      expect(overrideUrls[0]).toBe('/custom-api/snapshot?swarmId=s-sub')

      const fixture = SWARM_SCENARIO_FIXTURES.default
      const imgArtifact: StageArtifactView = {
        id: 'art-sub-img',
        dedupeKey: 'inherit:renders/hero.png',
        member: 'worker',
        workspaceMode: 'inherit',
        target: 'renders/hero.png',
        title: 'Hero',
        kind: 'image',
        revision: 2,
        seq: 3,
        updatedAt: '2026-12-23T12:00:00.000Z',
        workspaceReleased: false,
      }
      render(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: { ...fixture.snapshot, swarmId: 's-sub' },
            messages: fixture.messages,
            graph: fixture.graph,
            stage: {
              swarmId: 's-sub',
              head: fixture.snapshot.head,
              stageVersion: 1,
              artifacts: [imgArtifact],
            },
          })}
          initialTab="stage"
          t={createClientTranslator('en')}
        />,
      )
      const img = screen.getByRole('img', { name: 'Hero' })
      expect(img.getAttribute('src')).toBe(
        '/subpath/dsh/api/agy-swarm/stage/content?swarmId=s-sub&artifactId=art-sub-img&v=2',
      )
    } finally {
      base.remove()
    }
  })

  it('staggers initial full-load HTTP fetches into two waves of 2 and skips secondary fetches when primary fails', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        's-stagger': {
          snapshot: { ...fixture.snapshot, swarmId: 's-stagger', head: 3 },
          messages: fixture.messages.slice(0, 3),
          graph: fixture.graph,
          overview: fixture.overview,
        },
        's-stagger-err': {
          snapshot: { ...fixture.snapshot, swarmId: 's-stagger-err', head: 3 },
          messages: fixture.messages.slice(0, 3),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })

    const deferredSnapshot = transport.deferNext('snapshot', (req) => req.swarmId === 's-stagger')
    const deferredMessages = transport.deferNext('messages', (req) => req.swarmId === 's-stagger')

    const store = createBoardSyncStore({ transport })
    const unsubOk = store.subscribe('s-stagger', () => {})
    await flushAsync()

    const wave1 = transport
      .getRequestLog()
      .filter((entry) => entry.swarmId === 's-stagger')
      .map((entry) => entry.endpoint)
    expect(wave1).toEqual(['snapshot', 'messages'])

    deferredSnapshot.resolve()
    deferredMessages.resolve()
    await flushAsync()

    const waveAll = transport
      .getRequestLog()
      .filter((entry) => entry.swarmId === 's-stagger')
      .map((entry) => entry.endpoint)
    expect(waveAll).toEqual(['snapshot', 'messages', 'view', 'stage'])
    expect(store.getSnapshot('s-stagger').status).toBe('ready')
    unsubOk()

    transport.setRawOverride('snapshot', () => ({
      ok: false,
      kind: 'http',
      status: 503,
      message: 'down',
    }))
    const unsubErr = store.subscribe('s-stagger-err', () => {})
    await flushAsync()

    const errRequests = transport
      .getRequestLog()
      .filter((entry) => entry.swarmId === 's-stagger-err')
      .map((entry) => entry.endpoint)
    expect(errRequests).toEqual(['snapshot', 'messages'])
    expect(store.getSnapshot('s-stagger-err').status).toBe('error')
    unsubErr()
    store.dispose()
  })

  it('auto-retries page_error when hasMoreHistory is true even without catchUpQueued', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        's-page-retry': {
          snapshot: { ...fixture.snapshot, swarmId: 's-page-retry', head: 4 },
          messages: fixture.messages.slice(0, 4),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    let failPage2 = true
    transport.setRawOverride('messages', (req) => {
      if (req.endpoint !== 'messages') {
        return { ok: false, kind: 'http', status: 400, message: 'unexpected endpoint' }
      }
      if (req.since > 0 && failPage2) {
        return { ok: false, kind: 'http', status: 503, message: 'page busy' }
      }
      const filtered = fixture.messages.slice(req.since, 4).slice(0, req.limit)
      const last = filtered[filtered.length - 1]
      return {
        ok: true,
        payload: {
          messages: filtered,
          head: 4,
          tail_from_seq: last?.seq ?? req.since,
          trimmed: false,
          note: null,
        },
      }
    })
    const store = createBoardSyncStore({ transport, pageLimit: 2 })
    const unsub = store.subscribe('s-page-retry', () => {})
    await flushAsync()

    const failed = store.getSnapshot('s-page-retry')
    expect(failed.status).toBe('ready')
    if (failed.status === 'ready') {
      expect(failed.data.hasMoreHistory).toBe(true)
      expect(failed.refreshError?.message).toBe('page busy')
    }

    failPage2 = false
    await vi.advanceTimersByTimeAsync(500)
    await flushAsync()

    const recovered = store.getSnapshot('s-page-retry')
    expect(recovered.status).toBe('ready')
    if (recovered.status === 'ready') {
      expect(recovered.data.hasMoreHistory).toBe(false)
      expect(recovered.refreshError).toBeUndefined()
      expect(recovered.data.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4])
    }
    unsub()
    store.dispose()
  })

  it('auto-retries catch_up_error when stream is degraded without a sequence gap', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        's-degraded-retry': {
          snapshot: { ...fixture.snapshot, swarmId: 's-degraded-retry', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-degraded-retry', () => {})
    await flushAsync()

    let failCatchUp = true
    transport.setRawOverride('messages', (req) => {
      if (req.endpoint !== 'messages') {
        return { ok: false, kind: 'http', status: 400, message: 'unexpected endpoint' }
      }
      if (failCatchUp && req.since >= 2) {
        return { ok: false, kind: 'http', status: 503, message: 'degraded retry busy' }
      }
      return {
        ok: true,
        payload: {
          messages: [],
          head: 2,
          tail_from_seq: 2,
          trimmed: false,
          note: null,
        },
      }
    })

    transport.emitRawFrame('s-degraded-retry', 'message', '{bad-json')
    transport.emitError('s-degraded-retry')
    transport.emitOpen('s-degraded-retry')
    await flushAsync()

    const afterFail = store.getSnapshot('s-degraded-retry')
    expect(afterFail.status).toBe('ready')
    if (afterFail.status === 'ready') {
      expect(afterFail.stream.degraded).toBe(true)
      expect(afterFail.refreshError?.message).toBe('degraded retry busy')
    }

    failCatchUp = false
    await vi.advanceTimersByTimeAsync(500)
    await flushAsync()

    const recovered = store.getSnapshot('s-degraded-retry')
    expect(recovered.status).toBe('ready')
    if (recovered.status === 'ready') {
      expect(recovered.stream.degraded).toBe(false)
      expect(recovered.refreshError).toBeUndefined()
    }
    unsub()
    store.dispose()
  })

  it('pauses catch-up retry timers while setPaused(true) and resumes retry intent on setPaused(false)', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const transport = createMemoryBoardTransport({
      swarms: {
        's-pause-retry': {
          snapshot: { ...fixture.snapshot, swarmId: 's-pause-retry', head: 2 },
          messages: fixture.messages.slice(0, 2),
          graph: fixture.graph,
          overview: fixture.overview,
        },
      },
    })
    const store = createBoardSyncStore({ transport })
    const unsub = store.subscribe('s-pause-retry', () => {})
    await flushAsync()

    let catchUpAttempts = 0
    let failCatchUp = true
    transport.setRawOverride('messages', (req) => {
      if (req.endpoint !== 'messages') {
        return { ok: false, kind: 'http', status: 400, message: 'unexpected endpoint' }
      }
      if (req.since >= 2) {
        catchUpAttempts += 1
        if (failCatchUp) {
          return { ok: false, kind: 'http', status: 503, message: 'offline catch-up' }
        }
      }
      return {
        ok: true,
        payload: {
          messages: fixture.messages.slice(req.since, 4),
          head: 4,
          tail_from_seq: 4,
          trimmed: false,
          note: null,
        },
      }
    })

    transport.emitSnapshot('s-pause-retry', {
      ...fixture.snapshot,
      swarmId: 's-pause-retry',
      head: 4,
    })
    await flushAsync()
    expect(catchUpAttempts).toBe(1)

    store.setPaused(true)
    await vi.advanceTimersByTimeAsync(60_000)
    await flushAsync()
    expect(catchUpAttempts).toBe(1)

    failCatchUp = false
    store.setPaused(false)
    await flushAsync()
    expect(catchUpAttempts).toBeGreaterThanOrEqual(2)

    const recovered = store.getSnapshot('s-pause-retry')
    expect(recovered.status).toBe('ready')
    if (recovered.status === 'ready') {
      expect(recovered.refreshError).toBeUndefined()
      expect(recovered.data.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4])
    }
    unsub()
    store.dispose()
  })
})
