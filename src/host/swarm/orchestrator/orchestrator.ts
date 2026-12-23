import { join } from 'node:path'
import { Board } from '@host/board'
import {
  parseSwarmOverviewView,
  type SwarmMemberRecord,
  type SwarmOverviewView,
  type SwarmPromptVariant,
  type SwarmToolName,
  type SwarmWorkspaceMode,
} from '@shared'
import { normalizePromptVariant, type PromptCapabilities } from '@shared/prompts'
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
} from '../adapter.ts'
import { dispatchToolCommand, type CommandContext } from './commands.ts'
import {
  buildMemberPromptAssembly,
  buildOrchestratorBoardOptions,
  buildOrchestratorPromptCapabilities,
  createDefaultWakeLogger,
  resolveOrchestratorLiveConfig,
  type EnsureCoordinatorOptions,
  type SwarmOrchestratorOptions,
} from './options.ts'
import { isMemberBlockedAfterFinish } from './helpers.ts'
import { SwarmLifecycle } from './lifecycle.ts'
import { MonitorTimerRegistry } from './monitor-timer.ts'
import { StageDiscoveryCoordinator } from './stage-discovery.ts'
import { StallController } from './stall-controller.ts'
import type { SwarmToolOutcome } from './tool-outcomes.ts'
import {
  recordMemberTurnEnd,
  TurnStateTracker,
  type PreStepContext,
  type PreStepOutcome,
  type TurnStartOptions,
} from './turn-state.ts'
import { WorkerSpawner } from './worker-spawner.ts'
import { MemberControl } from './member-control.ts'
import { MemberRetireCoordinator } from './member-retire.ts'
import { recordAdmittedMentions } from './working-mentions.ts'

export class SwarmOrchestrator {
  readonly dir: string
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly board: Board
  private readonly memberControl: MemberControl
  private readonly retireCoordinator = new MemberRetireCoordinator()
  readonly wake: WakeEngine
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly monitorIntervalMs: number
  readonly channelsEnabled: boolean
  readonly variant: SwarmPromptVariant
  readonly promptCapabilities: PromptCapabilities

  private readonly resolveDefaultWorkspaceMode: () => SwarmWorkspaceMode
  private readonly resolveMaxLiveWorkers: () => number
  private readonly openBoardCommand: string
  private readonly logger: WakeLogger
  private readonly monitorTimers: MonitorTimerRegistry
  private readonly stallController: StallController
  private readonly stageDiscovery: StageDiscoveryCoordinator
  private readonly lifecycle: SwarmLifecycle
  private readonly spawner: WorkerSpawner
  private readonly turnState = new TurnStateTracker()
  private readonly commandContext: CommandContext
  private closed = false

