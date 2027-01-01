import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { SwarmProjectionSnapshotSchema, type SwarmProjectionSnapshot } from '@shared'
import {
  isSettledSwarmSnapshot,
  resolveSwarmApiBasePath,
  type BoardSyncStore,
} from '@client/state/board-sync'
import { readSwarmActivationSeq, readSwarmProjection, sessionProjections } from './projection.ts'
import type { SessionsHolder } from './usage.ts'

export interface SwarmLiveStore {
  isLoaded(sessionId: string): boolean
  getSnapshot(
    sessionId: string,
    legacyFallback?: SwarmProjectionSnapshot | null,
  ): SwarmProjectionSnapshot | null
  subscribe(sessionId: string, listener: () => void): () => void
  subscribeAny(listener: () => void): () => void
  trackedSessionIds(): readonly string[]
  observeActivationSeq(sessionId: string, seq: number | null): void
  notifyActivationCommand(sessionId: string): void
  adoptSnapshot(swarmId: string, snapshot: SwarmProjectionSnapshot): void
  refresh(sessionId: string, options?: { readonly force?: boolean }): void
  trackBoardOpen(swarmId: string, sessionId?: string): () => void
  refreshObserved(): void
  dispose(): void
}

interface LiveEntry {
  readonly sessionId: string
  readonly listeners: Set<() => void>
  readonly activationAliasIds: Set<string>
  authoritative: boolean
  snapshot: SwarmProjectionSnapshot | null
  requestGen: number
  inFlight: { readonly gen: number; readonly controller: AbortController } | null
  syncUnsub: (() => void) | null
  syncSwarmId: string | null
  lastActivationSeq: number | null | undefined
  initialFetchStarted: boolean
}

const NOOP_UNSUB = (): void => undefined

