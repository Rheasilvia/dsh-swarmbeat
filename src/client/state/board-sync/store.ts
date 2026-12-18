import { SwarmSyncSession } from './session.ts'
import { createFetchBoardTransport } from './transport.ts'
import {
  buildLoadingState,
  DEFAULT_BOARD_SYNC_MAX_SWARMS,
  DEFAULT_BOARD_SYNC_PAGE_LIMIT,
  IDLE_BOARD_SYNC_STATE,
  INITIAL_STREAM_HEALTH,
  type BoardSyncState,
  type BoardSyncStore,
  type BoardSyncStoreOptions,
} from './types.ts'

const MAX_UNSUBSCRIBED_SHELLS = 64

export function createBoardSyncStore(options: BoardSyncStoreOptions = {}): BoardSyncStore {
  const maxSwarms = options.maxSwarms ?? DEFAULT_BOARD_SYNC_MAX_SWARMS
  if (!Number.isInteger(maxSwarms) || maxSwarms < 1) {
    throw new RangeError(`Expected maxSwarms to be a positive integer, got: ${String(maxSwarms)}`)
  }
  const pageLimit = options.pageLimit ?? DEFAULT_BOARD_SYNC_PAGE_LIMIT
  if (!Number.isInteger(pageLimit) || pageLimit < 1) {
    throw new RangeError(`Expected pageLimit to be a positive integer, got: ${String(pageLimit)}`)
  }

  const transport = options.transport ?? createFetchBoardTransport()
  const sessions = new Map<string, SwarmSyncSession>()
  const unsubscribedShells = new Map<string, BoardSyncState>()
  let tabNonce = 0
  let disposed = false

  function touchLru(session: SwarmSyncSession): void {
    sessions.delete(session.swarmId)
    sessions.set(session.swarmId, session)
    unsubscribedShells.delete(session.swarmId)
  }

  function evictInactiveLru(protectedSwarmId?: string): void {
    for (const [id, candidate] of sessions) {
      if (sessions.size <= maxSwarms) break
      if (id === protectedSwarmId || candidate.listenerCount > 0) continue
      candidate.dispose()
      sessions.delete(id)
    }
  }

  function getOrCreateSession(swarmId: string): SwarmSyncSession {
    const existing = sessions.get(swarmId)
    if (existing !== undefined) {
      touchLru(existing)
      return existing
    }
    const created = new SwarmSyncSession(swarmId, transport, pageLimit)
    sessions.set(swarmId, created)
    unsubscribedShells.delete(swarmId)
    evictInactiveLru(swarmId)
    return created
  }

  return {
    getSnapshot(swarmId) {
      if (swarmId === null) return IDLE_BOARD_SYNC_STATE
      const session = sessions.get(swarmId)
      if (session !== undefined) return session.publicState
      const cachedShell = unsubscribedShells.get(swarmId)
      if (cachedShell !== undefined) return cachedShell
      if (unsubscribedShells.size >= MAX_UNSUBSCRIBED_SHELLS) {
        const oldestKey = unsubscribedShells.keys().next().value
        if (oldestKey !== undefined) {
          unsubscribedShells.delete(oldestKey)
        }
      }
      const createdShell = buildLoadingState(swarmId, INITIAL_STREAM_HEALTH)
      unsubscribedShells.set(swarmId, createdShell)
      return createdShell
    },

    subscribe(swarmId, listener) {
      if (disposed || swarmId === null) {
        return () => {}
      }
      const session = getOrCreateSession(swarmId)
      const wasEmpty = session.addListener(listener)
      if (wasEmpty) {
        session.dispatch({
          type: 'start_sync',
          forceFull: session.publicState.status !== 'ready',
        })
      }
      let unsubscribed = false
      return () => {
        if (unsubscribed) return
        unsubscribed = true
        const isNowEmpty = session.removeListener(listener)
        if (isNowEmpty) {
          session.stop()
          evictInactiveLru()
        }
      }
    },

    requestTab(swarmId, tab = 'overview', artifactId) {
      if (disposed) return
      const session = getOrCreateSession(swarmId)
      tabNonce += 1
      session.dispatch({
        type: 'request_tab',
        tab,
        nonce: tabNonce,
        ...(artifactId !== undefined ? { artifactId } : {}),
      })
    },

    retry(swarmId) {
      if (disposed || swarmId === null) return
      const session = getOrCreateSession(swarmId)
      session.dispatch({ type: 'retry', hasListeners: session.listenerCount > 0 })
    },

    dispose() {
      if (disposed) return
      disposed = true
      for (const session of sessions.values()) {
        session.dispose()
      }
      sessions.clear()
      unsubscribedShells.clear()
    },
  }
}
