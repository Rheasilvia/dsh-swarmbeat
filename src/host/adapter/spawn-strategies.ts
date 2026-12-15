import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import { SwarmAddCodedError, type CreatedMemberBinding, type CreateMemberSpec } from '@host/swarm'
import {
  buildSessionHeaderCompat,
  checkSessionLogCompat,
  flushLiveSession,
  foldSessionSurface,
  isNonNegativeSafeInt,
  lookupOptionalService,
  requireDshAgents,
  requireDshSubagents,
  validateSessionLogCompat,
} from '../dsh-compat.ts'
import { captureDelegatedBoundary } from './delegated-permissions.ts'
import {
  extractForkSnapshotEvents,
  prepareLiveForkEvents,
  type ForkCompat,
} from './fork/capture.ts'
import { isForkBoundaryRejection, type ForkValidationCompat } from './fork/validation.ts'
import type { DshSessionRegistry } from './session-registry.ts'

export const DEFAULT_FORK_VALIDATION_COMPAT: ForkValidationCompat = {
  buildSessionHeader: buildSessionHeaderCompat,
  checkSessionLog: checkSessionLogCompat,
  validateSessionLog: validateSessionLogCompat,
  foldSessionSurface,
  isNonNegativeSafeInt,
}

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
    validation: DEFAULT_FORK_VALIDATION_COMPAT,
  }
}

export interface DshSpawnContext {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly registry: DshSessionRegistry
  readonly onChildRegistered: ((sessionId: string) => void) | undefined
  readonly onChildUnregistered?: ((sessionId: string) => void) | undefined
  readonly resolveModelSelection: (model: string, referenceAgent: Agent) => ModelSelection
  readonly forkCompat?: ForkCompat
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
    return lookupOptionalService(ctx, 'subagents') !== undefined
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
      const subagentRuntime = requireDshSubagents(spawnCtx.ctx)
      const parentAgent =
        spawnCtx.registry.resolveAgentByName(spawnCtx.ctx, spec.addedBy) ?? spawnCtx.rootAgent
      const provider = 'spawn'
      const controller = new AbortController()
      const selection = spawnCtx.resolveModelSelection(spec.model, parentAgent)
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
      await spawnCtx.registry.rollbackMember(spawnCtx.ctx, spec.name, {
        extraSessionIds: [childId],
        onChildUnregistered: spawnCtx.onChildUnregistered,
      })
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
      const agentRegistry = requireDshAgents(spawnCtx.ctx)
      const delegatingParent =
        spawnCtx.registry.resolveAgentByName(spawnCtx.ctx, spec.addedBy) ?? spawnCtx.rootAgent
      const forkCompat =
        spawnCtx.forkCompat ?? createDshForkCompat(spawnCtx.ctx, spawnCtx.rootAgent)
      const capturedBoundary = captureDelegatedBoundary(spawnCtx.ctx, delegatingParent, spec.name)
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
            { compat: forkCompat },
            {
              sourceName: spec.forkFrom.name,
              sourceSessionId,
              ...(snapshot !== undefined ? { exclusiveOffset: snapshot.endSeq } : {}),
            },
          )
          if (!livePrepared.ok) {
            throw new SwarmAddCodedError(
              livePrepared.code === 'no_ended_turn'
                ? 'fork_boundary_unsupported'
                : livePrepared.code,
              livePrepared.reason,
            )
          }
          rawSeed = livePrepared.value.events
          parentEndSeq = livePrepared.value.parentEndSeq
        }
      }
      const selection = spawnCtx.resolveModelSelection(spec.model, delegatingParent)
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
            setup,
          }),
        )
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
      await spawnCtx.registry.rollbackMember(spawnCtx.ctx, spec.name, {
        extraSessionIds: [childId],
        onChildUnregistered: spawnCtx.onChildUnregistered,
      })
      throw error
    }
  },
}

export function createDefaultDshSpawnStrategies(): readonly DshMemberSpawnStrategy[] {
  return [SubagentActivationSpawnStrategy, SeededAgentSpawnStrategy]
}
