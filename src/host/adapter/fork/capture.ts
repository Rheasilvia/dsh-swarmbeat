import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  SessionEvent,
  SessionLogOffset,
  SessionMessageProjection,
} from '@deepseek-ai/dsh-session'
import {
  deriveForkSourceState,
  isMemberStarting,
  type ForkSourceState,
  type SwarmMemberRecord,
} from '@shared'
import type { CapturedForkCursor, ForkBoundaryResult, PreparedForkSnapshot } from '@host/swarm'
import { readPersistedForkPrefix, type ForkPersistenceService } from './persisted-reader.ts'
import {
  normalizeCompletedTurnForkPrefix,
  normalizeValidatedForkPrefix,
  type NormalizedForkPrefix,
} from './tail-normalization.ts'
import { validateContiguousSessionEvents, type ForkValidationCompat } from './validation.ts'

export interface ForkCompat {
  readonly findLiveAgent: (sessionId: string) => Agent | undefined
  readonly flushLiveSession: (agent: Agent) => Promise<void>
  readonly getSessionPersistence: () => ForkPersistenceService | undefined
  readonly getMessageProjections: () => readonly SessionMessageProjection[] | undefined
  readonly validation: ForkValidationCompat
}

export function extractForkSnapshotEvents(
  snapshot: PreparedForkSnapshot,
): readonly SessionEvent[] | null {
  if (!Array.isArray(snapshot.payload)) return null
  const validated = validateContiguousSessionEvents(snapshot.payload)
  return validated.ok ? validated.events : null
}

export function captureDshForkCursor(
  deps: {
    readonly compat: Pick<ForkCompat, 'findLiveAgent'>
    readonly sessionIdOf: (memberName: string) => string | undefined
  },
  source: SwarmMemberRecord,
): ForkBoundaryResult<CapturedForkCursor> {
  if (isMemberStarting(source)) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(source.name)}: member is still starting and has no initialized session yet`,
    }
  }
  const sourceSessionId =
    source.dsh_session_id ?? deps.sessionIdOf(source.name) ?? source.conversation_id
  if (sourceSessionId === null || sourceSessionId.length === 0) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(source.name)}: member has no initialized session yet`,
    }
  }
  const sourceState = deriveForkSourceState(source)
  if (sourceState !== 'active') {
    const turnEnd = source.dsh_last_turn_end
    if (turnEnd !== undefined && (!Number.isSafeInteger(turnEnd) || turnEnd < 0)) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(source.name)}: invalid recorded turn boundary`,
      }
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
  const liveAgent = deps.compat.findLiveAgent(sourceSessionId)
  if (liveAgent === undefined) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(source.name)}: active session ${JSON.stringify(sourceSessionId)} is not loaded in memory`,
    }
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

function toPreparedSnapshot(
  sourceName: string,
  sourceSessionId: string,
  sourceState: ForkSourceState,
  normalized: ForkBoundaryResult<NormalizedForkPrefix>,
): ForkBoundaryResult<PreparedForkSnapshot> {
  if (!normalized.ok) {
    return normalized
  }
  return {
    ok: true,
    value: {
      sourceName,
      sourceSessionId,
      endSeq: normalized.value.parentEndSeq,
      sourceState,
      payload: normalized.value.events,
    },
  }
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
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(input.sourceName)}: source session ${JSON.stringify(input.sourceSessionId)} is unavailable`,
    }
  }
  const boundedEvents =
    input.exclusiveOffset !== undefined
      ? liveAgent.session.snapshotEvents(
          0 as SessionLogOffset,
          input.exclusiveOffset as SessionLogOffset,
        )
      : liveAgent.session.snapshotEvents()
  const projections = deps.compat.getMessageProjections()
  const normalized = normalizeCompletedTurnForkPrefix(
    {
      sourceName: input.sourceName,
      sourceSessionId: input.sourceSessionId,
      events: boundedEvents,
      ...(input.exclusiveOffset !== undefined ? { exclusiveOffset: input.exclusiveOffset } : {}),
      ...(projections !== undefined ? { projections } : {}),
    },
    deps.compat.validation,
  )
  if (normalized.ok) {
    await deps.compat.flushLiveSession(liveAgent)
  }
  return normalized
}

export async function prepareDshForkSnapshot(
  deps: { readonly compat: ForkCompat },
  cursor: CapturedForkCursor,
): Promise<ForkBoundaryResult<PreparedForkSnapshot>> {
  if (cursor.sourceState !== 'active') {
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
      normalizeValidatedForkPrefix(
        {
          sourceName: cursor.sourceName,
          sourceSessionId: cursor.sourceSessionId,
          events: persisted.value,
          ...(projections !== undefined ? { projections } : {}),
        },
        deps.compat.validation,
      ),
    )
  }
  if (cursor.exclusiveOffset === null) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(cursor.sourceName)}: active source has no fork cursor offset`,
    }
  }
  const live = await prepareLiveForkEvents(deps, {
    sourceName: cursor.sourceName,
    sourceSessionId: cursor.sourceSessionId,
    exclusiveOffset: cursor.exclusiveOffset,
  })
  return toPreparedSnapshot(cursor.sourceName, cursor.sourceSessionId, cursor.sourceState, live)
}
