import { useCallback, useSyncExternalStore } from 'react'
import type { BoardSyncState, BoardSyncStore } from '@client/state/board-sync'

export function useBoardSync(store: BoardSyncStore, swarmId: string | null): BoardSyncState {
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(swarmId, listener),
    [store, swarmId],
  )
  const getSnapshot = useCallback(() => store.getSnapshot(swarmId), [store, swarmId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
