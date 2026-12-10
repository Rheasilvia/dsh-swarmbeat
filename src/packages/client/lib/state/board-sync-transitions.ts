import type { BoardMessagesResponse, DecoratedBoardMessage } from '#protocol'
import {
  advanceContiguousFromMap,
  buildErrorState,
  buildLoadingState,
  buildReadyState,
  INITIAL_STREAM_HEALTH,
  materializeMessages,
  shouldContinuePagination,
  type BoardSyncStateMetaPatch,
  type SyncSessionEffect,
  type SyncSessionEvent,
  type SyncSessionState,
} from './board-sync-protocol.ts'
import type { BoardReadyData, BoardSyncState } from './board-sync-types.ts'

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
    fetchedViewHead: null,
    inFlightViewHead: null,
    pendingViewHead: null,
    graphFallbackRequested: false,
    pendingLiveSnapshot: null,
    disposed: false,
  }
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

export function mergeMessagesMap(
  existing: ReadonlyMap<number, DecoratedBoardMessage>,
  incoming: readonly DecoratedBoardMessage[],
): ReadonlyMap<number, DecoratedBoardMessage> {
  if (incoming.length === 0) return existing
  const next = new Map(existing)
  for (const msg of incoming) {
    next.set(msg.seq, msg)
  }
  return next
}

export function mergePageAndComputeCursor(
  state: SyncSessionState,
  page: BoardMessagesResponse,
  sinceCursor: number,
  pageLimit: number,
  requireProgress: boolean,
): {
  readonly messagesBySeq: ReadonlyMap<number, DecoratedBoardMessage>
  readonly materialized: readonly DecoratedBoardMessage[]
  readonly hasMore: boolean
  readonly nextCursor: number
  readonly contiguousSeq: number
  readonly syncedHead: number
} {
  const messagesBySeq = mergeMessagesMap(state.messagesBySeq, page.messages)
  const materialized = materializeMessages(messagesBySeq)
  const progressed =
    !requireProgress || (page.messages.length > 0 && page.tail_from_seq > sinceCursor)
  const nextCursor = progressed ? page.tail_from_seq : sinceCursor
  const hasMore =
    progressed &&
    (requireProgress ? true : page.messages.length > 0) &&
    nextCursor > (requireProgress ? 0 : sinceCursor) &&
    shouldContinuePagination(page, pageLimit)
  const syncedHead = Math.max(state.syncedHead, page.head)
  const contiguousSeq = hasMore
    ? nextCursor
    : advanceContiguousFromMap(messagesBySeq, Math.max(state.contiguousSeq, nextCursor, page.head))
  return {
    messagesBySeq,
    materialized,
    hasMore,
    nextCursor,
    contiguousSeq,
    syncedHead,
  }
}

export function scheduleView(
  state: SyncSessionState,
  head: number,
  effects: SyncSessionEffect[],
): SyncSessionState {
  if (state.inFlightViewHead === head || state.fetchedViewHead === head) {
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
    fetchedViewHead: null,
    inFlightViewHead: null,
    pendingViewHead: null,
    graphFallbackRequested: false,
    pendingLiveSnapshot: null,
  }
  const effects: SyncSessionEffect[] = [{ type: 'abort_http' }, { type: 'notify' }]
  if (options.bumpStreamGeneration) {
    effects.push({ type: 'open_stream', streamGeneration })
  }
  effects.push({ type: 'fetch_full_load', requestGeneration })
  return { state: next, effects }
}

export type StreamSessionEvent = Extract<
  SyncSessionEvent,
  {
    readonly type:
      'stream_open' | 'stream_error' | 'stream_degraded' | 'stream_snapshot' | 'stream_message'
  }
>

