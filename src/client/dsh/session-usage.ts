import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { SessionTokenUsageEntry, SessionTokenUsageSnapshot } from '@client/domain/token-usage'
import {
  isRecord,
  readSessionList,
  readSessionRefreshProjections,
  readSessionTokenUsageEntry,
  shouldRefreshSessionProjection,
  type SessionList,
} from './host-state.ts'

export interface SessionsHandle {
  readonly token: object
  readonly list: SessionList
  readonly refreshProjections?: (sessionId: string) => Promise<void>
}

export interface SessionsHolder {
  readonly get: () => SessionsHandle | null
  readonly subscribe: (listener: () => void) => () => void
  readonly markRefreshAttempted: (token: object, sessionId: string) => boolean
}

const UNAVAILABLE_USAGE_SNAPSHOT: SessionTokenUsageSnapshot = {
  available: false,
  entries: {},
}

const NOOP_UNSUBSCRIBE = (): void => undefined
const MAX_CONCURRENT_REFRESH_PROJECTIONS = 2

interface RefreshQueueEntry {
  readonly sessionId: string
  readonly run: () => Promise<void>
  readonly isCancelled: () => boolean
  readonly markAttempted: () => boolean
}

interface RefreshQueueState {
  inFlight: number
  readonly queue: RefreshQueueEntry[]
}

const refreshQueuesByService = new WeakMap<object, RefreshQueueState>()

function drainRefreshQueue(state: RefreshQueueState): void {
  while (state.inFlight < MAX_CONCURRENT_REFRESH_PROJECTIONS && state.queue.length > 0) {
    const entry = state.queue.shift()
    if (entry === undefined || entry.isCancelled() || !entry.markAttempted()) continue
    state.inFlight += 1
    void entry
      .run()
      .catch(() => undefined)
      .finally(() => {
        state.inFlight -= 1
        drainRefreshQueue(state)
      })
  }
}

function enqueueProjectionRefresh(token: object, entry: RefreshQueueEntry): void {
  let state = refreshQueuesByService.get(token)
  if (state === undefined) {
    state = { inFlight: 0, queue: [] }
    refreshQueuesByService.set(token, state)
  }
  if (state.queue.some((item) => item.sessionId === entry.sessionId && !item.isCancelled())) {
    return
  }
  state.queue.push(entry)
  drainRefreshQueue(state)
}

function readOptionalSessions(scope: unknown): unknown {
  if (!isRecord(scope)) return undefined
  if (typeof scope['get'] === 'function') {
    const direct: unknown = (scope['get'] as (name: string) => unknown).call(scope, 'sessions')
    if (direct !== undefined) return direct
  }
  return Object.hasOwn(scope, 'sessions') ? scope['sessions'] : undefined
}

function entriesEqual(a: SessionTokenUsageEntry, b: SessionTokenUsageEntry): boolean {
  if (a.status !== b.status) return false
  if (a.usage === undefined && b.usage === undefined) return true
  if (a.usage === undefined || b.usage === undefined) return false
  return (
    a.usage.uncachedInputTokens === b.usage.uncachedInputTokens &&
    a.usage.outputTokens === b.usage.outputTokens &&
    a.usage.cacheReadTokens === b.usage.cacheReadTokens &&
    a.usage.cacheWriteTokens === b.usage.cacheWriteTokens
  )
}

function snapshotsEqual(a: SessionTokenUsageSnapshot, b: SessionTokenUsageSnapshot): boolean {
  if (a.available !== b.available) return false
  const aKeys = Object.keys(a.entries)
  const bKeys = Object.keys(b.entries)
  if (aKeys.length !== bKeys.length) return false
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i]
    if (key === undefined || key !== bKeys[i]) return false
    const aEntry = a.entries[key]
    const bEntry = b.entries[key]
    if (aEntry === undefined || bEntry === undefined || !entriesEqual(aEntry, bEntry)) {
      return false
    }
  }
  return true
}

