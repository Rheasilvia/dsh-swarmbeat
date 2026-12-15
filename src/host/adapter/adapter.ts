import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  isNarratorMember,
  type SwarmMemberRecord,
  type SwarmModelDescriptor,
  type SwarmProjectionSnapshot,
} from '@shared'
import { assembleSystemPrompt } from '@shared/prompts'
import type {
  CapturedForkCursor,
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  ForkBoundaryResult,
  PreparedForkSnapshot,
  SwarmAgentAdapter,
  SwarmOrchestrator,
  SwarmTurnDelivery,
} from '@host/swarm'
import { publishSwarmProjection } from '../projection.ts'
import { DshAgentComposer } from './agent-composer.ts'
import { composeResumedAgentPreset } from './delegated-boundary-helpers.ts'
import { captureDshForkCursor, findLiveDshAgent, prepareDshForkSnapshot } from './fork-capture.ts'
import { flushLiveSession, makeBoardWakeMessage, summarizeDelivery } from './helpers.ts'
import { listDshModels, resolveDshModelSelection } from './model-catalog.ts'
import { findLatestRealTurnEndIndex } from './persisted-fork-reader.ts'
import { DshSessionRegistry } from './session-registry.ts'
import {
  createDefaultDshSpawnStrategies,
  getAgentRegistryFromCtx,
  type DshMemberSpawnStrategy,
  type DshSpawnContext,
} from './spawn-strategies.ts'

export interface DshAgentAdapterOptions {
  readonly onChildRegistered?: (sessionId: string) => void
  readonly onChildUnregistered?: (sessionId: string) => void
  readonly spawnStrategies?: readonly DshMemberSpawnStrategy[]
}

export class DshAgentAdapter implements SwarmAgentAdapter {
  private readonly ctx: Context
  private readonly rootAgent: Agent
  private readonly onChildRegistered: ((sessionId: string) => void) | undefined
  private readonly onChildUnregistered: ((sessionId: string) => void) | undefined
  private readonly spawnStrategies: readonly DshMemberSpawnStrategy[]
  private readonly stoppingMembers = new Map<string, Promise<void>>()
  private readonly resumingMembers = new Map<string, Promise<Agent | null>>()
  private readonly registry = new DshSessionRegistry()
  private readonly composer: DshAgentComposer

  private orchestrator: SwarmOrchestrator | null = null
  private disposed = false

  constructor(ctx: Context, rootAgent: Agent, options: DshAgentAdapterOptions = {}) {
    this.ctx = ctx
    this.rootAgent = rootAgent
    this.onChildRegistered = options.onChildRegistered
    this.onChildUnregistered = options.onChildUnregistered
    this.spawnStrategies = options.spawnStrategies ?? createDefaultDshSpawnStrategies()
    this.composer = new DshAgentComposer({
      ctx: this.ctx,
      registry: this.registry,
      requireOrchestrator: () => this.requireOrchestrator(),
    })
  }

  attachOrchestrator(orchestrator: SwarmOrchestrator): void {
    this.orchestrator = orchestrator
    this.wireCreatedHook()
    this.composer.wireAgentLifecycle(this.rootAgent, 'coordinator')
  }

  createCoordinator(spec: CreateCoordinatorSpec): CreatedMemberBinding {
    this.registry.bindMemberSession('coordinator', this.rootAgent.id)
    this.composer.composeCoordinator(this.rootAgent, {
      baseSystemPrompt: spec.systemPrompt,
      ...(spec.promptSections !== undefined ? { promptSections: spec.promptSections } : {}),
    })
    return {
      conversationId: this.rootAgent.id,
      dshSessionId: this.rootAgent.id,
    }
  }

  async createMember(spec: CreateMemberSpec): Promise<CreatedMemberBinding> {
    const strategy = this.spawnStrategies.find((candidate) => candidate.canHandle(this.ctx, spec))
    if (strategy === undefined) {
      throw new Error(`no DSH spawn strategy available for member ${JSON.stringify(spec.name)}`)
    }
    return strategy.spawn(this.createSpawnContext(), spec)
  }

