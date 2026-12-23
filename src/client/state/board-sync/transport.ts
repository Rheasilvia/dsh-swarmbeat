import {
  computeReconnectDelayMs,
  HTTP_FETCH_TIMEOUT_MS,
  isTerminalSseStatus,
  parseRetryAfterMs,
  resolveSwarmApiBasePath,
  SSE_WATCHDOG_TIMEOUT_MS,
} from './reconnect.ts'
import {
  createSseStreamParser,
  decodeMultiplexedFrame,
  isValidMultiplexedEventId,
} from './sse-parser.ts'
import type {
  BoardHttpResult,
  BoardMultiplexObserver,
  BoardRequest,
  BoardTransport,
  FetchBoardTransportOptions,
} from './types.ts'

function buildApiUrl(path: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && String(value).length > 0) {
      search.set(key, String(value))
    }
  }
  const query = search.toString()
  return query.length > 0 ? `${path}?${query}` : path
}

function buildRequestUrl(basePath: string, request: BoardRequest): string {
  if (request.endpoint === 'messages') {
    return buildApiUrl(`${basePath}/messages`, {
      swarmId: request.swarmId,
      since: request.since,
      limit: request.limit,
    })
  }
  return buildApiUrl(`${basePath}/${request.endpoint}`, { swarmId: request.swarmId })
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  return error instanceof DOMException && error.name === 'AbortError'
}

function createTimedAbortSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): {
  readonly signal: AbortSignal
  readonly didTimeout: () => boolean
  readonly dispose: () => void
} {
  const controller = new AbortController()
  let timedOut = false
  const onParentAbort = (): void => {
    controller.abort(parentSignal?.reason)
  }
  if (parentSignal !== undefined) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason)
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new DOMException(`Timeout after ${String(timeoutMs)}ms`, 'AbortError'))
  }, timeoutMs)
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    dispose: () => {
      clearTimeout(timer)
      parentSignal?.removeEventListener('abort', onParentAbort)
    },
  }
}

function decodeFrameForSwarms(
  event: string,
  rawData: string,
  swarmIds: readonly string[],
  allowedIds: ReadonlySet<string>,
): { readonly swarmId: string; readonly rawData: string } | null {
  if (swarmIds.length === 1) {
    const only = swarmIds[0]!
    const decoded = decodeMultiplexedFrame(event, rawData, only)
    return decoded.kind === 'forward' ? { swarmId: only, rawData: decoded.rawData } : null
  }
  if (event !== 'snapshot' && event !== 'message' && event !== 'stage') return null
  try {
    const parsed: unknown = JSON.parse(rawData)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    const id = record['swarmId']
    return typeof id === 'string' && 'data' in record && allowedIds.has(id)
      ? { swarmId: id, rawData: JSON.stringify(record['data']) }
      : null
  } catch {
    return null
  }
}

function formatTrackedIds(ids: ReadonlyMap<string, string>): string | undefined {
  if (ids.size === 0) return undefined
  return [...ids.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, id]) => id)
    .join(',')
}

