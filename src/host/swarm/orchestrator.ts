import { join } from 'node:path'
import { Board } from '@host/board'
import {
  parseSwarmOverviewView,
  SWARM_PLUGIN_CONFIG_DEFAULTS,
  type SwarmMemberRecord,
  type SwarmOverviewView,
  type SwarmPromptVariant,
  type SwarmToolName,
  type SwarmWorkspaceMode,
} from '@shared'
import {
  DEFAULT_PROMPT_CAPABILITIES,
  normalizePromptVariant,
  type PromptCapabilities,
} from '@host/agent'
import {
  resolveWakeReason,
  WakeEngine,
  type SettleTurnResult,
  type StopCheckResult,
  type WakeDelivery,
  type WakeLogger,
} from '@host/wake'
import { WorkspaceManager } from '@host/workspace'
import type {
  SwarmAgentAdapter,
  SwarmMemberPrompt,
  SwarmPromptTarget,
  SwarmTurnDelivery,
} from './adapter.ts'
import { dispatchToolCommand, type CommandContext } from './commands/dispatch.ts'
import {
  buildMemberPromptAssembly,
  type EnsureCoordinatorOptions,
  type SwarmOrchestratorOptions,
} from './options.ts'
import { isMemberBlockedAfterFinish } from './helpers.ts'
import { SwarmLifecycle } from './lifecycle.ts'
import { MonitorTimerRegistry } from './monitor.ts'
import { StageDiscoveryCoordinator } from './stage/discovery.ts'
import { StallController } from './stall.ts'
import type { SwarmToolOutcome } from './commands/outcomes.ts'
import {
  recordMemberTurnEnd,
  TurnStateTracker,
  type PreStepContext,
  type PreStepOutcome,
  type TurnStartOptions,
} from './turns.ts'
import { WorkerSpawner } from './members/spawner.ts'
import { MemberControl } from './members/control.ts'
import { MemberRetireCoordinator } from './members/retire.ts'
import { recordAdmittedMentions } from './mentions.ts'

export class SwarmOrchestrator {
  readonly dir: string
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly board: Board
  readonly wake: WakeEngine
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly monitorIntervalMs: number
  readonly channelsEnabled: boolean
  readonly variant: SwarmPromptVariant
  readonly promptCapabilities: PromptCapabilities

  readonly #ctrl: MemberControl
  readonly #retire = new MemberRetireCoordinator()
  readonly #getDefaultWs: () => SwarmWorkspaceMode
  readonly #getMaxWorkers: () => number
  readonly #openCmd: string
  readonly #logger: WakeLogger
  readonly #timers: MonitorTimerRegistry
  readonly #stall: StallController
  readonly #stage: StageDiscoveryCoordinator
  readonly #life: SwarmLifecycle
  readonly #spawner: WorkerSpawner
  readonly #turns: TurnStateTracker
  readonly #cmdCtx: CommandContext
  #closed = false

