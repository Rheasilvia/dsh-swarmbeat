import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { errorMessage } from '@host/platform'
import { SwarmAddCodedError, type CreatedMemberBinding, type CreateMemberSpec } from '@host/swarm'
import { flushLiveSession, lookupOptionalService } from '@host/compat'
import {
  extractForkSnapshotEvents,
  prepareLiveForkEvents,
  type ForkCompat,
} from '../fork/capture.ts'
import { isForkBoundaryRejection } from '../fork/validation.ts'
import type { DshMemberSeedInput, DshRuntimeProvider } from '../provider.ts'
import type { DshSessionRegistry } from '../sessions.ts'

export function createDshForkCompat(ctx: Context, rootAgent: Agent): ForkCompat {
  return {
    findLiveAgent: (sessionId) => {
      const fromRegistry = lookupOptionalService(ctx, 'agents')?.get(sessionId as SessionId)
      if (fromRegistry !== undefined) return fromRegistry
      return rootAgent.id === sessionId ? rootAgent : undefined
    },
    flushLiveSession: (agent) => flushLiveSession(ctx, agent),
    getSessionPersistence: () => lookupOptionalService(ctx, 'sessionPersistence'),
    getMessageProjections: () => lookupOptionalService(ctx, 'sessions')?.messageProjections,
  }
}

export interface DshSpawnContext {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly provider: DshRuntimeProvider
  readonly registry: DshSessionRegistry
  readonly onChildRegistered: ((sessionId: string) => void) | undefined
  readonly onChildUnregistered?: ((sessionId: string) => void) | undefined
  readonly forkCompat: ForkCompat
}

async function prepareSeedInput(
  spawnCtx: DshSpawnContext,
  spec: CreateMemberSpec,
): Promise<DshMemberSeedInput | null> {
  if (spec.forkFrom === null) return null
  const snapshot = spec.forkFrom.snapshot
  const sourceSessionId = snapshot?.sourceSessionId ?? spec.forkFrom.dshSessionId
  if (sourceSessionId === undefined || sourceSessionId.length === 0) {
    throw new SwarmAddCodedError(
      'fork_boundary_unsupported',
      `cannot fork ${JSON.stringify(spec.forkFrom.name)}: missing source session identity`,
    )
  }
  const snapshotEvents = snapshot !== undefined ? extractForkSnapshotEvents(snapshot) : null
  let rawSeed: readonly SessionEvent[] = []
  let parentEndSeq = 0
  let repaired = false
  if (snapshotEvents !== null) {
    if (snapshotEvents.length === 0) {
      throw new SwarmAddCodedError(
        'fork_boundary_unsupported',
        `cannot fork ${JSON.stringify(spec.forkFrom.name)}: invalid inherited boundary (0/0)`,
      )
    }
    rawSeed = snapshotEvents
    const candidateEndSeq = snapshot?.endSeq
    parentEndSeq =
      candidateEndSeq !== undefined && Number.isSafeInteger(candidateEndSeq) && candidateEndSeq >= 0
        ? Math.min(candidateEndSeq, rawSeed.length)
        : rawSeed.length
    repaired = parentEndSeq < rawSeed.length
  } else {
    const livePrepared = await prepareLiveForkEvents(
      { compat: spawnCtx.forkCompat },
      {
        sourceName: spec.forkFrom.name,
        sourceSessionId,
        ...(snapshot !== undefined ? { exclusiveOffset: snapshot.endSeq } : {}),
      },
    )
    if (!livePrepared.ok) {
      throw new SwarmAddCodedError(
        livePrepared.code === 'no_ended_turn' ? 'fork_boundary_unsupported' : livePrepared.code,
        livePrepared.reason,
      )
    }
    rawSeed = livePrepared.value.events
    parentEndSeq = livePrepared.value.parentEndSeq
    repaired = livePrepared.value.repaired
  }

  return {
    sourceName: spec.forkFrom.name,
    sourceSessionId,
    events: rawSeed,
    inheritedEventCount: rawSeed.length,
    parentEndSeq,
    repaired,
  }
}

export async function spawnDshMember(
  spawnCtx: DshSpawnContext,
  spec: CreateMemberSpec,
): Promise<CreatedMemberBinding> {
  const childId = randomUUID() as SessionId
  const dshSubagentName = spawnCtx.registry.allocateSubagentName(spec.name)
  const parentAgent =
    spawnCtx.registry.resolveAgentByName(spawnCtx.ctx, spec.addedBy) ?? spawnCtx.rootAgent
  const initialTurnViaSubagent = spawnCtx.provider.canActivateViaSubagent(
    spawnCtx.ctx,
    spec,
    parentAgent,
  )
  spawnCtx.onChildRegistered?.(childId)
  spawnCtx.registry.setPendingSetup(childId, {
    spec,
    dshSubagentName,
    ...(initialTurnViaSubagent ? { initialTurnViaSubagent: true } : {}),
  })

  try {
    const seed = initialTurnViaSubagent ? null : await prepareSeedInput(spawnCtx, spec)
    const created = await spawnCtx.provider.createMemberSession({
      ctx: spawnCtx.ctx,
      rootAgent: spawnCtx.rootAgent,
      parentAgent,
      delegatingParent: parentAgent,
      childId,
      dshSubagentName,
      spec,
      seed,
      initialTurnViaSubagent,
    })
    if (created.sessionId !== childId) {
      spawnCtx.onChildRegistered?.(created.sessionId)
    }
    spawnCtx.registry.registerChildCleanup(spec.name, created.cleanup)
    return {
      conversationId: created.sessionId,
      dshSubagentName,
      dshSessionId: created.sessionId,
      ...(created.initialTurnDelivered === true ? { initialTurnDelivered: true } : {}),
    }
  } catch (error) {
    await spawnCtx.registry.rollbackMember(spawnCtx.ctx, spec.name, {
      extraSessionIds: [childId],
      onChildUnregistered: spawnCtx.onChildUnregistered,
    })
    if (error instanceof SwarmAddCodedError) {
      throw error
    }
    if (spec.forkFrom !== null && isForkBoundaryRejection(error)) {
      throw new SwarmAddCodedError('fork_boundary_unsupported', errorMessage(error), {
        cause: error,
      })
    }
    throw error
  }
}
