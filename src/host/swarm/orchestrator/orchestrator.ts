import { join } from 'node:path'
import { Board } from '@host/board'
import {
  deriveMemberState,
  isMonitorMember,
  isNarratorMember,
  parseSwarmOverviewView,
  SWARM_MAX_LIVE_WORKERS_DEFAULT,
  type SwarmMemberRecord,
  type SwarmOverviewView,
  type SwarmPromptVariant,
  type SwarmToolName,
  type SwarmWorkspaceMode,
} from '@shared'
import {
  assembleSystemPrompt,
  buildMonitorTickPrompt,
  DEFAULT_PROMPT_CAPABILITIES,
  normalizePromptVariant,
  type PromptCapabilities,
} from '@shared/prompts'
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
  isSwarmStalledForMonitor,
  resolveWorkerPromptChannels,
  type EnsureCoordinatorOptions,
  type SwarmOrchestratorOptions,
} from './helpers.ts'
import { SwarmLifecycle } from './lifecycle.ts'
import type { SwarmToolOutcome } from './tool-outcomes.ts'
import {
  recordMemberTurnEnd,
  TurnStateTracker,
  type PreStepContext,
  type PreStepOutcome,
  type TurnStartOptions,
} from './turn-state.ts'
import { WorkerSpawner } from './worker-spawner.ts'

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

  private readonly resolveDefaultWorkspaceMode: () => SwarmWorkspaceMode
  private readonly resolveMaxLiveWorkers: () => number
  private readonly openBoardCommand: string
  private readonly logger: WakeLogger
  private readonly activeMonitorTimers = new Set<string>()
  private readonly inFlightMonitorTicks = new Set<string>()
  private readonly lifecycle: SwarmLifecycle
  private readonly spawner: WorkerSpawner
  private readonly turnState = new TurnStateTracker()
  private readonly commandContext: CommandContext
  private closed = false

  constructor(options: SwarmOrchestratorOptions) {
    this.dir = options.dir
    this.workspaceRoot = options.workspaceRoot ?? process.cwd()
    const staticDefaultWorkspaceMode = options.defaultWorkspaceMode ?? 'inherit'
    const staticMaxLiveWorkers = options.maxLiveWorkers ?? SWARM_MAX_LIVE_WORKERS_DEFAULT
    this.resolveDefaultWorkspaceMode =
      options.getDefaultWorkspaceMode ?? (() => staticDefaultWorkspaceMode)
    this.resolveMaxLiveWorkers = options.getMaxLiveWorkers ?? (() => staticMaxLiveWorkers)
    this.monitorIntervalMs = options.monitorIntervalMs ?? 30_000
    this.adapter = options.adapter
    this.logger = options.logger ?? {
      warn: (message: string) => process.stderr.write(`${message}\n`),
      error: (message: string) => process.stderr.write(`${message}\n`),
    }
    this.board = new Board({
      dir: options.dir,
      ...(options.swarmId !== undefined ? { swarmId: options.swarmId } : {}),
      workspaceRoot: this.workspaceRoot,
    })
    this.swarmId = this.board.swarmId
    this.openBoardCommand = options.openBoardCommand ?? `agy-swarm board --swarm ${this.swarmId}`
    const channelsEnabled = options.channels ?? options.promptCapabilities?.channels ?? true
    this.channelsEnabled = channelsEnabled
    this.variant = normalizePromptVariant(options.variant)
    this.promptCapabilities = {
      ...DEFAULT_PROMPT_CAPABILITIES,
      ...options.promptCapabilities,
      channels: channelsEnabled,
      openBoard: options.promptCapabilities?.openBoard ?? this.openBoardCommand.trim().length > 0,
    }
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
      onWake: async (memberSnapshot, delivery) => {
        await this.forwardWake(memberSnapshot, delivery)
      },
    })
    this.lifecycle = new SwarmLifecycle({
      board: this.board,
      workspaceRoot: this.workspaceRoot,
      adapter: this.adapter,
      variant: this.variant,
      isClosed: () => this.isClosed(),
      resumeLiveMonitorTimers: () => this.resumeLiveMonitorTimers(),
      stopAllMonitorTimers: () => this.stopAllMonitorTimers(),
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
      defaultWorkspaceMode: staticDefaultWorkspaceMode,
      maxLiveWorkers: staticMaxLiveWorkers,
      getDefaultWorkspaceMode: () => this.defaultWorkspaceMode,
      getMaxLiveWorkers: () => this.maxLiveWorkers,
      channelsEnabled: this.channelsEnabled,
      isClosed: () => this.isClosed(),
      isClosingOrFinished: () => this.lifecycle.isClosingOrFinished(),
      startMonitorTimer: (name: string) => this.startMonitorTimer(name),
      assembleMemberPrompt: (target) => this.assembleMemberPrompt(target),
    })
    this.commandContext = {
      board: this.board,
      wake: this.wake,
      workspaces: this.workspaces,
      adapter: this.adapter,
      lifecycle: this.lifecycle,
      spawner: this.spawner,
      turnState: this.turnState,
      channelsEnabled: this.channelsEnabled,
      openBoard: () => this.openBoard(),
      stopMonitorTimer: (name: string) => this.stopMonitorTimer(name),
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

  openBoard(): string {
    return this.openBoardCommand
  }

  isClosed(): boolean {
    return this.closed
  }

  assembleMemberPrompt(target: SwarmPromptTarget): SwarmMemberPrompt {
    const narrator = isNarratorMember({ name: target.name, role: target.role })
    const overviewFile = narrator ? this.board.viewFile : undefined
    const workerChannels = resolveWorkerPromptChannels(this.board, target)
    const assembled = assembleSystemPrompt({
      role: target.role,
      name: target.name,
      variant: this.variant,
      capabilities: this.promptCapabilities,
      workspace: target.workspace,
      ...(overviewFile !== undefined ? { overviewFile } : {}),
      ...(workerChannels.channels !== undefined ? { channels: workerChannels.channels } : {}),
      ...(workerChannels.homeChannel !== undefined
        ? { homeChannel: workerChannels.homeChannel }
        : {}),
    })
    return {
      fullText: assembled.fullText,
      sections: assembled.sections,
      ...(overviewFile !== undefined ? { overviewFile } : {}),
    }
  }

  ensureCoordinator(options: EnsureCoordinatorOptions = {}): SwarmMemberRecord {
    return this.lifecycle.ensureCoordinator(options)
  }

  async reopen(options: { readonly model?: string } = {}): Promise<SwarmMemberRecord> {
    return this.lifecycle.reopenSwarm(options)
  }

  onTurnStart(memberName: string, options: TurnStartOptions = {}): SwarmMemberRecord | null {
    this.turnState.reset(memberName, options)
    return this.lifecycle.onTurnStart(memberName)
  }

  onTurnEnd(memberName: string): SwarmMemberRecord | null {
    this.turnState.clear(memberName)
    return this.lifecycle.onTurnEnd(memberName)
  }

  onAssistantText(memberName: string, hasVisibleText = true): void {
    this.turnState.setVisibleAssistantText(memberName, hasVisibleText)
  }

  onPreStep(memberName: string, context: PreStepContext): PreStepOutcome | null {
    return this.turnState.handlePreStep(
      {
        board: this.board,
        wake: this.wake,
        isClosed: () => this.isClosed(),
      },
      memberName,
      context,
    )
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
    this.turnState.clear(memberName)
    await this.lifecycle.handleTurnError(memberName, error)
  }

  handleTurnAborted(memberName: string): void {
    this.turnState.clear(memberName)
    this.lifecycle.handleTurnAborted(memberName)
  }

  writeView(memberName: string, rawView: unknown): SwarmOverviewView {
    const member = this.board.member(memberName)
    if (member === null) {
      throw new Error(`no swarm member named ${JSON.stringify(memberName)}`)
    }
    const view = parseSwarmOverviewView(rawView)
    this.board.writeOverviewViewAtomic(view)
    this.emitStateChanged()
    return view
  }

  private startMonitorTimer(name: string): void {
    const lower = name.toLowerCase()
    if (this.closed || this.activeMonitorTimers.has(lower)) return
    this.activeMonitorTimers.add(lower)
    this.adapter.startMonitorTimer(lower, this.monitorIntervalMs, () => {
      if (this.closed || this.board.finished) return
      const current = this.board.member(lower)
      if (current === null || current.killed) {
        this.stopMonitorTimer(lower)
        return
      }
      if (
        this.inFlightMonitorTicks.has(lower) ||
        current.paused ||
        deriveMemberState(current) === 'working'
      ) {
        return
      }
      if (!isSwarmStalledForMonitor(this.board.allMembers())) return
      const delivery: SwarmTurnDelivery = {
        kind: 'monitor_tick',
        reason: 'monitor_tick',
        text: buildMonitorTickPrompt(),
        messages: [],
        triggerSeq: null,
        seqs: [],
      }
      this.inFlightMonitorTicks.add(lower)
      Promise.resolve(this.adapter.deliverTurn(current, delivery))
        .catch((error: unknown) => {
          this.logger.error(`monitor ${lower} tick failed: ${String(error)}`)
        })
        .finally(() => {
          this.inFlightMonitorTicks.delete(lower)
        })
    })
  }

  private stopMonitorTimer(name: string): void {
    const lower = name.toLowerCase()
    this.activeMonitorTimers.delete(lower)
    this.inFlightMonitorTicks.delete(lower)
    this.adapter.stopMonitorTimer(lower)
  }

  private stopAllMonitorTimers(): void {
    for (const timerName of [...this.activeMonitorTimers]) {
      this.stopMonitorTimer(timerName)
    }
  }

  close(): void {
    this.closed = true
    this.stopAllMonitorTimers()
    this.inFlightMonitorTicks.clear()
    this.wake.close()
    this.board.close()
  }

  private resumeLiveMonitorTimers(): void {
    if (this.closed || this.board.finished) return
    for (const member of this.board.allMembers()) {
      if (!member.killed && isMonitorMember(member)) {
        this.startMonitorTimer(member.name)
      }
    }
  }

  private async forwardWake(
    memberBeforeWake: SwarmMemberRecord,
    delivery: WakeDelivery,
  ): Promise<void> {
    if (this.closed) return
    const latest = this.board.member(memberBeforeWake.name)
    if (latest === null || latest.killed) return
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
