import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  isCoordinatorMember,
  type SwarmMemberRecord,
  type SwarmModelDescriptor,
  type SwarmProjectionSnapshot,
} from '@shared'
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
import { lookupOptionalService, requireDshAgents } from '../dsh-compat.ts'
import { publishSwarmProjection } from '../projection.ts'
import { DshAgentComposer } from './agent-composer.ts'
import { captureDshForkCursor, prepareDshForkSnapshot, type ForkCompat } from './fork/capture.ts'
import {
  attachLiveDshMember,
  handleDshMemberCreated,
  reattachLiveDshMembers,
  resumeDshMember,
  snapshotDshLiveMemberStates,
  type MemberAttachBaseDeps,
} from './member-resume.ts'
import { currentMemberTurn, confirmMemberStopped, interruptMemberTurn } from './member-interrupt.ts'
import { stopDshMemberSession } from './member-stop.ts'
import { listDshModels, resolveDshModelSelection } from './model-catalog.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import { DshSessionRegistry } from './session-registry.ts'
import { createDshForkCompat, spawnDshMember, type DshSpawnContext } from './spawn-strategies.ts'
import { makeBoardWakeMessage, summarizeDelivery } from './wake-notice.ts'

export type { DshAdapterRuntime }

export interface DshAgentAdapterOptions {
  readonly channels?: boolean
  readonly onChildRegistered?: (sessionId: string) => void
  readonly onChildUnregistered?: (sessionId: string) => void
  readonly runtime?: DshAdapterRuntime
}

export class DshAgentAdapter implements SwarmAgentAdapter {
  private readonly ctx: Context
  private readonly rootAgent: Agent
  private readonly onChildRegistered: ((sessionId: string) => void) | undefined
  private readonly onChildUnregistered: ((sessionId: string) => void) | undefined
  private readonly stoppingMembers = new Map<string, Promise<void>>()
  private readonly pendingMemberAttaches = new Map<string, Promise<Agent | null>>()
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
    this.forkCompat = createDshForkCompat(this.ctx, this.rootAgent)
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

  bindRuntime(
    runtime: DshAdapterRuntime,
    options: { readonly awaitInitialCoordinatorTurnStart?: boolean } = {},
  ): void {
    if (this.disposed) {
      throw new Error('Cannot bind runtime to a disposed DshAgentAdapter')
    }
    if (this.runtime !== null) {
      throw new Error('DshAgentAdapter runtime is already bound')
    }
    this.runtime = runtime
    this.wireCreatedHook()
    this.composer.wireAgentLifecycle(
      this.rootAgent,
      'coordinator',
      options.awaitInitialCoordinatorTurnStart === true ? { awaitInitialTurnStart: true } : {},
    )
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

  private readonly liveMember = (member: SwarmMemberRecord) =>
    this.registry.resolveAgentByName(this.ctx, member.name)
  readonly memberTurn = (member: SwarmMemberRecord) => currentMemberTurn(this.liveMember(member))
  readonly interruptMember: NonNullable<SwarmAgentAdapter['interruptMember']> = (member, pause) =>
    interruptMemberTurn(this.ctx, this.liveMember, member, pause)
  readonly isMemberStopped: NonNullable<SwarmAgentAdapter['isMemberStopped']> = (member, pause) =>
    confirmMemberStopped(this.ctx, this.liveMember(member), pause)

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
    if (this.disposed || member.manual_pause || member.killed || member.finished)
      throw new Error('Member unavailable for delivery')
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
    if (member.manual_pause) throw new Error('Resume the paused member before switching its model.')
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
      .then(() =>
        stopDshMemberSession({
          ctx: this.ctx,
          registry: this.registry,
          forkCompat: this.forkCompat,
          getRuntime: () => this.runtime,
          member,
        }),
      )
      .finally(() => {
        this.stoppingMembers.delete(member.name)
      })
    this.stoppingMembers.set(member.name, stop)
    return stop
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
      await handleDshMemberCreated({
        ...this.memberAttachBaseDeps(),
        rootAgentId: this.rootAgent.id,
        pendingMemberAttaches: this.pendingMemberAttaches,
        attach: (member, live) => this.attachLiveMember(member, live),
        agent,
      })
    })
    this.registry.registerDisposer(unsub)
  }

  snapshotLiveMemberStates(): ReadonlyMap<string, 'idle' | 'running'> {
    return snapshotDshLiveMemberStates(this.ctx)
  }

  reattachLiveMembers(members: readonly SwarmMemberRecord[]): Promise<void> {
    return reattachLiveDshMembers({
      ctx: this.ctx,
      isDisposed: () => this.disposed,
      registry: this.registry,
      members,
      attach: (member, live) => this.attachLiveMember(member, live),
    })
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

  private trackMemberAttach(
    memberName: string,
    task: () => Promise<Agent | null>,
  ): Promise<Agent | null> {
    const key = memberName.toLowerCase()
    const pending = this.pendingMemberAttaches.get(key)
    if (pending !== undefined) return pending
    const attaching = Promise.resolve()
      .then(task)
      .finally(() => {
        this.pendingMemberAttaches.delete(key)
      })
    this.pendingMemberAttaches.set(key, attaching)
    return attaching
  }

  private memberAttachBaseDeps(): MemberAttachBaseDeps {
    return {
      registry: this.registry,
      composer: this.composer,
      isDisposed: () => this.disposed,
      getRuntime: () => this.runtime,
      requireRuntime: () => this.requireRuntime(),
      ...(this.onChildRegistered !== undefined
        ? { onChildRegistered: this.onChildRegistered }
        : {}),
    }
  }

  private attachLiveMember(member: SwarmMemberRecord, live: Agent): Promise<Agent | null> {
    return this.trackMemberAttach(member.name, () =>
      attachLiveDshMember({
        ...this.memberAttachBaseDeps(),
        member,
        agent: live,
      }),
    )
  }

  private async ensureLiveAgent(member: SwarmMemberRecord): Promise<Agent | null> {
    if (this.disposed) return null
    if (isCoordinatorMember(member)) {
      return this.rootAgent
    }
    if (member.killed) return null
    const agentRegistry = requireDshAgents(this.ctx)
    const knownId =
      (member.dsh_session_id as SessionId | undefined) ?? this.registry.sessionIdOf(member.name)
    if (knownId === undefined) return null
    const live = agentRegistry.get(knownId)
    if (live !== undefined) {
      return this.attachLiveMember(member, live)
    }
    return this.trackMemberAttach(member.name, () =>
      resumeDshMember({
        ...this.memberAttachBaseDeps(),
        ctx: this.ctx,
        rootAgent: this.rootAgent,
        member,
        knownId,
      }),
    )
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
