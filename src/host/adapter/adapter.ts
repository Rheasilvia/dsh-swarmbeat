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
  SwarmWorkspacePreflightInput,
  SwitchModelOptions,
} from '@host/swarm'
import { requireDshAgents, requireDshLlm } from '../compat.ts'
import { DshAgentComposer } from './composer.ts'
import { captureDshForkCursor, prepareDshForkSnapshot, type ForkCompat } from './fork/capture.ts'
import {
  attachLiveDshMember,
  handleDshMemberCreated,
  reattachLiveDshMembers,
  resumeDshMember,
  snapshotDshLiveMemberStates,
  type MemberAttachBaseDeps,
} from './members/resume.ts'
import {
  confirmMemberStopped,
  confirmReleasedSession,
  currentMemberTurn,
  interruptMemberTurn,
  stopDshMemberSession,
} from './members/control.ts'
import {
  applyDshModelSelection,
  listDshModels,
  resolveDshModelInfo,
  toDshSelection,
} from './spawn/catalog.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import { DshSessionRegistry } from './sessions.ts'
import { requireDshRuntimeProvider, type DshRuntimeProvider } from './provider.ts'
import { createDshForkCompat, spawnDshMember } from './spawn/strategies.ts'
import { makeBoardWakeMessage, summarizeDelivery } from './wake.ts'

export type { DshAdapterRuntime }

export interface DshAgentAdapterOptions {
  readonly channels?: boolean
  readonly onChildRegistered?: (sessionId: string) => void
  readonly onChildUnregistered?: (sessionId: string) => void
  readonly onStateChanged?: (snapshot: SwarmProjectionSnapshot) => void
  readonly provider?: DshRuntimeProvider
  readonly runtime?: DshAdapterRuntime
}

export class DshAgentAdapter implements SwarmAgentAdapter {
  readonly #ctx: Context
  readonly #root: Agent
  readonly #opts: DshAgentAdapterOptions
  readonly #provider: DshRuntimeProvider
  readonly #stopping = new Map<string, Promise<void>>()
  readonly #attaching = new Map<string, Promise<Agent | null>>()
  readonly #reg = new DshSessionRegistry()
  readonly #composer: DshAgentComposer
  readonly #fork: ForkCompat
  readonly #attachBaseDeps: MemberAttachBaseDeps
  readonly tracksHandoffAdmission = true
  readonly #lifecycle = new AbortController()
  #rt: DshAdapterRuntime | null = null
  #disposed = false

