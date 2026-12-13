import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type {
  SessionEvent,
  SessionId,
  SessionLogOffset,
  SessionMessageProjection,
} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import { SwarmAddCodedError, type CreatedMemberBinding, type CreateMemberSpec } from '@host/swarm'
import {
  applyAndVerifyDelegatedBoundary,
  captureDelegatedBoundary,
  isForkBoundaryRejection,
  validateSeedPrefixForFork,
} from './delegated-permissions.ts'
import { extractForkSnapshotEvents, findLiveDshAgent } from './fork-capture.ts'
import { normalizeCompletedTurnForkPrefix } from './fork-tail-normalization.ts'
import { formatInitialAssignmentPrompt } from './helpers.ts'
import type { DshSessionRegistry } from './session-registry.ts'

export function getSubagentRuntimeFromCtx(ctx: Context): NonNullable<Context['subagents']> {
  const subagents = ctx.reflect.get('subagents') as Context['subagents'] | undefined
  if (subagents === undefined) {
    throw new Error('subagent runtime is unavailable for swarm worker creation')
  }
  return subagents
}

export function getAgentRegistryFromCtx(ctx: Context): NonNullable<Context['agents']> {
  const agents = ctx.reflect.get('agents') as Context['agents'] | undefined
  if (agents === undefined) {
    throw new Error('agent registry is unavailable for swarm member operations')
  }
  return agents
}

export interface DshSpawnContext {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly registry: DshSessionRegistry
  readonly onChildRegistered: ((sessionId: string) => void) | undefined
  readonly onChildUnregistered?: ((sessionId: string) => void) | undefined
  readonly resolveModelSelection: (model: string, referenceAgent: Agent) => ModelSelection
}

export interface DshMemberSpawnStrategy {
  readonly name: string
  canHandle(ctx: Context, spec: CreateMemberSpec): boolean
  spawn(spawnCtx: DshSpawnContext, spec: CreateMemberSpec): Promise<CreatedMemberBinding>
}

