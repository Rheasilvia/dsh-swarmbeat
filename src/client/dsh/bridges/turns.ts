import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  ConversationNodeContext,
  ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  SwarmStateEventRecordSchema,
  SwarmTurnIndexResponseSchema,
  type SwarmProjectionSnapshot,
} from '@shared'
import { deriveWorkerSurfaceSummary, type SwarmTurnPhaseMetadata } from '@client/domain/surface'
import { resolveSwarmApiBasePath } from '@client/state/board-sync'
import { isNonRootSessionSummary, isRecord } from './projection.ts'
import type { SessionsHolder } from './usage.ts'

export const SWARM_TURN_STATE_NODE_KIND = 'agy-swarm-turn-state' as const

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'agy-swarm-turn-state': SwarmTurnPhaseMetadata
  }
}

function readLegacyTurnStateSnapshot(event: SessionEventLike): SwarmProjectionSnapshot | null {
  const parsed = SwarmStateEventRecordSchema.safeParse(event)
  return parsed.success ? parsed.data.data : null
}

export const swarmTurnStateConversationDefinition: ConversationNodeDefinition<SwarmTurnPhaseMetadata> =
  {
    kind: SWARM_TURN_STATE_NODE_KIND,
    target: 'chat',
    match(event) {
      if (readLegacyTurnStateSnapshot(event) === null) return null
      return { id: String(event.seq), role: 'start' }
    },
    start(_context, match) {
      const snapshot = readLegacyTurnStateSnapshot(match.event)
      if (snapshot === null) {
        throw new Error('agy-swarm-turn-state start requires plugin:agy-swarm/state')
      }
      const summary = deriveWorkerSurfaceSummary(snapshot)
      return { finished: snapshot.finished, hasWorkers: summary.counts.total > 0 }
    },
    update(context) {
      return context.state
    },
    buildViewNode(
      context: ConversationNodeContext<SwarmTurnPhaseMetadata>,
    ): ChatConversationViewNode | null {
      if (context.start === undefined || context.state === undefined) return null
      const loc = context.start.location
      if (loc.kind !== 'turn' && loc.kind !== 'step') return null
      return {
        key: context.key,
        kind: SWARM_TURN_STATE_NODE_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq: context.start.event.seq,
        location: loc,
        visibility: 'hidden',
        data: context.state,
      }
    },
  }

export interface TurnIndexLookupKey {
  readonly turnNumber: number
  readonly openingSeq: number
}

export interface TurnProcessIdentity extends TurnIndexLookupKey {
  readonly key: string
}

export interface SwarmTurnIndexStore {
  get(sessionId: string, key: string): SwarmTurnPhaseMetadata | undefined
  observe(sessionId: string, key: string, listener: () => void): () => void
  requestTurns(sessionId: string, items: readonly TurnIndexLookupKey[]): void
  reset(): void
  dispose(): void
}

interface TurnSessionState {
  readonly cache: Map<string, SwarmTurnPhaseMetadata | null>
  readonly observedCounts: Map<string, number>
  readonly pending: Set<string>
  readonly inFlight: Set<string>
  readonly controllers: Set<AbortController>
  readonly listeners: Set<() => void>
  scheduled: boolean
  generation: number
}

const MAX_TURN_BATCH_SIZE = 200
const NOOP_UNSUB = (): void => undefined

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function formatTurnIndexKey(turnNumber: number, openingSeq: number): string {
  return `${String(turnNumber)}:${String(openingSeq)}`
}

function parseOpeningSeq(key: string): number | null {
  const sep = key.indexOf(':')
  if (sep <= 0) return null
  const seq = Number(key.slice(sep + 1))
  return isNonNegativeSafeInt(seq) ? seq : null
}

export function readTurnProcessIdentity(node: unknown): TurnProcessIdentity | null {
  if (!isRecord(node)) return null
  const data = node['data']
  const location = node['location']
  if (!isRecord(data) || !isRecord(location)) return null
  const turnNumber = data['turn']
  if (!isNonNegativeSafeInt(turnNumber) || turnNumber < 1) return null
  const kind = location['kind']
  if (kind !== 'turn' && kind !== 'step') return null
  const turn = location['turn']
  if (!isRecord(turn) || turn['status'] !== 'closed' || turn['turn'] !== turnNumber) return null
  const start = turn['start']
  if (!isRecord(start) || !isNonNegativeSafeInt(start['seq'])) return null
  return {
    turnNumber,
    openingSeq: start['seq'],
    key: formatTurnIndexKey(turnNumber, start['seq']),
  }
}

