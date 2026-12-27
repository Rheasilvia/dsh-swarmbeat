import { SwarmProjectionSnapshotSchema } from '@shared'
import {
  createMultiplexCoordinator,
  isSettledSwarmSnapshot,
  readSnapshotSettled,
} from '@client/state/board-sync/transport/multiplexer'
import { SwarmSyncSession } from './session.ts'
import { createFetchBoardTransport } from '@client/state/board-sync/transport/sse/client'
import {
  buildLoadingState,
  DEFAULT_BOARD_SYNC_MAX_SWARMS,
  DEFAULT_BOARD_SYNC_PAGE_LIMIT,
  IDLE_BOARD_SYNC_STATE,
  INITIAL_STREAM_HEALTH,
  type BoardSyncState,
  type BoardSyncStore,
  type BoardSyncStoreOptions,
  type BoardTransport,
} from './types.ts'

const MAX_UNSUBSCRIBED_SHELLS = 64

function needsRecoveryWake(session: SwarmSyncSession): boolean {
  if (session.listenerCount === 0) return false
  const state = session.publicState
  if (state.status === 'error') return true
  if (state.status === 'loading') return state.stream.status === 'reconnecting'
  if (state.status === 'ready') {
    return state.stream.status === 'reconnecting' || state.stream.terminalStatus !== undefined
  }
  return false
}

export function createBoardSyncStore(options: BoardSyncStoreOptions = {}): BoardSyncStore {
  const maxSwarms = options.maxSwarms ?? DEFAULT_BOARD_SYNC_MAX_SWARMS
  if (!Number.isInteger(maxSwarms) || maxSwarms < 1) {
    throw new RangeError(`Expected maxSwarms to be a positive integer, got: ${String(maxSwarms)}`)
  }
  const pageLimit = options.pageLimit ?? DEFAULT_BOARD_SYNC_PAGE_LIMIT
  if (!Number.isInteger(pageLimit) || pageLimit < 1) {
    throw new RangeError(`Expected pageLimit to be a positive integer, got: ${String(pageLimit)}`)
  }
  const lingerMs = options.lingerMs ?? 0

  const baseTransport = options.transport ?? createFetchBoardTransport()
  const coordinator = createMultiplexCoordinator({
    transport: baseTransport,
    ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
    ...(options.channelName !== undefined ? { channelName: options.channelName } : {}),
    ...(options.leaseMs !== undefined ? { leaseMs: options.leaseMs } : {}),
    ...(options.heartbeatMs !== undefined ? { heartbeatMs: options.heartbeatMs } : {}),
  })

  const sessionTransport: BoardTransport = {
    fetch: async (request, signal) => {
      const result = await baseTransport.fetch(request, signal)
      if (result.ok && request.endpoint === 'snapshot') {
        const parsed = SwarmProjectionSnapshotSchema.safeParse(result.payload)
        if (parsed.success) {
          if (coordinator.isMultiplexed) {
            coordinator.setSettled(request.swarmId, isSettledSwarmSnapshot(parsed.data))
          }
          options.onSnapshot?.(request.swarmId, parsed.data)
        } else if (coordinator.isMultiplexed) {
          const settled = readSnapshotSettled(result.payload)
          if (settled !== null) {
            coordinator.setSettled(request.swarmId, settled)
          }
        }
      }
      return result
    },
    subscribeEvents: (swarmId, observer) => coordinator.subscribeEvents(swarmId, observer),
  }

  const sessions = new Map<string, SwarmSyncSession>()
  const unsubscribedShells = new Map<string, BoardSyncState>()
  const lingerTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let tabNonce = 0
  let paused = false
  let disposed = false

  function cancelLinger(swarmId: string): boolean {
    const timer = lingerTimers.get(swarmId)
    if (timer === undefined) return false
    clearTimeout(timer)
    lingerTimers.delete(swarmId)
    return true
  }

  function touchLru(session: SwarmSyncSession): void {
    sessions.delete(session.swarmId)
    sessions.set(session.swarmId, session)
    unsubscribedShells.delete(session.swarmId)
  }

  function evictInactiveLru(protectedSwarmId?: string): void {
    for (const [id, candidate] of sessions) {
      if (sessions.size <= maxSwarms) break
      if (id === protectedSwarmId || candidate.listenerCount > 0) continue
      cancelLinger(id)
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
    const created = new SwarmSyncSession(swarmId, sessionTransport, pageLimit, (snapshot) => {
      if (coordinator.isMultiplexed) {
        coordinator.setSettled(swarmId, isSettledSwarmSnapshot(snapshot))
      }
      options.onSnapshot?.(swarmId, snapshot)
    })
    if (paused) created.setPaused(true)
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
      const wasLingering = cancelLinger(swarmId)
      const session = getOrCreateSession(swarmId)
      const wasEmpty = session.addListener(listener)
      if (wasEmpty && !wasLingering) {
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
        if (!isNowEmpty) return
        if (lingerMs > 0) {
          cancelLinger(swarmId)
          const timer = setTimeout(() => {
            lingerTimers.delete(swarmId)
            if (disposed || session.listenerCount > 0) return
            session.stop()
            evictInactiveLru()
          }, lingerMs)
          lingerTimers.set(swarmId, timer)
          evictInactiveLru()
          return
        }
        session.stop()
        evictInactiveLru()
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

    setSettled(swarmId, settled) {
      if (disposed) return
      coordinator.setSettled(swarmId, settled)
    },

    setPaused(nextPaused) {
      paused = nextPaused
      coordinator.setPaused(nextPaused)
      for (const session of sessions.values()) {
        session.setPaused(nextPaused)
      }
    },

    probeNow(force = false, recoveryOnly = false) {
      let wake = force
      if (!wake) {
        for (const session of sessions.values()) {
          if (needsRecoveryWake(session)) {
            wake = true
            break
          }
        }
      }
      if (recoveryOnly && !wake) return
      coordinator.probeNow(wake)
    },

    dispose() {
      if (disposed) return
      disposed = true
      for (const timer of lingerTimers.values()) {
        clearTimeout(timer)
      }
      lingerTimers.clear()
      coordinator.dispose()
      for (const session of sessions.values()) {
        session.dispose()
      }
      sessions.clear()
      unsubscribedShells.clear()
    },
  }
}
