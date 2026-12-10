import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SwarmMemberRecord, SwarmModelDescriptor, SwarmProjectionSnapshot } from '#protocol'
import type {
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  SwarmAgentAdapter,
  SwarmOrchestrator,
  SwarmTurnDelivery,
} from '#swarm'
import {
  makeBoardWakeMessage,
  safeSectionOrder,
  summarizeDelivery,
  type PendingMemberSetup,
} from './dsh-adapter-helpers.ts'
import {
  attachDshMemberComposition,
  createDshMemberSession,
  ensureLiveDshAgent,
  resolveDshAgentByName,
  wireDshAgentLifecycle,
  type DshLifecycleContext,
} from './dsh-member-lifecycle.ts'
import { listDshModels, resolveDshModelSelection } from './dsh-model-catalog.ts'
import { publishSwarmProjection } from './projection.ts'
import { buildSwarmToolsForMember, SWARM_DENIED_BUILTIN_TOOLS } from './tool-definitions.ts'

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
    wireDshAgentLifecycle(this.lifecycleHost(), this.rootAgent, 'coordinator')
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
    return createDshMemberSession(this.lifecycleHost(), spec)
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
    return listDshModels(this.ctx, this.rootAgent)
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
    const host = this.lifecycleHost()
    const unsub = this.ctx.on('agent/created', async ({ agent }) => {
      const pending = this.pendingSetups.get(agent.id)
      if (pending === undefined) return
      this.pendingSetups.delete(agent.id)
      this.memberToSession.set(pending.spec.name, agent.id)
      this.sessionToMember.set(agent.id, pending.spec.name)
      if (pending.viaStartActivation) {
        this.initialDelivered.add(pending.spec.name)
      }
      await attachDshMemberComposition(
        host,
        agent,
        pending.spec.name,
        pending.spec.role,
        pending.spec.systemPrompt,
        pending.spec.workspace,
      )
    })
    this.disposers.push(unsub)
  }

  private lifecycleHost(): DshLifecycleContext {
    return {
      ctx: this.ctx,
      rootAgent: this.rootAgent,
      onChildRegistered: this.onChildRegistered,
      memberToSession: this.memberToSession,
      sessionToMember: this.sessionToMember,
      pendingSetups: this.pendingSetups,
      initialDelivered: this.initialDelivered,
      composedAgents: this.composedAgents,
      childCleanups: this.childCleanups,
      disposers: this.disposers,
      requireOrchestrator: () => this.requireOrchestrator(),
    }
  }

  private resolveAgentByName(memberName: string | null | undefined): Agent | null {
    return resolveDshAgentByName(this.ctx, this.memberToSession, memberName)
  }

  private async ensureLiveAgent(member: SwarmMemberRecord): Promise<Agent | null> {
    return ensureLiveDshAgent(this.lifecycleHost(), member)
  }

  private resolveModelSelection(model: string, referenceAgent: Agent): ModelSelection {
    return resolveDshModelSelection(model, referenceAgent, this.rootAgent)
  }

  private requireOrchestrator(): SwarmOrchestrator {
    if (this.orchestrator === null) {
      throw new Error('DshAgentAdapter orchestrator is not attached')
    }
    return this.orchestrator
  }
}