  constructor(options: SwarmOrchestratorOptions) {
    this.dir = options.dir
    this.workspaceRoot = options.workspaceRoot ?? process.cwd()
    const defWs = options.defaultWorkspaceMode ?? SWARM_PLUGIN_CONFIG_DEFAULTS.defaultWorkspaceMode
    const defMax = options.maxLiveWorkers ?? SWARM_PLUGIN_CONFIG_DEFAULTS.maxLiveWorkers
    this.#getDefaultWs = options.getDefaultWorkspaceMode ?? (() => defWs)
    this.#getMaxWorkers = options.getMaxLiveWorkers ?? (() => defMax)
    this.monitorIntervalMs = options.monitorIntervalMs ?? 30_000
    this.adapter = options.adapter
    const writeErr = (message: string) => process.stderr.write(`${message}\n`)
    this.#logger = options.logger ?? { warn: writeErr, error: writeErr }
    this.board = new Board({
      dir: options.dir,
      workspaceRoot: this.workspaceRoot,
      ...(options.swarmId !== undefined ? { swarmId: options.swarmId } : {}),
      ...(options.liveMemberStates !== undefined
        ? { liveMemberStates: options.liveMemberStates }
        : {}),
      ...(options.formatPolicy !== undefined ? { formatPolicy: options.formatPolicy } : {}),
      ...(options.onMigrationInvalidated !== undefined
        ? { onMigrationInvalidated: options.onMigrationInvalidated }
        : {}),
    })
    this.swarmId = this.board.swarmId
    this.#openCmd = options.openBoardCommand ?? `agy-swarm board --swarm ${this.swarmId}`
    this.channelsEnabled = options.channels ?? options.promptCapabilities?.channels ?? true
    this.variant = normalizePromptVariant(options.variant)
    this.promptCapabilities = {
      ...DEFAULT_PROMPT_CAPABILITIES,
      ...options.promptCapabilities,
      channels: this.channelsEnabled,
      openBoard: options.promptCapabilities?.openBoard ?? this.#openCmd.trim().length > 0,
    }
    this.workspaces = new WorkspaceManager({ root: this.workspaceRoot, baseDir: this.board.dir })
    this.wake = new WakeEngine({
      board: this.board,
      swarmId: this.swarmId,
      ...(options.coordinatorCoalesceMs !== undefined
        ? { coordinatorCoalesceMs: options.coordinatorCoalesceMs }
        : {}),
      logger: this.#logger,
      getCurrentTurn: (m) => this.adapter.memberTurn?.(m) ?? null,
      tracksHandoffAdmission: this.adapter.tracksHandoffAdmission === true,
      onWake: (m, d) => this.#forwardWake(m, d),
    })
    const isClosed = () => this.#closed
    const emit = () => this.#emitStateChanged()
    this.#turns = new TurnStateTracker(this.board, this.wake, isClosed)
    this.#timers = new MonitorTimerRegistry({
      board: this.board,
      adapter: this.adapter,
      logger: this.#logger,
      intervalMs: this.monitorIntervalMs,
      isClosed,
      canRunActiveTick: () => this.#stall.effectiveMode() === 'active',
      getGeneration: () => this.#stall.currentGeneration(),
    })
    this.#stall = new StallController({
      board: this.board,
      getMaxLiveWorkers: () => this.maxLiveWorkers,
      hasPendingWakes: () => this.wake.hasPendingWakes(),
      isClosed,
      emitStateChanged: emit,
      syncActiveTimer: (n) => this.#timers.syncActive(n),
      stopActiveTimers: () => this.#timers.stopAll(),
    })
    this.#stage = new StageDiscoveryCoordinator({
      board: this.board,
      workspaceRoot: this.workspaceRoot,
      ...(options.stageWatchDebounceMs !== undefined
        ? { debounceMs: options.stageWatchDebounceMs }
        : {}),
      logger: this.#logger,
      isClosed,
    })
    this.#life = new SwarmLifecycle({
      board: this.board,
      workspaceRoot: this.workspaceRoot,
      adapter: this.adapter,
      variant: this.variant,
      isClosed,
      resumeLiveMonitorTimers: () => this.#stall.syncRuntimeState(),
      stopAllMonitorTimers: () => this.#stall.onFinishOrClose(),
      onActivated: () => this.#stage.start(),
      onMemberActivated: (n) => this.#stage.onMemberActivated(n),
      onSwarmFinished: () => this.#stage.onSwarmFinished(),
      onMemberTurnEnd: (n) => this.#stage.onMemberTurnEnd(n),
      clearRecoveryNotices: () => this.#turns.clearRecoveryNotices(),
      emitStateChanged: emit,
      assembleMemberPrompt: (t) => this.assembleMemberPrompt(t),
      wakeCoordinatorOnQuotaPause: async (p) => {
        await this.wake.wakeQuotaPause(p)
      },
    })
    this.#spawner = new WorkerSpawner({
      board: this.board,
      workspaces: this.workspaces,
      adapter: this.adapter,
      getDefaultWorkspaceMode: () => this.defaultWorkspaceMode,
      getMaxLiveWorkers: () => this.maxLiveWorkers,
      ...(options.getExecutorModelConfig
        ? { getExecutorModelConfig: options.getExecutorModelConfig }
        : {}),
      channelsEnabled: this.channelsEnabled,
      isClosed,
      isClosingOrFinished: () => this.#life.isClosingOrFinished(),
      startMonitorTimer: () => this.#stall.syncRuntimeState(),
      onMemberWorkspaceReady: (n) => this.#stage.onMemberSpawned(n),
      onMemberSpawnFailed: (n) => this.#stage.onMemberKilled(n),
      assembleMemberPrompt: (t) => this.assembleMemberPrompt(t),
    })
    this.#ctrl = new MemberControl(
      this.board,
      this.wake,
      this.adapter,
      () => this.#life.isClosingOrFinished(),
      emit,
    )
    this.#cmdCtx = {
      memberControl: this.#ctrl,
      retireCoordinator: this.#retire,
      stallController: this.#stall,
      board: this.board,
      wake: this.wake,
      workspaces: this.workspaces,
      adapter: this.adapter,
      lifecycle: this.#life,
      spawner: this.#spawner,
      turnState: this.#turns,
      channelsEnabled: this.channelsEnabled,
      openBoard: () => this.#openCmd,
      stopMonitorTimer: (n) => {
        this.#timers.stop(n)
        this.#stall.syncRuntimeState()
        this.#stage.onMemberKilled(n)
      },
      emitStateChanged: emit,
    }
  }

  get defaultWorkspaceMode(): SwarmWorkspaceMode {
    return this.#getDefaultWs()
  }
  get maxLiveWorkers(): number {
    return this.#getMaxWorkers()
  }
  get artifactDir(): string {
    return join(this.board.dir, 'artifacts')
  }
  openBoard = () => this.#openCmd
  isClosed = () => this.#closed
  isFinishing = () => this.#life.isFinishing()

  assembleMemberPrompt(target: SwarmPromptTarget): SwarmMemberPrompt {
    return buildMemberPromptAssembly({
      board: this.board,
      variant: this.variant,
      capabilities: this.promptCapabilities,
      target,
    })
  }

  ensureCoordinator(options: EnsureCoordinatorOptions = {}): SwarmMemberRecord {
    return this.#life.ensureCoordinator(options)
  }
  async reopen(options: { readonly model?: string } = {}): Promise<SwarmMemberRecord> {
    this.wake.clearHandoffs()
    this.#stall.prepareReopen()
    return this.#life.reopenSwarm(options)
  }

  #isBlocked(name: string): boolean {
    const m = this.board.member(name)
    return this.#closed || m?.retired === true || isMemberBlockedAfterFinish(this.board, m)
  }

  onTurnStart(memberName: string, options: TurnStartOptions = {}): SwarmMemberRecord | null {
    if (this.#isBlocked(memberName)) return null
    this.#stall.recordProgress()
    if (memberName === 'coordinator') this.#ctrl.clear()
    this.#turns.reset(memberName, options)
    return this.#life.onTurnStart(memberName)
  }

  onTurnEnd(memberName: string, turn?: number, aborted = false): SwarmMemberRecord | null {
    this.wake.handleHandoff(memberName, 'turn_end', undefined, aborted ? true : turn)
    if (this.#isBlocked(memberName)) return this.board.member(memberName)
    if (memberName === 'coordinator') this.#ctrl.clear()
    this.#turns.clear(memberName)
    return this.#life.onTurnEnd(memberName)
  }

  onAssistantText(memberName: string, hasVisibleText = true): void {
    if (!this.#isBlocked(memberName))
      this.#turns.setVisibleAssistantText(memberName, hasVisibleText)
  }

  onPreStep(memberName: string, context: PreStepContext): PreStepOutcome | null {
    return this.#turns.handlePreStep(memberName, context)
  }

  acceptUserInput(id: string, text: string): void {
    if (!this.#closed && !this.board.finished) this.#ctrl.acceptUserMessage(id, text)
  }

  recordAdmittedMentions(n: string, s: readonly number[], inTurn = true, id?: string): void {
    if (!inTurn) this.wake.confirmHandoffAdmitted(n, id, s)
    if (!this.#isBlocked(n)) recordAdmittedMentions(this.board, n, s, inTurn)
  }

  queueRecoveryNotice(memberName: string, notice: string): void {
    this.#turns.queueRecoveryNotice(memberName, notice)
  }

  recordLastTurnEnd(memberName: string, lastTurnEnd: number): void {
    recordMemberTurnEnd(this.board, this.#closed, memberName, lastTurnEnd)
  }

  async executeTool<T extends SwarmToolName>(
    memberName: string,
    toolName: T,
    rawArgs: Readonly<Record<string, unknown>>,
  ): Promise<SwarmToolOutcome<T>>
  async executeTool(
    memberName: string,
    toolName: string,
    rawArgs: Readonly<Record<string, unknown>>,
  ): Promise<SwarmToolOutcome>
  async executeTool(
    memberName: string,
    toolName: string,
    rawArgs: Readonly<Record<string, unknown>>,
  ): Promise<SwarmToolOutcome> {
    return dispatchToolCommand(this.#cmdCtx, memberName, toolName, rawArgs)
  }

  checkStop(memberName: string): StopCheckResult {
    return this.#turns.checkStop(memberName)
  }

  async settleAfterTurn(
    memberName: string,
    options: { readonly finished?: boolean; readonly bypassParkGuard?: boolean } = {},
  ): Promise<SettleTurnResult> {
    return this.#turns.settleTurn(
      (n) => this.#life.markFirstTurnUnlockPending(n),
      () => this.#emitStateChanged(),
      memberName,
      options,
    )
  }

  async handleTurnError(memberName: string, error: unknown): Promise<void> {
    if (this.#isBlocked(memberName)) return
    this.#turns.clear(memberName)
    await this.#life.handleTurnError(memberName, error)
  }

  handleTurnAborted(memberName: string): void {
    if (this.#isBlocked(memberName)) return
    this.#turns.clear(memberName)
    this.#life.handleTurnAborted(memberName)
  }

  writeView(memberName: string, rawView: unknown): SwarmOverviewView {
    const member = this.board.member(memberName)
    if (member === null || member.killed) {
      throw new Error(`no swarm member named ${JSON.stringify(memberName)}`)
    }
    if (isMemberBlockedAfterFinish(this.board, member)) {
      throw new Error('the swarm is finished; reopen it with /swarmit before updating view.json')
    }
    const view = parseSwarmOverviewView(rawView)
    this.board.writeOverviewViewAtomic(view)
    this.#stage.reconcileOverview(view)
    this.#emitStateChanged()
    return view
  }

  close(): void {
    this.#closed = true
    this.#stage.close()
    this.#stall.onFinishOrClose()
    this.#turns.clearRecoveryNotices()
    this.wake.close()
    this.board.close()
  }

  async #forwardWake(memberBeforeWake: SwarmMemberRecord, delivery: WakeDelivery): Promise<void> {
    if (this.#closed) return
    const latest = this.board.member(memberBeforeWake.name)
    if (latest === null || latest.killed || latest.retired === true) return
    const turnDelivery: SwarmTurnDelivery = {
      kind: 'wake',
      reason: resolveWakeReason(memberBeforeWake, delivery.reason),
      text: delivery.text,
      messages: delivery.messages,
      triggerSeq: delivery.triggerSeq,
      seqs: delivery.seqs,
      ...(delivery.deliveryId !== undefined ? { deliveryId: delivery.deliveryId } : {}),
    }
    this.#emitStateChanged()
    await this.adapter.deliverTurn(latest, turnDelivery)
  }

  #emitStateChanged(): void {
    if (this.#closed || this.board.isClosed) return
    this.adapter.onStateChanged?.(this.board.projectionSummary())
  }
}