export function createSessionsHolder(ctx: ClientContext): SessionsHolder {
  const listeners = new Set<() => void>()
  const refreshedByService = new WeakMap<object, Set<string>>()
  let current: SessionsHandle | null = null

  const notify = (): void => {
    for (const listener of [...listeners]) {
      listener()
    }
  }

  ctx.inject(['sessions'], (scope) => {
    const rawService = readOptionalSessions(scope)
    if (!isRecord(rawService)) return
    const list = readSessionList(rawService)
    if (list === undefined) return
    const refreshProjections = readSessionRefreshProjections(rawService)
    current = {
      token: rawService,
      list,
      ...(refreshProjections !== undefined ? { refreshProjections } : {}),
    }
    notify()
    scope.effect(() => () => {
      if (current?.token === rawService) {
        current = null
        notify()
      }
    })
  })

  return {
    get: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    markRefreshAttempted: (token, sessionId) => {
      let seen = refreshedByService.get(token)
      if (seen === undefined) {
        seen = new Set<string>()
        refreshedByService.set(token, seen)
      }
      if (seen.has(sessionId)) return false
      seen.add(sessionId)
      return true
    },
  }
}

export function useSessionTokenUsage(
  holder: SessionsHolder,
  sessionIds: readonly string[],
  active: boolean,
): SessionTokenUsageSnapshot | undefined {
  const stableIdsRef = useRef<readonly string[]>([])
  const resolveStableIds = useCallback((): readonly string[] => {
    const unique: string[] = []
    const seen = new Set<string>()
    for (const id of sessionIds) {
      if (!seen.has(id)) {
        seen.add(id)
        unique.push(id)
      }
    }
    const prev = stableIdsRef.current
    if (prev.length === unique.length && prev.every((id, index) => id === unique[index])) {
      return prev
    }
    stableIdsRef.current = unique
    return unique
  }, [sessionIds])

  const prevRef = useRef<SessionTokenUsageSnapshot | undefined>(undefined)

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!active) return NOOP_UNSUBSCRIBE
      let unsubscribeList: (() => void) | null = null
      const syncListSubscription = (): void => {
        unsubscribeList?.()
        unsubscribeList = null
        const handle = holder.get()
        if (handle !== null) {
          unsubscribeList = handle.list.subscribe(listener)
        }
      }
      syncListSubscription()
      const unsubscribeHolder = holder.subscribe(() => {
        syncListSubscription()
        listener()
      })
      return () => {
        unsubscribeHolder()
        unsubscribeList?.()
        unsubscribeList = null
      }
    },
    [active, holder],
  )

  const getSnapshot = useCallback((): SessionTokenUsageSnapshot | undefined => {
    if (!active) return undefined
    const handle = holder.get()
    if (handle === null) {
      prevRef.current = UNAVAILABLE_USAGE_SNAPSHOT
      return UNAVAILABLE_USAGE_SNAPSHOT
    }
    const listSnapshot = handle.list.getSnapshot()
    const nextEntries: Record<string, SessionTokenUsageEntry> = {}
    for (const id of resolveStableIds()) {
      nextEntries[id] = readSessionTokenUsageEntry(listSnapshot, id)
    }
    const nextSnapshot: SessionTokenUsageSnapshot = {
      available: true,
      entries: nextEntries,
    }
    const prev = prevRef.current
    if (prev !== undefined && snapshotsEqual(prev, nextSnapshot)) {
      return prev
    }
    prevRef.current = nextSnapshot
    return nextSnapshot
  }, [active, holder, resolveStableIds])

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const activeHandle = active ? holder.get() : null

  useEffect(() => {
    const refreshProjections = activeHandle?.refreshProjections
    if (!active || activeHandle === null || refreshProjections === undefined) return undefined
    let cancelled = false
    const listSnapshot = activeHandle.list.getSnapshot()
    for (const id of resolveStableIds()) {
      if (!shouldRefreshSessionProjection(listSnapshot, id)) continue
      enqueueProjectionRefresh(activeHandle.token, {
        sessionId: id,
        run: () => Promise.resolve(refreshProjections(id)),
        isCancelled: () => cancelled,
        markAttempted: () => holder.markRefreshAttempted(activeHandle.token, id),
      })
    }
    return () => {
      cancelled = true
    }
  }, [active, activeHandle, holder, resolveStableIds])

  return snapshot
}
