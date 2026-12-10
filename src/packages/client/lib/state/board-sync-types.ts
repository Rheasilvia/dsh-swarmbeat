import type {
  DecoratedBoardMessage,
  SwarmGraphSnapshot,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
} from '../../../protocol/index.ts'

export type SwarmBoardViewTab = 'board' | 'members' | 'graph' | 'overview'

export type BoardEndpoint = 'snapshot' | 'messages' | 'graph' | 'view'

export type BoardRequest =
  | { readonly endpoint: 'snapshot'; readonly swarmId: string }
  | {
      readonly endpoint: 'messages'
      readonly swarmId: string
      readonly since: number
      readonly limit: number
    }
  | { readonly endpoint: 'graph'; readonly swarmId: string }
  | { readonly endpoint: 'view'; readonly swarmId: string }

export type BoardHttpResult =
  | { readonly ok: true; readonly payload: unknown }
  | {
      readonly ok: false
      readonly kind: 'http'
      readonly status: number
      readonly message: string
    }
  | { readonly ok: false; readonly kind: 'network'; readonly message: string }
  | { readonly ok: false; readonly kind: 'aborted' }

export interface BoardStreamObserver {
  readonly onOpen: () => void
  readonly onFrame: (event: string, rawData: string) => void
  readonly onError: () => void
}

export interface BoardTransport {
  fetch(request: BoardRequest, signal: AbortSignal): Promise<BoardHttpResult>
  subscribeEvents(swarmId: string, observer: BoardStreamObserver): () => void
}

export interface EventSourceLike {
  addEventListener(type: string, listener: EventListener): void
  removeEventListener(type: string, listener: EventListener): void
  close(): void
}

export interface FetchBoardTransportOptions {
  readonly fetchImpl?: typeof globalThis.fetch
  readonly createEventSource?: (url: string) => EventSourceLike
  readonly basePath?: string
}

export interface BoardTabRequest {
  readonly tab: SwarmBoardViewTab
  readonly nonce: number
}

export type BoardStreamStatus = 'idle' | 'connecting' | 'live' | 'reconnecting'
export type BoardRefreshStatus = 'idle' | 'refreshing' | 'paginating'

export interface BoardStreamHealth {
  readonly status: BoardStreamStatus
  readonly degraded: boolean
  readonly malformedFrameCount: number
  readonly lastMalformedReason?: string
}

export type BoardSyncError =
  | {
      readonly kind: 'http'
      readonly endpoint: BoardEndpoint
      readonly status: number
      readonly message: string
    }
  | { readonly kind: 'network'; readonly endpoint: BoardEndpoint; readonly message: string }
  | { readonly kind: 'schema'; readonly endpoint: BoardEndpoint; readonly message: string }

export type BoardOverviewState =
  | { readonly status: 'empty' }
  | { readonly status: 'ready'; readonly view: SwarmOverviewView }
  | { readonly status: 'error'; readonly error: string }

export interface BoardReadyData {
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview: BoardOverviewState
  readonly lastSeq: number
  readonly hasMoreHistory: boolean
}

export type BoardSyncState =
  | { readonly status: 'idle'; readonly swarmId: null }
  | {
      readonly status: 'loading'
      readonly swarmId: string
      readonly stream: BoardStreamHealth
      readonly tabRequest?: BoardTabRequest
    }
  | {
      readonly status: 'ready'
      readonly swarmId: string
      readonly data: BoardReadyData
      readonly stream: BoardStreamHealth
      readonly refresh: BoardRefreshStatus
      readonly refreshError?: BoardSyncError
      readonly tabRequest?: BoardTabRequest
    }
  | {
      readonly status: 'error'
      readonly swarmId: string
      readonly error: BoardSyncError
      readonly stream: BoardStreamHealth
      readonly tabRequest?: BoardTabRequest
    }

export interface BoardSyncStoreOptions {
  readonly transport?: BoardTransport
  readonly maxSwarms?: number
  readonly pageLimit?: number
}

export interface BoardSyncStore {
  getSnapshot(swarmId: string | null): BoardSyncState
  subscribe(swarmId: string | null, listener: () => void): () => void
  requestTab(swarmId: string, tab?: SwarmBoardViewTab): void
  retry(swarmId: string | null): void
  dispose(): void
}

export interface StaticBoardSyncInput {
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph?: SwarmGraphSnapshot
  readonly overview?: BoardOverviewState | SwarmOverviewView | null
  readonly stream?: Partial<BoardStreamHealth>
  readonly refresh?: BoardRefreshStatus
  readonly refreshError?: BoardSyncError
  readonly tabRequest?: BoardTabRequest
}

export const DEFAULT_BOARD_SYNC_MAX_SWARMS = 8
export const DEFAULT_BOARD_SYNC_PAGE_LIMIT = 500
export const IDLE_BOARD_SYNC_STATE: Extract<BoardSyncState, { readonly status: 'idle' }> =
  Object.freeze({
    status: 'idle',
    swarmId: null,
  })
