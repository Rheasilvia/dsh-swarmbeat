import type {
  DecoratedBoardMessage,
  SwarmGraphSnapshot,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
} from '../../protocol/index.ts'

export interface BoardMessagesResponse {
  readonly messages: readonly DecoratedBoardMessage[]
  readonly head: number
  readonly tail_from_seq: number
  readonly trimmed: boolean
}

export interface BoardOverviewResponse {
  readonly ok: boolean
  readonly view: SwarmOverviewView | null
  readonly head: number
  readonly error?: string
}

export interface SwarmStreamHandlers {
  readonly onSnapshot: (snapshot: SwarmProjectionSnapshot) => void
  readonly onMessage: (message: DecoratedBoardMessage) => void
  readonly onError?: () => void
}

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

async function readJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    ...(signal !== undefined ? { signal } : {}),
  })
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${String(response.status)}`)
  }
  return (await response.json()) as T
}

export async function fetchSwarmSnapshot(
  swarmId?: string,
  signal?: AbortSignal,
): Promise<SwarmProjectionSnapshot> {
  return readJson<SwarmProjectionSnapshot>(
    buildApiUrl('/api/agy-swarm/snapshot', { swarmId }),
    signal,
  )
}

export async function fetchSwarmMessages(
  options: { readonly swarmId?: string; readonly since?: number; readonly limit?: number } = {},
  signal?: AbortSignal,
): Promise<BoardMessagesResponse> {
  return readJson<BoardMessagesResponse>(
    buildApiUrl('/api/agy-swarm/messages', {
      swarmId: options.swarmId,
      since: options.since,
      limit: options.limit,
    }),
    signal,
  )
}

export async function fetchSwarmGraph(
  swarmId?: string,
  signal?: AbortSignal,
): Promise<SwarmGraphSnapshot> {
  return readJson<SwarmGraphSnapshot>(buildApiUrl('/api/agy-swarm/graph', { swarmId }), signal)
}

export async function fetchSwarmView(
  swarmId?: string,
  signal?: AbortSignal,
): Promise<BoardOverviewResponse> {
  return readJson<BoardOverviewResponse>(buildApiUrl('/api/agy-swarm/view', { swarmId }), signal)
}

export function subscribeSwarmEvents(
  swarmId: string | undefined,
  handlers: SwarmStreamHandlers,
): () => void {
  if (typeof EventSource === 'undefined') {
    return () => {}
  }
  const source = new EventSource(buildApiUrl('/api/agy-swarm/events', { swarmId }))
  const onSnapshot = (event: MessageEvent<string>) => {
    try {
      handlers.onSnapshot(JSON.parse(event.data) as SwarmProjectionSnapshot)
    } catch {
      return
    }
  }
  const onMessage = (event: MessageEvent<string>) => {
    try {
      handlers.onMessage(JSON.parse(event.data) as DecoratedBoardMessage)
    } catch {
      return
    }
  }
  const onError = () => {
    handlers.onError?.()
  }

  source.addEventListener('snapshot', onSnapshot as EventListener)
  source.addEventListener('message', onMessage as EventListener)
  source.addEventListener('error', onError)

  return () => {
    source.removeEventListener('snapshot', onSnapshot as EventListener)
    source.removeEventListener('message', onMessage as EventListener)
    source.removeEventListener('error', onError)
    source.close()
  }
}
