import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import type { CreatedMemberBinding, CreateMemberSpec } from '@host/swarm'
import { extractForkSnapshotEvents, sliceThroughLatestEndedTurn } from './fork-capture.ts'
import { formatInitialAssignmentPrompt, makeBoardWakeMessage } from './helpers.ts'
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
    const subagents = ctx.reflect.get('subagents') as Context['subagents'] | undefined
    if (subagents === undefined) return false
    if (spec.forkFrom === null) return true
    return spec.forkFrom.name === 'coordinator' && spec.addedBy === 'coordinator'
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
      const provider = spec.forkFrom !== null ? 'fork' : 'spawn'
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
      spawnCtx.registry.deletePendingSetup(childId)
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
      const snapshot = spec.forkFrom?.snapshot
      const sourceSessionId = snapshot?.sourceSessionId ?? spec.forkFrom?.dshSessionId
      let sourceAgent =
        sourceSessionId !== undefined ? agentRegistry.get(sourceSessionId as SessionId) : undefined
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
      const rawSeed: readonly SessionEvent[] =
        snapshotEvents !== null
          ? snapshotEvents
          : snapshot !== undefined && sourceAgent !== undefined
            ? sliceThroughLatestEndedTurn(
                sourceAgent.session.snapshotEvents(
                  0 as SessionLogOffset,
                  snapshot.endSeq as SessionLogOffset,
                ),
                snapshot.endSeq,
              )
            : sourceAgent !== undefined
              ? sliceThroughLatestEndedTurn(sourceAgent.session.snapshotEvents())
              : []
      const selection = spawnCtx.resolveModelSelection(
        spec.model,
        sourceAgent ?? spawnCtx.rootAgent,
      )
      const parentSessionId =
        (sourceSessionId as SessionId | undefined) ?? sourceAgent?.id ?? spawnCtx.rootAgent.id
      const handle = await agentRegistry.create({
        sessionId: childId,
        agentOptions: selection,
        meta: {
          cwd: spec.workspace.path,
          parentSession: parentSessionId,
          isSeeded: spec.forkFrom !== null,
        },
        ...(rawSeed.length > 0 && sourceSessionId !== undefined
          ? {
              seed: rawSeed,
              inheritedEventCount: rawSeed.length as SessionLogOffset,
              parentSource: {
                sessionId: parentSessionId,
                endSeq: rawSeed.length as SessionLogOffset,
              },
            }
          : {}),
      })
      spawnCtx.registry.registerChildCleanup(spec.name, async () => {
        await handle.dispose().catch(() => undefined)
      })
      if (spec.forkFrom !== null) {
        handle.agent.inject(
          makeBoardWakeMessage(`${spec.forkFrom.forkNotice}\n\n${spec.forkFrom.forkPreamble}`, {
            summary: `Fork context inherited from @${spec.forkFrom.name}`,
            reason: 'fork_notice',
          }),
        )
      }
      handle.agent.followup(
        makeBoardWakeMessage(`@${spec.name} ${spec.brief}`, {
          summary: `Assignment for @${spec.name}`,
          reason: 'assignment',
        }),
      )
      spawnCtx.registry.markInitialDelivered(spec.name)
      return {
        conversationId: handle.agent.id,
        dshSubagentName,
        dshSessionId: handle.agent.id,
      }
    } catch (error) {
      spawnCtx.registry.deletePendingSetup(childId)
      throw error
    }
  },
}

export function createDefaultDshSpawnStrategies(): readonly DshMemberSpawnStrategy[] {
  return [SubagentActivationSpawnStrategy, SeededAgentSpawnStrategy]
}
