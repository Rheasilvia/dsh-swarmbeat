import { join } from 'node:path'
import { Board, type AddMemberInput, type ReadBoardResult } from '../../board/index.ts'
import {
  buildForkNotice,
  buildForkPreamble,
  buildModelSwitchNotice,
  isMonitorName,
  isNarratorName,
  parseMentions,
  SWARM_MAX_LIVE_WORKERS_DEFAULT,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmModelDescriptor,
  type SwarmWorkspaceMode,
} from '../../protocol/index.ts'
import { buildMonitorTickPrompt, buildSystemPrompt } from '../../protocol/prompts.ts'
import { parseSwarmOverviewView, type SwarmOverviewView } from '../../protocol/view-schema.ts'
import {
  WakeEngine,
  type SettleTurnResult,
  type StopCheckResult,
  type WakeDelivery,
  type WakeLogger,
} from '../../wake/index.ts'
import { WorkspaceManager } from '../../workspace/index.ts'
import type { CreatedMemberBinding, SwarmAgentAdapter, SwarmTurnDelivery } from './adapter.ts'

export interface SwarmOrchestratorOptions {
  readonly dir: string
  readonly swarmId?: string
  readonly workspaceRoot?: string
  readonly maxLiveWorkers?: number
  readonly monitorIntervalMs?: number
  readonly coordinatorCoalesceMs?: number
  readonly openBoardCommand?: string
  readonly logger?: WakeLogger
  readonly adapter: SwarmAgentAdapter
}

export interface EnsureCoordinatorOptions {
  readonly model?: string
  readonly conversationId?: string
  readonly dshSessionId?: string
}

interface PlannedMemberRequest {
  readonly name: string
  readonly brief: string
  readonly slice: string | null
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asStringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null
  return value.map((entry) => String(entry))
}

function asNumberArray(value: unknown): readonly number[] | null {
  if (!Array.isArray(value)) return null
  return value.map((entry) => Number(entry))
}

export function isQuotaError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return /quota|RESOURCE_EXHAUSTED|429/i.test(String(error))
  }
  const record = error as {
    readonly code?: unknown
    readonly status?: unknown
    readonly message?: unknown
  }
  if (record.status === 429) return true
  if (
    record.code === 'quota' ||
    record.code === 'RATE_LIMIT' ||
    record.code === 'RESOURCE_EXHAUSTED'
  ) {
    return true
  }
  return typeof record.message === 'string' && /quota|RESOURCE_EXHAUSTED|429/i.test(record.message)
}