export function reduceStreamEvent(
  state: SyncSessionState,
  event: StreamSessionEvent,
): SyncTransitionResult {
  switch (event.type) {
    case 'stream_open': {
      const wasReconnecting = state.stream.status === 'reconnecting'
      const withLiveStream: SyncSessionState = {
        ...state,
        stream: { ...state.stream, status: 'live' },
      }
      if (wasReconnecting && withLiveStream.publicState.status === 'error') {
        return resetForFreshFullLoad(withLiveStream, {
          bumpStreamGeneration: false,
          connectingStream: false,
        })
      }
      const next = withSyncedMeta(withLiveStream)
      const effects: SyncSessionEffect[] = [{ type: 'notify' }]
      if (wasReconnecting && next.publicState.status === 'ready') {
        return { state: triggerCatchUp(next, effects), effects }
      }
      return { state: next, effects }
    }

    case 'stream_error':
      return {
        state: withSyncedMeta({
          ...state,
          stream: { ...state.stream, status: 'reconnecting' },
        }),
        effects: [{ type: 'notify' }],
      }

    case 'stream_degraded':
      return {
        state: withSyncedMeta({
          ...state,
          stream: {
            status: state.stream.status === 'idle' ? 'live' : state.stream.status,
            degraded: true,
            malformedFrameCount: state.stream.malformedFrameCount + 1,
            lastMalformedReason: event.reason,
          },
        }),
        effects: [{ type: 'notify' }],
      }

    case 'stream_snapshot': {
      const incoming = event.snapshot
      const withLive: SyncSessionState = {
        ...state,
        stream: { ...state.stream, status: 'live' },
      }
      if (withLive.publicState.status !== 'ready') {
        const pendingLiveSnapshot =
          withLive.pendingLiveSnapshot === null || incoming.head > withLive.pendingLiveSnapshot.head
            ? incoming
            : withLive.pendingLiveSnapshot
        return {
          state: withSyncedMeta({ ...withLive, pendingLiveSnapshot }),
          effects: [{ type: 'notify' }],
        }
      }
      const current = withLive.publicState.data.snapshot
      const nextSnapshot = incoming.head >= current.head ? incoming : current
      let next = withUpdatedReadyData(withLive, {
        snapshot: nextSnapshot,
        lastSeq: Math.max(withLive.publicState.data.lastSeq, nextSnapshot.head),
      })
      const effects: SyncSessionEffect[] = [{ type: 'notify' }]
      next = scheduleView(next, nextSnapshot.head, effects)
      if (next.publicState.status === 'ready' && next.publicState.data.messages.length === 0) {
        next = scheduleGraphFallback(next, effects)
      }
      if (nextSnapshot.head > next.syncedHead && !next.isPaginating && !next.isCatchingUp) {
        next = triggerCatchUp(next, effects)
      }
      return { state: next, effects }
    }

    case 'stream_message': {
      const msg = event.message
      const messagesBySeq = mergeMessagesMap(state.messagesBySeq, [msg])
      const highestLiveSeq = Math.max(state.highestLiveSeq, msg.seq)
      let contiguousSeq = state.contiguousSeq
      let syncedHead = state.syncedHead
      let gapDetected = false
      if (!state.isPaginating) {
        if (msg.seq <= contiguousSeq + 1) {
          contiguousSeq = Math.max(contiguousSeq, msg.seq)
        } else {
          gapDetected = true
        }
        syncedHead = Math.max(syncedHead, msg.seq)
      }
      const base: SyncSessionState = {
        ...state,
        stream: { ...state.stream, status: 'live' },
        messagesBySeq,
        highestLiveSeq,
        contiguousSeq,
        syncedHead,
      }
      if (base.publicState.status === 'ready') {
        const materialized = materializeMessages(messagesBySeq)
        let next = withUpdatedReadyData(base, {
          messages: materialized,
          lastSeq: Math.max(base.publicState.data.lastSeq, msg.seq),
        })
        const effects: SyncSessionEffect[] = [{ type: 'notify' }]
        if (gapDetected) {
          next = triggerCatchUp(next, effects)
        }
        return { state: next, effects }
      }
      return { state: withSyncedMeta(base), effects: [{ type: 'notify' }] }
    }
  }
}
