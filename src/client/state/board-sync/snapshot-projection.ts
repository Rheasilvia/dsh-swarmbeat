import type {
  BoardMessagesResponse,
  DecoratedBoardMessage,
  StageSnapshot,
  SwarmGraphSnapshot,
  SwarmProjectionSnapshot,
} from '@shared'
import {
  buildErrorState,
  buildLoadingState,
  buildReadyState,
  INITIAL_STREAM_HEALTH,
  type BoardOverviewState,
  type BoardReadyData,
  type BoardRefreshStatus,
  type BoardStreamErrorInfo,
  type BoardStreamHealth,
  type BoardSyncError,
  type BoardSyncState,
  type BoardTabRequest,
  type SwarmBoardViewTab,
} from './sync-types.ts'

export interface BoardSyncStateMetaPatch {
  readonly refresh?: BoardRefreshStatus
  readonly refreshError?: BoardSyncError | null
}

export interface SyncSessionState {
  readonly swarmId: string
  readonly streamGeneration: number
  readonly requestGeneration: number
  readonly messagesBySeq: ReadonlyMap<number, DecoratedBoardMessage>
  readonly publicState: BoardSyncState
  readonly stream: BoardStreamHealth
  readonly tabRequest?: BoardTabRequest
  readonly contiguousSeq: number
  readonly syncedHead: number
  readonly highestLiveSeq: number
  readonly isPaginating: boolean
  readonly isCatchingUp: boolean
  readonly catchUpQueued: boolean
  readonly catchUpRetryAttempt: number
  readonly awaitingReconnectSnapshot: boolean
  readonly awaitingReconnectReplay: boolean
  readonly fetchedViewHead: number | null
  readonly inFlightViewHead: number | null
  readonly pendingViewHead: number | null
  readonly graphFallbackRequested: boolean
  readonly pendingLiveSnapshot: SwarmProjectionSnapshot | null
  readonly pendingLiveStage: StageSnapshot | null
  readonly disposed: boolean
}

export type SyncSessionEvent =
  | { readonly type: 'start_sync'; readonly forceFull: boolean }
  | { readonly type: 'stop_sync' }
  | { readonly type: 'dispose' }
  | {
      readonly type: 'request_tab'
      readonly tab: SwarmBoardViewTab
      readonly nonce: number
      readonly artifactId?: string
    }
  | { readonly type: 'retry'; readonly hasListeners: boolean }
  | { readonly type: 'stream_open' }
  | { readonly type: 'stream_error'; readonly error?: BoardStreamErrorInfo }
  | { readonly type: 'reconnect_check' }
  | { readonly type: 'catch_up_retry' }
  | { readonly type: 'stream_degraded'; readonly reason: string }
  | { readonly type: 'stream_snapshot'; readonly snapshot: SwarmProjectionSnapshot }
  | { readonly type: 'stream_message'; readonly message: DecoratedBoardMessage }
  | { readonly type: 'stream_stage'; readonly stage: StageSnapshot }
  | {
      readonly type: 'full_load_ok'
      readonly snapshot: SwarmProjectionSnapshot
      readonly page: BoardMessagesResponse
      readonly overview: BoardOverviewState
      readonly viewOk: boolean
      readonly stage: StageSnapshot | null
    }
  | { readonly type: 'full_load_error'; readonly error: BoardSyncError }
  | {
      readonly type: 'page_ok'
      readonly cursor: number
      readonly page: BoardMessagesResponse
    }
  | { readonly type: 'page_error'; readonly error: BoardSyncError }
  | {
      readonly type: 'catch_up_ok'
      readonly snapshot: SwarmProjectionSnapshot
      readonly page: BoardMessagesResponse
      readonly stage: StageSnapshot | null
      readonly sinceCursor: number
      readonly beforeSyncedHead: number
    }
  | { readonly type: 'catch_up_error'; readonly error: BoardSyncError }
  | {
      readonly type: 'view_done'
      readonly head: number
      readonly overview: BoardOverviewState | null
    }
  | { readonly type: 'graph_ok'; readonly graph: SwarmGraphSnapshot }
  | { readonly type: 'graph_error'; readonly error: BoardSyncError }

export type SyncSessionEffect =
  | { readonly type: 'abort_http' }
  | { readonly type: 'cancel_catch_up_retry' }
  | {
      readonly type: 'schedule_catch_up_retry'
      readonly requestGeneration: number
      readonly delayMs: number
    }
  | { readonly type: 'schedule_reconnect_check'; readonly streamGeneration: number }
  | { readonly type: 'open_stream'; readonly streamGeneration: number }
  | { readonly type: 'close_stream' }
  | { readonly type: 'fetch_full_load'; readonly requestGeneration: number }
  | { readonly type: 'fetch_page'; readonly requestGeneration: number; readonly cursor: number }
  | {
      readonly type: 'fetch_catch_up'
      readonly requestGeneration: number
      readonly sinceCursor: number
      readonly beforeSyncedHead: number
    }
  | { readonly type: 'fetch_view'; readonly requestGeneration: number; readonly head: number }
  | { readonly type: 'fetch_graph'; readonly requestGeneration: number }
  | { readonly type: 'notify' }

export interface SyncTransitionResult {
  readonly state: SyncSessionState
  readonly effects: readonly SyncSessionEffect[]
}

