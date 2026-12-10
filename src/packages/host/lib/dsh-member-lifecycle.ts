import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import {
  isNarratorName,
  normalizeDshSubagentName,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type WorkspaceDescriptor,
} from '#protocol'
import { buildSystemPrompt } from '#protocol/prompts'
import {
  isQuotaError,
  type CreatedMemberBinding,
  type CreateMemberSpec,
  type SwarmOrchestrator,
} from '#swarm'
import {
  formatInitialAssignmentPrompt,
  grantSessionWritableRoot,
  makeBoardWakeMessage,
  safeSectionOrder,
  truncateToCompletedTurnPrefix,
  type PendingMemberSetup,
} from './dsh-adapter-helpers.ts'
import {
  getAgentRegistryFromCtx,
  getSubagentRuntimeFromCtx,
  resolveDshModelSelection,
  shouldUseSubagentActivation,
} from './dsh-model-catalog.ts'
import { buildSwarmToolsForMember, SWARM_DENIED_BUILTIN_TOOLS } from './tool-definitions.ts'

export interface DshLifecycleContext {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly onChildRegistered: ((sessionId: string) => void) | undefined
  readonly memberToSession: Map<string, SessionId>
  readonly sessionToMember: Map<SessionId, string>
  readonly pendingSetups: Map<SessionId, PendingMemberSetup>
  readonly initialDelivered: Set<string>
  readonly composedAgents: WeakSet<Agent>
  readonly childCleanups: Map<string, () => Promise<void> | void>
  readonly disposers: Array<() => void>
  readonly requireOrchestrator: () => SwarmOrchestrator
}

export function resolveDshAgentByName(
  ctx: Context,
  memberToSession: ReadonlyMap<string, SessionId>,
  memberName: string | null | undefined,
): Agent | null {
  if (memberName === null || memberName === undefined) return null
  const sessionId = memberToSession.get(memberName.toLowerCase())
  if (sessionId === undefined) return null
  return getAgentRegistryFromCtx(ctx).get(sessionId) ?? null
}

function selectModel(host: DshLifecycleContext, model: string, refAgent: Agent): ModelSelection {
  return resolveDshModelSelection(model, refAgent, host.rootAgent)
}

export function wireDshAgentLifecycle(
  host: DshLifecycleContext,
  agent: Agent,
  memberName: string,
): void {
  const orchestrator = host.requireOrchestrator()
  const unsubStatus = agent.ctx.on('agent/status', ({ status }) => {
    if (status === 'running') {
      orchestrator.onTurnStart(memberName)
    }
  })
  const unsubTurnStart = agent.ctx.on('session/event', (subject, event) => {
    if (subject === agent.session && event.type === 'turn/start') {
      orchestrator.onTurnStart(memberName)
    }
  })
  const unsubStop = agent.ctx.on('agent/turn-stopping', async () => {
    const guard = orchestrator.checkStop(memberName)
    if (!guard.allow) {
      agent.steer(
        makeBoardWakeMessage(guard.note, {
          summary: 'Unread board mention requires read_board before waiting',
          reason: 'park_guard',
        }),
      )
      return
    }
    await orchestrator.settleAfterTurn(memberName)
  })
  const unsubErr = agent.ctx.on('agent/request-error', async (payload, next) => {
    if (isQuotaError(payload.failure)) {
      await orchestrator.handleTurnError(memberName, payload.failure)
      return undefined
    }
    return next()
  })
  host.disposers.push(unsubStatus, unsubTurnStart, unsubStop, unsubErr)
}

export async function attachDshMemberComposition(
  host: DshLifecycleContext,
  agent: Agent,
  memberName: string,
  role: SwarmMemberRole,
  baseSystemPrompt: string,
  workspace: WorkspaceDescriptor | null,
): Promise<void> {
  if (host.composedAgents.has(agent)) return
  host.composedAgents.add(agent)
  const orchestrator = host.requireOrchestrator()
  const tools = buildSwarmToolsForMember(orchestrator, memberName)
  host.disposers.push(agent.ctx.tools.register(tools.swarm))
  if (role !== 'narrator' && !isNarratorName(memberName)) {
    host.disposers.push(agent.ctx.tools.register(tools.post_message))
  }
  host.disposers.push(agent.ctx.tools.register(tools.read_board))
  host.disposers.push(agent.ctx.tools.register(tools.swarm_wait))
  host.disposers.push(agent.ctx.tools.restrict({ deny: [...SWARM_DENIED_BUILTIN_TOOLS] }))

  const promptText =
    role === 'narrator' || isNarratorName(memberName)
      ? `${baseSystemPrompt}\n\nActive overview file path for this swarm: ${orchestrator.board.viewFile}`
      : baseSystemPrompt
  host.disposers.push(
    agent.ctx.systemPrompt.section({
      name: 'agy-swarm',
      order: safeSectionOrder(agent.ctx),
      text: promptText,
      interpolate: false,
    }),
  )

  if (workspace !== null && workspace.kind !== 'inherit') {
    const wd = host.ctx.reflect.get('workingDirectory') as
      { set?: (target: Agent, path: string) => Promise<string> } | undefined
    if (wd !== undefined && typeof wd.set === 'function') {
      await wd.set(agent, workspace.path)
    }
  }

  if (workspace !== null && workspace.owned && workspace.path.length > 0) {
    grantSessionWritableRoot(host.ctx, agent.session, workspace.path, host.disposers)
  }
  if (role === 'narrator' || isNarratorName(memberName)) {
    grantSessionWritableRoot(
      host.ctx,
      agent.session,
      dirname(orchestrator.board.viewFile),
      host.disposers,
    )
  }

  wireDshAgentLifecycle(host, agent, memberName)
}

