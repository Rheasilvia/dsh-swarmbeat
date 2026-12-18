import type {
  BoardHttpResult,
  BoardRequest,
  BoardTransport,
  EventSourceLike,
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

function isStringMessageEvent(event: Event): event is MessageEvent<string> {
  return 'data' in event && typeof event.data === 'string'
}

export function createFetchBoardTransport(
  options: FetchBoardTransportOptions = {},
): BoardTransport {
  const basePath = (options.basePath ?? '/api/agy-swarm').replace(/\/+$/u, '')

  return {
    async fetch(request, signal): Promise<BoardHttpResult> {
      if (signal.aborted) {
        return { ok: false, kind: 'aborted' }
      }
      const fetchFn = options.fetchImpl ?? globalThis.fetch
      const url = buildRequestUrl(basePath, request)
      try {
        const response = await fetchFn(url, {
          method: 'GET',
          cache: 'no-store',
          signal,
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
        if (isAbortError(error, signal)) {
          return { ok: false, kind: 'aborted' }
        }
        return {
          ok: false,
          kind: 'network',
          message: error instanceof Error ? error.message : String(error),
        }
      }
    },

    subscribeEvents(swarmId, observer) {
      if (
        options.createEventSource === undefined &&
        typeof globalThis.EventSource === 'undefined'
      ) {
        return () => {}
      }
      const createEventSource =
        options.createEventSource ??
        ((url: string): EventSourceLike => new globalThis.EventSource(url))
      const source = createEventSource(buildApiUrl(`${basePath}/events`, { swarmId }))
      const handleOpen: EventListener = () => {
        observer.onOpen()
      }
      const handleSnapshot: EventListener = (event) => {
        if (isStringMessageEvent(event)) {
          observer.onFrame('snapshot', event.data)
        }
      }
      const handleMessage: EventListener = (event) => {
        if (isStringMessageEvent(event)) {
          observer.onFrame('message', event.data)
        }
      }
      const handleStage: EventListener = (event) => {
        if (isStringMessageEvent(event)) {
          observer.onFrame('stage', event.data)
        }
      }
      const handleError: EventListener = () => {
        observer.onError()
      }

      source.addEventListener('open', handleOpen)
      source.addEventListener('snapshot', handleSnapshot)
      source.addEventListener('message', handleMessage)
      source.addEventListener('stage', handleStage)
      source.addEventListener('error', handleError)

      return () => {
        source.removeEventListener('open', handleOpen)
        source.removeEventListener('snapshot', handleSnapshot)
        source.removeEventListener('message', handleMessage)
        source.removeEventListener('stage', handleStage)
        source.removeEventListener('error', handleError)
        source.close()
      }
    },
  }
}