  constructor(ctx: Context, rootAgent: Agent, options: DshAgentAdapterOptions = {}) {
    this.#ctx = ctx
    this.#root = rootAgent
    this.#opts = options
    this.#provider = options.provider ?? requireDshRuntimeProvider(ctx)
    this.#fork = createDshForkCompat(ctx, rootAgent)
    this.#composer = new DshAgentComposer({
      ctx,
      provider: this.#provider,
      registry: this.#reg,
      requireRuntime: () => this.#requireRt(),
      ...(options.channels !== undefined ? { channels: options.channels } : {}),
    })
    this.#attachBaseDeps = {
      registry: this.#reg,
      composer: this.#composer,
      isDisposed: () => this.#disposed,
      getRuntime: () => this.#rt,
      requireRuntime: () => this.#requireRt(),
      ...(options.onChildRegistered !== undefined
        ? { onChildRegistered: options.onChildRegistered }
        : {}),
    }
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
          ...this.#attachBaseDeps,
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

  checkWorkspacePreflight(input: SwarmWorkspacePreflightInput): void {
    const parentAgent = this.#reg.resolveAgentByName(this.#ctx, input.addedBy) ?? this.#root
    this.#provider.checkWorkspacePreflight?.({
      ctx: this.#ctx,
      rootAgent: this.#root,
      parentAgent,
      workspaceMode: input.workspaceMode,
    })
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
        provider: this.#provider,
        workspaceAuthority: this.#rt?.workspaceAuthority,
        registry: this.#reg,
        onChildRegistered: this.#opts.onChildRegistered,
        onChildUnregistered: this.#opts.onChildUnregistered,
        signal: this.#lifecycle.signal,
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
  readonly memberTurn = (m: SwarmMemberRecord) => currentMemberTurn(this.#ctx, this.#reg, m)
  readonly interruptMember: NonNullable<SwarmAgentAdapter['interruptMember']> = (m, p) =>
    interruptMemberTurn(this.#ctx, this.#reg, m, p)
  readonly isMemberStopped: NonNullable<SwarmAgentAdapter['isMemberStopped']> = (m, p) => {
    const session = m.dsh_session_id ?? m.conversation_id
    if (!m.killed && (p || m.manual_pause?.state !== 'stopping'))
      return confirmMemberStopped(this.#ctx, this.#liveMember(m), p, session)
    return (
      !this.#disposed &&
      !this.#attaching.has(m.name) &&
      !this.#stopping.has(m.name) &&
      confirmReleasedSession(this.#ctx, session)
    )
  }

  async deliverTurn(
    member: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
    refresh?: () => SwarmTurnDelivery | null,
  ): Promise<void> {
    if (this.#disposed) {
      throw new Error(
        delivery.kind === 'assignment'
          ? 'cannot dispatch an assignment after swarm disposal'
          : 'cannot wake after swarm disposal',
      )
    }
    const agent =
      delivery.kind === 'assignment'
        ? this.#reg.resolveAgentByName(this.#ctx, member.name)
        : await this.#ensureLive(member)
    if (agent === null) {
      throw new Error(
        delivery.kind === 'assignment'
          ? `cannot dispatch to unavailable worker @${member.name}`
          : `cannot wake unavailable member @${member.name}`,
      )
    }
    const current = refresh ? refresh() : delivery
    if (current === null) return
    if (this.#disposed || member.manual_pause || member.killed || member.finished || member.retired)
      throw new Error('Member unavailable for delivery')
    agent.followup(
      makeBoardWakeMessage(current.text, {
        summary: summarizeDelivery(current),
        reason: current.reason,
        seqs: current.seqs,
        ...(current.deliveryId !== undefined ? { deliveryId: current.deliveryId } : {}),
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
    return this.#inFlight(this.#stopping, member.name, () =>
      stopDshMemberSession({
        ctx: this.#ctx,
        registry: this.#reg,
        forkCompat: this.#fork,
        getRuntime: () => this.#rt,
        member,
      }),
    )
  }

  async cleanupFailedMember(memberName: string): Promise<void> {
    await this.#reg.rollbackMember(this.#ctx, memberName, {
      extraSessionIds: [this.#rt?.resolveMember(memberName)?.dsh_session_id],
      onChildUnregistered: this.#opts.onChildUnregistered,
    })
  }

  currentModel = (m: SwarmMemberRecord): SwarmModelSelection | undefined =>
    (isCoordinatorMember(m) ? this.#root : this.#liveMember(m))?.model.current()
  validateModel = async (selection: SwarmModelSelection): Promise<void> => {
    await requireDshLlm(this.#ctx).resolveCallConfig(toDshSelection(selection))
  }
  listModels = (query?: ModelCatalogQuery): Promise<SwarmModelCatalog> =>
    listDshModels(this.#ctx, query)
  resolveModelInfo = (provider: string, model: string) =>
    resolveDshModelInfo(this.#ctx, provider, model)
  onBoardToolsUnlocked(member: SwarmMemberRecord): void {
    if (!this.#disposed && member.role === 'coordinator')
      this.#composer.unlockCoordinatorBoardTools(this.#root)
  }
  onStateChanged = (snapshot: SwarmProjectionSnapshot): void => {
    if (!this.#disposed) this.#opts.onStateChanged?.(snapshot)
  }
  onSwarmFinished = (): void => {
    if (!this.#disposed) this.#composer.detachCoordinatorSurface()
  }
  onSwarmReopened = (): void => {
    if (!this.#disposed) this.#composer.applyCoordinatorRestriction(this.#root)
  }
  dispose(): void {
    this.#closeAdapter()
    this.#reg.disposeAll()
  }
  disposeAndRelease(): Promise<void> {
    const members = this.#rt?.workspaceAuthority?.members()
    this.#closeAdapter()
    return this.#reg.disposeAllAsync(
      this.#ctx,
      this.#root.id,
      members,
      this.#opts.onChildUnregistered,
      [...this.#stopping.values(), ...this.#attaching.values()],
    )
  }
  #closeAdapter(): void {
    this.#disposed = true
    this.#lifecycle.abort(new Error('DshAgentAdapter disposed'))
    this.#composer.detachCoordinatorSurface()
  }
  snapshotLiveMemberStates = (): ReadonlyMap<string, 'idle' | 'running'> =>
    snapshotDshLiveMemberStates(this.#ctx)

  reattachLiveMembers(members: readonly SwarmMemberRecord[], signal?: AbortSignal): Promise<void> {
    const attachSignal = signal
      ? AbortSignal.any([this.#lifecycle.signal, signal])
      : this.#lifecycle.signal
    return reattachLiveDshMembers({
      ctx: this.#ctx,
      isDisposed: () => this.#disposed,
      registry: this.#reg,
      members,
      signal: attachSignal,
      attach: (member, live) => this.#attachLive(member, live, attachSignal),
    })
  }

  #inFlight<T>(map: Map<string, Promise<T>>, key: string, task: () => Promise<T>): Promise<T> {
    const existing = map.get(key)
    if (existing !== undefined) return existing
    const p = Promise.resolve()
      .then(task)
      .finally(() => map.delete(key))
    map.set(key, p)
    return p
  }
  #trackAttach = (name: string, task: () => Promise<Agent | null>) =>
    this.#inFlight(this.#attaching, name.toLowerCase(), task)
  #attachLive = (member: SwarmMemberRecord, live: Agent, signal?: AbortSignal) =>
    this.#trackAttach(member.name, () =>
      attachLiveDshMember({
        ...this.#attachBaseDeps,
        member,
        agent: live,
        ...(signal !== undefined ? { signal } : {}),
      }),
    )

  async #ensureLive(member: SwarmMemberRecord): Promise<Agent | null> {
    if (this.#disposed || member.killed) return null
    if (isCoordinatorMember(member)) return this.#root
    const knownId =
      (member.dsh_session_id as SessionId | undefined) ?? this.#reg.sessionIdOf(member.name)
    if (knownId === undefined) return null
    const live = requireDshAgents(this.#ctx).get(knownId)
    if (live !== undefined) return this.#attachLive(member, live)
    return this.#trackAttach(member.name, () =>
      resumeDshMember({
        ...this.#attachBaseDeps,
        ctx: this.#ctx,
        rootAgent: this.#root,
        provider: this.#provider,
        member,
        knownId,
        signal: this.#lifecycle.signal,
      }),
    )
  }

  #requireRt(): DshAdapterRuntime {
    if (this.#rt === null) throw new Error('DshAgentAdapter runtime is not bound')
    return this.#rt
  }
}