function parseWorkspaceMode(value: unknown): SwarmWorkspaceMode {
  if (value === undefined || value === null || value === '') return 'inherit'
  if (value === 'inherit' || value === 'share' || value === 'branch') return value
  throw new Error(
    `unsupported workspace action ${JSON.stringify(value)}; use inherit, share or branch`,
  )
}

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
        return this.manageSwarm(member, rawArgs)
      case 'post_message':
        return this.postMessage(member, rawArgs)
      case 'read_board':
        return this.readBoard(member, rawArgs)
      case 'swarm_wait':
        return this.wait(member, rawArgs)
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

  private async manageSwarm(
    member: SwarmMemberRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    const action = asString(args['action'])
    switch (action) {
      case 'title': {
        if (member.role !== 'coordinator') {
          throw new Error('only the coordinator can name the swarm')
        }
        this.board.setTitle(asString(args['title']))
        this.emitStateChanged()
        return { ok: true, title: this.board.title, open_board: this.openBoard() }
      }
      case 'status':
        return { ok: true, ...this.board.status(), open_board: this.openBoard() }
      case 'models': {
        const models = await this.adapter.listModels()
        return {
          ok: true,
          models,
          note: 'Leave model unset to use your own model.',
        }
      }
      case 'add':
        return this.addWorkers(member, args)
      case 'kill':
        return this.killMembers(member, args)
      case 'model':
        return this.switchModel(member, args)
      case 'channel':
        return this.channelAction(member, args)
      default:
        throw new Error(
          `unknown swarm action ${JSON.stringify(action)}; use status, models, add, model, kill, title or channel`,
        )
    }
  }

  private async addWorkers(
    adder: SwarmMemberRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    const rawTasks = asStringArray(args['tasks'])
    const tasks = rawTasks !== null && rawTasks.length > 0 ? rawTasks : null
    const rawN = args['n']
    const n = typeof rawN === 'number' && Number.isInteger(rawN) && rawN > 0 ? rawN : null
    if (tasks !== null && n !== null) {
      throw new Error('use either tasks or n, not both')
    }
    const baseName = asString(args['name']).toLowerCase()
    const baseBrief = asString(args['brief'])
    const requests = buildPlannedRequests(baseName, baseBrief, tasks, n)

    const rawChannels = asStringArray(args['channels'])
    const requestedChannels = rawChannels !== null ? rawChannels.map((c) => c.toLowerCase()) : null
    if (requestedChannels !== null) {
      const existingChannels = new Set(this.board.listChannels().map((entry) => entry.name))
      for (const ch of requestedChannels) {
        if (!existingChannels.has(ch)) {
          throw new Error(`channel ${JSON.stringify(ch)} does not exist`)
        }
      }
    }

    const availableModels = await this.adapter.listModels()
    const workspaceMode = parseWorkspaceMode(args['workspace'])
    const requestedModel = asOptionalString(args['model'])
    const forkSource = this.resolveForkSource(asOptionalString(args['fork']))
    const added: Array<Readonly<Record<string, unknown>>> = []

    for (const request of requests) {
      if (request.name.includes('--')) {
        throw new Error(`invalid worker name ${JSON.stringify(request.name)}`)
      }
      this.board.validateAdd(request.name, {
        by: adder.name,
        maxLiveWorkers: this.maxLiveWorkers,
      })

      const model = resolveRequestedModel(requestedModel, adder.model, availableModels)
      const homeChannel =
        requestedChannels !== null && requestedChannels[0] !== undefined
          ? requestedChannels[0]
          : adder.role === 'worker'
            ? this.board.homeChannelOf(adder)
            : 'main'
      const effectiveChannels =
        requestedChannels !== null
          ? requestedChannels.filter((ch) => ch !== 'main')
          : adder.role === 'worker'
            ? [...adder.channels]
            : []
      const workspace = this.workspaces.create({
        memberName: request.name,
        kind: workspaceMode,
      })
      const role = resolveMemberRole(request.name)
      const systemPrompt = buildSystemPrompt({ role, name: request.name })

      const pendingInput: AddMemberInput = {
        name: request.name,
        role,
        conversation_id: null,
        model,
        desired_model: model,
        applied_model: model,
        status: 'starting',
        phase: 'starting',
        wake_mode: 'working',
        wait_since: this.board.head,
        last_read_seq: this.board.head,
        channels: effectiveChannels,
        added_by: adder.name,
        workspace,
        fork_of: forkSource !== null ? forkSource.name : null,
        boardToolsUnlocked: true,
      }
      this.board.addMember(pendingInput)

      let binding: CreatedMemberBinding
      try {
        binding = await this.adapter.createMember({
          name: request.name,
          role,
          model,
          brief: request.brief,
          systemPrompt,
          workspace,
          addedBy: adder.name,
          forkFrom:
            forkSource !== null
              ? {
                  name: forkSource.name,
                  conversationId: forkSource.conversation_id,
                  ...(forkSource.dsh_session_id !== undefined
                    ? { dshSessionId: forkSource.dsh_session_id }
                    : {}),
                  forkNotice: buildForkNotice({
                    sourceConversationId: forkSource.conversation_id ?? forkSource.name,
                    oldArtifactDir: join(this.artifactDir, forkSource.name),
                    newArtifactDir: join(this.artifactDir, request.name),
                  }),
                  forkPreamble: buildForkPreamble({
                    target: request.name,
                    source: forkSource.name,
                  }),
                }
              : null,
        })
      } catch (error) {
        this.board.removePendingMember(request.name)
        this.workspaces.remove(workspace)
        throw error
      }

      this.board.updateMember(request.name, {
        conversation_id: binding.conversationId,
        ...(binding.dshSubagentName !== undefined
          ? { dsh_subagent_name: binding.dshSubagentName }
          : {}),
        ...(binding.dshSessionId !== undefined ? { dsh_session_id: binding.dshSessionId } : {}),
      })

      const briefText = `@${request.name} ${request.brief}`
      const posted = await this.board.append({
        agent: adder.name,
        text: briefText,
        channel: homeChannel,
      })
      const currentAfterPost = this.board.member(request.name)
      const alreadyRunning = currentAfterPost?.status === 'working'
      const updatedMember = this.board.updateMember(request.name, {
        last_read_seq: posted.seq,
        ...(alreadyRunning
          ? {}
          : {
              wait_since: posted.seq,
              wake_mode: 'mentions',
            }),
      })

      added.push({
        name: request.name,
        conversation_id: binding.conversationId,
        fork_of: forkSource !== null ? forkSource.name : null,
        brief_seq: posted.seq,
        workspace,
      })

      const assignment: SwarmTurnDelivery = {
        kind: 'assignment',
        reason: 'assignment',
        text: request.brief,
        messages: [posted.message],
        triggerSeq: posted.seq,
        seqs: [posted.seq],
        briefSeq: posted.seq,
      }
      queueMicrotask(() => {
        if (this.closed) return
        Promise.resolve(this.adapter.deliverTurn(updatedMember, assignment)).catch(
          (error: unknown) => {
            this.logger.error(`worker ${request.name} failed: ${String(error)}`)
          },
        )
      })
    }

    if (adder.role === 'coordinator' && !adder.boardToolsUnlocked) {
      this.board.updateMember(adder.name, { board_tools_unlock_pending: true })
    }
    this.emitStateChanged()

    const firstName = typeof added[0]?.['name'] === 'string' ? added[0]['name'] : ''
    return {
      ok: true,
      members: added,
      open_board: this.openBoard(),
      note: added.length > 1 ? `Added ${String(added.length)} workers.` : `Added ${firstName}.`,
    }
  }

  private async killMembers(
    actor: SwarmMemberRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    const raw = asString(args['name'])
    const targets = this.expandKillTargets(raw)
    if (targets.length === 0) {
      throw new Error(`no swarm member named ${JSON.stringify(raw)}`)
    }
    const killed: string[] = []
    for (const targetName of targets) {
      const target = this.board.member(targetName)
      if (target === null) {
        throw new Error(`no swarm member named ${JSON.stringify(targetName)}`)
      }
      if (target.role === 'coordinator') {
        throw new Error('the coordinator cannot be killed')
      }
      if (actor.role !== 'coordinator' && target.added_by !== actor.name) {
        throw new Error(`only the coordinator or the member that added @${target.name} can kill it`)
      }
      if (target.killed) continue
      const updated = this.board.updateMember(target.name, {
        killed: true,
        status: 'stopped',
        phase: 'killed',
        wake_mode: 'working',
        wait_since: 0,
      })
      this.stopMonitorTimer(target.name)
      await this.adapter.stopMember(updated)
      this.workspaces.remove(target.workspace)
      killed.push(target.name)
      await this.board.postSystem(
        `@${target.name} killed by @${actor.name}; the name cannot be reused.`,
      )
    }
    this.emitStateChanged()
    return { ok: true, killed, open_board: this.openBoard() }
  }

  private async switchModel(
    actor: SwarmMemberRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    let rawName = asOptionalString(args['name']) ?? actor.name
    if (rawName.startsWith('@')) rawName = rawName.slice(1)
    const target = this.board.member(rawName)
    if (target === null) {
      throw new Error(`no swarm member named ${JSON.stringify(rawName)}`)
    }
    if (target.killed) {
      throw new Error(`member ${JSON.stringify(rawName)} has been killed`)
    }
    if (
      actor.role !== 'coordinator' &&
      target.name !== actor.name &&
      target.added_by !== actor.name
    ) {
      throw new Error('a worker can switch only its own model and the models of workers it added')
    }
    if (target.name !== actor.name && target.status === 'working') {
      throw new Error(
        `@${target.name} is working; wait for its turn to stop before switching its model`,
      )
    }
    const requestedModel = asOptionalString(args['model'])
    if (target.name === actor.name && requestedModel === undefined) {
      throw new Error('model is required when switching your own model')
    }

    const availableModels = await this.adapter.listModels()
    const nextModel = resolveRequestedModel(requestedModel, actor.model, availableModels)
    const wasPaused = target.paused
    const isSelf = target.name === actor.name
    const updated = this.board.updateMember(target.name, {
      model: nextModel,
      desired_model: nextModel,
      applied_model: nextModel,
      paused: false,
      status: isSelf ? target.status : 'waiting',
      phase: wasPaused ? 'running' : target.phase,
      wake_mode: isSelf ? target.wake_mode : 'mentions',
      wait_since: isSelf ? target.wait_since : this.board.head,
    })
    const notice = buildModelSwitchNotice({
      actor: actor.name,
      model: nextModel,
      isSelf,
    })
    await this.adapter.switchModel(updated, nextModel, notice)
    await this.board.postSystem(
      `Model switched: @${target.name} -> ${nextModel}${wasPaused ? ' (resuming from quota pause)' : ''}.`,
    )
    this.emitStateChanged()
    return {
      ok: true,
      name: target.name,
      model: nextModel,
      conversation_id: target.conversation_id,
      open_board: this.openBoard(),
    }
  }

  private channelAction(
    actor: SwarmMemberRecord,
    args: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>> {
    const op = asString(args['op'])
    switch (op) {
      case 'list':
        return { ok: true, channels: this.board.listChannels(), open_board: this.openBoard() }
      case 'create': {
        const ch = this.board.createChannel({
          name: asString(args['channel']),
          topic: asString(args['topic']),
          by: actor.name,
        })
        this.emitStateChanged()
        return { ok: true, channel: ch, open_board: this.openBoard() }
      }
      case 'archive': {
        const ch = this.board.archiveChannel({
          name: asString(args['channel']),
          by: actor.name,
        })
        this.emitStateChanged()
        return { ok: true, archived: ch.name, open_board: this.openBoard() }
      }
      case 'subscribe':
      case 'unsubscribe': {
        const rawTarget = asOptionalString(args['name'])
        const targetName = rawTarget ?? actor.name
        if (
          actor.role !== 'coordinator' &&
          targetName.toLowerCase() !== actor.name &&
          this.board.member(targetName)?.added_by !== actor.name
        ) {
          throw new Error('a worker can move only itself and its own helpers between channels')
        }
        const channel = asString(args['channel'])
        const updated =
          op === 'subscribe'
            ? this.board.subscribe({ name: targetName, channel, by: actor.name })
            : this.board.unsubscribe({ name: targetName, channel, by: actor.name })
        this.emitStateChanged()
        return {
          ok: true,
          name: updated.name,
          channels: updated.channels,
          open_board: this.openBoard(),
        }
      }
      default:
        throw new Error(
          `unknown channel op ${JSON.stringify(op)}; use create, archive, subscribe, unsubscribe or list`,
        )
    }
  }

  private async postMessage(
    member: SwarmMemberRecord,
    args: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    const text = asString(args['text'])
    const channel = asOptionalString(args['channel']) ?? null
    const posted = await this.board.append({
      agent: member.name,
      text,
      channel,
    })
    const parsed = parseMentions(text, {
      roster: this.board.memberNames(),
      channels: this.board.listChannels().map((ch) => ch.name),
    })
    if (
      member.role === 'coordinator' &&
      /^\s*\[done\]/.test(text) &&
      parsed.names.length === 0 &&
      !parsed.all
    ) {
      this.board.setFinished(true)
      this.board.updateMember(member.name, {
        finished: true,
        status: 'waiting',
        phase: 'done',
        wake_mode: 'mentions',
        wait_since: posted.seq,
        paused: false,
      })
      this.stopAllMonitorTimers()
      for (const name of this.board.memberNames()) {
        const entry = this.board.member(name)
        if (
          entry === null ||
          entry.role === 'coordinator' ||
          entry.role === 'narrator' ||
          isNarratorName(entry.name) ||
          entry.killed
        ) {
          continue
        }
        const stopped = this.board.updateMember(entry.name, {
          status: 'stopped',
          phase: 'stopped',
          wake_mode: 'mentions',
          wait_since: posted.seq,
          paused: false,
        })
        await this.adapter.stopMember(stopped)
      }
      await this.adapter.onSwarmFinished?.()
    }
    this.emitStateChanged()
    return {
      ok: true,
      seq: posted.seq,
      warnings: posted.warnings,
      open_board: this.openBoard(),
      head: this.board.head,
    }
  }

  private readBoard(
    member: SwarmMemberRecord,
    args: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>> {
    if (args['status'] === true) {
      return { ok: true, status: this.board.status(), open_board: this.openBoard() }
    }
    const sinceArg = args['since']
    const limitArg = args['limit']
    const page: ReadBoardResult = this.board.read(member.name, {
      since: typeof sinceArg === 'number' ? sinceArg : null,
      limit: typeof limitArg === 'number' ? limitArg : 20,
      seqs: asNumberArray(args['seqs']),
      channel: asOptionalString(args['channel']) ?? null,
    })
    return { ok: true, ...page, open_board: this.openBoard() }
  }

  private wait(
    member: SwarmMemberRecord,
    args: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>> {
    const sinceArg = args['since']
    const result = this.wake.park(member.name, {
      since: typeof sinceArg === 'number' ? sinceArg : Number.NaN,
      mentionsOnly: args['mentions_only'] !== false,
    })
    this.emitStateChanged()
    return {
      ok: true,
      ...result,
      open_board: this.openBoard(),
    }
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

  private resolveForkSource(rawFork: string | undefined): SwarmMemberRecord | null {
    if (rawFork === undefined) return null
    let name = rawFork.trim()
    if (name.startsWith('@')) name = name.slice(1)
    if (name.length === 0) {
      throw new Error('cannot fork: an empty member name was given')
    }
    const source = this.board.member(name)
    if (source === null) {
      throw new Error(`cannot fork ${JSON.stringify(name)}: no swarm member with that name`)
    }
    return source
  }

  private expandKillTargets(rawName: string): readonly string[] {
    const lower = rawName.toLowerCase()
    if (this.board.member(lower) !== null) return [lower]
    const pattern = new RegExp(`^${escapeRegExp(lower)}-\\d+$`)
    return this.board.memberNames().filter((entry) => pattern.test(entry))
  }

  private emitStateChanged(): void {
    this.adapter.onStateChanged?.(this.board.projectionSummary())
  }
}

function buildPlannedRequests(
  baseName: string,
  brief: string,
  tasks: readonly string[] | null,
  n: number | null,
): readonly PlannedMemberRequest[] {
  if (tasks !== null) {
    return tasks.map((slice, index) => ({
      name: `${baseName}-${String(index + 1)}`,
      brief: `${brief}\n\nAssigned slice: ${slice}`,
      slice,
    }))
  }
  if (n !== null) {
    const out: PlannedMemberRequest[] = []
    for (let i = 1; i <= n; i += 1) {
      out.push({ name: `${baseName}-${String(i)}`, brief, slice: null })
    }
    return out
  }
  return [{ name: baseName, brief, slice: null }]
}

function resolveMemberRole(name: string): SwarmMemberRole {
  if (isNarratorName(name)) return 'narrator'
  if (isMonitorName(name)) return 'monitor'
  return 'worker'
}

function resolveRequestedModel(
  requested: string | undefined,
  fallback: string,
  models: readonly SwarmModelDescriptor[],
): string {
  const key = requested ?? fallback
  if (models.length === 0) return key
  if (requested === undefined && (key === 'default' || key.length === 0)) {
    const first = models[0]
    if (first !== undefined) return first.id
  }
  const exact = models.find((entry) => entry.id === key)
  if (exact !== undefined) return exact.id
  const matched = models.find((entry) => entry.id.startsWith(key) || entry.id.includes(key))
  if (matched !== undefined) return matched.id
  throw new Error(
    `model ${JSON.stringify(key)} is not one of ${models.map((m) => m.id).join(', ')}`,
  )
}
