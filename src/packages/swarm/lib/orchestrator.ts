import { join } from 'node:path'
import { Board, type AddMemberInput } from '#board'
import {
  isNarratorName,
  parseSwarmOverviewView,
  SWARM_MAX_LIVE_WORKERS_DEFAULT,
  type SwarmMemberRecord,
  type SwarmOverviewView,
} from '#protocol'
import { buildMonitorTickPrompt, buildSystemPrompt } from '#protocol/prompts'
import {
  WakeEngine,
  type SettleTurnResult,
  type StopCheckResult,
  type WakeDelivery,
  type WakeLogger,
} from '#wake'
import { WorkspaceManager } from '#workspace'
import type { CreatedMemberBinding, SwarmAgentAdapter, SwarmTurnDelivery } from './adapter.ts'
import { executePostMessage, executeReadBoard, executeWait } from './orchestrator-board-tools.ts'
import {
  isQuotaError,
  type EnsureCoordinatorOptions,
  type OrchestratorToolContext,
  type SwarmOrchestratorOptions,
} from './orchestrator-helpers.ts'
import { executeManageSwarm } from './orchestrator-swarm-tool.ts'

export class SwarmOrchestrator {
  readonly dir: string
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly board: Board
  readonly wake: WakeEngine
  readonly workspaces: WorkspaceManager
  readonly adapter: SwarmAgentAdapter
  readonly maxLiveWorkers: number
  readonly monitorIntervalMs: number

  private readonly openBoardCommand: string
  private readonly logger: WakeLogger
  private readonly activeMonitorTimers = new Set<string>()
  private readonly toolContext: OrchestratorToolContext
  private closed = false

