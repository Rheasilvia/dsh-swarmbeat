import type { StageArtifactView, StageSnapshot, SwarmProjectionSnapshot } from '@shared'
import {
  materializeMessages,
  mergeMessagesMap,
  needsCatchUpOnOpen,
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
} from '@client/state/board-sync/snapshot-projection'
import { buildErrorState, type BoardStreamHealth } from '@client/state/board-sync/sync-types'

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

function compareIsoTimestamps(left: string, right: string): number {
  const leftMs = Date.parse(left)
  const rightMs = Date.parse(right)
  if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
    return leftMs - rightMs
  }
  return left > right ? 1 : left < right ? -1 : 0
}

function isNewerStageArtifact(candidate: StageArtifactView, existing: StageArtifactView): boolean {
  if (candidate.revision !== existing.revision) {
    return candidate.revision > existing.revision
  }
  const timeCmp = compareIsoTimestamps(candidate.updatedAt, existing.updatedAt)
  if (timeCmp !== 0) return timeCmp > 0
  if (candidate.seq !== existing.seq) return candidate.seq > existing.seq
  if (candidate.explicit !== existing.explicit) return candidate.explicit === true
  return candidate.workspaceReleased && !existing.workspaceReleased
}

export function mergeStageSnapshots(current: StageSnapshot, incoming: StageSnapshot): StageSnapshot
export function mergeStageSnapshots(
  current: StageSnapshot | null,
  incoming: StageSnapshot | null,
): StageSnapshot | null
export function mergeStageSnapshots(
  current: StageSnapshot | null,
  incoming: StageSnapshot | null,
): StageSnapshot | null {
  if (current === null) return incoming
  if (incoming === null) return current
  if (current.stageVersion !== undefined && incoming.stageVersion !== undefined) {
    if (incoming.stageVersion < current.stageVersion) return current
    if (incoming.stageVersion > current.stageVersion) return incoming
    return incoming.head >= current.head ? incoming : current
  }
  if (incoming.stageVersion !== undefined) return incoming
  if (current.stageVersion !== undefined) return current
  const merged: StageArtifactView[] = [...current.artifacts]
  const indexById = new Map<string, number>()
  const indexByDedupeKey = new Map<string, number>()
  for (let idx = 0; idx < merged.length; idx += 1) {
    const item = merged[idx]!
    indexById.set(item.id, idx)
    indexByDedupeKey.set(item.dedupeKey, idx)
  }
  for (const candidate of incoming.artifacts) {
    const existingIndex = indexById.get(candidate.id) ?? indexByDedupeKey.get(candidate.dedupeKey)
    if (existingIndex === undefined) {
      const nextIndex = merged.length
      merged.push(candidate)
      indexById.set(candidate.id, nextIndex)
      indexByDedupeKey.set(candidate.dedupeKey, nextIndex)
      continue
    }
    const existing = merged[existingIndex]!
    if (isNewerStageArtifact(candidate, existing)) {
      merged[existingIndex] = candidate
      indexById.set(candidate.id, existingIndex)
      indexByDedupeKey.set(candidate.dedupeKey, existingIndex)
    }
  }
  return {
    swarmId: incoming.swarmId || current.swarmId,
    head: Math.max(current.head, incoming.head),
    artifacts: merged,
  }
}