export async function createDshMemberSession(
  host: DshLifecycleContext,
  spec: CreateMemberSpec,
): Promise<CreatedMemberBinding> {
  const childId = randomUUID() as SessionId
  const dshSubagentName = normalizeDshSubagentName(spec.name)
  const viaStartActivation = shouldUseSubagentActivation(host.ctx, spec)
  host.onChildRegistered?.(childId)

  host.pendingSetups.set(childId, {
    spec,
    dshSubagentName,
    viaStartActivation,
  })

  try {
    if (viaStartActivation) {
      const subagentRuntime = getSubagentRuntimeFromCtx(host.ctx)
      const parentAgent =
        resolveDshAgentByName(host.ctx, host.memberToSession, spec.addedBy) ?? host.rootAgent
      const provider = spec.forkFrom !== null ? 'fork' : 'spawn'
      const controller = new AbortController()
      const selection = selectModel(host, spec.model, parentAgent)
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
      host.childCleanups.set(spec.name, async () => {
        controller.abort()
        await activation.dispose().catch(() => undefined)
      })
      return {
        conversationId: activation.childId,
        dshSubagentName,
        dshSessionId: activation.childId,
      }
    }

    const agentRegistry = getAgentRegistryFromCtx(host.ctx)
    let sourceAgent =
      spec.forkFrom?.dshSessionId !== undefined
        ? agentRegistry.get(spec.forkFrom.dshSessionId as SessionId)
        : undefined
    if (sourceAgent === undefined && spec.forkFrom?.dshSessionId !== undefined) {
      const resumedSource = await agentRegistry
        .resume({ resumeSessionId: spec.forkFrom.dshSessionId as SessionId })
        .catch(() => null)
      if (resumedSource !== null) {
        sourceAgent = resumedSource.agent
      }
    }
    const rawSeed: readonly SessionEvent[] =
      sourceAgent !== undefined
        ? truncateToCompletedTurnPrefix(sourceAgent.session.snapshotEvents())
        : []
    const selection = selectModel(host, spec.model, sourceAgent ?? host.rootAgent)
    const handle = await agentRegistry.create({
      sessionId: childId,
      agentOptions: selection,
      meta: {
        cwd: spec.workspace.path,
        parentSession: sourceAgent?.id ?? host.rootAgent.id,
        isSeeded: spec.forkFrom !== null,
      },
      ...(rawSeed.length > 0 && sourceAgent !== undefined
        ? {
            seed: rawSeed,
            inheritedEventCount: rawSeed.length as SessionLogOffset,
            parentSource: {
              sessionId: sourceAgent.id,
              endSeq: rawSeed.length as SessionLogOffset,
            },
          }
        : {}),
    })
    host.childCleanups.set(spec.name, async () => {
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
    host.initialDelivered.add(spec.name)
    return {
      conversationId: handle.agent.id,
      dshSubagentName,
      dshSessionId: handle.agent.id,
    }
  } catch (error) {
    host.pendingSetups.delete(childId)
    throw error
  }
}

export async function ensureLiveDshAgent(
  host: DshLifecycleContext,
  member: SwarmMemberRecord,
): Promise<Agent | null> {
  const registry = getAgentRegistryFromCtx(host.ctx)
  const knownId =
    (member.dsh_session_id as SessionId | undefined) ?? host.memberToSession.get(member.name)
  if (knownId === undefined) return null
  const live = registry.get(knownId)
  if (live !== undefined) return live
  if (member.killed) return null
  const resumed = await registry.resume({ resumeSessionId: knownId })
  host.onChildRegistered?.(resumed.agent.id)
  host.memberToSession.set(member.name, resumed.agent.id)
  host.sessionToMember.set(resumed.agent.id, member.name)
  host.childCleanups.set(member.name, async () => {
    await resumed.dispose().catch(() => undefined)
  })
  await attachDshMemberComposition(
    host,
    resumed.agent,
    member.name,
    member.role,
    buildSystemPrompt({ role: member.role, name: member.name }),
    member.workspace,
  )
  return resumed.agent
}