  constructor(options: SwarmOrchestratorOptions) {
    this.dir = options.dir
    this.workspaceRoot = options.workspaceRoot ?? process.cwd()
    this.maxLiveWorkers = options.maxLiveWorkers ?? SWARM_MAX_LIVE_WORKERS_DEFAULT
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
    this.toolContext = {
      board: this.board,
      wake: this.wake,
      workspaces: this.workspaces,
      adapter: this.adapter,
      logger: this.logger,
      maxLiveWorkers: this.maxLiveWorkers,
      artifactDir: this.artifactDir,
      openBoard: () => this.openBoard(),
      isClosed: () => this.isClosed(),
      stopMonitorTimer: (name: string) => this.stopMonitorTimer(name),
      stopAllMonitorTimers: () => this.stopAllMonitorTimers(),
      emitStateChanged: () => this.emitStateChanged(),
    }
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

  ensureCoordinator(options: EnsureCoordinatorOptions = {}): SwarmMemberRecord {
    const existing = this.board.member('coordinator')
    const model = options.model ?? existing?.model ?? 'default'
    const workspace = existing?.workspace ?? {
      kind: 'inherit' as const,
      path: this.workspaceRoot,
      owned: false,
    }
    const created: CreatedMemberBinding | undefined = this.adapter.createCoordinator?.({
      model,
      systemPrompt: buildSystemPrompt({ role: 'coordinator', name: 'coordinator' }),
      workspace,
    })
    if (existing !== null) {
      const updated = this.board.updateMember('coordinator', {
        ...(options.conversationId !== undefined
          ? { conversation_id: options.conversationId }
          : created?.conversationId !== undefined
            ? { conversation_id: created.conversationId }
            : {}),
        ...(options.dshSessionId !== undefined
          ? { dsh_session_id: options.dshSessionId }
          : created?.dshSessionId !== undefined
            ? { dsh_session_id: created.dshSessionId }
            : {}),
      })
      if (updated.boardToolsUnlocked) {
        this.adapter.onBoardToolsUnlocked?.(updated)
      }
      this.emitStateChanged()
      return updated
    }
    const conversationId =
      options.conversationId ?? created?.conversationId ?? `conv-coordinator-${this.swarmId}`
    const memberInput: AddMemberInput = {
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: conversationId,
      model,
      desired_model: model,
      applied_model: model,
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 0,
      last_read_seq: 0,
      workspace,
      boardToolsUnlocked: false,
      ...(options.dshSessionId !== undefined
        ? { dsh_session_id: options.dshSessionId }
        : created?.dshSessionId !== undefined
          ? { dsh_session_id: created.dshSessionId }
          : {}),
    }
    const added = this.board.addMember(memberInput)
    this.emitStateChanged()
    return added
  }

  async reopen(options: { readonly model?: string } = {}): Promise<SwarmMemberRecord> {
    this.ensureCoordinator(options)
    this.board.setFinished(false)
    const updated = this.board.updateMember('coordinator', {
      finished: false,
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
      paused: false,
      ...(options.model !== undefined
        ? { model: options.model, desired_model: options.model, applied_model: options.model }
        : {}),
    })
    this.adapter.onSwarmReopened?.()
    await this.board.postSystem('[reopened] Starting a new swarm round on this board.')
    this.emitStateChanged()
    return updated
  }

  onTurnStart(memberName: string): SwarmMemberRecord | null {
    if (this.closed) return null
    const member = this.board.member(memberName)
    if (member === null || member.killed || member.finished) return null
    let unlock = member.boardToolsUnlocked
    let pendingUnlock = member.board_tools_unlock_pending === true
    const unlockedNow = member.role === 'coordinator' && pendingUnlock && !unlock
    if (unlockedNow) {
      unlock = true
      pendingUnlock = false
    }
    const updated = this.board.updateMember(member.name, {
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
      paused: false,
      boardToolsUnlocked: unlock,
      board_tools_unlock_pending: pendingUnlock,
    })
    if (unlockedNow) {
      this.adapter.onBoardToolsUnlocked?.(updated)
    }
    this.emitStateChanged()
    return updated
  }

  async executeTool(
    memberName: string,
    toolName: string,
    rawArgs: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    if (
      toolName !== 'swarm' &&
      toolName !== 'post_message' &&
      toolName !== 'read_board' &&
      toolName !== 'swarm_wait'
    ) {
      throw new Error(`unknown tool: ${JSON.stringify(toolName)}`)
    }
    const member = this.board.member(memberName)
    if (member === null || member.killed) {
      throw new Error(`no active swarm member named ${JSON.stringify(memberName)}`)
    }
    if (toolName !== 'swarm' && member.role === 'coordinator' && !member.boardToolsUnlocked) {
      throw new Error(
        'post_message, read_board and swarm_wait are not available until your next turn; end your turn, and a post that names @coordinator wakes you.',
      )
    }
    if (
      toolName === 'post_message' &&
      (member.role === 'narrator' || isNarratorName(member.name))
    ) {
      throw new Error('narrator members are read-only on the board and cannot call post_message')
    }

    switch (toolName) {
      case 'swarm':
        return executeManageSwarm(this.toolContext, member, rawArgs)
      case 'post_message':
        return executePostMessage(this.toolContext, member, rawArgs)
      case 'read_board':
        return executeReadBoard(this.toolContext, member, rawArgs)
      case 'swarm_wait':
        return executeWait(this.toolContext, member, rawArgs)
    }
  }

  checkStop(memberName: string): StopCheckResult {
    const member = this.board.member(memberName)
    if (member !== null && member.role === 'coordinator' && !member.boardToolsUnlocked) {
      return { allow: true }
    }
    return this.wake.checkStop(memberName)
  }

  async settleAfterTurn(
    memberName: string,
    options: { readonly finished?: boolean } = {},
  ): Promise<SettleTurnResult> {
    if (this.closed) return { action: 'none' }
    const current = this.board.member(memberName)
    if (current === null || current.killed || current.finished || this.board.finished) {
      return { action: 'none' }
    }
    const settled = await this.wake.settleAfterTurn(memberName, options)
    this.emitStateChanged()
    return settled
  }

  async handleTurnError(memberName: string, error: unknown): Promise<void> {
    const member = this.board.member(memberName)
    if (member === null || member.killed) return
    if (isQuotaError(error)) {
      this.board.updateMember(member.name, {
        status: 'waiting',
        phase: 'paused',
        paused: true,
        wake_mode: 'mentions',
        wait_since: this.board.head,
      })
      const notice = await this.board.postSystem(
        `@coordinator [quota] ${member.name} exhausted its quota on ${member.model}. Switch its model or post to it; it will not restart on its own.`,
      )
      this.board.updateMember(member.name, { wait_since: notice.seq })
      this.emitStateChanged()
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    this.board.updateMember(member.name, {
      status: 'waiting',
      phase: 'failed',
      wake_mode: 'mentions',
      wait_since: this.board.head,
    })
    await this.board.postSystem(
      `@coordinator [error] ${member.name} failed its turn: ${message.slice(0, 300)}`,
    )
    this.emitStateChanged()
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

  startMonitorTimer(name: string): void {
    const lower = name.toLowerCase()
    if (this.closed || this.activeMonitorTimers.has(lower)) return
    this.activeMonitorTimers.add(lower)
    this.adapter.startMonitorTimer(lower, this.monitorIntervalMs, () => {
      if (this.closed || this.board.finished) return
      const current = this.board.member(lower)
      if (current === null || current.killed) return
      const delivery: SwarmTurnDelivery = {
        kind: 'monitor_tick',
        reason: 'monitor_tick',
        text: buildMonitorTickPrompt(),
        messages: [],
        triggerSeq: null,
        seqs: [],
      }
      Promise.resolve(this.adapter.deliverTurn(current, delivery)).catch((error: unknown) => {
        this.logger.error(`monitor ${lower} tick failed: ${String(error)}`)
      })
    })
  }

  stopMonitorTimer(name: string): void {
    const lower = name.toLowerCase()
    this.activeMonitorTimers.delete(lower)
    this.adapter.stopMonitorTimer(lower)
  }

  stopAllMonitorTimers(): void {
    for (const timerName of [...this.activeMonitorTimers]) {
      this.stopMonitorTimer(timerName)
    }
  }

  close(): void {
    this.closed = true
    this.stopAllMonitorTimers()
    this.wake.close()
    this.board.close()
  }

  private async forwardWake(
    memberBeforeWake: SwarmMemberRecord,
    delivery: WakeDelivery,
  ): Promise<void> {
    if (this.closed) return
    const latest = this.board.member(memberBeforeWake.name)
    if (latest === null || latest.killed) return
    const reason = memberBeforeWake.status === 'stopped' ? 'revive' : delivery.reason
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
