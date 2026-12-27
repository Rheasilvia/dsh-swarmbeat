import {
  getRoleCapabilities,
  isSwarmMemberRole,
  type DecoratedBoardMessage,
  type StageSnapshot,
  type SwarmGraphSnapshot,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
} from '@shared'

export const SWARM_BOARD_VIEW_TABS = ['overview', 'board', 'stage', 'graph', 'members'] as const

export type SwarmBoardViewTab = (typeof SWARM_BOARD_VIEW_TABS)[number]

export type BoardEndpoint = 'snapshot' | 'messages' | 'graph' | 'view' | 'stage'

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
  | { readonly endpoint: 'stage'; readonly swarmId: string }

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

export interface BoardStreamErrorInfo {
  readonly status?: number
  readonly message?: string
  readonly terminal?: boolean
  readonly retryAfterMs?: number
}

export interface BoardStreamObserver {
  readonly onOpen: () => void
  readonly onFrame: (event: string, rawData: string, id?: string) => void
  readonly onError: (error?: BoardStreamErrorInfo) => void
  readonly getLastEventId?: () => string | undefined
  readonly hasReadyState?: () => boolean
}

export interface BoardMultiplexObserver {
  readonly onOpen: () => void
  readonly onFrame: (swarmId: string, event: string, rawData: string, id?: string) => void
  readonly onError: (error?: BoardStreamErrorInfo) => void
  readonly onActivity?: () => void
  readonly getLastEventId?: () => string | undefined
  readonly hasReadyState?: () => boolean
}

export interface BoardTransport {
  fetch(request: BoardRequest, signal: AbortSignal): Promise<BoardHttpResult>
  subscribeEvents(swarmId: string, observer: BoardStreamObserver): () => void
  subscribeMultiplexed?(swarmIds: readonly string[], observer: BoardMultiplexObserver): () => void
}

export interface FetchBoardTransportOptions {
  readonly fetchImpl?: typeof globalThis.fetch
  readonly basePath?: string
}

export interface BoardTabRequest {
  readonly tab: SwarmBoardViewTab
  readonly nonce: number
  readonly artifactId?: string
}

export type BoardStreamStatus = 'idle' | 'connecting' | 'live' | 'reconnecting'
export type BoardRefreshStatus = 'idle' | 'refreshing' | 'paginating'

export interface BoardStreamHealth {
  readonly status: BoardStreamStatus
  readonly degraded: boolean
  readonly malformedFrameCount: number
  readonly lastMalformedReason?: string
  readonly terminalStatus?: number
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
  readonly stage: StageSnapshot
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
  readonly lingerMs?: number
  readonly channelName?: string | null
  readonly debounceMs?: number
  readonly leaseMs?: number
  readonly heartbeatMs?: number
  readonly onSnapshot?: (swarmId: string, snapshot: SwarmProjectionSnapshot) => void
}

export interface BoardSyncStore {
  getSnapshot(swarmId: string | null): BoardSyncState
  subscribe(swarmId: string | null, listener: () => void): () => void
  requestTab(swarmId: string, tab?: SwarmBoardViewTab, artifactId?: string): void
  retry(swarmId: string | null): void
  setSettled(swarmId: string, settled: boolean): void
  setPaused(paused: boolean): void
  probeNow(force?: boolean, recoveryOnly?: boolean): void
  dispose(): void
}

