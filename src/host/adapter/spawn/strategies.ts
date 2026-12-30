import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { errorMessage } from '@host/platform'
import { SwarmAddCodedError, type CreatedMemberBinding, type CreateMemberSpec } from '@host/swarm'
import { flushLiveSession, lookupOptionalService } from '@host/compat'
import type { ForkCompat } from '../fork/capture.ts'
import { resolveValidatedForkSeed } from '../fork/seed.ts'
import { isForkBoundaryRejection } from '../fork/validation.ts'
import type { DshRuntimeProvider } from '../provider.ts'
import type { WorkspaceAuthority } from '../isolation.ts'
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
  readonly workspaceAuthority?: WorkspaceAuthority | undefined
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly provider: DshRuntimeProvider
  readonly registry: DshSessionRegistry
  readonly onChildRegistered: ((sessionId: string) => void) | undefined
  readonly onChildUnregistered?: ((sessionId: string) => void) | undefined
  readonly signal?: AbortSignal
}

export function spawnDshMember(
  spawnCtx: DshSpawnContext,
  spec: CreateMemberSpec,
): Promise<CreatedMemberBinding> {
  return spawnCtx.registry.trackSpawn(runSpawnDshMember(spawnCtx, spec))
}

async function runSpawnDshMember(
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
    const seed =
      initialTurnViaSubagent || spec.forkFrom === null
        ? null
        : resolveValidatedForkSeed(spec.forkFrom)
    const created = await spawnCtx.provider.createMemberSession({
      ctx: spawnCtx.ctx,
      workspaceAuthority: spawnCtx.workspaceAuthority,
      rootAgent: spawnCtx.rootAgent,
      parentAgent,
      childId,
      dshSubagentName,
      spec,
      seed,
      initialTurnViaSubagent,
      ...(spawnCtx.signal !== undefined ? { signal: spawnCtx.signal } : {}),
    })
    if (spawnCtx.signal?.aborted) {
      await Promise.resolve()
        .then(created.cleanup)
        .catch(() => undefined)
      throw spawnCtx.signal.reason instanceof Error
        ? spawnCtx.signal.reason
        : new Error('Swarm member creation aborted')
    }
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
