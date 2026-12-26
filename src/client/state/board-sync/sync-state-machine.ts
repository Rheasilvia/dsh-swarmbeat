import { isRetryableSyncError } from './seq-cursor.ts'
import {
  createInitialSyncSessionState,
  hasUnsyncedGap,
  mergePageAndComputeCursor,
  resetForFreshFullLoad,
  scheduleGraphFallback,
  scheduleView,
  triggerCatchUp,
  withSyncedMeta,
  withUpdatedReadyData,
  type SyncSessionEffect,
  type SyncSessionEvent,
  type SyncSessionState,
  type SyncTransitionResult,
} from './snapshot-projection.ts'
import { computeReconnectDelayMs } from '@client/state/board-sync/transport/reconnect-backoff'
import {
  mergeStageSnapshots,
  reduceStreamEvent,
} from '@client/state/board-sync/transport/sse-stream'
import {
  buildErrorState,
  buildReadyState,
  computeMaxSeq,
  createCleanStreamHealth,
  createEmptyStageSnapshot,
  EMPTY_GRAPH,
} from './sync-types.ts'

export { createInitialSyncSessionState, type SyncTransitionResult }

function applyRetryableError(
  state: SyncSessionState,
  error: Extract<SyncSessionEvent, { readonly type: 'page_error' | 'catch_up_error' }>['error'],
  patch: Partial<Pick<SyncSessionState, 'isPaginating' | 'isCatchingUp'>>,
): SyncTransitionResult {
  const effects: SyncSessionEffect[] = [{ type: 'notify' }]
  let catchUpRetryAttempt = state.catchUpRetryAttempt
  const shouldRetry = hasUnsyncedGap(state) || state.stream.degraded
  if (shouldRetry && isRetryableSyncError(error)) {
    effects.push({
      type: 'schedule_catch_up_retry',
      requestGeneration: state.requestGeneration,
      delayMs: computeReconnectDelayMs(catchUpRetryAttempt),
    })
    catchUpRetryAttempt += 1
  }
  return {
    state: withSyncedMeta(
      { ...state, ...patch, catchUpRetryAttempt },
      { refresh: 'idle', refreshError: error },
    ),
    effects,
  }
}

