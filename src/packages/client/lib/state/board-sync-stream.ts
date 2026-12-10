import { SwarmSseFrameSchema } from '#protocol'
import {
  buildLoadingState,
  formatZodIssue,
  materializeMessages,
  mergeEntryMessages,
  type BoardSyncEntryRuntime,
  type InternalSwarmEntry,
} from './board-sync-protocol.ts'

export interface BoardSyncStreamRuntime {
  readonly transport: BoardSyncEntryRuntime['transport']
  readonly isActiveGeneration: (entry: InternalSwarmEntry, generation: number) => boolean
  readonly notify: (entry: InternalSwarmEntry) => void
  readonly syncPublicStateWithCurrentMeta: BoardSyncEntryRuntime['syncPublicStateWithCurrentMeta']
  readonly updateReadyData: BoardSyncEntryRuntime['updateReadyData']
  readonly scheduleViewForHead: (
    entry: InternalSwarmEntry,
    generation: number,
    head: number,
    signal: AbortSignal,
  ) => void
  readonly scheduleGraphFallback: (
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ) => void
  readonly runCatchUp: (
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ) => Promise<void>
  readonly startFullLoad: (
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ) => Promise<void>
}

export interface BoardSyncStreamController {
  readonly openStreamForEntry: (
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ) => void
}

export function createBoardSyncStreamController(
  runtime: BoardSyncStreamRuntime,
): BoardSyncStreamController {
  const {
    transport,
    isActiveGeneration,
    notify,
    syncPublicStateWithCurrentMeta,
    updateReadyData,
    scheduleViewForHead,
    scheduleGraphFallback,
    runCatchUp,
    startFullLoad,
  } = runtime

  function markStreamDegraded(entry: InternalSwarmEntry, reason: string): void {
    entry.stream = {
      status: entry.stream.status === 'idle' ? 'live' : entry.stream.status,
      degraded: true,
      malformedFrameCount: entry.stream.malformedFrameCount + 1,
      lastMalformedReason: reason,
    }
    syncPublicStateWithCurrentMeta(entry)
    notify(entry)
  }

  function openStreamForEntry(
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ): void {
    entry.streamUnsub?.()
    entry.stream = {
      ...entry.stream,
      status: 'connecting',
    }
    syncPublicStateWithCurrentMeta(entry)
    entry.streamUnsub = transport.subscribeEvents(entry.swarmId, {
      onOpen() {
        if (!isActiveGeneration(entry, generation)) return
        const wasReconnecting = entry.stream.status === 'reconnecting'
        entry.stream = {
          ...entry.stream,
          status: 'live',
        }
        syncPublicStateWithCurrentMeta(entry)
        notify(entry)
        if (wasReconnecting) {
          if (entry.publicState.status === 'ready') {
            void runCatchUp(entry, generation, signal)
          } else if (entry.publicState.status === 'error') {
            entry.publicState = buildLoadingState(entry.swarmId, entry.stream, entry.tabRequest)
            notify(entry)
            void startFullLoad(entry, generation, signal)
          }
        }
      },

      onFrame(event, rawData) {
        if (!isActiveGeneration(entry, generation)) return
        let parsedJson: unknown
        try {
          parsedJson = JSON.parse(rawData)
        } catch (error: unknown) {
          markStreamDegraded(
            entry,
            error instanceof Error ? error.message : 'Invalid JSON in SSE frame',
          )
          return
        }
        const frame = SwarmSseFrameSchema.safeParse({ event, data: parsedJson })
        if (!frame.success) {
          markStreamDegraded(entry, formatZodIssue(frame.error))
          return
        }

        entry.stream = {
          ...entry.stream,
          status: 'live',
        }

        if (frame.data.event === 'snapshot') {
          const incoming = frame.data.data
          if (entry.publicState.status !== 'ready') {
            if (
              entry.pendingLiveSnapshot === null ||
              incoming.head > entry.pendingLiveSnapshot.head
            ) {
              entry.pendingLiveSnapshot = incoming
            }
            syncPublicStateWithCurrentMeta(entry)
            notify(entry)
            return
          }
          const current = entry.publicState.data.snapshot
          const nextSnapshot = incoming.head >= current.head ? incoming : current
          updateReadyData(entry, {
            snapshot: nextSnapshot,
            lastSeq: Math.max(entry.publicState.data.lastSeq, nextSnapshot.head),
          })
          scheduleViewForHead(entry, generation, nextSnapshot.head, signal)
          if (entry.publicState.data.messages.length === 0) {
            scheduleGraphFallback(entry, generation, signal)
          }
          if (nextSnapshot.head > entry.syncedHead && !entry.isPaginating && !entry.isCatchingUp) {
            void runCatchUp(entry, generation, signal)
          }
          return
        }

        const msg = frame.data.data
        mergeEntryMessages(entry, [msg])
        if (msg.seq > entry.highestLiveSeq) {
          entry.highestLiveSeq = msg.seq
        }
        let gapDetected = false
        if (!entry.isPaginating) {
          if (msg.seq <= entry.contiguousSeq + 1) {
            entry.contiguousSeq = Math.max(entry.contiguousSeq, msg.seq)
          } else {
            gapDetected = true
          }
          entry.syncedHead = Math.max(entry.syncedHead, msg.seq)
        }
        if (entry.publicState.status === 'ready') {
          const materialized = materializeMessages(entry.messagesBySeq)
          updateReadyData(entry, {
            messages: materialized,
            lastSeq: Math.max(entry.publicState.data.lastSeq, msg.seq),
          })
          if (gapDetected) {
            void runCatchUp(entry, generation, signal)
          }
        } else {
          syncPublicStateWithCurrentMeta(entry)
          notify(entry)
        }
      },

      onError() {
        if (!isActiveGeneration(entry, generation)) return
        entry.stream = {
          ...entry.stream,
          status: 'reconnecting',
        }
        syncPublicStateWithCurrentMeta(entry)
        notify(entry)
      },
    })
  }

  return {
    openStreamForEntry,
  }
}