function subscribeFetchSseStream(
  getBasePath: () => string,
  fetchFn: typeof globalThis.fetch,
  swarmIds: readonly string[],
  observer: BoardMultiplexObserver,
): () => void {
  if (swarmIds.length === 0) return () => {}
  const allowedIds = new Set(swarmIds)
  let disposed = false
  let hasOpened = false
  let attempt = 0
  const trackedLastEventIds = new Map<string, string>()
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null
  let activeController: AbortController | null = null
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let clearHandshake: (() => void) | null = null

  const clearTimers = (): void => {
    if (reconnectTimer !== null) clearTimeout(reconnectTimer)
    reconnectTimer = null
    if (watchdogTimer !== null) clearTimeout(watchdogTimer)
    watchdogTimer = null
    clearHandshake?.()
    clearHandshake = null
  }

  const scheduleReconnect = (retryAfterMs?: number | null): void => {
    if (disposed) return
    const delayMs = computeReconnectDelayMs(attempt, {
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    })
    attempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connect()
    }, delayMs)
  }

  const connect = async (): Promise<void> => {
    if (disposed) return
    const controller = new AbortController()
    activeController = controller
    let handshakeTimedOut = false
    const handshakeTimer = setTimeout(() => {
      if (disposed || activeController !== controller) return
      handshakeTimedOut = true
      controller.abort(
        new DOMException(`Timeout after ${String(HTTP_FETCH_TIMEOUT_MS)}ms`, 'AbortError'),
      )
    }, HTTP_FETCH_TIMEOUT_MS)
    clearHandshake = () => clearTimeout(handshakeTimer)
    const url = buildApiUrl(`${getBasePath()}/events`, { swarmIds: swarmIds.join(',') })
    const cursor = observer.getLastEventId?.() ?? formatTrackedIds(trackedLastEventIds)
    const headers: Record<string, string> = { Accept: 'text/event-stream' }
    if (cursor !== undefined && cursor.length > 0) {
      headers['Last-Event-ID'] = cursor
    }

    let response: Response
    try {
      response = await fetchFn(url, {
        method: 'GET',
        cache: 'no-store',
        headers,
        signal: controller.signal,
      })
    } catch (error: unknown) {
      clearTimeout(handshakeTimer)
      clearHandshake = null
      if (disposed || activeController !== controller) return
      const message = handshakeTimedOut
        ? `${url}: timeout after ${String(HTTP_FETCH_TIMEOUT_MS)}ms`
        : error instanceof Error
          ? error.message
          : String(error)
      observer.onError({ message })
      scheduleReconnect()
      return
    }

    clearTimeout(handshakeTimer)
    clearHandshake = null
    if (disposed || activeController !== controller) {
      void response.body?.cancel().catch(() => undefined)
      return
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
      const hasReadyState =
        observer.hasReadyState !== undefined ? observer.hasReadyState() : hasOpened
      const terminal = isTerminalSseStatus(response.status, hasReadyState)
      observer.onError({
        status: response.status,
        message: `${url}: HTTP ${String(response.status)}`,
        terminal,
        ...(retryAfterMs !== null ? { retryAfterMs } : {}),
      })
      if (!terminal) {
        scheduleReconnect(retryAfterMs)
      }
      return
    }

    if (response.body === null) {
      observer.onError({ message: `${url}: empty stream body` })
      scheduleReconnect()
      return
    }

    hasOpened = true
    observer.onOpen()
    if (disposed || activeController !== controller) {
      void response.body.cancel().catch(() => undefined)
      return
    }

    const reader = response.body.getReader()
    activeReader = reader
    const resetWatchdog = (): void => {
      if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer)
      }
      watchdogTimer = setTimeout(() => {
        watchdogTimer = null
        if (disposed || activeController !== controller) return
        activeController = null
        if (activeReader === reader) {
          activeReader = null
        }
        controller.abort(new DOMException('Stream watchdog timeout', 'AbortError'))
        void reader.cancel().catch(() => undefined)
        observer.onError({ message: 'Stream watchdog timeout' })
        scheduleReconnect()
      }, SSE_WATCHDOG_TIMEOUT_MS)
    }

    resetWatchdog()
    const decoder = new TextDecoder('utf-8')
    const parser = createSseStreamParser()

    try {
      while (!disposed && activeController === controller) {
        const chunk = await reader.read()
        if (disposed || activeController !== controller) return
        if (chunk.done) {
          if (watchdogTimer !== null) {
            clearTimeout(watchdogTimer)
            watchdogTimer = null
          }
          parser.finish()
          observer.onError({ message: 'Stream closed by server' })
          scheduleReconnect()
          return
        }
        if (chunk.value.byteLength === 0) continue
        resetWatchdog()
        observer.onActivity?.()
        const text = decoder.decode(chunk.value, { stream: true })
        for (const frame of parser.feed(text)) {
          if (disposed || activeController !== controller) return
          const decoded = decodeFrameForSwarms(frame.event, frame.data, swarmIds, allowedIds)
          if (decoded === null) continue
          attempt = 0
          if (frame.event === 'message' && isValidMultiplexedEventId(frame.id, decoded.swarmId)) {
            trackedLastEventIds.set(decoded.swarmId, frame.id)
          }
          observer.onFrame(decoded.swarmId, frame.event, decoded.rawData, frame.id)
        }
      }
    } catch (error: unknown) {
      if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer)
        watchdogTimer = null
      }
      parser.finish()
      if (disposed || activeController !== controller) return
      const message = error instanceof Error ? error.message : String(error)
      observer.onError({ message })
      scheduleReconnect()
    } finally {
      if (activeReader === reader) {
        activeReader = null
      }
    }
  }

  void connect()

  return () => {
    disposed = true
    clearTimers()
    activeController?.abort()
    activeController = null
    const reader = activeReader
    activeReader = null
    if (reader !== null) {
      void reader.cancel().catch(() => undefined)
    }
  }
}

export function createFetchBoardTransport(
  options: FetchBoardTransportOptions = {},
): BoardTransport {
  const getBasePath = (): string => resolveSwarmApiBasePath(options.basePath)

  return {
    async fetch(request, signal): Promise<BoardHttpResult> {
      if (signal.aborted) {
        return { ok: false, kind: 'aborted' }
      }
      const fetchFn = options.fetchImpl ?? globalThis.fetch
      const url = buildRequestUrl(getBasePath(), request)
      const timed = createTimedAbortSignal(signal, HTTP_FETCH_TIMEOUT_MS)
      try {
        const response = await fetchFn(url, {
          method: 'GET',
          cache: 'no-store',
          signal: timed.signal,
        })
        if (!response.ok) {
          return {
            ok: false,
            kind: 'http',
            status: response.status,
            message: `${url}: HTTP ${String(response.status)}`,
          }
        }
        const payload: unknown = await response.json()
        return { ok: true, payload }
      } catch (error: unknown) {
        if (signal.aborted) {
          return { ok: false, kind: 'aborted' }
        }
        if (timed.didTimeout()) {
          return {
            ok: false,
            kind: 'network',
            message: `${url}: timeout after ${String(HTTP_FETCH_TIMEOUT_MS)}ms`,
          }
        }
        if (isAbortError(error, signal)) {
          return { ok: false, kind: 'aborted' }
        }
        return {
          ok: false,
          kind: 'network',
          message: error instanceof Error ? error.message : String(error),
        }
      } finally {
        timed.dispose()
      }
    },

    subscribeEvents(swarmId, observer) {
      const fetchFn = options.fetchImpl ?? globalThis.fetch
      if (typeof fetchFn !== 'function') {
        return () => {}
      }
      return subscribeFetchSseStream(getBasePath, fetchFn, [swarmId], {
        onOpen: observer.onOpen,
        onError: observer.onError,
        onFrame: (_id, event, rawData, frameId) => observer.onFrame(event, rawData, frameId),
        ...(observer.getLastEventId !== undefined
          ? { getLastEventId: observer.getLastEventId }
          : {}),
        ...(observer.hasReadyState !== undefined ? { hasReadyState: observer.hasReadyState } : {}),
      })
    },

    subscribeMultiplexed(swarmIds, observer) {
      const fetchFn = options.fetchImpl ?? globalThis.fetch
      if (typeof fetchFn !== 'function') {
        return () => {}
      }
      return subscribeFetchSseStream(getBasePath, fetchFn, swarmIds, observer)
    },
  }
}
