import {
  createLeaderChannel,
  type LeaderChannel,
} from '@client/state/board-sync/transport/leader/channel'
import { isValidMultiplexedEventId } from '@client/state/board-sync/transport/sse/parser'
import type {
  BoardStreamErrorInfo,
  BoardStreamObserver,
  BoardTransport,
} from '@client/state/board-sync/types'

export const MULTIPLEX_DEBOUNCE_MS = 80
export const PROBE_SILENCE_MS = 20_000

export interface MultiplexCoordinatorOptions {
  readonly transport: BoardTransport
  readonly debounceMs?: number
  readonly channelName?: string | null
  readonly leaseMs?: number
  readonly heartbeatMs?: number
}

export interface MultiplexCoordinator {
  readonly isMultiplexed: boolean
  subscribeEvents(swarmId: string, observer: BoardStreamObserver): () => void
  setSettled(swarmId: string, settled: boolean): void
  setPaused(paused: boolean): void
  probeNow(force?: boolean): void
  dispose(): void
}

export const isSettledSwarmSnapshot = (snapshot: {
  readonly finished: boolean
  readonly counts: { readonly working: number }
}): boolean => snapshot.finished && snapshot.counts.working === 0

export function readSnapshotSettled(payload: unknown): boolean | null {
  if (typeof payload !== 'object' || payload === null) return null
  const record = payload as Record<string, unknown>
  const counts = record['counts']
  if (typeof record['finished'] !== 'boolean' || typeof counts !== 'object' || counts === null) {
    return null
  }
  const working = (counts as Record<string, unknown>)['working']
  return typeof working === 'number' ? record['finished'] && working === 0 : null
}

function parseEventSeq(id: string | undefined, swarmId: string): number {
  if (!isValidMultiplexedEventId(id, swarmId)) return 0
  const seq = Number(id.slice(swarmId.length + 1))
  return Number.isSafeInteger(seq) && seq > 0 ? seq : 0
}