function hasLegacyTurnEntries(chatNodes: unknown, turn: number, legacyKind: string): boolean {
  if (!isRecord(chatNodes) || typeof chatNodes['turnDataSource'] !== 'function') return false
  const source: unknown = (chatNodes['turnDataSource'] as (t: number, k: string) => unknown).call(
    chatNodes,
    turn,
    legacyKind,
  )
  if (!isRecord(source) || typeof source['getSnapshot'] !== 'function') return false
  const snap: unknown = (source['getSnapshot'] as () => unknown).call(source)
  return Array.isArray(snap) && snap.length > 0
}

export function collectVisibleClosedTurns(
  timelineTurns: unknown,
  chatNodes: unknown,
  legacyKind: string,
  current: TurnProcessIdentity | null,
): readonly TurnIndexLookupKey[] {
  if (current === null) return []
  const byKey = new Map<string, TurnIndexLookupKey>()
  if (timelineTurns instanceof Map) {
    for (const [turnKey, turnLoc] of timelineTurns.entries()) {
      if (!isNonNegativeSafeInt(turnKey) || turnKey < 1 || !isRecord(turnLoc)) continue
      if (turnLoc['status'] !== 'closed' || turnLoc['turn'] !== turnKey) continue
      const start = turnLoc['start']
      if (!isRecord(start) || !isNonNegativeSafeInt(start['seq'])) continue
      if (hasLegacyTurnEntries(chatNodes, turnKey, legacyKind)) continue
      const key = formatTurnIndexKey(turnKey, start['seq'])
      byKey.set(key, { turnNumber: turnKey, openingSeq: start['seq'] })
    }
  }
  byKey.set(current.key, { turnNumber: current.turnNumber, openingSeq: current.openingSeq })
  return [...byKey.values()]
}

