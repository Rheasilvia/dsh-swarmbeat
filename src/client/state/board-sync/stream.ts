import type { SwarmProjectionSnapshot } from '@shared'
import {
  materializeMessages,
  mergeMessagesMap,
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
} from './model.ts'

export type StreamSessionEvent = Extract<
  SyncSessionEvent,
  {
    readonly type:
      | 'stream_open'
      | 'stream_error'
      | 'stream_degraded'
      | 'stream_snapshot'
      | 'stream_message'
      | 'stream_stage'
  }
>

function shouldRefreshViewOnSnapshot(
  prev: SwarmProjectionSnapshot,
  next: SwarmProjectionSnapshot,
): boolean {
  if (prev.finished !== next.finished) return true
  for (const member of next.members) {
    if (member.role !== 'narrator') continue
    const before = prev.members.find((item) => item.name === member.name)
    if (
      before === undefined ||
      before.state !== member.state ||
      before.parked_on !== member.parked_on ||
      before.read !== member.read
    ) {
      return true
    }
  }
  return false
}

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
      next = scheduleView(
        next,
        nextSnapshot.head,
        effects,
        shouldRefreshViewOnSnapshot(current, nextSnapshot),
      )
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

    case 'stream_stage': {
      const withLive: SyncSessionState = {
        ...state,
        stream: { ...state.stream, status: 'live' },
      }
      if (withLive.publicState.status !== 'ready') {
        return {
          state: withSyncedMeta({ ...withLive, pendingLiveStage: event.stage }),
          effects: [{ type: 'notify' }],
        }
      }
      return {
        state: withUpdatedReadyData(withLive, { stage: event.stage }),
        effects: [{ type: 'notify' }],
      }
    }
  }
}