export interface StaticBoardSyncInput {
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph?: SwarmGraphSnapshot
  readonly overview?: BoardOverviewState | SwarmOverviewView | null
  readonly stage?: StageSnapshot | null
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

export const EMPTY_GRAPH: SwarmGraphSnapshot = Object.freeze({ nodes: [], edges: [] })

export const INITIAL_STREAM_HEALTH: BoardStreamHealth = Object.freeze({
  status: 'idle',
  degraded: false,
  malformedFrameCount: 0,
})

export function createCleanStreamHealth(status: BoardStreamHealth['status']): BoardStreamHealth {
  return {
    status,
    degraded: false,
    malformedFrameCount: 0,
  }
}

export function buildLoadingState(
  swarmId: string,
  stream: BoardStreamHealth,
  tabRequest?: BoardTabRequest,
): BoardSyncState {
  return {
    status: 'loading',
    swarmId,
    stream,
    ...(tabRequest !== undefined ? { tabRequest } : {}),
  }
}

export function buildErrorState(
  swarmId: string,
  error: BoardSyncError,
  stream: BoardStreamHealth,
  tabRequest?: BoardTabRequest,
): BoardSyncState {
  return {
    status: 'error',
    swarmId,
    error,
    stream,
    ...(tabRequest !== undefined ? { tabRequest } : {}),
  }
}

export function buildReadyState(
  swarmId: string,
  data: BoardReadyData,
  stream: BoardStreamHealth,
  refresh: BoardRefreshStatus,
  refreshError?: BoardSyncError,
  tabRequest?: BoardTabRequest,
): BoardSyncState {
  return {
    status: 'ready',
    swarmId,
    data,
    stream,
    refresh,
    ...(refreshError !== undefined ? { refreshError } : {}),
    ...(tabRequest !== undefined ? { tabRequest } : {}),
  }
}

export function computeMaxSeq(
  messages: readonly DecoratedBoardMessage[],
  snapshotHead: number,
  fallback = 0,
): number {
  let max = Math.max(snapshotHead, fallback)
  for (const msg of messages) {
    if (msg.seq > max) max = msg.seq
  }
  return max
}

export function createEmptyStageSnapshot(swarmId: string, head = 0): StageSnapshot {
  return { swarmId, head, artifacts: [] }
}

function isLivePostFinishMember(raw: unknown): raw is Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null) return false
  const m = raw as Record<string, unknown>
  if (m['killed'] === true || m['retired'] === true) return false
  const role = isSwarmMemberRole(m['role']) ? m['role'] : undefined
  const name = typeof m['name'] === 'string' ? m['name'] : ''
  if (role === undefined && name.length === 0) return false
  return getRoleCapabilities({ name, ...(role !== undefined ? { role } : {}) }).wakeableAfterFinish
}

function isSettledMembers(members: unknown, working: number): boolean {
  if (working !== 0) return false
  if (!Array.isArray(members)) return true
  for (const raw of members) {
    if (!isLivePostFinishMember(raw)) continue
    if (raw['state'] === 'working') return false
  }
  return true
}

export function isSettledSwarmSnapshot(snapshot: {
  readonly finished: boolean
  readonly counts: { readonly working: number }
  readonly members?: readonly {
    readonly name?: string
    readonly role?: string
    readonly state?: string
    readonly killed?: boolean
    readonly retired?: boolean
  }[]
}): boolean {
  if (!snapshot.finished) return false
  return isSettledMembers(snapshot.members, snapshot.counts.working)
}

export function readSnapshotSettled(payload: unknown): boolean | null {
  if (typeof payload !== 'object' || payload === null) return null
  const record = payload as Record<string, unknown>
  const counts = record['counts']
  if (typeof record['finished'] !== 'boolean' || typeof counts !== 'object' || counts === null) {
    return null
  }
  const working = (counts as Record<string, unknown>)['working']
  if (typeof working !== 'number') return null
  if (!record['finished']) return false
  return isSettledMembers(record['members'], working)
}

export function createStaticBoardSyncState(input: StaticBoardSyncInput): BoardSyncState {
  const overview: BoardOverviewState =
    input.overview === undefined || input.overview === null
      ? { status: 'empty' }
      : 'status' in input.overview
        ? input.overview
        : { status: 'ready', view: input.overview }

  const stream: BoardStreamHealth = {
    status: input.stream?.status ?? 'idle',
    degraded: input.stream?.degraded ?? false,
    malformedFrameCount: input.stream?.malformedFrameCount ?? 0,
    ...(input.stream?.lastMalformedReason !== undefined
      ? { lastMalformedReason: input.stream.lastMalformedReason }
      : {}),
  }

  return buildReadyState(
    input.snapshot.swarmId,
    {
      snapshot: input.snapshot,
      messages: input.messages,
      graph: input.graph ?? EMPTY_GRAPH,
      overview,
      stage: input.stage ?? createEmptyStageSnapshot(input.snapshot.swarmId, input.snapshot.head),
      lastSeq: computeMaxSeq(input.messages, input.snapshot.head),
      hasMoreHistory: false,
    },
    stream,
    input.refresh ?? 'idle',
    input.refreshError,
    input.tabRequest,
  )
}
