import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import { errorMessage } from '@host/platform'
import { isVerifierMember } from '@shared'
import { SwarmAddCodedError, type CreatedMemberBinding, type CreateMemberSpec } from '@host/swarm'
import {
  createForkValidationCompat,
  flushLiveSession,
  lookupOptionalService,
  requireDshAgents,
  requireDshSubagents,
} from '../dsh-compat.ts'
import { captureDelegatedBoundary } from './delegated-permissions.ts'
import {
  extractForkSnapshotEvents,
  prepareLiveForkEvents,
  type ForkCompat,
} from './fork/capture.ts'
import { isForkBoundaryRejection } from './fork/validation.ts'
import { applyDshModelSelection, toDshSelection } from './model-catalog.ts'
import type { DshSessionRegistry } from './session-registry.ts'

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
    validation: createForkValidationCompat(),
  }
}

export interface DshSpawnContext {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly registry: DshSessionRegistry
  readonly onChildRegistered: ((sessionId: string) => void) | undefined
  readonly onChildUnregistered?: ((sessionId: string) => void) | undefined
  readonly forkCompat: ForkCompat
}

function canSubagentActivate(ctx: Context, spec: CreateMemberSpec, parentAgent: Agent): boolean {
  if (spec.forkFrom !== null) return false
  const subagents = lookupOptionalService(ctx, 'subagents')
  if (subagents === undefined) return false
  if (typeof subagents.rootOf === 'function') {
    try {
      subagents.rootOf(parentAgent)
      return true
    } catch {
      return false
    }
  }
  return parentAgent.session.header.isSeeded !== true
}

async function spawnSubagentActivation(
  spawnCtx: DshSpawnContext,
  spec: CreateMemberSpec,
  parentAgent: Agent,
  childId: SessionId,
  dshSubagentName: string,
): Promise<CreatedMemberBinding> {
  const subagentRuntime = requireDshSubagents(spawnCtx.ctx)
  const provider = 'spawn'
  const controller = new AbortController()
  const selection = toDshSelection(spec.selection)
  const initialPrompt = await spec.beforeActivate?.()
  const activation = await subagentRuntime.startActivation({
    provider,
    delivery: 'caller',
    label: spec.name,
    name: dshSubagentName,
    childId,
    cwd: spec.workspace.path,
    parent: parentAgent,
    prompt: [{ type: 'text', text: initialPrompt ?? `@${spec.name} ${spec.brief}` }],
    agentOptions: { ...selection, reasoningEffort: selection.reasoningEffort },
    signal: controller.signal,
  })
  activation.result.catch(() => undefined)
  if (activation.childId !== childId) {
    spawnCtx.onChildRegistered?.(activation.childId)
  }
  spawnCtx.registry.registerChildCleanup(spec.name, async () => {
    controller.abort()
    await activation.dispose().catch(() => undefined)
  })
  return {
    conversationId: activation.childId,
    dshSubagentName,
    dshSessionId: activation.childId,
    initialTurnDelivered: true,
  }
}

async function spawnSeededAgent(
  spawnCtx: DshSpawnContext,
  spec: CreateMemberSpec,
  childId: SessionId,
  dshSubagentName: string,
): Promise<CreatedMemberBinding> {
  const agentRegistry = requireDshAgents(spawnCtx.ctx)
  const delegatingParent =
    spawnCtx.registry.resolveAgentByName(spawnCtx.ctx, spec.addedBy) ?? spawnCtx.rootAgent
  const capturedBoundary = captureDelegatedBoundary(
    spawnCtx.ctx,
    delegatingParent,
    spec.name,
    isVerifierMember({
      role: spec.role,
      ...(spec.duty !== undefined ? { duty: spec.duty } : {}),
      ...(spec.publicRole !== undefined ? { public_role: spec.publicRole } : {}),
    }),
  )
  const snapshot = spec.forkFrom?.snapshot
  const sourceSessionId = snapshot?.sourceSessionId ?? spec.forkFrom?.dshSessionId
  const snapshotEvents = snapshot !== undefined ? extractForkSnapshotEvents(snapshot) : null
  let rawSeed: readonly SessionEvent[] = []
  let parentEndSeq = 0
  if (spec.forkFrom !== null) {
    if (sourceSessionId === undefined || sourceSessionId.length === 0) {
      throw new SwarmAddCodedError(
        'fork_boundary_unsupported',
        `cannot fork ${JSON.stringify(spec.forkFrom.name)}: missing source session identity`,
      )
    }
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
        candidateEndSeq !== undefined &&
        Number.isSafeInteger(candidateEndSeq) &&
        candidateEndSeq >= 0
          ? Math.min(candidateEndSeq, rawSeed.length)
          : rawSeed.length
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
    }
  }
  const selection = toDshSelection(spec.selection)
  const inheritedCount = rawSeed.length
  let handle: Awaited<ReturnType<typeof agentRegistry.create>>
  try {
    handle = await capturedBoundary.createAndVerifyChild(rawSeed, (setup) =>
      agentRegistry.create({
        sessionId: childId,
        agentOptions: {
          ...selection,
          subagentDepth: capturedBoundary.delegationDepth,
        },
        meta: {
          cwd: spec.workspace.path,
          parentSession: delegatingParent.id,
          isSeeded: spec.forkFrom !== null,
          origin: 'subagent',
          delegationDepth: capturedBoundary.delegationDepth,
          ...(capturedBoundary.agentPreset !== undefined
            ? { agentPreset: capturedBoundary.agentPreset }
            : {}),
        },
        ...(spec.forkFrom !== null && sourceSessionId !== undefined
          ? {
              seed: rawSeed,
              inheritedEventCount: inheritedCount as SessionLogOffset,
              parentSource: {
                sessionId: sourceSessionId as SessionId,
                endSeq: parentEndSeq as SessionLogOffset,
              },
            }
          : {}),
        setup: (childCtx, child) => {
          setup(childCtx, child)
          if (spec.forkFrom !== null) applyDshModelSelection(child, selection)
        },
      }),
    )
  } catch (error) {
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
  spawnCtx.registry.registerChildCleanup(spec.name, async () => {
    await handle.dispose().catch(() => undefined)
  })
  if (handle.agent.id !== childId) {
    spawnCtx.onChildRegistered?.(handle.agent.id)
  }
  return {
    conversationId: handle.agent.id,
    dshSubagentName,
    dshSessionId: handle.agent.id,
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
  const initialTurnViaSubagent = canSubagentActivate(spawnCtx.ctx, spec, parentAgent)
  spawnCtx.onChildRegistered?.(childId)
  spawnCtx.registry.setPendingSetup(childId, {
    spec,
    dshSubagentName,
    ...(initialTurnViaSubagent ? { initialTurnViaSubagent: true } : {}),
  })

  try {
    return initialTurnViaSubagent
      ? await spawnSubagentActivation(spawnCtx, spec, parentAgent, childId, dshSubagentName)
      : await spawnSeededAgent(spawnCtx, spec, childId, dshSubagentName)
  } catch (error) {
    await spawnCtx.registry.rollbackMember(spawnCtx.ctx, spec.name, {
      extraSessionIds: [childId],
      onChildUnregistered: spawnCtx.onChildUnregistered,
    })
    throw error
  }
}
