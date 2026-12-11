import { useCallback, useSyncExternalStore } from 'react'
import { buildReadyState, computeMaxSeq, EMPTY_GRAPH } from '@client/state/board-sync/protocol'
import type {
  BoardOverviewState,
  BoardStreamHealth,
  BoardSyncState,
  BoardSyncStore,
  StaticBoardSyncInput,
} from '@client/state/board-sync/types'

export function useBoardSync(store: BoardSyncStore, swarmId: string | null): BoardSyncState {
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(swarmId, listener),
    [store, swarmId],
  )
  const getSnapshot = useCallback(() => store.getSnapshot(swarmId), [store, swarmId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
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
      lastSeq: computeMaxSeq(input.messages, input.snapshot.head),
      hasMoreHistory: false,
    },
    stream,
    input.refresh ?? 'idle',
    input.refreshError,
    input.tabRequest,
  )
}
