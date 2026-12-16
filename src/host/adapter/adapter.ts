import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SwarmMemberRecord, SwarmModelDescriptor, SwarmProjectionSnapshot } from '@shared'
import type {
  CapturedForkCursor,
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  ForkBoundaryResult,
  PreparedForkSnapshot,
  SwarmAgentAdapter,
  SwarmTurnDelivery,
  SwitchModelOptions,
} from '@host/swarm'
import {
  flushLiveSession,
  flushSessionPersistence,
  lookupOptionalService,
  requireDshAgents,
  type DshSessionCompatProbe,
} from '../dsh-compat.ts'
import { publishSwarmProjection } from '../projection.ts'
import { DshAgentComposer } from './agent-composer.ts'
import { captureDshForkCursor, prepareDshForkSnapshot, type ForkCompat } from './fork/capture.ts'
import { findLatestRealTurnEndIndex } from './fork/validation.ts'
import { resumeDshMember } from './member-resume.ts'
import { listDshModels, resolveDshModelSelection } from './model-catalog.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import { DshSessionRegistry } from './session-registry.ts'
import { createDshForkCompat, spawnDshMember, type DshSpawnContext } from './spawn-strategies.ts'
import { makeBoardWakeMessage, summarizeDelivery } from './wake-notice.ts'

export type { DshAdapterRuntime, DshSessionCompatProbe }

export interface DshAgentAdapterOptions {
  readonly channels?: boolean
  readonly onChildRegistered?: (sessionId: string) => void
  readonly onChildUnregistered?: (sessionId: string) => void
  readonly sessionCompatProbe?: () => DshSessionCompatProbe
  readonly runtime?: DshAdapterRuntime
}

export class DshAgentAdapter implements SwarmAgentAdapter {
  private readonly ctx: Context
  private readonly rootAgent: Agent
  private readonly onChildRegistered: ((sessionId: string) => void) | undefined
  private readonly onChildUnregistered: ((sessionId: string) => void) | undefined
  private readonly stoppingMembers = new Map<string, Promise<void>>()
  private readonly resumingMembers = new Map<string, Promise<Agent | null>>()
  private readonly registry = new DshSessionRegistry()
  private readonly composer: DshAgentComposer
  private readonly forkCompat: ForkCompat

  private runtime: DshAdapterRuntime | null = null
  private disposed = false

  constructor(ctx: Context, rootAgent: Agent, options: DshAgentAdapterOptions = {}) {
    this.ctx = ctx
    this.rootAgent = rootAgent
    this.onChildRegistered = options.onChildRegistered
    this.onChildUnregistered = options.onChildUnregistered
    this.forkCompat = createDshForkCompat(this.ctx, this.rootAgent, options.sessionCompatProbe)
    this.composer = new DshAgentComposer({
      ctx: this.ctx,
      registry: this.registry,
      requireRuntime: () => this.requireRuntime(),
      ...(options.channels !== undefined ? { channels: options.channels } : {}),
    })
    if (options.runtime !== undefined) {
      this.bindRuntime(options.runtime)
    }
  }