export const SubagentActivationSpawnStrategy: DshMemberSpawnStrategy = {
  name: 'subagent-activation',
  canHandle(ctx: Context, spec: CreateMemberSpec): boolean {
    if (spec.forkFrom !== null) return false
    const subagents = ctx.reflect.get('subagents') as Context['subagents'] | undefined
    return subagents !== undefined
  },
  async spawn(spawnCtx: DshSpawnContext, spec: CreateMemberSpec): Promise<CreatedMemberBinding> {
    const childId = randomUUID() as SessionId
    const dshSubagentName = spawnCtx.registry.allocateSubagentName(spec.name)
    spawnCtx.onChildRegistered?.(childId)
    spawnCtx.registry.setPendingSetup(childId, {
      spec,
      dshSubagentName,
      viaStartActivation: true,
    })

    try {
      const subagentRuntime = getSubagentRuntimeFromCtx(spawnCtx.ctx)
      const parentAgent =
        spawnCtx.registry.resolveAgentByName(spawnCtx.ctx, spec.addedBy) ?? spawnCtx.rootAgent
      const provider = 'spawn'
      const controller = new AbortController()
      const selection = spawnCtx.resolveModelSelection(spec.model, parentAgent)
      const activation = await subagentRuntime.startActivation({
        provider,
        delivery: 'caller',
        label: spec.name,
        name: dshSubagentName,
        childId,
        cwd: spec.workspace.path,
        parent: parentAgent,
        prompt: [{ type: 'text', text: formatInitialAssignmentPrompt(spec) }],
        agentOptions: selection,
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
      }
    } catch (error) {
      const boundId = spawnCtx.registry.sessionIdOf(spec.name)
      spawnCtx.registry.deletePendingSetup(childId)
      await spawnCtx.registry.unbindAndStopMember(spawnCtx.ctx, spec.name).catch(() => undefined)
      spawnCtx.registry.releaseSubagentName(spec.name)
      spawnCtx.onChildUnregistered?.(childId)
      if (boundId !== undefined && boundId !== childId) {
        spawnCtx.onChildUnregistered?.(boundId)
      }
      throw error
    }
  },
}

export const SeededAgentSpawnStrategy: DshMemberSpawnStrategy = {
  name: 'seeded-agent',
  canHandle(): boolean {
    return true
  },
  async spawn(spawnCtx: DshSpawnContext, spec: CreateMemberSpec): Promise<CreatedMemberBinding> {
    const childId = randomUUID() as SessionId
    const dshSubagentName = spawnCtx.registry.allocateSubagentName(spec.name)
    spawnCtx.onChildRegistered?.(childId)
    spawnCtx.registry.setPendingSetup(childId, {
      spec,
      dshSubagentName,
      viaStartActivation: false,
    })

    try {
      const agentRegistry = getAgentRegistryFromCtx(spawnCtx.ctx)
      const delegatingParent =
        spawnCtx.registry.resolveAgentByName(spawnCtx.ctx, spec.addedBy) ?? spawnCtx.rootAgent
      const capturedBoundary = captureDelegatedBoundary(spawnCtx.ctx, delegatingParent, spec.name)
      const snapshot = spec.forkFrom?.snapshot
      const sourceSessionId = snapshot?.sourceSessionId ?? spec.forkFrom?.dshSessionId
      let sourceAgent =
        sourceSessionId !== undefined
          ? findLiveDshAgent(spawnCtx.ctx, spawnCtx.rootAgent, sourceSessionId)
          : undefined
      if (
        sourceAgent === undefined &&
        sourceSessionId !== undefined &&
        (snapshot === undefined || snapshot.sourceState === 'active')
      ) {
        const resumedSource = await agentRegistry
          .resume({ resumeSessionId: sourceSessionId as SessionId })
          .catch(() => null)
        if (resumedSource !== null) {
          sourceAgent = resumedSource.agent
        }
      }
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
          rawSeed = snapshotEvents
          parentEndSeq = Math.min(snapshot?.endSeq ?? rawSeed.length, rawSeed.length)
        } else {
          const fallbackEvents =
            snapshot !== undefined && sourceAgent !== undefined
              ? sourceAgent.session.snapshotEvents(
                  0 as SessionLogOffset,
                  snapshot.endSeq as SessionLogOffset,
                )
              : sourceAgent !== undefined
                ? sourceAgent.session.snapshotEvents()
                : []
          const sessions = spawnCtx.ctx.reflect.get('sessions') as
            { readonly messageProjections?: readonly SessionMessageProjection[] } | undefined
          const normalized = normalizeCompletedTurnForkPrefix({
            sourceName: spec.forkFrom.name,
            sourceSessionId,
            events: fallbackEvents,
            ...(snapshot !== undefined ? { exclusiveOffset: snapshot.endSeq } : {}),
            ...(sessions?.messageProjections !== undefined
              ? { projections: sessions.messageProjections }
              : {}),
          })
          if (!normalized.ok) {
            throw new SwarmAddCodedError(
              normalized.code === 'no_ended_turn' ? 'fork_boundary_unsupported' : normalized.code,
              normalized.reason,
            )
          }
          rawSeed = normalized.value.events
          parentEndSeq = normalized.value.parentEndSeq
        }
      }
      const selection = spawnCtx.resolveModelSelection(spec.model, sourceAgent ?? delegatingParent)
      const inheritedCount = rawSeed.length
      if (spec.forkFrom !== null) {
        validateSeedPrefixForFork(spec.forkFrom.name, rawSeed, inheritedCount)
      }
      if (
        spec.forkFrom !== null &&
        sourceAgent !== undefined &&
        (snapshot === undefined || snapshot.sourceState === 'active')
      ) {
        const sessions = spawnCtx.ctx.reflect.get('sessions') as
          | {
              readonly get?: (id: SessionId) => Agent['session'] | undefined
              readonly flush?: (session: Agent['session']) => Promise<boolean>
            }
          | undefined
        if (
          sessions !== undefined &&
          typeof sessions.get === 'function' &&
          typeof sessions.flush === 'function' &&
          sessions.get(sourceAgent.id) === sourceAgent.session
        ) {
          await sessions.flush(sourceAgent.session).catch(() => undefined)
        }
      }
      let setupInvoked = false
      let handle: Awaited<ReturnType<typeof agentRegistry.create>>
      try {
        handle = await agentRegistry.create({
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
          setup: (childCtx, childAgent) => {
            setupInvoked = true
            applyAndVerifyDelegatedBoundary({
              childCtx,
              childSession: childAgent.session,
              delegatingParent,
              captured: capturedBoundary,
            })
          },
        })
      } catch (error) {
        if (error instanceof SwarmAddCodedError) {
          throw error
        }
        if (spec.forkFrom !== null && isForkBoundaryRejection(error)) {
          throw new SwarmAddCodedError(
            'fork_boundary_unsupported',
            error instanceof Error ? error.message : String(error),
            { cause: error },
          )
        }
        throw error
      }
      if (!setupInvoked) {
        try {
          applyAndVerifyDelegatedBoundary({
            childCtx: handle.agent.ctx,
            childSession: handle.agent.session,
            delegatingParent,
            captured: capturedBoundary,
          })
        } catch (error) {
          await handle.dispose().catch(() => undefined)
          throw error
        }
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
    } catch (error) {
      const boundId = spawnCtx.registry.sessionIdOf(spec.name)
      spawnCtx.registry.deletePendingSetup(childId)
      await spawnCtx.registry.unbindAndStopMember(spawnCtx.ctx, spec.name).catch(() => undefined)
      spawnCtx.registry.releaseSubagentName(spec.name)
      spawnCtx.onChildUnregistered?.(childId)
      if (boundId !== undefined && boundId !== childId) {
        spawnCtx.onChildUnregistered?.(boundId)
      }
      throw error
    }
  },
}

export function createDefaultDshSpawnStrategies(): readonly DshMemberSpawnStrategy[] {
  return [SubagentActivationSpawnStrategy, SeededAgentSpawnStrategy]
}
