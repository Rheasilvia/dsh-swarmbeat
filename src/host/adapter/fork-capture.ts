import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  SessionEvent,
  SessionId,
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
import { isRecord } from './fork-prefix-validation.ts'
import { normalizeCompletedTurnForkPrefix } from './fork-tail-normalization.ts'
import { flushLiveSession } from './helpers.ts'
import type { DshSessionRegistry } from './session-registry.ts'
import { readPersistedForkPrefix } from './persisted-fork-reader.ts'

export function findLiveDshAgent(
  ctx: Context,
  rootAgent: Agent,
  sessionId: string,
): Agent | undefined {
  const agents = ctx.reflect.get('agents') as Context['agents'] | undefined
  const fromRegistry = agents?.get(sessionId as SessionId)
  if (fromRegistry !== undefined) return fromRegistry
  return rootAgent.id === sessionId ? rootAgent : undefined
}

function isSessionEvent(value: unknown): value is SessionEvent {
  if (!isRecord(value)) return false
  const type = value['type']
  const seq = value['seq']
  const time = value['time']
  return (
    typeof type === 'string' &&
    typeof seq === 'number' &&
    Number.isInteger(seq) &&
    typeof time === 'number' &&
    Number.isInteger(time) &&
    value['data'] !== undefined
  )
}

function isSessionEventArray(value: unknown): value is readonly SessionEvent[] {
  return Array.isArray(value) && value.every(isSessionEvent)
}

export function extractForkSnapshotEvents(
  snapshot: PreparedForkSnapshot,
): readonly SessionEvent[] | null {
  if (!isSessionEventArray(snapshot.payload)) return null
  return snapshot.payload
}

export function captureDshForkCursor(
  deps: {
    readonly ctx: Context
    readonly rootAgent: Agent
    readonly registry: DshSessionRegistry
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
    source.dsh_session_id ?? deps.registry.sessionIdOf(source.name) ?? source.conversation_id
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
  const liveAgent = findLiveDshAgent(deps.ctx, deps.rootAgent, sourceSessionId)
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

function normalizeForkSnapshot(input: {
  readonly ctx: Context
  readonly sourceName: string
  readonly sourceSessionId: string
  readonly sourceState: ForkSourceState
  readonly events: readonly SessionEvent[]
  readonly exclusiveOffset?: number
}): ForkBoundaryResult<PreparedForkSnapshot> {
  const sessions = input.ctx.reflect.get('sessions') as
    { readonly messageProjections?: readonly SessionMessageProjection[] } | undefined
  const normalized = normalizeCompletedTurnForkPrefix({
    sourceName: input.sourceName,
    sourceSessionId: input.sourceSessionId,
    events: input.events,
    ...(input.exclusiveOffset !== undefined ? { exclusiveOffset: input.exclusiveOffset } : {}),
    ...(sessions?.messageProjections !== undefined
      ? { projections: sessions.messageProjections }
      : {}),
  })
  if (!normalized.ok) {
    return normalized
  }
  return {
    ok: true,
    value: {
      sourceName: input.sourceName,
      sourceSessionId: input.sourceSessionId,
      endSeq: normalized.value.parentEndSeq,
      sourceState: input.sourceState,
      payload: normalized.value.events,
    },
  }
}

export async function prepareDshForkSnapshot(
  deps: {
    readonly ctx: Context
    readonly rootAgent: Agent
  },
  cursor: CapturedForkCursor,
): Promise<ForkBoundaryResult<PreparedForkSnapshot>> {
  if (cursor.sourceState !== 'active') {
    const persisted = await readPersistedForkPrefix(
      deps.ctx,
      cursor.sourceName,
      cursor.sourceSessionId,
      cursor.requiredTurnEnd,
    )
    if (!persisted.ok) {
      return persisted
    }
    return normalizeForkSnapshot({
      ctx: deps.ctx,
      sourceName: cursor.sourceName,
      sourceSessionId: cursor.sourceSessionId,
      sourceState: cursor.sourceState,
      events: persisted.value,
    })
  }
  if (cursor.exclusiveOffset === null) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(cursor.sourceName)}: active source has no fork cursor offset`,
    }
  }
  const liveAgent = findLiveDshAgent(deps.ctx, deps.rootAgent, cursor.sourceSessionId)
  if (liveAgent === undefined) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(cursor.sourceName)}: source session ${JSON.stringify(cursor.sourceSessionId)} is unavailable`,
    }
  }
  const boundedEvents = liveAgent.session.snapshotEvents(
    0 as SessionLogOffset,
    cursor.exclusiveOffset as SessionLogOffset,
  )
  const snapshot = normalizeForkSnapshot({
    ctx: deps.ctx,
    sourceName: cursor.sourceName,
    sourceSessionId: cursor.sourceSessionId,
    sourceState: cursor.sourceState,
    events: boundedEvents,
    exclusiveOffset: cursor.exclusiveOffset,
  })
  if (snapshot.ok) await flushLiveSession(deps.ctx, liveAgent)
  return snapshot
}