  constructor(options: SwarmOrchestratorOptions) {
    this.dir = options.dir
    this.workspaceRoot = options.workspaceRoot ?? process.cwd()
    const liveConfig = resolveOrchestratorLiveConfig(options)
    this.resolveDefaultWorkspaceMode = liveConfig.getDefaultWorkspaceMode
    this.resolveMaxLiveWorkers = liveConfig.getMaxLiveWorkers
    this.monitorIntervalMs = options.monitorIntervalMs ?? 30_000
    this.adapter = options.adapter
    this.logger = options.logger ?? createDefaultWakeLogger()
    this.board = new Board(buildOrchestratorBoardOptions(options, this.workspaceRoot))
    this.swarmId = this.board.swarmId
    this.openBoardCommand = options.openBoardCommand ?? `agy-swarm board --swarm ${this.swarmId}`
    this.channelsEnabled = options.channels ?? options.promptCapabilities?.channels ?? true
    this.variant = normalizePromptVariant(options.variant)
    this.promptCapabilities = buildOrchestratorPromptCapabilities(
      options,
      this.channelsEnabled,
      this.openBoardCommand,
    )
    this.workspaces = new WorkspaceManager({
      root: this.workspaceRoot,
      baseDir: this.board.dir,
    })
    this.wake = new WakeEngine({
      board: this.board,
      swarmId: this.swarmId,
      ...(options.coordinatorCoalesceMs !== undefined
        ? { coordinatorCoalesceMs: options.coordinatorCoalesceMs }
        : {}),
      logger: this.logger,
      onWake: (memberSnapshot, delivery) => this.forwardWake(memberSnapshot, delivery),
    })
    this.monitorTimers = new MonitorTimerRegistry({
      board: this.board,
      adapter: this.adapter,
      logger: this.logger,
      intervalMs: this.monitorIntervalMs,
      isClosed: () => this.isClosed(),
      canRunActiveTick: () => this.stallController.effectiveMode() === 'active',
      getGeneration: () => this.stallController.currentGeneration(),
    })
    this.stallController = new StallController({
      board: this.board,
      getMaxLiveWorkers: () => this.maxLiveWorkers,
      hasPendingWakes: () => this.wake.hasPendingWakes(),
      isClosed: () => this.isClosed(),
      emitStateChanged: () => this.emitStateChanged(),
      syncActiveTimer: (name) => this.monitorTimers.syncActive(name),
      stopActiveTimers: () => this.monitorTimers.stopAll(),
    })
    this.stageDiscovery = new StageDiscoveryCoordinator({
      board: this.board,
      workspaceRoot: this.workspaceRoot,
      ...(options.stageWatchDebounceMs !== undefined
        ? { debounceMs: options.stageWatchDebounceMs }
        : {}),
      logger: this.logger,
      isClosed: () => this.isClosed(),
    })
    this.lifecycle = new SwarmLifecycle({
      board: this.board,
      workspaceRoot: this.workspaceRoot,
      adapter: this.adapter,
      variant: this.variant,
      isClosed: () => this.isClosed(),
      resumeLiveMonitorTimers: () => this.stallController.syncRuntimeState(),
      stopAllMonitorTimers: () => this.stallController.onFinishOrClose(),
      onActivated: () => this.stageDiscovery.start(),
      onMemberActivated: (name) => this.stageDiscovery.onMemberActivated(name),
      onSwarmFinished: () => this.stageDiscovery.onSwarmFinished(),
      onMemberTurnEnd: (name) => this.stageDiscovery.onMemberTurnEnd(name),
      clearRecoveryNotices: () => this.turnState.clearRecoveryNotices(),
      emitStateChanged: () => this.emitStateChanged(),
      assembleMemberPrompt: (target) => this.assembleMemberPrompt(target),
      wakeCoordinatorOnQuotaPause: async (pausedMember) => {
        await this.wake.wakeQuotaPause(pausedMember)
      },
    })
    this.spawner = new WorkerSpawner({
      board: this.board,
      workspaces: this.workspaces,
      adapter: this.adapter,
      getDefaultWorkspaceMode: () => this.defaultWorkspaceMode,
      getMaxLiveWorkers: () => this.maxLiveWorkers,
      channelsEnabled: this.channelsEnabled,
      isClosed: () => this.isClosed(),
      isClosingOrFinished: () => this.lifecycle.isClosingOrFinished(),
      startMonitorTimer: () => this.stallController.syncRuntimeState(),
      onMemberWorkspaceReady: (name: string) => this.stageDiscovery.onMemberSpawned(name),
      onMemberSpawnFailed: (name: string) => this.stopStageDiscoveryMember(name),
      assembleMemberPrompt: (target) => this.assembleMemberPrompt(target),
    })
    this.memberControl = new MemberControl(
      this.board,
      this.wake,
      this.adapter,
      () => this.lifecycle.isClosingOrFinished(),
      () => this.emitStateChanged(),
    )
    this.commandContext = {
      memberControl: this.memberControl,
      retireCoordinator: this.retireCoordinator,
      stallController: this.stallController,
      board: this.board,
      wake: this.wake,
      workspaces: this.workspaces,
      adapter: this.adapter,
      lifecycle: this.lifecycle,
      spawner: this.spawner,
      turnState: this.turnState,
      channelsEnabled: this.channelsEnabled,
      openBoard: () => this.openBoard(),
      stopMonitorTimer: (name: string) => {
        this.monitorTimers.stop(name)
        this.stallController.syncRuntimeState()
        this.stopStageDiscoveryMember(name)
      },
      emitStateChanged: () => this.emitStateChanged(),
    }
  }

  get defaultWorkspaceMode(): SwarmWorkspaceMode {
    return this.resolveDefaultWorkspaceMode()
  }
  get maxLiveWorkers(): number {
    return this.resolveMaxLiveWorkers()
  }
  get artifactDir(): string {
    return join(this.board.dir, 'artifacts')
  }
  openBoard = () => this.openBoardCommand
  isClosed = () => this.closed
  isFinishing = () => this.lifecycle.isFinishing()

  assembleMemberPrompt(target: SwarmPromptTarget): SwarmMemberPrompt {
    return buildMemberPromptAssembly({
      board: this.board,
      variant: this.variant,
      capabilities: this.promptCapabilities,
      target,
    })
  }

  ensureCoordinator(options: EnsureCoordinatorOptions = {}): SwarmMemberRecord {
    return this.lifecycle.ensureCoordinator(options)
  }
  async reopen(options: { readonly model?: string } = {}): Promise<SwarmMemberRecord> {
    this.stallController.prepareReopen()
    return this.lifecycle.reopenSwarm(options)
  }

