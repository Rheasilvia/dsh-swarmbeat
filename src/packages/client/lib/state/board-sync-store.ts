import { createBoardSyncLoader } from './board-sync-loader.ts'
import {
  buildErrorState,
  buildLoadingState,
  buildReadyState,
  createCleanStreamHealth,
  INITIAL_STREAM_HEALTH,
  MAX_UNSUBSCRIBED_SHELLS,
  type BoardSyncEntryRuntime,
  type BoardSyncStateMetaPatch,
  type InternalSwarmEntry,
} from './board-sync-protocol.ts'
import { createBoardSyncStreamController } from './board-sync-stream.ts'
import {
  DEFAULT_BOARD_SYNC_MAX_SWARMS,
  DEFAULT_BOARD_SYNC_PAGE_LIMIT,
  IDLE_BOARD_SYNC_STATE,
  type BoardReadyData,
  type BoardSyncError,
  type BoardSyncState,
  type BoardSyncStore,
  type BoardSyncStoreOptions,
} from './board-sync-types.ts'
import { createFetchBoardTransport } from './board-transport.ts'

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
  const entries = new Map<string, InternalSwarmEntry>()
  const unsubscribedShells = new Map<string, BoardSyncState>()
  let tabNonce = 0
  let disposed = false

  function notify(entry: InternalSwarmEntry): void {
    for (const listener of [...entry.listeners]) {
      listener()
    }
  }

  function touchLru(entry: InternalSwarmEntry): void {
    entries.delete(entry.swarmId)
    entries.set(entry.swarmId, entry)
    unsubscribedShells.delete(entry.swarmId)
  }

  function evictInactiveLru(protectedSwarmId?: string): void {
    for (const [id, candidate] of entries) {
      if (entries.size <= maxSwarms) break
      if (id === protectedSwarmId || candidate.listeners.size > 0) continue
      candidate.disposed = true
      candidate.generation += 1
      candidate.abortController?.abort()
      candidate.abortController = null
      candidate.streamUnsub?.()
      candidate.streamUnsub = null
      entries.delete(id)
    }
  }

  function getOrCreateEntry(swarmId: string): InternalSwarmEntry {
    const existing = entries.get(swarmId)
    if (existing !== undefined) {
      touchLru(existing)
      return existing
    }
    const created: InternalSwarmEntry = {
      swarmId,
      listeners: new Set(),
      messagesBySeq: new Map(),
      generation: 0,
      abortController: null,
      streamUnsub: null,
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
    entries.set(swarmId, created)
    unsubscribedShells.delete(swarmId)
    evictInactiveLru(swarmId)
    return created
  }

  function isActiveGeneration(entry: InternalSwarmEntry, generation: number): boolean {
    return !disposed && !entry.disposed && entry.generation === generation
  }

  function buildNextReadyState(
    entry: InternalSwarmEntry,
    data: BoardReadyData,
    optionsPatch: BoardSyncStateMetaPatch = {},
  ): BoardSyncState {
    const currentRefresh = entry.publicState.status === 'ready' ? entry.publicState.refresh : 'idle'
    const currentRefreshError =
      entry.publicState.status === 'ready' ? entry.publicState.refreshError : undefined
    const nextRefresh = optionsPatch.refresh ?? currentRefresh
    const nextRefreshError =
      optionsPatch.refreshError === null
        ? undefined
        : (optionsPatch.refreshError ?? currentRefreshError)
    return buildReadyState(
      entry.swarmId,
      data,
      entry.stream,
      nextRefresh,
      nextRefreshError,
      entry.tabRequest,
    )
  }

  function syncPublicStateWithCurrentMeta(
    entry: InternalSwarmEntry,
    overrides: BoardSyncStateMetaPatch = {},
  ): void {
    if (entry.publicState.status === 'loading') {
      entry.publicState = buildLoadingState(entry.swarmId, entry.stream, entry.tabRequest)
      return
    }
    if (entry.publicState.status === 'error') {
      entry.publicState = buildErrorState(
        entry.swarmId,
        entry.publicState.error,
        entry.stream,
        entry.tabRequest,
      )
      return
    }
    if (entry.publicState.status === 'ready') {
      entry.publicState = buildNextReadyState(entry, entry.publicState.data, overrides)
    }
  }

  function updateReadyData(
    entry: InternalSwarmEntry,
    patch: Partial<BoardReadyData>,
    optionsPatch: BoardSyncStateMetaPatch = {},
  ): void {
    if (entry.publicState.status !== 'ready') return
    entry.publicState = buildNextReadyState(
      entry,
      { ...entry.publicState.data, ...patch },
      optionsPatch,
    )
    notify(entry)
  }

  function handleBackgroundError(entry: InternalSwarmEntry, error: BoardSyncError): void {
    syncPublicStateWithCurrentMeta(entry, { refresh: 'idle', refreshError: error })
    notify(entry)
  }

  function handleInitialError(entry: InternalSwarmEntry, error: BoardSyncError): void {
    entry.publicState = buildErrorState(entry.swarmId, error, entry.stream, entry.tabRequest)
    notify(entry)
  }

  const runtime: BoardSyncEntryRuntime = {
    transport,
    pageLimit,
    isActiveGeneration,
    notify,
    syncPublicStateWithCurrentMeta,
    updateReadyData,
    handleBackgroundError,
    handleInitialError,
  }

  const loader = createBoardSyncLoader(runtime)
  const streamController = createBoardSyncStreamController({
    transport,
    isActiveGeneration,
    notify,
    syncPublicStateWithCurrentMeta,
    updateReadyData,
    scheduleViewForHead: loader.scheduleViewForHead,
    scheduleGraphFallback: loader.scheduleGraphFallback,
    runCatchUp: loader.runCatchUp,
    startFullLoad: loader.startFullLoad,
  })

  function startEntrySync(entry: InternalSwarmEntry, forceFull: boolean): void {
    entry.generation += 1
    const generation = entry.generation
    entry.abortController?.abort()
    const controller = new AbortController()
    entry.abortController = controller
    entry.isPaginating = false
    entry.isCatchingUp = false
    entry.catchUpQueued = false
    entry.pendingLiveSnapshot = null
    entry.graphFallbackRequested = false

    const isFreshFullLoad = forceFull || entry.publicState.status !== 'ready'
    if (isFreshFullLoad) {
      entry.messagesBySeq.clear()
      entry.contiguousSeq = 0
      entry.syncedHead = 0
      entry.highestLiveSeq = 0
      entry.fetchedViewHead = null
      entry.inFlightViewHead = null
      entry.pendingViewHead = null
      entry.publicState = buildLoadingState(entry.swarmId, entry.stream, entry.tabRequest)
      notify(entry)
    }

    streamController.openStreamForEntry(entry, generation, controller.signal)

    if (!isFreshFullLoad) {
      void loader.runCatchUp(entry, generation, controller.signal)
      return
    }

    void loader.startFullLoad(entry, generation, controller.signal)
  }

  function stopEntrySync(entry: InternalSwarmEntry): void {
    entry.generation += 1
    entry.abortController?.abort()
    entry.abortController = null
    entry.streamUnsub?.()
    entry.streamUnsub = null
    entry.isPaginating = false
    entry.isCatchingUp = false
    entry.catchUpQueued = false
    entry.inFlightViewHead = null
    entry.pendingViewHead = null
    entry.pendingLiveSnapshot = null
    entry.stream = {
      ...entry.stream,
      status: 'idle',
    }
    syncPublicStateWithCurrentMeta(entry, { refresh: 'idle' })
  }

  return {
    getSnapshot(swarmId) {
      if (swarmId === null) return IDLE_BOARD_SYNC_STATE
      const entry = entries.get(swarmId)
      if (entry !== undefined) return entry.publicState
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
      const entry = getOrCreateEntry(swarmId)
      const prevCount = entry.listeners.size
      entry.listeners.add(listener)
      if (prevCount === 0) {
        startEntrySync(entry, entry.publicState.status !== 'ready')
      }
      let unsubscribed = false
      return () => {
        if (unsubscribed) return
        unsubscribed = true
        entry.listeners.delete(listener)
        if (entry.listeners.size === 0) {
          stopEntrySync(entry)
          evictInactiveLru()
        }
      }
    },

    requestTab(swarmId, tab = 'board') {
      if (disposed) return
      const entry = getOrCreateEntry(swarmId)
      tabNonce += 1
      entry.tabRequest = { tab, nonce: tabNonce }
      syncPublicStateWithCurrentMeta(entry)
      notify(entry)
    },

    retry(swarmId) {
      if (disposed || swarmId === null) return
      const entry = getOrCreateEntry(swarmId)
      entry.stream = createCleanStreamHealth(entry.stream.status)
      entry.fetchedViewHead = null
      entry.inFlightViewHead = null
      entry.pendingViewHead = null
      syncPublicStateWithCurrentMeta(entry, { refreshError: null })
      if (entry.listeners.size > 0) {
        startEntrySync(entry, entry.publicState.status !== 'ready')
      } else {
        notify(entry)
      }
    },

    dispose() {
      if (disposed) return
      disposed = true
      for (const entry of entries.values()) {
        stopEntrySync(entry)
        entry.disposed = true
        entry.listeners.clear()
      }
      entries.clear()
      unsubscribedShells.clear()
    },
  }
}