function shouldRefreshViewOnSnapshot(
  prev: SwarmProjectionSnapshot,
  next: SwarmProjectionSnapshot,
): boolean {
  if (prev.finished !== next.finished || prev.round_start_seq !== next.round_start_seq) {
    return true
  }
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

function toLiveStreamHealth(stream: BoardStreamHealth): BoardStreamHealth {
  return {
    status: 'live',
    degraded: stream.degraded,
    malformedFrameCount: stream.malformedFrameCount,
    ...(stream.lastMalformedReason !== undefined
      ? { lastMalformedReason: stream.lastMalformedReason }
      : {}),
  }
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
        stream: toLiveStreamHealth(state.stream),
      }
      if (withLiveStream.publicState.status === 'error') {
        return resetForFreshFullLoad(withLiveStream, {
          bumpStreamGeneration: false,
          connectingStream: false,
        })
      }
      const next = withSyncedMeta(withLiveStream)
      const effects: SyncSessionEffect[] = [{ type: 'notify' }]
      if (wasReconnecting && next.publicState.status === 'ready') {
        if (needsCatchUpOnOpen(next)) {
          return {
            state: triggerCatchUp(
              { ...next, awaitingReconnectSnapshot: false, awaitingReconnectReplay: false },
              effects,
            ),
            effects,
          }
        }
        return {
          state: { ...next, awaitingReconnectSnapshot: true, awaitingReconnectReplay: false },
          effects,
        }
      }
      return { state: next, effects }
    }

    case 'stream_error': {
      const cleared: SyncSessionState = {
        ...state,
        awaitingReconnectSnapshot: false,
        awaitingReconnectReplay: false,
      }
      if (event.error?.terminal === true) {
        const status = event.error.status
        const terminalStream: BoardStreamHealth = {
          ...cleared.stream,
          status: 'idle',
          ...(status !== undefined ? { terminalStatus: status } : {}),
        }
        const syncError = {
          kind: 'http' as const,
          endpoint: 'snapshot' as const,
          status: status ?? 403,
          message: event.error.message ?? `HTTP ${String(status ?? 403)}`,
        }
        const nextState =
          cleared.publicState.status === 'loading'
            ? {
                ...cleared,
                stream: terminalStream,
                publicState: buildErrorState(
                  cleared.swarmId,
                  syncError,
                  terminalStream,
                  cleared.tabRequest,
                ),
              }
            : withSyncedMeta(
                { ...cleared, stream: terminalStream },
                cleared.publicState.status === 'ready'
                  ? { refresh: 'idle', refreshError: syncError }
                  : {},
              )
        return {
          state: nextState,
          effects: [{ type: 'cancel_catch_up_retry' }, { type: 'notify' }],
        }
      }
      return {
        state: withSyncedMeta({
          ...cleared,
          stream: { ...cleared.stream, status: 'reconnecting' },
        }),
        effects: [{ type: 'notify' }],
      }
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
          withLive.pendingLiveSnapshot === null ||
          incoming.head >= withLive.pendingLiveSnapshot.head
            ? incoming
            : withLive.pendingLiveSnapshot
        return {
          state: withSyncedMeta({ ...withLive, pendingLiveSnapshot }),
          effects: [{ type: 'notify' }],
        }
      }
      const current = withLive.publicState.data.snapshot
      const nextSnapshot = incoming.head >= current.head ? incoming : current
      const pendingLiveSnapshot = !withLive.isCatchingUp
        ? withLive.pendingLiveSnapshot
        : withLive.pendingLiveSnapshot === null ||
            incoming.head >= withLive.pendingLiveSnapshot.head
          ? incoming
          : withLive.pendingLiveSnapshot
      let next = withUpdatedReadyData(
        { ...withLive, pendingLiveSnapshot },
        {
          snapshot: nextSnapshot,
          lastSeq: Math.max(withLive.publicState.data.lastSeq, nextSnapshot.head),
        },
      )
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
      if (withLive.publicState.status === 'ready' && withLive.awaitingReconnectSnapshot) {
        if (nextSnapshot.head <= next.contiguousSeq && !needsCatchUpOnOpen(next)) {
          next = { ...next, awaitingReconnectSnapshot: false, awaitingReconnectReplay: false }
          return { state: next, effects }
        }
        next = { ...next, awaitingReconnectSnapshot: false, awaitingReconnectReplay: true }
        effects.push({ type: 'schedule_reconnect_check', streamGeneration: next.streamGeneration })
        return { state: next, effects }
      }
      if (withLive.awaitingReconnectReplay) {
        return { state: next, effects }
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
          state: withSyncedMeta({
            ...withLive,
            pendingLiveStage: mergeStageSnapshots(withLive.pendingLiveStage, event.stage),
          }),
          effects: [{ type: 'notify' }],
        }
      }
      return {
        state: withUpdatedReadyData(withLive, {
          stage: mergeStageSnapshots(withLive.publicState.data.stage, event.stage),
        }),
        effects: [{ type: 'notify' }],
      }
    }
  }
}