export function createSwarmLiveStore(options: {
  readonly syncStore: BoardSyncStore
  readonly sessionsHolder: SessionsHolder
}): SwarmLiveStore {
  const { syncStore, sessionsHolder } = options
  const entries = new Map<string, LiveEntry>()
  const anyListeners = new Set<() => void>()
  let listUnsub: (() => void) | null = null
  let disposed = false

  const notifyEntry = (entry: LiveEntry): void => {
    for (const listener of [...entry.listeners]) listener()
    for (const listener of [...anyListeners]) listener()
  }

  const getOrCreate = (sessionId: string): LiveEntry => {
    let entry = entries.get(sessionId)
    if (entry === undefined) {
      entry = {
        sessionId,
        listeners: new Set(),
        activationAliasIds: new Set(),
        authoritative: false,
        snapshot: null,
        requestGen: 0,
        inFlight: null,
        syncUnsub: null,
        syncSwarmId: null,
        lastActivationSeq: undefined,
        initialFetchStarted: false,
      }
      entries.set(sessionId, entry)
    }
    return entry
  }

  const detachStream = (entry: LiveEntry): void => {
    entry.syncUnsub?.()
    entry.syncUnsub = null
    entry.syncSwarmId = null
  }

  const reconcileStream = (entry: LiveEntry): void => {
    if (
      disposed ||
      entry.listeners.size === 0 ||
      !entry.authoritative ||
      entry.snapshot === null ||
      isSettledSwarmSnapshot(entry.snapshot)
    ) {
      detachStream(entry)
      return
    }
    const targetId = entry.snapshot.swarmId
    if (entry.syncUnsub !== null && entry.syncSwarmId === targetId) return
    detachStream(entry)
    entry.syncSwarmId = targetId
    entry.syncUnsub = syncStore.subscribe(targetId, NOOP_UNSUB)
  }

  const readCurrentActivationSeq = (listSnapshot: unknown, entry: LiveEntry): number | null => {
    let highest = readSwarmActivationSeq(listSnapshot, entry.sessionId)
    for (const alias of entry.activationAliasIds) {
      const seq = readSwarmActivationSeq(listSnapshot, alias)
      if (seq !== null && (highest === null || seq > highest)) highest = seq
    }
    return highest
  }

  const applyFetchedSnapshot = (
    entry: LiveEntry,
    snapshot: SwarmProjectionSnapshot | null,
  ): void => {
    const prevSnapshot = entry.snapshot
    const prevAuth = entry.authoritative
    entry.authoritative = true
    entry.snapshot = snapshot
    if (snapshot === null) {
      syncStore.setSettled(entry.sessionId, true)
      detachStream(entry)
      if (!prevAuth || prevSnapshot !== null) notifyEntry(entry)
      return
    }
    const settled = isSettledSwarmSnapshot(snapshot)
    syncStore.setSettled(snapshot.swarmId, settled)
    if (snapshot.swarmId !== entry.sessionId) syncStore.setSettled(entry.sessionId, settled)
    const currentSync = syncStore.getSnapshot(snapshot.swarmId)
    if (
      currentSync.status === 'error' ||
      (settled && currentSync.status === 'ready' && snapshot.head > currentSync.data.snapshot.head)
    ) {
      syncStore.retry(snapshot.swarmId)
    }
    reconcileStream(entry)
    notifyEntry(entry)
  }

  const refresh = (sessionId: string, opts: { readonly force?: boolean } = {}): void => {
    if (disposed || sessionId.length === 0 || typeof globalThis.fetch !== 'function') return
    const entry = getOrCreate(sessionId)
    entry.initialFetchStarted = true
    if (entry.inFlight !== null && opts.force !== true) return
    if (entry.inFlight !== null) {
      entry.inFlight.controller.abort()
      entry.inFlight = null
    }
    const gen = (entry.requestGen += 1)
    const controller = new AbortController()
    entry.inFlight = { gen, controller }
    const url = `${resolveSwarmApiBasePath()}/snapshot?swarmId=${encodeURIComponent(sessionId)}`

    void Promise.resolve()
      .then(() =>
        globalThis.fetch(url, { method: 'GET', cache: 'no-store', signal: controller.signal }),
      )
      .then(async (response) => {
        if (disposed || entry.requestGen !== gen) return
        if (entry.inFlight?.gen === gen) entry.inFlight = null
        if (response.status === 404) {
          applyFetchedSnapshot(entry, null)
          return
        }
        if (!response.ok) return
        const payload: unknown = await response.json()
        if (disposed || entry.requestGen !== gen) return
        const parsed = SwarmProjectionSnapshotSchema.safeParse(payload)
        if (parsed.success) applyFetchedSnapshot(entry, parsed.data)
      })
      .catch(() => {
        if (entry.inFlight?.gen === gen) entry.inFlight = null
      })
  }

  const syncFromSessionsList = (): void => {
    if (disposed) return
    const handle = sessionsHolder.get()
    if (handle === null) return
    const listSnapshot = handle.list.getSnapshot()
    for (const entry of entries.values()) {
      if (entry.listeners.size === 0) continue
      const nextSeq = readCurrentActivationSeq(listSnapshot, entry)
      if (nextSeq !== null && nextSeq !== entry.lastActivationSeq) {
        entry.lastActivationSeq = nextSeq
        refresh(entry.sessionId, { force: true })
      }
    }
  }

  const bindSessionsList = (): void => {
    listUnsub?.()
    listUnsub = sessionsHolder.get()?.list.subscribe(syncFromSessionsList) ?? null
  }
  bindSessionsList()
  const unsubHolder = sessionsHolder.subscribe(bindSessionsList)

  return {
    isLoaded(sessionId) {
      return entries.get(sessionId)?.authoritative === true
    },

    getSnapshot(sessionId, legacyFallback = null) {
      const entry = entries.get(sessionId)
      return entry !== undefined && entry.authoritative ? entry.snapshot : (legacyFallback ?? null)
    },

    subscribe(sessionId, listener) {
      if (disposed || sessionId.length === 0) return NOOP_UNSUB
      const entry = getOrCreate(sessionId)
      const wasEmpty = entry.listeners.size === 0
      entry.listeners.add(listener)
      if (wasEmpty) {
        const listSnapshot = sessionsHolder.get()?.list.getSnapshot()
        if (entry.lastActivationSeq === undefined && listSnapshot !== undefined) {
          entry.lastActivationSeq = readCurrentActivationSeq(listSnapshot, entry)
        }
        if (!entry.initialFetchStarted) refresh(sessionId)
        else reconcileStream(entry)
      }
      let released = false
      return () => {
        if (released) return
        released = true
        entry.listeners.delete(listener)
        if (entry.listeners.size === 0) detachStream(entry)
      }
    },

    subscribeAny(listener) {
      if (disposed) return NOOP_UNSUB
      anyListeners.add(listener)
      return () => {
        anyListeners.delete(listener)
      }
    },

    trackedSessionIds: () => [...entries.keys()],

    observeActivationSeq(sessionId, seq) {
      if (disposed || seq === null || sessionId.length === 0) return
      const entry = entries.get(sessionId)
      if (entry === undefined || entry.listeners.size === 0) return
      if (entry.lastActivationSeq === undefined) {
        entry.lastActivationSeq = seq
        return
      }
      if (seq !== entry.lastActivationSeq) {
        entry.lastActivationSeq = seq
        refresh(sessionId, { force: true })
      }
    },

    notifyActivationCommand(sessionId) {
      if (disposed || sessionId.length === 0) return
      const direct = entries.get(sessionId)
      if (direct !== undefined && direct.listeners.size > 0) {
        refresh(direct.sessionId, { force: true })
      }
      for (const entry of entries.values()) {
        if (
          entry !== direct &&
          entry.listeners.size > 0 &&
          entry.activationAliasIds.has(sessionId)
        ) {
          refresh(entry.sessionId, { force: true })
        }
      }
    },

    adoptSnapshot(swarmId, snapshot) {
      if (disposed || swarmId.length === 0) return
      const entry = getOrCreate(swarmId)
      if (entry.inFlight !== null) {
        entry.requestGen += 1
        entry.inFlight.controller.abort()
        entry.inFlight = null
      }
      if (entry.authoritative && entry.snapshot === snapshot) return
      entry.authoritative = true
      entry.snapshot = snapshot
      syncStore.setSettled(swarmId, isSettledSwarmSnapshot(snapshot))
      reconcileStream(entry)
      notifyEntry(entry)
    },

    refresh,

    trackBoardOpen(swarmId, sessionId) {
      if (disposed || swarmId.length === 0) return NOOP_UNSUB
      const entry = getOrCreate(swarmId)
      if (sessionId !== undefined && sessionId.length > 0 && sessionId !== swarmId) {
        entry.activationAliasIds.add(sessionId)
      }
      const listSnapshot = sessionsHolder.get()?.list.getSnapshot()
      if (entry.lastActivationSeq === undefined && listSnapshot !== undefined) {
        entry.lastActivationSeq = readCurrentActivationSeq(listSnapshot, entry)
      }
      if (!entry.authoritative) {
        const projections = sessionProjections(listSnapshot)
        const legacy =
          readSwarmProjection(projections, swarmId) ??
          (sessionId !== undefined ? readSwarmProjection(projections, sessionId) : null)
        if (legacy !== null) syncStore.setSettled(swarmId, isSettledSwarmSnapshot(legacy))
        entry.initialFetchStarted = true
      } else {
        if (entry.snapshot === null || isSettledSwarmSnapshot(entry.snapshot)) {
          syncStore.setSettled(swarmId, true)
        }
        refresh(swarmId, { force: true })
      }
      const noopListener = () => undefined
      entry.listeners.add(noopListener)
      return () => {
        entry.listeners.delete(noopListener)
        if (entry.listeners.size === 0) detachStream(entry)
      }
    },

    refreshObserved() {
      if (disposed) return
      for (const entry of entries.values()) {
        if (entry.listeners.size > 0) refresh(entry.sessionId, { force: true })
      }
    },

    dispose() {
      if (disposed) return
      disposed = true
      unsubHolder()
      listUnsub?.()
      listUnsub = null
      for (const entry of entries.values()) {
        entry.inFlight?.controller.abort()
        entry.inFlight = null
        detachStream(entry)
        entry.listeners.clear()
      }
      entries.clear()
      anyListeners.clear()
    },
  }
}

export function useLiveSwarmSnapshot(
  liveStore: SwarmLiveStore,
  sessionId: string,
  useSessions: <R>(selector: (state: SessionListState) => R) => R,
  enabled = true,
): SwarmProjectionSnapshot | null {
  const legacy = useSessions((state) => readSwarmProjection(state.projectionsBySession, sessionId))
  const activationSeq = useSessions((state) => readSwarmActivationSeq(state, sessionId))
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled && sessionId.length > 0 ? liveStore.subscribe(sessionId, listener) : NOOP_UNSUB,
    [enabled, liveStore, sessionId],
  )
  const getSnapshot = useCallback(
    () => liveStore.getSnapshot(sessionId, legacy),
    [legacy, liveStore, sessionId],
  )
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (enabled && sessionId.length > 0) liveStore.observeActivationSeq(sessionId, activationSeq)
  }, [activationSeq, enabled, liveStore, sessionId])

  return snapshot
}