  bindRuntime(runtime: DshAdapterRuntime): void {
    if (this.disposed) {
      throw new Error('Cannot bind runtime to a disposed DshAgentAdapter')
    }
    if (this.runtime !== null) {
      throw new Error('DshAgentAdapter runtime is already bound')
    }
    this.runtime = runtime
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

  createMember(spec: CreateMemberSpec): Promise<CreatedMemberBinding> {
    return spawnDshMember(this.createSpawnContext(), spec)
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
        compat: this.forkCompat,
        sessionIdOf: (memberName) => this.registry.sessionIdOf(memberName),
      },
      source,
    )
  }

  prepareForkSnapshot(
    cursor: CapturedForkCursor,
  ): Promise<ForkBoundaryResult<PreparedForkSnapshot>> {
    return prepareDshForkSnapshot({ compat: this.forkCompat }, cursor)
  }

  async deliverTurn(member: SwarmMemberRecord, delivery: SwarmTurnDelivery): Promise<void> {
    let agent: Agent | null
    if (delivery.kind === 'assignment') {
      if (this.disposed) throw new Error('cannot dispatch an assignment after swarm disposal')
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

  async injectNotice(
    member: SwarmMemberRecord,
    notice: string,
    options?: { readonly summary?: string; readonly reason?: string },
  ): Promise<void> {
    const agent = await this.ensureLiveAgent(member)
    if (agent === null) return
    agent.inject(
      makeBoardWakeMessage(notice, {
        ...(options?.summary !== undefined ? { summary: options.summary } : {}),
        ...(options?.reason !== undefined ? { reason: options.reason } : {}),
      }),
    )
  }

  async switchModel(
    member: SwarmMemberRecord,
    model: string,
    notice: string,
    options?: SwitchModelOptions,
  ): Promise<void> {
    const agent = await this.ensureLiveAgent(member)
    if (agent === null) return
    const nextSelection = this.resolveModelSelection(model, agent)
    try {
      agent.model.select(nextSelection)
    } catch {
      if (lookupOptionalService(agent.ctx, 'tools') !== undefined) {
        installModelSelection(agent.ctx)
        agent.model.select(nextSelection)
      }
    }
    const message = makeBoardWakeMessage(notice, {
      summary: `Switched model to ${model}`,
      reason: 'model_switch',
    })
    if (options?.isSelf === true) {
      agent.inject(message)
    } else {
      agent.followup(message)
    }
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
        ? this.forkCompat.findLiveAgent(sessionId)
        : undefined)
    let recorded = member.dsh_last_turn_end ?? -1
    const recordBoundary = (): boolean => {
      if (liveAgent === undefined) return false
      const lastEnd = findLatestRealTurnEndIndex(liveAgent.session.snapshotEvents())
      if (lastEnd <= recorded) return false
      this.runtime?.recordLastTurnEnd(member.name, lastEnd)
      recorded = lastEnd
      return true
    }
    recordBoundary()
    if (liveAgent !== undefined) await flushLiveSession(this.ctx, liveAgent)
    await this.registry.unbindAndStopMember(this.ctx, member.name, async (agent) => {
      await agent.whenIdle()
      if (recordBoundary()) await flushLiveSession(this.ctx, agent)
    })
    await flushSessionPersistence(this.ctx)
    recordBoundary()
  }

  async cleanupFailedMember(memberName: string): Promise<void> {
    await this.registry.rollbackMember(this.ctx, memberName, {
      extraSessionIds: [this.runtime?.resolveMember(memberName)?.dsh_session_id],
      onChildUnregistered: this.onChildUnregistered,
    })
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
      await this.composer.composeMember(agent, {
        memberName: pending.spec.name,
        forked: pending.spec.forkFrom !== null,
        ...(pending.initialTurnViaSubagent ? { initialTurnViaSubagent: true } : {}),
        role: pending.spec.role,
        baseSystemPrompt: pending.spec.systemPrompt,
        ...(pending.spec.promptSections !== undefined
          ? { promptSections: pending.spec.promptSections }
          : {}),
        ...(pending.spec.overviewFile !== undefined
          ? { overviewFile: pending.spec.overviewFile }
          : {}),
        workspace: pending.spec.workspace,
        ...(pending.spec.workspaces !== undefined ? { workspaces: pending.spec.workspaces } : {}),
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
      forkCompat: this.forkCompat,
    }
  }

  private async ensureLiveAgent(member: SwarmMemberRecord): Promise<Agent | null> {
    if (this.disposed) return null
    if (member.name.toLowerCase() === 'coordinator' && member.role === 'coordinator') {
      return this.rootAgent
    }
    const agentRegistry = requireDshAgents(this.ctx)
    const knownId =
      (member.dsh_session_id as SessionId | undefined) ?? this.registry.sessionIdOf(member.name)
    if (knownId === undefined) return null
    const live = agentRegistry.get(knownId)
    if (live !== undefined) return live
    if (member.killed) return null
    const key = member.name.toLowerCase()
    const pending = this.resumingMembers.get(key)
    if (pending !== undefined) return pending
    const resuming = resumeDshMember({
      ctx: this.ctx,
      rootAgent: this.rootAgent,
      registry: this.registry,
      composer: this.composer,
      isDisposed: () => this.disposed,
      getRuntime: () => this.runtime,
      requireRuntime: () => this.requireRuntime(),
      ...(this.onChildRegistered !== undefined
        ? { onChildRegistered: this.onChildRegistered }
        : {}),
      member,
      knownId,
    }).finally(() => {
      this.resumingMembers.delete(key)
    })
    this.resumingMembers.set(key, resuming)
    return resuming
  }

  private resolveModelSelection(model: string, referenceAgent: Agent): ModelSelection {
    return resolveDshModelSelection(model, referenceAgent, this.rootAgent)
  }

  private requireRuntime(): DshAdapterRuntime {
    if (this.runtime === null) {
      throw new Error('DshAgentAdapter runtime is not bound')
    }
    return this.runtime
  }
}
