import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent'
import { boundContextSummary, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subagent'
import {
  isNarratorName,
  normalizeDshSubagentName,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmModelDescriptor,
  type SwarmProjectionSnapshot,
  type WorkspaceDescriptor,
} from '../../protocol/index.ts'
import { buildSystemPrompt } from '../../protocol/prompts.ts'
import {
  isQuotaError,
  type CreateCoordinatorSpec,
  type CreatedMemberBinding,
  type CreateMemberSpec,
  type SwarmAgentAdapter,
  type SwarmOrchestrator,
  type SwarmTurnDelivery,
} from '../../swarm/index.ts'
import { publishSwarmProjection } from './projection.ts'
import { buildSwarmToolsForMember, SWARM_DENIED_BUILTIN_TOOLS } from './tool-definitions.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'agy-swarm/board-wake': {
      readonly kind: 'agy-swarm/board-wake'
      readonly form: 'notice'
      readonly summary: string
      readonly reason?: string
      readonly seqs?: readonly number[]
    }
  }
}

interface PendingMemberSetup {
  readonly spec: CreateMemberSpec
  readonly dshSubagentName: string
  readonly viaStartActivation: boolean
}

function summarizeWakeText(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line.length > 0) ?? 'Swarm board update'
  return boundContextSummary(firstLine)
}

function summarizeDelivery(delivery: SwarmTurnDelivery): string {
  if (delivery.messages.length === 1) {
    const msg = delivery.messages[0]
    if (msg !== undefined) {
      const preview = summarizeWakeText(msg.text)
      return boundContextSummary(`#${String(msg.seq)} @${msg.agent}: ${preview}`)
    }
  }
  if (delivery.messages.length > 1) {
    const first = delivery.messages[0]
    const last = delivery.messages[delivery.messages.length - 1]
    const senders = [...new Set(delivery.messages.map((msg) => `@${msg.agent}`))]
    if (first !== undefined && last !== undefined) {
      return boundContextSummary(
        `${String(delivery.messages.length)} updates · ${senders.join(', ')} (#${String(first.seq)}–#${String(last.seq)})`,
      )
    }
  }
  return summarizeWakeText(delivery.text)
}

function makeBoardWakeMessage(
  text: string,
  options?: {
    readonly summary?: string
    readonly reason?: string
    readonly seqs?: readonly number[]
  },
): UserMessage {
  const summary = boundContextSummary(options?.summary ?? summarizeWakeText(text))
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'agy-swarm/board-wake',
      form: 'notice',
      summary,
      ...(options?.reason !== undefined ? { reason: options.reason } : {}),
      ...(options?.seqs !== undefined && options.seqs.length > 0 ? { seqs: options.seqs } : {}),
    },
  })
}

function safeSectionOrder(agentCtx: Context): number {
  const promptSvc = (
    agentCtx as {
      readonly systemPrompt?: { getSectionOrder?: (name: string) => number }
    }
  ).systemPrompt
  if (promptSvc !== undefined && typeof promptSvc.getSectionOrder === 'function') {
    try {
      return promptSvc.getSectionOrder('TEAM_POLICY') + 10
    } catch {
      return 610
    }
  }
  return 610
}

function formatInitialAssignmentPrompt(spec: CreateMemberSpec): string {
  const parts = [`@${spec.name} ${spec.brief}`]
  if (spec.forkFrom !== null) {
    parts.unshift(spec.forkFrom.forkNotice, spec.forkFrom.forkPreamble)
  }
  return parts.join('\n\n')
}

function truncateToCompletedTurnPrefix(events: readonly SessionEvent[]): readonly SessionEvent[] {
  let lastBoundary = events.length
  let openTurnStartIndex: number | null = null
  for (let i = 0; i < events.length; i += 1) {
    const type = events[i]?.type
    if (type === 'turn/start') {
      openTurnStartIndex = i
    } else if (type === 'turn/end') {
      openTurnStartIndex = null
      lastBoundary = i + 1
    }
  }
  return openTurnStartIndex !== null
    ? events.slice(0, openTurnStartIndex)
    : events.slice(0, lastBoundary)
}