export function reduceSyncSession(
  state: SyncSessionState,
  event: SyncSessionEvent,
  pageLimit: number,
): SyncTransitionResult {
  if (state.disposed && event.type !== 'dispose') {
    return { state, effects: [] }
  }

  switch (event.type) {
    case 'start_sync': {
      const isFreshFullLoad = event.forceFull || state.publicState.status !== 'ready'
      if (isFreshFullLoad) {
        return resetForFreshFullLoad(state, {
          bumpStreamGeneration: true,
          connectingStream: true,
        })
      }
      const streamGeneration = state.streamGeneration + 1
      const requestGeneration = state.requestGeneration + 1
      const stream = { ...state.stream, status: 'connecting' as const }
      const base: SyncSessionState = {
        ...state,
        streamGeneration,
        requestGeneration,
        stream,
        isPaginating: false,
        isCatchingUp: false,
        catchUpQueued: false,
        catchUpRetryAttempt: 0,
        awaitingReconnectSnapshot: false,
        awaitingReconnectReplay: false,
        graphFallbackRequested: false,
        pendingLiveSnapshot: null,
        pendingLiveStage: null,
      }
      const effects: SyncSessionEffect[] = [
        { type: 'abort_http' },
        { type: 'open_stream', streamGeneration },
      ]
      return { state: triggerCatchUp(base, effects), effects }
    }

    case 'stop_sync':
    case 'dispose': {
      const next = withSyncedMeta(
        {
          ...state,
          streamGeneration: state.streamGeneration + 1,
          requestGeneration: state.requestGeneration + 1,
          isPaginating: false,
          isCatchingUp: false,
          catchUpQueued: false,
          catchUpRetryAttempt: 0,
          awaitingReconnectSnapshot: false,
          awaitingReconnectReplay: false,
          inFlightViewHead: null,
          pendingViewHead: null,
          pendingLiveSnapshot: null,
          pendingLiveStage: null,
          disposed: event.type === 'dispose' ? true : state.disposed,
          stream: { ...state.stream, status: 'idle' },
        },
        { refresh: 'idle' },
      )
      return {
        state: next,
        effects: [{ type: 'abort_http' }, { type: 'close_stream' }],
      }
    }

    case 'request_tab': {
      const next = withSyncedMeta({
        ...state,
        tabRequest: {
          tab: event.tab,
          nonce: event.nonce,
          ...(event.artifactId !== undefined ? { artifactId: event.artifactId } : {}),
        },
      })
      return { state: next, effects: [{ type: 'notify' }] }
    }

    case 'retry': {
      const cleaned = withSyncedMeta(
        {
          ...state,
          stream: createCleanStreamHealth(state.stream.status),
          fetchedViewHead: null,
          inFlightViewHead: null,
          pendingViewHead: null,
        },
        { refreshError: null },
      )
      if (event.hasListeners) {
        return reduceSyncSession(
          cleaned,
          { type: 'start_sync', forceFull: cleaned.publicState.status !== 'ready' },
          pageLimit,
        )
      }
      return { state: cleaned, effects: [{ type: 'notify' }] }
    }

    case 'stream_open':
    case 'stream_error':
    case 'stream_degraded':
    case 'stream_snapshot':
    case 'stream_message':
    case 'stream_stage':
      return reduceStreamEvent(state, event)

    case 'reconnect_check': {
      if (!state.awaitingReconnectReplay) return { state, effects: [] }
      const cleared: SyncSessionState = { ...state, awaitingReconnectReplay: false }
      if (
        cleared.publicState.status === 'ready' &&
        !cleared.isPaginating &&
        !cleared.isCatchingUp &&
        (hasUnsyncedGap(cleared) || cleared.stream.degraded)
      ) {
        const effects: SyncSessionEffect[] = []
        return { state: triggerCatchUp(cleared, effects), effects }
      }
      return { state: cleared, effects: [] }
    }

    case 'catch_up_retry': {
      if (
        state.publicState.status !== 'ready' ||
        state.isCatchingUp ||
        state.isPaginating ||
        !(hasUnsyncedGap(state) || state.stream.degraded)
      ) {
        return { state, effects: [] }
      }
      const effects: SyncSessionEffect[] = []
      return { state: triggerCatchUp(state, effects), effects }
    }

    case 'full_load_ok': {
      const merged = mergePageAndComputeCursor(state, event.page, 0, pageLimit, false)
      const liveSnap = state.pendingLiveSnapshot
      const nextSnapshot =
        liveSnap !== null && liveSnap.head >= event.snapshot.head ? liveSnap : event.snapshot
      const nextStage =
        mergeStageSnapshots(event.stage, state.pendingLiveStage) ??
        createEmptyStageSnapshot(state.swarmId, nextSnapshot.head)
      const fetchedViewHead = event.viewOk ? event.snapshot.head : null
      let next: SyncSessionState = {
        ...state,
        messagesBySeq: merged.messagesBySeq,
        syncedHead: merged.syncedHead,
        contiguousSeq: merged.contiguousSeq,
        fetchedViewHead,
        pendingLiveSnapshot: null,
        pendingLiveStage: null,
        catchUpRetryAttempt: 0,
        isPaginating: merged.hasMore,
        publicState: buildReadyState(
          state.swarmId,
          {
            snapshot: nextSnapshot,
            messages: merged.materialized,
            graph: EMPTY_GRAPH,
            overview: event.overview,
            stage: nextStage,
            lastSeq: computeMaxSeq(merged.materialized, nextSnapshot.head, merged.contiguousSeq),
            hasMoreHistory: merged.hasMore,
          },
          state.stream,
          merged.hasMore ? 'paginating' : 'idle',
          undefined,
          state.tabRequest,
        ),
      }
      const effects: SyncSessionEffect[] = [{ type: 'notify' }]
      if (nextSnapshot.head !== next.fetchedViewHead) {
        next = scheduleView(next, nextSnapshot.head, effects)
      }
      if (merged.materialized.length === 0) {
        next = scheduleGraphFallback(next, effects)
      }
      if (merged.hasMore) {
        effects.push({
          type: 'fetch_page',
          requestGeneration: next.requestGeneration,
          cursor: merged.nextCursor,
        })
      } else if (nextSnapshot.head > next.syncedHead || next.highestLiveSeq > next.contiguousSeq) {
        next = triggerCatchUp(next, effects)
      }
      return { state: next, effects }
    }

    case 'full_load_error':
      return {
        state: {
          ...state,
          publicState: buildErrorState(state.swarmId, event.error, state.stream, state.tabRequest),
        },
        effects: [{ type: 'notify' }],
      }

    case 'page_ok': {
      const merged = mergePageAndComputeCursor(state, event.page, event.cursor, pageLimit, true)
      const currentSnapshotHead =
        state.publicState.status === 'ready'
          ? state.publicState.data.snapshot.head
          : event.page.head
      let next = withUpdatedReadyData(
        {
          ...state,
          messagesBySeq: merged.messagesBySeq,
          syncedHead: merged.syncedHead,
          contiguousSeq: merged.contiguousSeq,
          isPaginating: merged.hasMore,
        },
        {
          messages: merged.materialized,
          lastSeq: computeMaxSeq(merged.materialized, currentSnapshotHead, merged.contiguousSeq),
          hasMoreHistory: merged.hasMore,
        },
        { refresh: merged.hasMore ? 'paginating' : 'idle', refreshError: null },
      )
      const effects: SyncSessionEffect[] = [{ type: 'notify' }]
      if (merged.hasMore) {
        effects.push({
          type: 'fetch_page',
          requestGeneration: next.requestGeneration,
          cursor: merged.nextCursor,
        })
      } else if (next.catchUpQueued || next.highestLiveSeq > next.contiguousSeq) {
        next = triggerCatchUp(next, effects)
      }
      return { state: next, effects }
    }

    case 'page_error':
      return applyRetryableError(state, event.error, { isPaginating: false })

    case 'catch_up_ok': {
      const merged = mergePageAndComputeCursor(
        state,
        event.page,
        event.sinceCursor,
        pageLimit,
        false,
      )
      const liveSnap = state.pendingLiveSnapshot
      const existingSnapshot =
        state.publicState.status === 'ready' ? state.publicState.data.snapshot : null
      const nextSnapshot =
        liveSnap !== null && liveSnap.head >= event.snapshot.head
          ? liveSnap
          : existingSnapshot !== null && existingSnapshot.head > event.snapshot.head
            ? existingSnapshot
            : event.snapshot
      const existingStage =
        state.publicState.status === 'ready' ? state.publicState.data.stage : null
      const nextStage = mergeStageSnapshots(
        mergeStageSnapshots(existingStage, event.stage),
        state.pendingLiveStage,
      )
      let next = withUpdatedReadyData(
        {
          ...state,
          messagesBySeq: merged.messagesBySeq,
          syncedHead: merged.syncedHead,
          contiguousSeq: merged.contiguousSeq,
          isCatchingUp: false,
          catchUpRetryAttempt: 0,
          isPaginating: merged.hasMore,
          pendingLiveSnapshot: null,
          pendingLiveStage: null,
          stream: createCleanStreamHealth(state.stream.status),
        },
        {
          snapshot: nextSnapshot,
          messages: merged.materialized,
          ...(nextStage !== null ? { stage: nextStage } : {}),
          lastSeq: computeMaxSeq(merged.materialized, nextSnapshot.head, merged.contiguousSeq),
          hasMoreHistory: merged.hasMore,
        },
        { refresh: merged.hasMore ? 'paginating' : 'idle', refreshError: null },
      )
      const effects: SyncSessionEffect[] = [{ type: 'notify' }]
      if (nextSnapshot.head !== next.fetchedViewHead) {
        next = scheduleView(next, nextSnapshot.head, effects)
      }
      if (merged.materialized.length === 0) {
        next = scheduleGraphFallback(next, effects)
      }
      if (merged.hasMore) {
        effects.push({
          type: 'fetch_page',
          requestGeneration: next.requestGeneration,
          cursor: merged.nextCursor,
        })
      } else if (
        next.catchUpQueued ||
        (nextSnapshot.head > next.syncedHead && next.syncedHead > event.beforeSyncedHead)
      ) {
        next = triggerCatchUp(next, effects)
      }
      return { state: next, effects }
    }

    case 'catch_up_error':
      return applyRetryableError(state, event.error, { isCatchingUp: false })

    case 'view_done': {
      const pendingHead = state.pendingViewHead
      let next: SyncSessionState = {
        ...state,
        inFlightViewHead: null,
        pendingViewHead: null,
        ...(event.overview !== null ? { fetchedViewHead: event.head } : {}),
      }
      const effects: SyncSessionEffect[] = []
      if (event.overview !== null) {
        next = withUpdatedReadyData(next, { overview: event.overview })
        effects.push({ type: 'notify' })
      }
      if (pendingHead !== null) {
        next = scheduleView(next, pendingHead, effects, true)
      }
      return { state: next, effects }
    }

    case 'graph_ok':
      return {
        state: withUpdatedReadyData(state, { graph: event.graph }),
        effects: [{ type: 'notify' }],
      }

    case 'graph_error':
      return {
        state: withSyncedMeta(state, { refreshError: event.error }),
        effects: [{ type: 'notify' }],
      }
  }
}