export function createMultiplexCoordinator(
  options: MultiplexCoordinatorOptions,
): MultiplexCoordinator {
  const { transport } = options
  const debounceMs = options.debounceMs ?? MULTIPLEX_DEBOUNCE_MS
  const observersBySwarm = new Map<string, Set<BoardStreamObserver>>()
  const settledSwarms = new Set<string>()
  const cursorsBySwarm = new Map<string, number>()
  const directSubscriptions = new Map<string, () => void>()
  const subscribeMultiplexed = transport.subscribeMultiplexed?.bind(transport)
  const isMultiplexed = subscribeMultiplexed !== undefined

  let isDisposed = false
  let isPaused = false
  let isOpen = false
  let hasError = false
  let isTerminal = false
  let lastActivityAt = 0
  let activeKey = ''
  let activeUnsub: (() => void) | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let isMicrotaskQueued = false
  let leaderChannel: LeaderChannel | null = null

  const clearDebounce = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  const closeMultiplexStream = (): void => {
    clearDebounce()
    activeUnsub?.()
    activeUnsub = null
    activeKey = ''
    isOpen = false
    hasError = false
  }

  const localSwarmIds = (): string[] =>
    [...observersBySwarm]
      .filter(([swarmId, observers]) => observers.size > 0 && !settledSwarms.has(swarmId))
      .map(([swarmId]) => swarmId)
      .sort()

  const unionSwarmIds = (): string[] =>
    [
      ...new Set([...localSwarmIds(), ...(leaderChannel?.lead() ? leaderChannel.pIds() : [])]),
    ].sort()

  const getCursors = (swarmIds: readonly string[]): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const swarmId of swarmIds) {
      let highest = Math.max(cursorsBySwarm.get(swarmId) ?? 0, leaderChannel?.pCur(swarmId) ?? 0)
      for (const observer of observersBySwarm.get(swarmId) ?? []) {
        highest = Math.max(highest, parseEventSeq(observer.getLastEventId?.(), swarmId))
      }
      if (highest > 0) out[swarmId] = highest
    }
    return out
  }

  const notifyLiveObservers = (callback: (observer: BoardStreamObserver) => void): void => {
    for (const [swarmId, observers] of observersBySwarm) {
      if (!settledSwarms.has(swarmId)) {
        for (const observer of [...observers]) callback(observer)
      }
    }
  }

  const handleOpen = (isRelayed: boolean): void => {
    isOpen = true
    hasError = false
    isTerminal = false
    lastActivityAt = Date.now()
    if (!isRelayed) leaderChannel?.relay({ t: 'o' })
    notifyLiveObservers((observer) => observer.onOpen())
  }

  const handleFrame = (
    swarmId: string,
    event: string,
    data: string,
    id: string | undefined,
    isRelayed: boolean,
  ): void => {
    lastActivityAt = Date.now()
    if (event === 'message') {
      const seq = parseEventSeq(id, swarmId)
      if (seq > (cursorsBySwarm.get(swarmId) ?? 0)) cursorsBySwarm.set(swarmId, seq)
    }
    if (!isRelayed) {
      leaderChannel?.relay({
        t: 'f',
        s: swarmId,
        e: event,
        d: data,
        ...(id !== undefined ? { i: id } : {}),
      })
    }
    if (settledSwarms.has(swarmId)) return
    for (const observer of [...(observersBySwarm.get(swarmId) ?? [])]) {
      observer.onFrame(event, data, id)
    }
    if (event === 'snapshot') {
      try {
        if (readSnapshotSettled(JSON.parse(data)) === true) setSettled(swarmId, true)
      } catch {
        return
      }
    }
  }

  const handleError = (error: BoardStreamErrorInfo | undefined, isRelayed: boolean): void => {
    isOpen = false
    hasError = true
    if (error?.terminal) isTerminal = true
    if (!isRelayed) {
      leaderChannel?.relay({ t: 'e', ...(error !== undefined ? { x: error } : {}) })
    }
    notifyLiveObservers((observer) => observer.onError(error))
  }

  const openNow = (swarmIds: readonly string[]): void => {
    if (
      isDisposed ||
      isPaused ||
      !subscribeMultiplexed ||
      (leaderChannel !== null && !leaderChannel.lead())
    ) {
      return
    }
    closeMultiplexStream()
    if (swarmIds.length === 0) return
    activeKey = swarmIds.join(',')
    isTerminal = false
    hasError = false
    lastActivityAt = Date.now()
    activeUnsub = subscribeMultiplexed(swarmIds, {
      onOpen: () => handleOpen(false),
      onActivity: () => {
        lastActivityAt = Date.now()
      },
      onFrame: (swarmId, event, data, id) => handleFrame(swarmId, event, data, id, false),
      onError: (error) => handleError(error, false),
      getLastEventId: () => {
        const cursors = getCursors(swarmIds)
        return (
          swarmIds
            .filter((swarmId) => cursors[swarmId])
            .map((swarmId) => `${swarmId}:${String(cursors[swarmId])}`)
            .join(',') || undefined
        )
      },
      hasReadyState: () =>
        swarmIds.some((swarmId) =>
          [...(observersBySwarm.get(swarmId) ?? [])].some((observer) => observer.hasReadyState?.()),
        ),
    })
  }

  const applyStreamSet = (): void => {
    if (isDisposed || isPaused || (leaderChannel !== null && !leaderChannel.lead())) return
    const swarmIds = unionSwarmIds()
    if (swarmIds.length === 0) {
      closeMultiplexStream()
      leaderChannel?.sync(true)
    } else if (swarmIds.join(',') !== activeKey || isTerminal) {
      openNow(swarmIds)
    }
  }

  const reconcile = (immediate: boolean): void => {
    if (isDisposed || !isMultiplexed) return
    leaderChannel?.sync(false)
    if (isPaused || (leaderChannel !== null && !leaderChannel.lead())) {
      closeMultiplexStream()
      return
    }
    const swarmIds = unionSwarmIds()
    if (swarmIds.length > 0 && swarmIds.join(',') === activeKey && !isTerminal) {
      clearDebounce()
      return
    }
    if (immediate || (swarmIds.length === 0 && !activeKey)) {
      applyStreamSet()
      return
    }
    if (!activeKey) {
      if (!isMicrotaskQueued) {
        isMicrotaskQueued = true
        queueMicrotask(() => {
          isMicrotaskQueued = false
          if (!activeKey) applyStreamSet()
        })
      }
      return
    }
    clearDebounce()
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      applyStreamSet()
    }, debounceMs)
  }

  const syncDirect = (swarmId: string): void => {
    const observers = observersBySwarm.get(swarmId)
    const shouldSubscribe =
      !isDisposed && !isPaused && !settledSwarms.has(swarmId) && (observers?.size ?? 0) > 0
    const existingUnsub = directSubscriptions.get(swarmId)
    if (!shouldSubscribe) {
      if (existingUnsub) {
        directSubscriptions.delete(swarmId)
        existingUnsub()
      }
      return
    }
    if (existingUnsub) return
    const firstObserver = observers?.values().next().value
    if (!firstObserver) return
    directSubscriptions.set(
      swarmId,
      transport.subscribeEvents(swarmId, {
        onOpen: () => [...(observersBySwarm.get(swarmId) ?? [])].forEach((obs) => obs.onOpen()),
        onFrame: (event, data, id) =>
          [...(observersBySwarm.get(swarmId) ?? [])].forEach((obs) => obs.onFrame(event, data, id)),
        onError: (error) =>
          [...(observersBySwarm.get(swarmId) ?? [])].forEach((obs) => obs.onError(error)),
        getLastEventId: () => firstObserver.getLastEventId?.(),
        hasReadyState: () => firstObserver.hasReadyState?.() ?? false,
      }),
    )
  }

  const setSettled = (swarmId: string, nextSettled: boolean): void => {
    if (isDisposed || nextSettled === settledSwarms.has(swarmId)) return
    if (nextSettled) settledSwarms.add(swarmId)
    else settledSwarms.delete(swarmId)
    if (isMultiplexed) reconcile(false)
    else syncDirect(swarmId)
  }

  const probeNow = (force = false): void => {
    if (isDisposed || isPaused) return
    if (!isMultiplexed) {
      if (force) {
        for (const [swarmId, unsubscribe] of [...directSubscriptions]) {
          directSubscriptions.delete(swarmId)
          unsubscribe()
          syncDirect(swarmId)
        }
      }
      return
    }
    if (leaderChannel !== null && !leaderChannel.lead()) {
      leaderChannel.relay({ t: 'p', f: force })
      return
    }
    const swarmIds = unionSwarmIds()
    if (swarmIds.length === 0) return
    const isConnecting = activeUnsub !== null && !isOpen && !hasError
    const isStaleOpen = isOpen && Date.now() - lastActivityAt > PROBE_SILENCE_MS
    if (force || (!isConnecting && !isOpen) || isStaleOpen) {
      openNow(swarmIds)
    }
  }

  if (isMultiplexed) {
    leaderChannel = createLeaderChannel({
      ...(options.channelName !== undefined ? { ch: options.channelName } : {}),
      elMs: debounceMs,
      ...(options.heartbeatMs !== undefined ? { hbMs: options.heartbeatMs } : {}),
      ...(options.leaseMs !== undefined ? { lsMs: options.leaseMs } : {}),
      local: () => {
        const swarmIds = localSwarmIds()
        return { ids: swarmIds, cur: getCursors(swarmIds) }
      },
      h: {
        role: (isLeader) => {
          if (!isDisposed && isLeader) reconcile(true)
          else closeMultiplexStream()
        },
        peers: () => {
          if (!isDisposed && leaderChannel?.lead()) reconcile(false)
        },
        open: () => handleOpen(true),
        frame: (swarmId, event, data, id) => handleFrame(swarmId, event, data, id, true),
        err: (error) => handleError(error, true),
        probe: probeNow,
      },
    })
  }

  return {
    isMultiplexed,
    subscribeEvents(swarmId, observer) {
      if (isDisposed) return () => {}
      const observers = observersBySwarm.get(swarmId) ?? new Set<BoardStreamObserver>()
      observers.add(observer)
      observersBySwarm.set(swarmId, observers)
      isTerminal = false
      if (isMultiplexed) {
        if (leaderChannel !== null && !leaderChannel.lead() && isOpen) observer.onOpen()
        reconcile(false)
      } else {
        syncDirect(swarmId)
      }
      let unsubscribed = false
      return () => {
        if (unsubscribed) return
        unsubscribed = true
        const current = observersBySwarm.get(swarmId)
        if (current) {
          current.delete(observer)
          if (current.size === 0) observersBySwarm.delete(swarmId)
        }
        if (isMultiplexed) reconcile(observersBySwarm.size === 0)
        else syncDirect(swarmId)
      }
    },
    setSettled,
    setPaused(nextPaused) {
      if (isDisposed || isPaused === nextPaused) return
      isPaused = nextPaused
      if (isMultiplexed) reconcile(true)
      else for (const swarmId of observersBySwarm.keys()) syncDirect(swarmId)
    },
    probeNow,
    dispose() {
      if (isDisposed) return
      isDisposed = true
      closeMultiplexStream()
      leaderChannel?.dispose()
      leaderChannel = null
      for (const unsubscribe of directSubscriptions.values()) unsubscribe()
      directSubscriptions.clear()
      observersBySwarm.clear()
      settledSwarms.clear()
      cursorsBySwarm.clear()
    },
  }
}