export class DshAgentAdapter implements SwarmAgentAdapter {
  private readonly ctx: Context
  private readonly rootAgent: Agent
  private readonly onChildRegistered: ((sessionId: string) => void) | undefined
  private readonly memberToSession = new Map<string, SessionId>()
  private readonly sessionToMember = new Map<SessionId, string>()
  private readonly pendingSetups = new Map<SessionId, PendingMemberSetup>()
  private readonly initialDelivered = new Set<string>()
  private composedAgents = new WeakSet<Agent>()
  private readonly childCleanups = new Map<string, () => Promise<void> | void>()
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>()
  private readonly disposers: Array<() => void> = []

  private orchestrator: SwarmOrchestrator | null = null
  private coordinatorInitialized = false
  private coordinatorBoardToolsRegistered = false
  private coordinatorRestrictionDisposer: (() => void) | null = null
  private disposed = false

  constructor(ctx: Context, rootAgent: Agent, onChildRegistered?: (sessionId: string) => void) {
    this.ctx = ctx
    this.rootAgent = rootAgent
    this.onChildRegistered = onChildRegistered
  }

  attachOrchestrator(orchestrator: SwarmOrchestrator): void {
    this.orchestrator = orchestrator
    this.wireCreatedHook()
    this.wireAgentLifecycle(this.rootAgent, 'coordinator')
  }

  createCoordinator(spec: CreateCoordinatorSpec): CreatedMemberBinding {
    this.memberToSession.set('coordinator', this.rootAgent.id)
    this.sessionToMember.set(this.rootAgent.id, 'coordinator')
    if (!this.coordinatorInitialized) {
      this.coordinatorInitialized = true
      this.registerCoordinatorToolsAndPrompt(spec.systemPrompt)
    }
    return {
      conversationId: this.rootAgent.id,
      dshSessionId: this.rootAgent.id,
    }
  }