  captureForkCursor(source: SwarmMemberRecord): ForkBoundaryResult<CapturedForkCursor> {
    if (this.stoppingMembers.has(source.name)) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(source.name)}: session is still stopping`,
      }
    }
    return captureDshForkCursor(
      {
        ctx: this.ctx,
        rootAgent: this.rootAgent,
        registry: this.registry,
      },
      source,
    )
  }

  prepareForkSnapshot(
    cursor: CapturedForkCursor,
  ): Promise<ForkBoundaryResult<PreparedForkSnapshot>> {
    return prepareDshForkSnapshot(
      {
        ctx: this.ctx,
        rootAgent: this.rootAgent,
      },
      cursor,
    )
  }

  async deliverTurn(member: SwarmMemberRecord, delivery: SwarmTurnDelivery): Promise<void> {
    let agent: Agent | null
    if (delivery.kind === 'assignment') {
      if (this.disposed) throw new Error('cannot dispatch an assignment after swarm disposal')
      if (this.registry.consumeInitialDelivered(member.name)) return
      agent = this.registry.resolveAgentByName(this.ctx, member.name)
      if (agent === null) throw new Error(`cannot dispatch to unavailable worker @${member.name}`)
    } else {
      if (this.disposed) throw new Error('cannot wake after swarm disposal')
      agent = await this.ensureLiveAgent(member)
      if (agent === null) throw new Error(`cannot wake unavailable member @${member.name}`)
    }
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

  stopMember(member: SwarmMemberRecord): Promise<void> {
    const pending = this.stoppingMembers.get(member.name)
    if (pending !== undefined) return pending
    const stop = Promise.resolve()
      .then(() => this.stopSession(member))
      .finally(() => {
        this.stoppingMembers.delete(member.name)
      })
    this.stoppingMembers.set(member.name, stop)
    return stop
  }

  private async stopSession(member: SwarmMemberRecord): Promise<void> {
    const sessionId =
      this.registry.sessionIdOf(member.name) ?? member.dsh_session_id ?? member.conversation_id
    const liveAgent =
      this.registry.resolveAgentByName(this.ctx, member.name) ??
      (sessionId !== null && sessionId.length > 0
        ? findLiveDshAgent(this.ctx, this.rootAgent, sessionId)
        : undefined)
    let recorded = member.dsh_last_turn_end ?? -1
    const recordBoundary = (): boolean => {
      if (liveAgent === undefined) return false
      const lastEnd = findLatestRealTurnEndIndex(liveAgent.session.snapshotEvents())
      if (lastEnd <= recorded) return false
      this.requireOrchestrator().board.updateMemberMetadata(member.name, {
        dsh_last_turn_end: lastEnd,
      })
      recorded = lastEnd
      return true
    }
    recordBoundary()
    if (liveAgent !== undefined) await flushLiveSession(this.ctx, liveAgent)
    await this.registry.unbindAndStopMember(this.ctx, member.name, async (agent) => {
      await agent.whenIdle()
      if (recordBoundary()) await flushLiveSession(this.ctx, agent)
    })
    const persistence = this.ctx.reflect.get('sessionPersistence') as
      { readonly flush?: () => Promise<void> } | undefined
    if (persistence !== undefined && typeof persistence.flush === 'function') {
      await persistence.flush().catch(() => undefined)
    }
    recordBoundary()
  }

  async cleanupFailedMember(memberName: string): Promise<void> {
    const sessionIds = new Set<string>()
    const boundId = this.registry.sessionIdOf(memberName)
    if (boundId !== undefined) {
      sessionIds.add(boundId)
    }
    const boardSessionId = this.orchestrator?.board.member(memberName)?.dsh_session_id
    if (boardSessionId !== undefined) {
      sessionIds.add(boardSessionId)
    }
    for (const pendingId of this.registry.clearPendingSetupsForMember(memberName)) {
      sessionIds.add(pendingId)
    }
    await this.registry.unbindAndStopMember(this.ctx, memberName)
    this.registry.releaseSubagentName(memberName)
    for (const sessionId of sessionIds) {
      this.onChildUnregistered?.(sessionId)
    }
  }

  async listModels(): Promise<readonly SwarmModelDescriptor[]> {
    return listDshModels(this.ctx, this.rootAgent)
  }

  startMonitorTimer(name: string, intervalMs: number, onTick: () => void): void {
    if (this.disposed) return
    this.registry.startMonitorTimer(name, intervalMs, onTick)
  }

  stopMonitorTimer(name: string): void {
    this.registry.stopMonitorTimer(name)
  }

  onBoardToolsUnlocked(member: SwarmMemberRecord): void {
    if (member.role !== 'coordinator') return
    this.composer.unlockCoordinatorBoardTools(this.rootAgent)
  }

  onStateChanged(snapshot: SwarmProjectionSnapshot): void {
    publishSwarmProjection(this.rootAgent.session, snapshot)
  }

  onSwarmFinished(): void {
    this.composer.releaseCoordinatorRestriction()
  }

  onSwarmReopened(): void {
    this.composer.applyCoordinatorRestriction(this.rootAgent)
  }

  dispose(): void {
    this.disposed = true
    this.composer.releaseCoordinatorRestriction()
    this.registry.disposeAll()
  }

  private wireCreatedHook(): void {
    const unsub = this.ctx.on('agent/created', async ({ agent }) => {
      const pending = this.registry.consumePendingSetup(agent.id)
      if (pending === undefined) return
      this.registry.bindMemberSession(pending.spec.name, agent.id)
      if (pending.viaStartActivation) {
        this.registry.markInitialDelivered(pending.spec.name)
      }
      await this.composer.composeMember(agent, {
        memberName: pending.spec.name,
        forked: pending.spec.forkFrom !== null,
        role: pending.spec.role,
        baseSystemPrompt: pending.spec.systemPrompt,
        ...(pending.spec.promptSections !== undefined
          ? { promptSections: pending.spec.promptSections }
          : {}),
        workspace: pending.spec.workspace,
      })
    })
    this.registry.registerDisposer(unsub)
  }

  private createSpawnContext(): DshSpawnContext {
    return {
      ctx: this.ctx,
      rootAgent: this.rootAgent,
      registry: this.registry,
      onChildRegistered: this.onChildRegistered,
      onChildUnregistered: this.onChildUnregistered,
      resolveModelSelection: (model, referenceAgent) =>
        this.resolveModelSelection(model, referenceAgent),
    }
  }

  private async ensureLiveAgent(member: SwarmMemberRecord): Promise<Agent | null> {
    const agentRegistry = getAgentRegistryFromCtx(this.ctx)
    const knownId =
      (member.dsh_session_id as SessionId | undefined) ?? this.registry.sessionIdOf(member.name)
    if (knownId === undefined) return null
    const live = agentRegistry.get(knownId)
    if (live !== undefined) return live
    if (member.killed) return null
    const key = member.name.toLowerCase()
    const pending = this.resumingMembers.get(key)
    if (pending !== undefined) return pending
    const resuming = this.resumeMember(member, knownId).finally(() => {
      this.resumingMembers.delete(key)
    })
    this.resumingMembers.set(key, resuming)
    return resuming
  }

  private async resumeMember(member: SwarmMemberRecord, knownId: SessionId): Promise<Agent | null> {
    const agentRegistry = getAgentRegistryFromCtx(this.ctx)
    const referenceParent =
      this.registry.resolveAgentByName(this.ctx, member.added_by) ?? this.rootAgent
    const resumed = await agentRegistry.resume({
      resumeSessionId: knownId,
      setup: async (childCtx, childAgent) => {
        await composeResumedAgentPreset({
          childCtx,
          childAgent,
          referenceParent,
          hostCtx: this.ctx,
        })
      },
    })
    try {
      const latestMember = this.orchestrator?.board.member(member.name)
      if (this.disposed || latestMember?.killed === true) {
        await resumed.dispose().catch(() => undefined)
        return null
      }
      const targetMember = latestMember ?? member
      this.registry.disposeMemberDisposers(targetMember.name)
      const orchestrator = this.requireOrchestrator()
      const narrator = isNarratorMember({ name: targetMember.name, role: targetMember.role })
      const assembled = assembleSystemPrompt({
        role: targetMember.role,
        name: targetMember.name,
        capabilities: orchestrator.promptCapabilities,
        workspace: targetMember.workspace,
        ...(narrator ? { overviewFile: orchestrator.board.viewFile } : {}),
      })
      await this.composer.composeMember(resumed.agent, {
        memberName: targetMember.name,
        role: targetMember.role,
        baseSystemPrompt: assembled.fullText,
        promptSections: assembled.sections,
        workspace: targetMember.workspace,
      })
      this.onChildRegistered?.(resumed.agent.id)
      this.registry.bindMemberSession(targetMember.name, resumed.agent.id)
      this.registry.registerChildCleanup(targetMember.name, async () => {
        await resumed.dispose().catch(() => undefined)
      })
      return resumed.agent
    } catch (error) {
      this.registry.disposeMemberDisposers(member.name)
      await resumed.dispose().catch(() => undefined)
      throw error
    }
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
