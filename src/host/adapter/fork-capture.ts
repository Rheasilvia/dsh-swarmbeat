import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  SessionEvent,
  SessionId,
  SessionLogOffset,
  SessionMessageProjection,
} from '@deepseek-ai/dsh-session'
import { deriveMemberState, type SwarmMemberRecord } from '@shared'
import type {
  CapturedForkCursor,
  ForkBoundaryResult,
  ForkSourceState,
  PreparedForkSnapshot,
} from '@host/swarm'
import { normalizeCompletedTurnForkPrefix } from './fork-tail-normalization.ts'
import type { DshSessionRegistry } from './session-registry.ts'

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

export function sliceThroughLatestEndedTurn(
  events: readonly SessionEvent[],
  exclusiveOffset?: number,
): readonly SessionEvent[] {
  const limit =
    exclusiveOffset !== undefined
      ? Math.min(events.length, Math.max(0, exclusiveOffset))
      : events.length
  let lastTurnEndIndex = -1
  for (let i = 0; i < limit; i += 1) {
    const event = events[i]
    if (event === undefined) continue
    if (exclusiveOffset !== undefined && Number(event.seq) >= exclusiveOffset) break
    if (event.type === 'turn/end') {
      lastTurnEndIndex = i
    }
  }
  return lastTurnEndIndex >= 0
    ? Object.freeze(events.slice(0, lastTurnEndIndex + 1))
    : Object.freeze([])
}

export function extractForkSnapshotEvents(
  snapshot: PreparedForkSnapshot,
): readonly SessionEvent[] | null {
  if (!Array.isArray(snapshot.payload)) return null
  return snapshot.payload as readonly SessionEvent[]
}

export function captureDshForkCursor(
  deps: {
    readonly ctx: Context
    readonly rootAgent: Agent
    readonly registry: DshSessionRegistry
  },
  source: SwarmMemberRecord,
): ForkBoundaryResult<CapturedForkCursor> {
  if (source.status === 'starting') {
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
  const derived = deriveMemberState(source)
  const sourceState: ForkSourceState =
    derived === 'killed' ? 'killed' : derived === 'stopped' ? 'stopped' : 'active'
  if (sourceState !== 'active') {
    return {
      ok: true,
      value: {
        sourceName: source.name,
        sourceSessionId,
        exclusiveOffset: null,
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

export function prepareDshForkSnapshot(
  deps: {
    readonly ctx: Context
    readonly rootAgent: Agent
  },
  cursor: CapturedForkCursor,
): ForkBoundaryResult<PreparedForkSnapshot> {
  if (cursor.sourceState !== 'active' || cursor.exclusiveOffset === null) {
    return {
      ok: false,
      code: 'source_unavailable',
      reason: `cannot fork ${JSON.stringify(cursor.sourceName)}: source member is ${cursor.sourceState} and has no active session available`,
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
  const sessions = deps.ctx.reflect.get('sessions') as
    { readonly messageProjections?: readonly SessionMessageProjection[] } | undefined
  const normalized = normalizeCompletedTurnForkPrefix({
    sourceName: cursor.sourceName,
    sourceSessionId: cursor.sourceSessionId,
    events: boundedEvents,
    exclusiveOffset: cursor.exclusiveOffset,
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
      sourceName: cursor.sourceName,
      sourceSessionId: cursor.sourceSessionId,
      endSeq: normalized.value.parentEndSeq,
      sourceState: cursor.sourceState,
      payload: normalized.value.events,
    },
  }
}