  async createMember(spec: CreateMemberSpec): Promise<CreatedMemberBinding> {
    const childId = randomUUID() as SessionId
    const dshSubagentName = normalizeDshSubagentName(spec.name)
    const viaStartActivation = this.shouldUseSubagentActivation(spec)
    this.onChildRegistered?.(childId)

    this.pendingSetups.set(childId, {
      spec,
      dshSubagentName,
      viaStartActivation,
    })

    try {
      if (viaStartActivation) {
        const subagentRuntime = this.getSubagentRuntime()
        const parentAgent = this.resolveAgentByName(spec.addedBy) ?? this.rootAgent
        const provider = spec.forkFrom !== null ? 'fork' : 'spawn'
        const controller = new AbortController()
        const selection = this.resolveModelSelection(spec.model, parentAgent)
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
        this.childCleanups.set(spec.name, async () => {
          controller.abort()
          await activation.dispose().catch(() => undefined)
        })
        return {
          conversationId: activation.childId,
          dshSubagentName,
          dshSessionId: activation.childId,
        }
      }

      const agentRegistry = this.getAgentRegistry()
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
      const selection = this.resolveModelSelection(spec.model, sourceAgent ?? this.rootAgent)
      const handle = await agentRegistry.create({
        sessionId: childId,
        agentOptions: selection,
        meta: {
          cwd: spec.workspace.path,
          parentSession: sourceAgent?.id ?? this.rootAgent.id,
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
      this.childCleanups.set(spec.name, async () => {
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
      this.initialDelivered.add(spec.name)
      return {
        conversationId: handle.agent.id,
        dshSubagentName,
        dshSessionId: handle.agent.id,
      }
    } catch (error) {
      this.pendingSetups.delete(childId)
      throw error
    }
  }

  async deliverTurn(member: SwarmMemberRecord, delivery: SwarmTurnDelivery): Promise<void> {
    if (this.disposed) return
    if (delivery.kind === 'assignment' && this.initialDelivered.delete(member.name)) {
      return
    }
    const agent = await this.ensureLiveAgent(member)
    if (agent === null) return
    agent.followup(
      makeBoardWakeMessage(delivery.text, {
        summary: summarizeDelivery(delivery),
        reason: delivery.reason,
        seqs: delivery.seqs,
      }),
    )
  }

  async switchModel(member: SwarmMemberRecord, model: string, notice: string): Promise<void> {
    const agent = await this.ensureLiveAgent(member)
    if (agent === null) return
    const nextSelection = this.resolveModelSelection(model, agent)
    try {
      agent.model.select(nextSelection)
    } catch {
      if (typeof (agent.ctx as { readonly tools?: unknown }).tools === 'object') {
        installModelSelection(agent.ctx)
        agent.model.select(nextSelection)
      }
    }
    agent.inject(
      makeBoardWakeMessage(notice, {
        summary: `Switched model to ${model}`,
        reason: 'model_switch',
      }),
    )
  }

  async stopMember(member: SwarmMemberRecord): Promise<void> {
    this.stopMonitorTimer(member.name)
    const agent = this.resolveAgentByName(member.name)
    if (agent !== null) {
      this.composedAgents.delete(agent)
      agent.cancel({ kind: 'user' })
    }
    const cleanup = this.childCleanups.get(member.name)
    if (cleanup !== undefined) {
      this.childCleanups.delete(member.name)
      await Promise.resolve(cleanup()).catch(() => undefined)
    }
    const sessionId = this.memberToSession.get(member.name)
    if (sessionId !== undefined) {
      this.sessionToMember.delete(sessionId)
      this.memberToSession.delete(member.name)
    }
    this.initialDelivered.delete(member.name)
  }

  async listModels(): Promise<readonly SwarmModelDescriptor[]> {
    const out = new Map<string, SwarmModelDescriptor>()
    const llm = this.ctx.reflect.get('llm') as
      | {
          listProviders?: () => readonly {
            readonly id: string
            readonly name: string
            readonly models?: readonly string[]
          }[]
          listConfigurableProviders?: () => readonly {
            readonly id?: string
            readonly models?: readonly { readonly id: string; readonly name?: string }[]
          }[]
        }
      | undefined

    if (llm !== undefined && typeof llm.listProviders === 'function') {
      for (const provider of llm.listProviders()) {
        if (provider.models !== undefined) {
          for (const modelId of provider.models) {
            out.set(modelId, {
              id: modelId,
              display_name: modelId,
              quota_remaining: null,
              quota_resets: null,
            })
          }
        }
      }
    }

    if (llm !== undefined && typeof llm.listConfigurableProviders === 'function') {
      for (const provider of llm.listConfigurableProviders()) {
        if (provider.models !== undefined) {
          for (const model of provider.models) {
            out.set(model.id, {
              id: model.id,
              display_name: model.name ?? model.id,
              quota_remaining: null,
              quota_resets: null,
            })
          }
        }
      }
    }

    const coordSelection = this.rootAgent.model.current()
    if (coordSelection !== undefined && !out.has(coordSelection.model)) {
      out.set(coordSelection.model, {
        id: coordSelection.model,
        display_name: coordSelection.model,
        quota_remaining: null,
        quota_resets: null,
      })
    }

    return [...out.values()]
  }

  startMonitorTimer(name: string, intervalMs: number, onTick: () => void): void {
    const lower = name.toLowerCase()
    if (this.disposed || this.timers.has(lower)) return
    const timer = setInterval(onTick, intervalMs)
    if (typeof timer.unref === 'function') timer.unref()
    this.timers.set(lower, timer)
  }

  stopMonitorTimer(name: string): void {
    const lower = name.toLowerCase()
    const timer = this.timers.get(lower)
    if (timer !== undefined) {
      clearInterval(timer)
      this.timers.delete(lower)
    }
  }

  onBoardToolsUnlocked(member: SwarmMemberRecord): void {
    if (member.role !== 'coordinator' || this.coordinatorBoardToolsRegistered) return
    const orchestrator = this.requireOrchestrator()
    const tools = buildSwarmToolsForMember(orchestrator, 'coordinator')
    this.disposers.push(this.rootAgent.ctx.tools.register(tools.post_message))
    this.disposers.push(this.rootAgent.ctx.tools.register(tools.read_board))
    this.disposers.push(this.rootAgent.ctx.tools.register(tools.swarm_wait))
    this.coordinatorBoardToolsRegistered = true
  }

  onStateChanged(snapshot: SwarmProjectionSnapshot): void {
    publishSwarmProjection(this.rootAgent.session, snapshot)
  }

  onSwarmFinished(): void {
    this.releaseCoordinatorRestriction()
  }

  onSwarmReopened(): void {
    this.applyCoordinatorRestriction()
  }

  dispose(): void {
    this.disposed = true
    this.releaseCoordinatorRestriction()
    for (const timer of this.timers.values()) {
      clearInterval(timer)
    }
    this.timers.clear()
    for (const cleanup of this.childCleanups.values()) {
      void Promise.resolve(cleanup()).catch(() => undefined)
    }
    this.childCleanups.clear()
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        continue
      }
    }
    this.pendingSetups.clear()
    this.memberToSession.clear()
    this.sessionToMember.clear()
    this.initialDelivered.clear()
    this.composedAgents = new WeakSet<Agent>()
  }

  private registerCoordinatorToolsAndPrompt(systemPrompt: string): void {
    const orchestrator = this.requireOrchestrator()
    const tools = buildSwarmToolsForMember(orchestrator, 'coordinator')
    this.disposers.push(this.rootAgent.ctx.tools.register(tools.swarm))
    this.applyCoordinatorRestriction()
    this.disposers.push(
      this.rootAgent.ctx.systemPrompt.section({
        name: 'agy-swarm',
        order: safeSectionOrder(this.rootAgent.ctx),
        text: systemPrompt,
        interpolate: false,
      }),
    )
  }

  private applyCoordinatorRestriction(): void {
    if (this.coordinatorRestrictionDisposer !== null) return
    this.coordinatorRestrictionDisposer = this.rootAgent.ctx.tools.restrict({
      deny: [...SWARM_DENIED_BUILTIN_TOOLS],
    })
  }

  private releaseCoordinatorRestriction(): void {
    const dispose = this.coordinatorRestrictionDisposer
    if (dispose === null) return
    this.coordinatorRestrictionDisposer = null
    try {
      dispose()
    } catch {
      return
    }
  }

  private wireCreatedHook(): void {
    const unsub = this.ctx.on('agent/created', async ({ agent }) => {
      const pending = this.pendingSetups.get(agent.id)
      if (pending === undefined) return
      this.pendingSetups.delete(agent.id)
      this.memberToSession.set(pending.spec.name, agent.id)
      this.sessionToMember.set(agent.id, pending.spec.name)
      if (pending.viaStartActivation) {
        this.initialDelivered.add(pending.spec.name)
      }
      await this.attachMemberComposition(
        agent,
        pending.spec.name,
        pending.spec.role,
        pending.spec.systemPrompt,
        pending.spec.workspace,
      )
    })
    this.disposers.push(unsub)
  }

  private async attachMemberComposition(
    agent: Agent,
    memberName: string,
    role: SwarmMemberRole,
    baseSystemPrompt: string,
    workspace: WorkspaceDescriptor | null,
  ): Promise<void> {
    if (this.composedAgents.has(agent)) return
    this.composedAgents.add(agent)
    const orchestrator = this.requireOrchestrator()
    const tools = buildSwarmToolsForMember(orchestrator, memberName)
    this.disposers.push(agent.ctx.tools.register(tools.swarm))
    if (role !== 'narrator' && !isNarratorName(memberName)) {
      this.disposers.push(agent.ctx.tools.register(tools.post_message))
    }
    this.disposers.push(agent.ctx.tools.register(tools.read_board))
    this.disposers.push(agent.ctx.tools.register(tools.swarm_wait))
    this.disposers.push(agent.ctx.tools.restrict({ deny: [...SWARM_DENIED_BUILTIN_TOOLS] }))

    const promptText =
      role === 'narrator' || isNarratorName(memberName)
        ? `${baseSystemPrompt}\n\nActive overview file path for this swarm: ${orchestrator.board.viewFile}`
        : baseSystemPrompt
    this.disposers.push(
      agent.ctx.systemPrompt.section({
        name: 'agy-swarm',
        order: safeSectionOrder(agent.ctx),
        text: promptText,
        interpolate: false,
      }),
    )

    if (workspace !== null && workspace.kind !== 'inherit') {
      const wd = this.ctx.reflect.get('workingDirectory') as
        { set?: (target: Agent, path: string) => Promise<string> } | undefined
      if (wd !== undefined && typeof wd.set === 'function') {
        await wd.set(agent, workspace.path)
      }
    }

    if (workspace !== null && workspace.owned && workspace.path.length > 0) {
      this.grantWritableRoot(agent.session, workspace.path)
    }
    if (role === 'narrator' || isNarratorName(memberName)) {
      this.grantWritableRoot(agent.session, dirname(orchestrator.board.viewFile))
    }

    this.wireAgentLifecycle(agent, memberName)
  }

  private grantWritableRoot(session: Agent['session'], directory: string): void {
    const sandboxPolicy = this.ctx.reflect.get('sandboxPolicy') as
      | {
          readonly registerWritableRoot?: (
            targetSession: Agent['session'],
            dir: string,
          ) => () => void
        }
      | undefined
    if (sandboxPolicy === undefined || typeof sandboxPolicy.registerWritableRoot !== 'function') {
      return
    }
    mkdirSync(directory, { recursive: true })
    const dispose = sandboxPolicy.registerWritableRoot(session, directory)
    this.disposers.push(dispose)
  }

  private wireAgentLifecycle(agent: Agent, memberName: string): void {
    const orchestrator = this.requireOrchestrator()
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
    this.disposers.push(unsubStatus, unsubTurnStart, unsubStop, unsubErr)
  }

  private shouldUseSubagentActivation(spec: CreateMemberSpec): boolean {
    const subagents = this.ctx.reflect.get('subagents') as Context['subagents'] | undefined
    if (subagents === undefined) return false
    if (spec.forkFrom === null) return true
    return spec.forkFrom.name === 'coordinator' && spec.addedBy === 'coordinator'
  }

  private getSubagentRuntime() {
    const subagents = this.ctx.reflect.get('subagents') as Context['subagents'] | undefined
    if (subagents === undefined) {
      throw new Error('subagent runtime is unavailable for swarm worker creation')
    }
    return subagents
  }

  private getAgentRegistry() {
    const agents = this.ctx.reflect.get('agents') as Context['agents'] | undefined
    if (agents === undefined) {
      throw new Error('agent registry is unavailable for swarm member operations')
    }
    return agents
  }

  private resolveAgentByName(memberName: string): Agent | null {
    const sessionId = this.memberToSession.get(memberName.toLowerCase())
    if (sessionId === undefined) return null
    return this.getAgentRegistry().get(sessionId) ?? null
  }

  private async ensureLiveAgent(member: SwarmMemberRecord): Promise<Agent | null> {
    const registry = this.getAgentRegistry()
    const knownId =
      (member.dsh_session_id as SessionId | undefined) ?? this.memberToSession.get(member.name)
    if (knownId === undefined) return null
    const live = registry.get(knownId)
    if (live !== undefined) return live
    if (member.killed) return null
    const resumed = await registry.resume({ resumeSessionId: knownId })
    this.onChildRegistered?.(resumed.agent.id)
    this.memberToSession.set(member.name, resumed.agent.id)
    this.sessionToMember.set(resumed.agent.id, member.name)
    this.childCleanups.set(member.name, async () => {
      await resumed.dispose().catch(() => undefined)
    })
    await this.attachMemberComposition(
      resumed.agent,
      member.name,
      member.role,
      buildSystemPrompt({ role: member.role, name: member.name }),
      member.workspace,
    )
    return resumed.agent
  }

  private resolveModelSelection(model: string, referenceAgent: Agent): ModelSelection {
    const current = referenceAgent.model.current() ?? this.rootAgent.model.current()
    const slashIdx = model.indexOf('/')
    if (slashIdx > 0 && slashIdx < model.length - 1) {
      return {
        provider: model.slice(0, slashIdx),
        model: model.slice(slashIdx + 1),
      }
    }
    return {
      provider: current?.provider ?? 'default',
      model,
    }
  }

  private requireOrchestrator(): SwarmOrchestrator {
    if (this.orchestrator === null) {
      throw new Error('DshAgentAdapter orchestrator is not attached')
    }
    return this.orchestrator
  }
}