export function createInitialSyncSessionState(swarmId: string): SyncSessionState {
  return {
    swarmId,
    streamGeneration: 0,
    requestGeneration: 0,
    messagesBySeq: new Map(),
    publicState: buildLoadingState(swarmId, INITIAL_STREAM_HEALTH),
    stream: INITIAL_STREAM_HEALTH,
    contiguousSeq: 0,
    syncedHead: 0,
    highestLiveSeq: 0,
    isPaginating: false,
    isCatchingUp: false,
    catchUpQueued: false,
    catchUpRetryAttempt: 0,
    awaitingReconnectSnapshot: false,
    awaitingReconnectReplay: false,
    fetchedViewHead: null,
    inFlightViewHead: null,
    pendingViewHead: null,
    graphFallbackRequested: false,
    pendingLiveSnapshot: null,
    pendingLiveStage: null,
    disposed: false,
  }
}

import {
  hasUnsyncedGap,
  materializeMessages,
  mergeMessagesMap,
  mergePageAndComputeCursor,
  needsCatchUpOnOpen,
} from './seq-cursor.ts'
export {
  hasUnsyncedGap,
  materializeMessages,
  mergeMessagesMap,
  mergePageAndComputeCursor,
  needsCatchUpOnOpen,
}

function buildNextReadyState(
  state: SyncSessionState,
  data: BoardReadyData,
  optionsPatch: BoardSyncStateMetaPatch = {},
): BoardSyncState {
  const currentRefresh = state.publicState.status === 'ready' ? state.publicState.refresh : 'idle'
  const currentRefreshError =
    state.publicState.status === 'ready' ? state.publicState.refreshError : undefined
  const nextRefresh = optionsPatch.refresh ?? currentRefresh
  const nextRefreshError =
    optionsPatch.refreshError === null
      ? undefined
      : (optionsPatch.refreshError ?? currentRefreshError)
  return buildReadyState(
    state.swarmId,
    data,
    state.stream,
    nextRefresh,
    nextRefreshError,
    state.tabRequest,
  )
}

export function withSyncedMeta(
  state: SyncSessionState,
  overrides: BoardSyncStateMetaPatch = {},
): SyncSessionState {
  if (state.publicState.status === 'loading') {
    return {
      ...state,
      publicState: buildLoadingState(state.swarmId, state.stream, state.tabRequest),
    }
  }
  if (state.publicState.status === 'error') {
    return {
      ...state,
      publicState: buildErrorState(
        state.swarmId,
        state.publicState.error,
        state.stream,
        state.tabRequest,
      ),
    }
  }
  if (state.publicState.status === 'ready') {
    return {
      ...state,
      publicState: buildNextReadyState(state, state.publicState.data, overrides),
    }
  }
  return state
}

export function withUpdatedReadyData(
  state: SyncSessionState,
  patch: Partial<BoardReadyData>,
  optionsPatch: BoardSyncStateMetaPatch = {},
): SyncSessionState {
  if (state.publicState.status !== 'ready') return state
  return {
    ...state,
    publicState: buildNextReadyState(state, { ...state.publicState.data, ...patch }, optionsPatch),
  }
}

export function scheduleView(
  state: SyncSessionState,
  head: number,
  effects: SyncSessionEffect[],
  force = false,
): SyncSessionState {
  if (!force && (state.inFlightViewHead === head || state.fetchedViewHead === head)) {
    return state
  }
  if (state.inFlightViewHead !== null) {
    return { ...state, pendingViewHead: head }
  }
  effects.push({ type: 'fetch_view', requestGeneration: state.requestGeneration, head })
  return { ...state, inFlightViewHead: head }
}

export function scheduleGraphFallback(
  state: SyncSessionState,
  effects: SyncSessionEffect[],
): SyncSessionState {
  if (state.graphFallbackRequested) return state
  effects.push({ type: 'fetch_graph', requestGeneration: state.requestGeneration })
  return { ...state, graphFallbackRequested: true }
}

export function triggerCatchUp(
  state: SyncSessionState,
  effects: SyncSessionEffect[],
): SyncSessionState {
  if (state.isCatchingUp || state.isPaginating) {
    return { ...state, catchUpQueued: true }
  }
  const next = withSyncedMeta(
    { ...state, isCatchingUp: true, catchUpQueued: false },
    { refresh: 'refreshing' },
  )
  effects.push({ type: 'notify' })
  effects.push({
    type: 'fetch_catch_up',
    requestGeneration: next.requestGeneration,
    sinceCursor: next.contiguousSeq,
    beforeSyncedHead: next.syncedHead,
  })
  return next
}

export function resetForFreshFullLoad(
  state: SyncSessionState,
  options: { readonly bumpStreamGeneration: boolean; readonly connectingStream: boolean },
): { readonly state: SyncSessionState; readonly effects: SyncSessionEffect[] } {
  const streamGeneration = options.bumpStreamGeneration
    ? state.streamGeneration + 1
    : state.streamGeneration
  const requestGeneration = state.requestGeneration + 1
  const stream = options.connectingStream
    ? { ...state.stream, status: 'connecting' as const }
    : state.stream
  const next: SyncSessionState = {
    ...state,
    streamGeneration,
    requestGeneration,
    messagesBySeq: new Map(),
    stream,
    publicState: buildLoadingState(state.swarmId, stream, state.tabRequest),
    contiguousSeq: 0,
    syncedHead: 0,
    highestLiveSeq: 0,
    isPaginating: false,
    isCatchingUp: false,
    catchUpQueued: false,
    catchUpRetryAttempt: 0,
    awaitingReconnectSnapshot: false,
    awaitingReconnectReplay: false,
    fetchedViewHead: null,
    inFlightViewHead: null,
    pendingViewHead: null,
    graphFallbackRequested: false,
    pendingLiveSnapshot: null,
    pendingLiveStage: null,
  }
  const effects: SyncSessionEffect[] = [{ type: 'abort_http' }, { type: 'notify' }]
  if (options.bumpStreamGeneration) {
    effects.push({ type: 'open_stream', streamGeneration })
  }
  effects.push({ type: 'fetch_full_load', requestGeneration })
  return { state: next, effects }
}
