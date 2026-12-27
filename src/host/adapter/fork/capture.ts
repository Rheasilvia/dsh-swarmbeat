import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionLogOffset, SessionMessageProjection } from '@deepseek-ai/dsh-session'
import {
  deriveForkSourceState,
  deriveMemberState,
  isMemberStarting,
  type ForkSourceState,
  type SwarmMemberRecord,
} from '@shared'
import type { CapturedForkCursor, ForkBoundaryResult, PreparedForkSnapshot } from '@host/swarm'
import { readPersistedForkPrefix, type ForkPersistenceService } from './reader.ts'
import {
  normalizeCompletedTurnForkPrefix,
  normalizeValidatedForkPrefix,
  type NormalizedForkPrefix,
} from './normalize.ts'

export interface ForkCompat {
  readonly findLiveAgent: (sessionId: string) => Agent | undefined
  readonly flushLiveSession: (agent: Agent) => Promise<void>
  readonly getSessionPersistence: () => ForkPersistenceService | undefined
  readonly getMessageProjections: () => readonly SessionMessageProjection[] | undefined
}

function failUnavailable(sourceName: string, detail: string): ForkBoundaryResult<never> {
  return {
    ok: false,
    code: 'source_unavailable',
    reason: `cannot fork ${JSON.stringify(sourceName)}: ${detail}`,
  }
}

function capturePersistedForkCursor(
  source: SwarmMemberRecord,
  sourceSessionId: string,
  sourceState: ForkSourceState,
): ForkBoundaryResult<CapturedForkCursor> {
  const turnEnd = source.dsh_last_turn_end
  if (turnEnd !== undefined && (!Number.isSafeInteger(turnEnd) || turnEnd < 0)) {
    return failUnavailable(source.name, 'invalid recorded turn boundary')
  }
  return {
    ok: true,
    value: {
      sourceName: source.name,
      sourceSessionId,
      exclusiveOffset: null,
      ...(turnEnd !== undefined ? { requiredTurnEnd: turnEnd } : {}),
      sourceState,
    },
  }
}

export function captureDshForkCursor(
  deps: {
    readonly compat: Pick<ForkCompat, 'findLiveAgent'>
    readonly sessionIdOf: (memberName: string) => string | undefined
  },
  source: SwarmMemberRecord,
): ForkBoundaryResult<CapturedForkCursor> {
  if (isMemberStarting(source)) {
    return failUnavailable(
      source.name,
      'member is still starting and has no initialized session yet',
    )
  }
  const sourceSessionId =
    source.dsh_session_id ?? deps.sessionIdOf(source.name) ?? source.conversation_id
  if (sourceSessionId === null || sourceSessionId.length === 0) {
    return failUnavailable(source.name, 'member has no initialized session yet')
  }
  const sourceState = deriveForkSourceState(source)
  if (sourceState !== 'active') {
    return capturePersistedForkCursor(source, sourceSessionId, sourceState)
  }
  const liveAgent = deps.compat.findLiveAgent(sourceSessionId)
  if (liveAgent === undefined) {
    if (deriveMemberState(source) === 'waiting' && source.manual_pause?.state !== 'stopping') {
      return capturePersistedForkCursor(source, sourceSessionId, sourceState)
    }
    return failUnavailable(
      source.name,
      `active session ${JSON.stringify(sourceSessionId)} is not loaded in memory`,
    )
  }
  return {
    ok: true,
    value: {
      sourceName: source.name,
      sourceSessionId,
      exclusiveOffset: Number(liveAgent.session.seq),
      sourceState: 'active',
    },
  }
}

const VERIFIED_FORK_SNAPSHOTS = new WeakSet<PreparedForkSnapshot>()

export function isVerifiedForkSnapshot(snapshot: PreparedForkSnapshot): boolean {
  return VERIFIED_FORK_SNAPSHOTS.has(snapshot)
}

function toPreparedSnapshot(
  sourceName: string,
  sourceSessionId: string,
  sourceState: ForkSourceState,
  normalized: ForkBoundaryResult<NormalizedForkPrefix>,
): ForkBoundaryResult<PreparedForkSnapshot> {
  if (!normalized.ok) {
    return normalized
  }
  const snapshot: PreparedForkSnapshot = Object.freeze({
    sourceName,
    sourceSessionId,
    endSeq: normalized.value.parentEndSeq,
    inheritedEventCount: normalized.value.inheritedEventCount,
    repaired: normalized.value.repaired,
    sourceState,
    payload: normalized.value.events,
  })
  VERIFIED_FORK_SNAPSHOTS.add(snapshot)
  return { ok: true, value: snapshot }
}

export async function prepareLiveForkEvents(
  deps: { readonly compat: ForkCompat },
  input: {
    readonly sourceName: string
    readonly sourceSessionId: string
    readonly exclusiveOffset?: number
  },
): Promise<ForkBoundaryResult<NormalizedForkPrefix>> {
  const liveAgent = deps.compat.findLiveAgent(input.sourceSessionId)
  if (liveAgent === undefined) {
    return failUnavailable(
      input.sourceName,
      `source session ${JSON.stringify(input.sourceSessionId)} is unavailable`,
    )
  }
  const boundedEvents =
    input.exclusiveOffset !== undefined
      ? liveAgent.session.snapshotEvents(
          0 as SessionLogOffset,
          input.exclusiveOffset as SessionLogOffset,
        )
      : liveAgent.session.snapshotEvents()
  const projections = deps.compat.getMessageProjections()
  const normalized = normalizeCompletedTurnForkPrefix({
    sourceName: input.sourceName,
    sourceSessionId: input.sourceSessionId,
    events: boundedEvents,
    ...(input.exclusiveOffset !== undefined ? { exclusiveOffset: input.exclusiveOffset } : {}),
    ...(projections !== undefined ? { projections } : {}),
  })
  if (normalized.ok) {
    await deps.compat.flushLiveSession(liveAgent)
  }
  return normalized
}

export async function prepareDshForkSnapshot(
  deps: { readonly compat: ForkCompat },
  cursor: CapturedForkCursor,
): Promise<ForkBoundaryResult<PreparedForkSnapshot>> {
  if (cursor.sourceState !== 'active' || cursor.exclusiveOffset === null) {
    const persisted = await readPersistedForkPrefix(
      deps.compat.getSessionPersistence(),
      cursor.sourceName,
      cursor.sourceSessionId,
      cursor.requiredTurnEnd,
    )
    if (!persisted.ok) {
      return persisted
    }
    const projections = deps.compat.getMessageProjections()
    return toPreparedSnapshot(
      cursor.sourceName,
      cursor.sourceSessionId,
      cursor.sourceState,
      normalizeValidatedForkPrefix({
        sourceName: cursor.sourceName,
        sourceSessionId: cursor.sourceSessionId,
        events: persisted.value,
        ...(projections !== undefined ? { projections } : {}),
      }),
    )
  }
  const live = await prepareLiveForkEvents(deps, {
    sourceName: cursor.sourceName,
    sourceSessionId: cursor.sourceSessionId,
    exclusiveOffset: cursor.exclusiveOffset,
  })
  return toPreparedSnapshot(cursor.sourceName, cursor.sourceSessionId, cursor.sourceState, live)
}