  private isBlocked(name: string): boolean {
    const m = this.board.member(name)
    return this.closed || m?.retired === true || isMemberBlockedAfterFinish(this.board, m)
  }

  onTurnStart(memberName: string, options: TurnStartOptions = {}): SwarmMemberRecord | null {
    if (this.isBlocked(memberName)) return null
    this.stallController.recordProgress()
    if (memberName === 'coordinator') this.memberControl.clear()
    this.turnState.reset(memberName, options)
    return this.lifecycle.onTurnStart(memberName)
  }

  onTurnEnd(memberName: string): SwarmMemberRecord | null {
    if (this.isBlocked(memberName)) return this.board.member(memberName)
    if (memberName === 'coordinator') this.memberControl.clear()
    this.turnState.clear(memberName)
    return this.lifecycle.onTurnEnd(memberName)
  }

  onAssistantText(memberName: string, hasVisibleText = true): void {
    if (!this.isBlocked(memberName))
      this.turnState.setVisibleAssistantText(memberName, hasVisibleText)
  }

  onPreStep(memberName: string, context: PreStepContext): PreStepOutcome | null {
    return this.turnState.handlePreStep(
      { board: this.board, wake: this.wake, isClosed: () => this.isClosed() },
      memberName,
      context,
    )
  }

  acceptUserInput(id: string, text: string): void {
    if (!this.closed && !this.board.finished) this.memberControl.acceptUserMessage(id, text)
  }

  recordAdmittedMentions(name: string, seqs: readonly number[]): void {
    if (!this.isBlocked(name)) recordAdmittedMentions(this.board, name, seqs)
  }

  queueRecoveryNotice(memberName: string, notice: string): void {
    this.turnState.queueRecoveryNotice(memberName, notice)
  }

  recordLastTurnEnd(memberName: string, lastTurnEnd: number): void {
    recordMemberTurnEnd(this.board, this.closed, memberName, lastTurnEnd)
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
    return dispatchToolCommand(this.commandContext, memberName, toolName, rawArgs)
  }

  checkStop(memberName: string): StopCheckResult {
    return this.turnState.checkStop({ board: this.board, wake: this.wake }, memberName)
  }

  async settleAfterTurn(
    memberName: string,
    options: { readonly finished?: boolean; readonly bypassParkGuard?: boolean } = {},
  ): Promise<SettleTurnResult> {
    return this.turnState.settleTurn(
      {
        board: this.board,
        wake: this.wake,
        isClosed: () => this.isClosed(),
        markFirstTurnUnlockPending: (name) => this.lifecycle.markFirstTurnUnlockPending(name),
        emitStateChanged: () => this.emitStateChanged(),
      },
      memberName,
      options,
    )
  }

  async handleTurnError(memberName: string, error: unknown): Promise<void> {
    if (this.isBlocked(memberName)) return
    this.turnState.clear(memberName)
    await this.lifecycle.handleTurnError(memberName, error)
  }

  handleTurnAborted(memberName: string): void {
    if (this.isBlocked(memberName)) return
    this.turnState.clear(memberName)
    this.lifecycle.handleTurnAborted(memberName)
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
    try {
      this.stageDiscovery.reconcileOverview(view)
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      this.logger.warn(`stage overview reconciliation failed: ${detail}`)
    }
    this.emitStateChanged()
    return view
  }

  close(): void {
    this.closed = true
    this.stageDiscovery.close()
    this.stallController.onFinishOrClose()
    this.turnState.clearRecoveryNotices()
    this.wake.close()
    this.board.close()
  }

  private stopStageDiscoveryMember(name: string): void {
    try {
      this.stageDiscovery.onMemberKilled(name)
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      this.logger.warn(`stage watcher stop failed for ${name}: ${detail}`)
    }
  }

  private async forwardWake(
    memberBeforeWake: SwarmMemberRecord,
    delivery: WakeDelivery,
  ): Promise<void> {
    if (this.closed) return
    const latest = this.board.member(memberBeforeWake.name)
    if (latest === null || latest.killed || latest.retired === true) return
    const reason = resolveWakeReason(memberBeforeWake, delivery.reason)
    const turnDelivery: SwarmTurnDelivery = {
      kind: 'wake',
      reason,
      text: delivery.text,
      messages: delivery.messages,
      triggerSeq: delivery.triggerSeq,
      seqs: delivery.seqs,
    }
    this.emitStateChanged()
    await this.adapter.deliverTurn(latest, turnDelivery)
  }

  private emitStateChanged(): void {
    this.adapter.onStateChanged?.(this.board.projectionSummary())
  }
}
