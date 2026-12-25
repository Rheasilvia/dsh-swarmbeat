import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { isCoordinatorMember, type SwarmMemberRecord, type SwarmProjectionSnapshot } from '@shared'
import type {
  CapturedForkCursor,
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  ForkBoundaryResult,
  ModelCatalogQuery,
  PreparedForkSnapshot,
  PreparedModelSwitch,
  SwarmAgentAdapter,
  SwarmModelCatalog,
  SwarmModelSelection,
  SwarmTurnDelivery,
  SwitchModelOptions,
} from '@host/swarm'
import { requireDshAgents, requireDshLlm } from '../dsh-compat.ts'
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
import {
  applyDshModelSelection,
  listDshModels,
  resolveDshModelInfo,
  toDshSelection,
} from './model-catalog.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import { DshSessionRegistry } from './session-registry.ts'
import { createDshForkCompat, spawnDshMember } from './spawn-strategies.ts'
import { makeBoardWakeMessage, summarizeDelivery } from './wake-notice.ts'

export type { DshAdapterRuntime }

export interface DshAgentAdapterOptions {
  readonly channels?: boolean
  readonly onChildRegistered?: (sessionId: string) => void
  readonly onChildUnregistered?: (sessionId: string) => void
  readonly runtime?: DshAdapterRuntime
}

export class DshAgentAdapter implements SwarmAgentAdapter {
  readonly #ctx: Context
  readonly #root: Agent
  readonly #opts: DshAgentAdapterOptions
  readonly #stopping = new Map<string, Promise<void>>()
  readonly #attaching = new Map<string, Promise<Agent | null>>()
  readonly #reg = new DshSessionRegistry()
  readonly #composer: DshAgentComposer
  readonly #fork: ForkCompat
  readonly tracksHandoffAdmission = true
  #rt: DshAdapterRuntime | null = null
  #disposed = false