export function createSwarmTurnIndexStore(options: {
  readonly sessionsHolder: SessionsHolder
}): SwarmTurnIndexStore {
  const { sessionsHolder } = options
  const sessions = new Map<string, TurnSessionState>()
  let disposed = false

  const getOrCreate = (sessionId: string): TurnSessionState => {
    let state = sessions.get(sessionId)
    if (state === undefined) {
      state = {
        cache: new Map(),
        observedCounts: new Map(),
        pending: new Set(),
        inFlight: new Set(),
        controllers: new Set(),
        listeners: new Set(),
        scheduled: false,
        generation: 0,
      }
      sessions.set(sessionId, state)
    }
    return state
  }

  const isEligibleSession = (sessionId: string): boolean => {
    if (disposed || sessionId.length === 0) return false
    const handle = sessionsHolder.get()
    return handle === null || !isNonRootSessionSummary(handle.list.getSnapshot(), sessionId)
  }

  const isKeyOwnedByRoot = (sessionId: string, key: string): boolean => {
    const openingSeq = parseOpeningSeq(key)
    if (openingSeq === null) return false
    const minOwnSeq = sessionsHolder.get()?.readMinOwnSeq?.(sessionId) ?? 0
    return openingSeq >= minOwnSeq
  }

  const notify = (state: TurnSessionState): void => {
    for (const listener of [...state.listeners]) listener()
  }

  const fetchChunk = (
    sessionId: string,
    state: TurnSessionState,
    chunk: readonly string[],
  ): void => {
    for (const key of chunk) state.inFlight.add(key)
    const gen = state.generation
    const controller = new AbortController()
    state.controllers.add(controller)
    const query = new URLSearchParams({ swarmId: sessionId, turns: chunk.join(',') })
    const url = `${resolveSwarmApiBasePath()}/turns?${query.toString()}`

    void Promise.resolve()
      .then(() =>
        globalThis.fetch(url, { method: 'GET', cache: 'no-store', signal: controller.signal }),
      )
      .then(async (response) => {
        state.controllers.delete(controller)
        if (disposed || state.generation !== gen) return
        for (const key of chunk) state.inFlight.delete(key)
        if (!response.ok) return
        const payload: unknown = await response.json()
        if (disposed || state.generation !== gen) return
        const parsed = SwarmTurnIndexResponseSchema.safeParse(payload)
        if (!parsed.success) return
        let changed = false
        for (const key of chunk) {
          const entry = Object.hasOwn(parsed.data.turns, key) ? parsed.data.turns[key] : null
          const resolved = entry ?? null
          if (state.cache.get(key) !== resolved) {
            state.cache.set(key, resolved)
            if (resolved !== null) changed = true
          }
        }
        if (changed) notify(state)
      })
      .catch(() => {
        state.controllers.delete(controller)
        if (state.generation === gen) {
          for (const key of chunk) state.inFlight.delete(key)
        }
      })
  }

  const flushSession = (sessionId: string, state: TurnSessionState): void => {
    state.scheduled = false
    if (disposed || !isEligibleSession(sessionId) || typeof globalThis.fetch !== 'function') {
      state.pending.clear()
      return
    }
    const keys: string[] = []
    for (const key of state.pending) {
      if (state.cache.has(key) || state.inFlight.has(key)) continue
      if (!isKeyOwnedByRoot(sessionId, key)) continue
      keys.push(key)
    }
    state.pending.clear()
    for (let index = 0; index < keys.length; index += MAX_TURN_BATCH_SIZE) {
      fetchChunk(sessionId, state, keys.slice(index, index + MAX_TURN_BATCH_SIZE))
    }
  }

  const scheduleFlush = (sessionId: string, state: TurnSessionState): void => {
    if (disposed || state.scheduled || state.pending.size === 0) return
    state.scheduled = true
    queueMicrotask(() => flushSession(sessionId, state))
  }

  return {
    get(sessionId, key) {
      if (!isEligibleSession(sessionId) || !isKeyOwnedByRoot(sessionId, key)) return undefined
      return sessions.get(sessionId)?.cache.get(key) ?? undefined
    },

    observe(sessionId, key, listener) {
      if (!isEligibleSession(sessionId) || !isKeyOwnedByRoot(sessionId, key)) return NOOP_UNSUB
      const state = getOrCreate(sessionId)
      state.listeners.add(listener)
      state.observedCounts.set(key, (state.observedCounts.get(key) ?? 0) + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        state.listeners.delete(listener)
        const nextCount = (state.observedCounts.get(key) ?? 1) - 1
        if (nextCount <= 0) state.observedCounts.delete(key)
        else state.observedCounts.set(key, nextCount)
      }
    },

    requestTurns(sessionId, items) {
      if (!isEligibleSession(sessionId) || items.length === 0) return
      const state = getOrCreate(sessionId)
      let added = false
      for (const item of items) {
        const key = formatTurnIndexKey(item.turnNumber, item.openingSeq)
        if (state.cache.has(key) || state.inFlight.has(key) || state.pending.has(key)) continue
        if (!isKeyOwnedByRoot(sessionId, key)) continue
        state.pending.add(key)
        added = true
      }
      if (added) scheduleFlush(sessionId, state)
    },

    reset() {
      if (disposed) return
      for (const [sessionId, state] of sessions.entries()) {
        state.generation += 1
        for (const controller of state.controllers) controller.abort()
        state.controllers.clear()
        state.inFlight.clear()
        state.pending.clear()
        for (const [key, value] of state.cache.entries()) {
          if (value === null) state.cache.delete(key)
        }
        if (!isEligibleSession(sessionId)) continue
        for (const key of state.observedCounts.keys()) {
          if (!state.cache.has(key) && isKeyOwnedByRoot(sessionId, key)) {
            state.pending.add(key)
          }
        }
        if (state.pending.size > 0) scheduleFlush(sessionId, state)
      }
    },

    dispose() {
      if (disposed) return
      disposed = true
      for (const state of sessions.values()) {
        state.generation += 1
        for (const controller of state.controllers) controller.abort()
        state.controllers.clear()
        state.inFlight.clear()
        state.pending.clear()
        state.observedCounts.clear()
        state.listeners.clear()
        state.cache.clear()
      }
      sessions.clear()
    },
  }
}

export function useTurnIndexEntry(
  store: SwarmTurnIndexStore,
  sessionId: string,
  identity: TurnProcessIdentity | null,
  visibleTurns: readonly TurnIndexLookupKey[],
  enabled: boolean,
): SwarmTurnPhaseMetadata | undefined {
  const key = identity?.key ?? ''
  const subscribe = useCallback(
    (listener: () => void) =>
      enabled && sessionId.length > 0 && key.length > 0
        ? store.observe(sessionId, key, listener)
        : NOOP_UNSUB,
    [enabled, key, sessionId, store],
  )
  const getSnapshot = useCallback(
    () =>
      enabled && sessionId.length > 0 && key.length > 0 ? store.get(sessionId, key) : undefined,
    [enabled, key, sessionId, store],
  )
  const entry = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const batchSignature = useMemo(
    () =>
      visibleTurns.map((item) => formatTurnIndexKey(item.turnNumber, item.openingSeq)).join(','),
    [visibleTurns],
  )

  useEffect(() => {
    if (!enabled || sessionId.length === 0 || key.length === 0 || batchSignature.length === 0) {
      return
    }
    store.requestTurns(sessionId, visibleTurns)
  }, [batchSignature, enabled, key, sessionId, store, visibleTurns])

  return entry
}
