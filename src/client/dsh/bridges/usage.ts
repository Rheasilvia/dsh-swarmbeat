import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { SessionTokenUsageEntry, SessionTokenUsageSnapshot } from '@client/domain/usage'
import {
  isRecord,
  readOptionalService,
  readSessionList,
  readSessionRefreshProjections,
  readSessionTokenUsageEntry,
  shouldRefreshSessionProjection,
  type SessionList,
} from './projection.ts'

export interface SessionEventSourceHandle {
  readonly getSnapshot: () => unknown
  readonly subscribe: (listener: () => void) => () => void
}

export interface SessionsHandle {
  readonly token: object
  readonly list: SessionList
  readonly refreshProjections?: (sessionId: string) => Promise<void>
  readonly readMinOwnSeq?: (sessionId: string) => number
  readonly readInheritedEventCount?: (sessionId: string) => number
  readonly getEventSource?: (sessionId: string) => SessionEventSourceHandle | null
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

function entriesEqual(a: SessionTokenUsageEntry, b: SessionTokenUsageEntry): boolean {
  if (a.status !== b.status) return false
  if (!a.usage || !b.usage) return a.usage === b.usage
  return (
    a.usage.uncachedInputTokens === b.usage.uncachedInputTokens &&
    a.usage.outputTokens === b.usage.outputTokens &&
    a.usage.cacheReadTokens === b.usage.cacheReadTokens &&
    a.usage.cacheWriteTokens === b.usage.cacheWriteTokens
  )
}

function snapshotsEqual(a: SessionTokenUsageSnapshot, b: SessionTokenUsageSnapshot): boolean {
  if (a.available !== b.available) return false
  const keys = Object.keys(a.entries)
  const bKeys = Object.keys(b.entries)
  return (
    keys.length === bKeys.length &&
    keys.every(
      (key, i) =>
        key === bKeys[i] &&
        a.entries[key] !== undefined &&
        b.entries[key] !== undefined &&
        entriesEqual(a.entries[key], b.entries[key]),
    )
  )
}

function readSessionBindingFromService(
  service: Record<string, unknown>,
  sessionId: string,
): Record<string, unknown> | null {
  const bindingFn = service['binding']
  if (typeof bindingFn !== 'function') return null
  const binding: unknown = (bindingFn as (id: string) => unknown).call(service, sessionId)
  return isRecord(binding) ? binding : null
}

function readInheritedEventCountFromService(
  service: Record<string, unknown>,
  sessionId: string,
): number {
  const binding = readSessionBindingFromService(service, sessionId)
  if (binding === null) return 0
  const session = binding['session']
  if (isRecord(session) && typeof session['inheritedEventCount'] === 'number') {
    const count = session['inheritedEventCount']
    if (Number.isSafeInteger(count) && count > 0) return count
  }
  return 0
}

function getEventSourceFromService(
  service: Record<string, unknown>,
  sessionId: string,
): SessionEventSourceHandle | null {
  const binding = readSessionBindingFromService(service, sessionId)
  if (binding === null) return null
  const eventSource = binding['eventSource']
  if (
    !isRecord(eventSource) ||
    typeof eventSource['getSnapshot'] !== 'function' ||
    typeof eventSource['subscribe'] !== 'function'
  ) {
    return null
  }
  return eventSource as unknown as SessionEventSourceHandle
}

export function extractInheritedSeedCutFromEntries(
  entries: readonly unknown[],
  baseMinOwnSeq = 0,
): number {
  let minOwnSeq = baseMinOwnSeq
  for (const item of entries) {
    if (!isRecord(item) || item['type'] !== 'event') continue
    const ev = item['event']
    if (!isRecord(ev) || ev['type'] !== 'session/end-seed') continue
    const data = ev['data']
    const seq = ev['seq']
    if (
      isRecord(data) &&
      data['inherited'] === true &&
      typeof seq === 'number' &&
      Number.isSafeInteger(seq) &&
      seq >= 0 &&
      seq + 1 > minOwnSeq
    ) {
      minOwnSeq = seq + 1
    }
  }
  return minOwnSeq
}

const NO_EVENTS: readonly unknown[] = []

export function useSessionEvents<T>(
  sessions: SessionsHolder,
  sessionId: string | undefined,
  select: (entries: readonly unknown[], inherited: number) => T,
): T {
  const handle = useSyncExternalStore(sessions.subscribe, sessions.get)
  const source = sessionId ? handle?.getEventSource?.(sessionId) : null
  const subscribe = useCallback(
    (notify: () => void) => source?.subscribe(notify) ?? NOOP_UNSUBSCRIBE,
    [source],
  )
  const getSnapshot = () => {
    const window = source?.getSnapshot()
    const entries =
      isRecord(window) && Array.isArray(window['entries']) ? window['entries'] : NO_EVENTS
    return select(entries, sessionId ? (handle?.readInheritedEventCount?.(sessionId) ?? 0) : 0)
  }
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function readSessionMinOwnSeqFromService(
  service: Record<string, unknown>,
  sessionId: string,
): number {
  const baseMinOwnSeq = readInheritedEventCountFromService(service, sessionId)
  const eventSource = getEventSourceFromService(service, sessionId)
  if (eventSource === null) return baseMinOwnSeq
  const snapshot: unknown = eventSource.getSnapshot()
  if (!isRecord(snapshot) || !Array.isArray(snapshot['entries'])) return baseMinOwnSeq
  return extractInheritedSeedCutFromEntries(snapshot['entries'], baseMinOwnSeq)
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
    const rawService = readOptionalService(scope, 'sessions')
    if (!isRecord(rawService)) return
    const list = readSessionList(rawService)
    if (list === undefined) return
    const refreshProjections = readSessionRefreshProjections(rawService)
    current = {
      token: rawService,
      list,
      ...(refreshProjections !== undefined ? { refreshProjections } : {}),
      readMinOwnSeq: (sessionId) => readSessionMinOwnSeqFromService(rawService, sessionId),
      readInheritedEventCount: (sessionId) =>
        readInheritedEventCountFromService(rawService, sessionId),
      getEventSource: (sessionId) => getEventSourceFromService(rawService, sessionId),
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
    const unique = [...new Set(sessionIds)]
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