  constructor(ctx: Context, rootAgent: Agent, options: DshAgentAdapterOptions = {}) {
    this.#ctx = ctx
    this.#root = rootAgent
    this.#opts = options
    this.#fork = createDshForkCompat(ctx, rootAgent)
    this.#composer = new DshAgentComposer({
      ctx,
      registry: this.#reg,
      requireRuntime: () => this.#requireRt(),
      ...(options.channels !== undefined ? { channels: options.channels } : {}),
    })
    if (options.runtime !== undefined) this.bindRuntime(options.runtime)
  }

  bindRuntime(
    runtime: DshAdapterRuntime,
    options: { readonly awaitInitialCoordinatorTurnStart?: boolean } = {},
  ): void {
    if (this.#disposed) throw new Error('Cannot bind runtime to a disposed DshAgentAdapter')
    if (this.#rt !== null) throw new Error('DshAgentAdapter runtime is already bound')
    this.#rt = runtime
    this.#reg.registerDisposer(
      this.#ctx.on('agent/created', async ({ agent }) => {
        await handleDshMemberCreated({
          ...this.#attachBase(),
          rootAgentId: this.#root.id,
          pendingMemberAttaches: this.#attaching,
          attach: (member, live) => this.#attachLive(member, live),
          agent,
        })
      }),
    )
    this.#composer.wireAgentLifecycle(
      this.#root,
      'coordinator',
      options.awaitInitialCoordinatorTurnStart === true ? { awaitInitialTurnStart: true } : {},
    )
  }

  createCoordinator(spec: CreateCoordinatorSpec): CreatedMemberBinding {
    this.#reg.bindMemberSession('coordinator', this.#root.id)
    this.#composer.composeCoordinator(this.#root, {
      baseSystemPrompt: spec.systemPrompt,
      ...(spec.promptSections !== undefined ? { promptSections: spec.promptSections } : {}),
    })
    return { conversationId: this.#root.id, dshSessionId: this.#root.id }
  }

  createMember(spec: CreateMemberSpec): Promise<CreatedMemberBinding> {
    return spawnDshMember(
      {
        ctx: this.#ctx,
        rootAgent: this.#root,
        registry: this.#reg,
        onChildRegistered: this.#opts.onChildRegistered,
        onChildUnregistered: this.#opts.onChildUnregistered,
        forkCompat: this.#fork,
      },
      spec,
    )
  }

  captureForkCursor(source: SwarmMemberRecord): ForkBoundaryResult<CapturedForkCursor> {
    if (this.#stopping.has(source.name)) {
      return {
        ok: false,
        code: 'source_unavailable',
        reason: `cannot fork ${JSON.stringify(source.name)}: session is still stopping`,
      }
    }
    return captureDshForkCursor(
      { compat: this.#fork, sessionIdOf: (n) => this.#reg.sessionIdOf(n) },
      source,
    )
  }

  prepareForkSnapshot(
    cursor: CapturedForkCursor,
  ): Promise<ForkBoundaryResult<PreparedForkSnapshot>> {
    return prepareDshForkSnapshot({ compat: this.#fork }, cursor)
  }

  readonly #liveMember = (m: SwarmMemberRecord) => this.#reg.resolveAgentByName(this.#ctx, m.name)
  readonly memberTurn = (m: SwarmMemberRecord) => currentMemberTurn(this.#liveMember(m))
  readonly interruptMember: NonNullable<SwarmAgentAdapter['interruptMember']> = (m, p) =>
    interruptMemberTurn(this.#ctx, this.#liveMember, m, p)
  readonly isMemberStopped: NonNullable<SwarmAgentAdapter['isMemberStopped']> = (m, p) =>
    confirmMemberStopped(this.#ctx, this.#liveMember(m), p, m.dsh_session_id ?? m.conversation_id)

  async deliverTurn(member: SwarmMemberRecord, delivery: SwarmTurnDelivery): Promise<void> {
    let agent: Agent | null
    if (delivery.kind === 'assignment') {
      if (this.#disposed) throw new Error('cannot dispatch an assignment after swarm disposal')
      agent = this.#reg.resolveAgentByName(this.#ctx, member.name)
      if (agent === null) throw new Error(`cannot dispatch to unavailable worker @${member.name}`)
    } else {
      if (this.#disposed) throw new Error('cannot wake after swarm disposal')
      agent = await this.#ensureLive(member)
      if (agent === null) throw new Error(`cannot wake unavailable member @${member.name}`)
    }
    if (this.#disposed || member.manual_pause || member.killed || member.finished)
      throw new Error('Member unavailable for delivery')
    agent.followup(
      makeBoardWakeMessage(delivery.text, {
        summary: summarizeDelivery(delivery),
        reason: delivery.reason,
        seqs: delivery.seqs,
        ...(delivery.deliveryId !== undefined ? { deliveryId: delivery.deliveryId } : {}),
      }),
    )
  }

  async injectNotice(
    member: SwarmMemberRecord,
    notice: string,
    options?: { readonly summary?: string; readonly reason?: string },
  ): Promise<void> {
    const agent = await this.#ensureLive(member)
    if (agent === null) return
    agent.inject(
      makeBoardWakeMessage(notice, {
        ...(options?.summary !== undefined ? { summary: options.summary } : {}),
        ...(options?.reason !== undefined ? { reason: options.reason } : {}),
      }),
    )
  }

  async prepareModelSwitch(
    member: SwarmMemberRecord,
    selection: SwarmModelSelection,
    notice: string,
    options?: SwitchModelOptions,
  ): Promise<PreparedModelSwitch> {
    const agent = await this.#ensureLive(member)
    if (agent === null) throw new Error(`cannot switch unavailable member @${member.name}`)
    const message = makeBoardWakeMessage(notice, {
      summary: `Switched model to ${selection.model}`,
      reason: 'model_switch',
    })
    return {
      select: () => {
        if (this.#disposed) throw new Error('cannot switch after swarm disposal')
        applyDshModelSelection(agent, toDshSelection(selection))
      },
      notify: () => {
        if (options?.isSelf === true) agent.inject(message)
        else agent.followup(message)
      },
    }
  }

  stopMember(member: SwarmMemberRecord): Promise<void> {
    const pending = this.#stopping.get(member.name)
    if (pending !== undefined) return pending
    const stop = Promise.resolve()
      .then(() =>
        stopDshMemberSession({
          ctx: this.#ctx,
          registry: this.#reg,
          forkCompat: this.#fork,
          getRuntime: () => this.#rt,
          member,
        }),
      )
      .finally(() => {
        this.#stopping.delete(member.name)
      })
    this.#stopping.set(member.name, stop)
    return stop
  }

  async cleanupFailedMember(memberName: string): Promise<void> {
    await this.#reg.rollbackMember(this.#ctx, memberName, {
      extraSessionIds: [this.#rt?.resolveMember(memberName)?.dsh_session_id],
      onChildUnregistered: this.#opts.onChildUnregistered,
    })
  }

  currentModel(member: SwarmMemberRecord): SwarmModelSelection | undefined {
    const agent = isCoordinatorMember(member) ? this.#root : this.#liveMember(member)
    return agent?.model.current()
  }

  async validateModel(selection: SwarmModelSelection): Promise<void> {
    await requireDshLlm(this.#ctx).resolveCallConfig(toDshSelection(selection))
  }

  listModels(query?: ModelCatalogQuery): Promise<SwarmModelCatalog> {
    return listDshModels(this.#ctx, query)
  }

  resolveModelInfo(provider: string, model: string) {
    return resolveDshModelInfo(this.#ctx, provider, model)
  }

  startMonitorTimer(name: string, intervalMs: number, onTick: () => void): void {
    if (!this.#disposed) this.#reg.startMonitorTimer(name, intervalMs, onTick)
  }

  stopMonitorTimer(name: string): void {
    this.#reg.stopMonitorTimer(name)
  }

  onBoardToolsUnlocked(member: SwarmMemberRecord): void {
    if (!this.#disposed && member.role === 'coordinator') {
      this.#composer.unlockCoordinatorBoardTools(this.#root)
    }
  }

  onStateChanged(snapshot: SwarmProjectionSnapshot): void {
    if (!this.#disposed) publishSwarmProjection(this.#root.session, snapshot)
  }

  onSwarmFinished(): void {
    if (!this.#disposed) this.#composer.detachCoordinatorSurface()
  }

  onSwarmReopened(): void {
    if (!this.#disposed) this.#composer.applyCoordinatorRestriction(this.#root)
  }

  dispose(): void {
    this.#disposed = true
    this.#composer.detachCoordinatorSurface()
    this.#reg.disposeAll()
  }

  snapshotLiveMemberStates(): ReadonlyMap<string, 'idle' | 'running'> {
    return snapshotDshLiveMemberStates(this.#ctx)
  }

  reattachLiveMembers(members: readonly SwarmMemberRecord[]): Promise<void> {
    return reattachLiveDshMembers({
      ctx: this.#ctx,
      isDisposed: () => this.#disposed,
      registry: this.#reg,
      members,
      attach: (member, live) => this.#attachLive(member, live),
    })
  }

  #trackAttach(name: string, task: () => Promise<Agent | null>): Promise<Agent | null> {
    const key = name.toLowerCase()
    const pending = this.#attaching.get(key)
    if (pending !== undefined) return pending
    const p = Promise.resolve()
      .then(task)
      .finally(() => {
        this.#attaching.delete(key)
      })
    this.#attaching.set(key, p)
    return p
  }

  #attachBase(): MemberAttachBaseDeps {
    return {
      registry: this.#reg,
      composer: this.#composer,
      isDisposed: () => this.#disposed,
      getRuntime: () => this.#rt,
      requireRuntime: () => this.#requireRt(),
      ...(this.#opts.onChildRegistered !== undefined
        ? { onChildRegistered: this.#opts.onChildRegistered }
        : {}),
    }
  }

  #attachLive(member: SwarmMemberRecord, live: Agent): Promise<Agent | null> {
    return this.#trackAttach(member.name, () =>
      attachLiveDshMember({ ...this.#attachBase(), member, agent: live }),
    )
  }

  async #ensureLive(member: SwarmMemberRecord): Promise<Agent | null> {
    if (this.#disposed) return null
    if (isCoordinatorMember(member)) return this.#root
    if (member.killed) return null
    const knownId =
      (member.dsh_session_id as SessionId | undefined) ?? this.#reg.sessionIdOf(member.name)
    if (knownId === undefined) return null
    const live = requireDshAgents(this.#ctx).get(knownId)
    if (live !== undefined) return this.#attachLive(member, live)
    return this.#trackAttach(member.name, () =>
      resumeDshMember({
        ...this.#attachBase(),
        ctx: this.#ctx,
        rootAgent: this.#root,
        member,
        knownId,
      }),
    )
  }

  #requireRt(): DshAdapterRuntime {
    if (this.#rt === null) throw new Error('DshAgentAdapter runtime is not bound')
    return this.#rt
  }
}
