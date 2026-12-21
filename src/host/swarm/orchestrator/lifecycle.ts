import type { AppendPostResult, Board } from '@host/board'
import {
  buildQuotaWarningNotice,
  deriveMemberState,
  getRoleCapabilities,
  type SwarmMemberRecord,
  type SwarmPromptVariant,
} from '@shared'
import type {
  CreatedMemberBinding,
  SwarmAgentAdapter,
  SwarmMemberPrompt,
  SwarmPromptTarget,
} from '../adapter.ts'
import {
  buildCoordinatorMemberInput,
  buildCoordinatorMetadataPatch,
  finishRound,
  reopenRound,
} from './finish-reopen.ts'
import {
  hasTaskAssignmentThisRound,
  isMemberBlockedAfterFinish,
  isQuotaError,
  type EnsureCoordinatorOptions,
} from './helpers.ts'

function formatCodeAndMessage(
  code: string | undefined,
  message: string | undefined,
): string | undefined {
  if (message !== undefined && code !== undefined && !message.includes(code)) {
    return `${code}: ${message}`
  }
  return message ?? code
}

function readOptionalStringField(value: object, key: string): string | undefined {
  if (!(key in value)) return undefined
  const raw = (value as Readonly<Record<string, unknown>>)[key]
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  return trimmed.length > 0 ? trimmed : undefined
}

function formatTurnErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const code = readOptionalStringField(error, 'code')
    return formatCodeAndMessage(code, error.message) ?? 'turn ended with error'
  }
  if (typeof error === 'object' && error !== null) {
    const message = readOptionalStringField(error, 'message')
    const code = readOptionalStringField(error, 'code')
    const formatted = formatCodeAndMessage(code, message)
    if (formatted !== undefined) return formatted
    try {
      return JSON.stringify(error) ?? 'turn ended with error'
    } catch {
      return 'turn ended with error'
    }
  }
  if (typeof error === 'string') return error.length > 0 ? error : 'turn ended with error'
  if (typeof error === 'number' || typeof error === 'boolean') return String(error)
  return 'turn ended with error'
}

export interface SwarmLifecycleDeps {
  readonly board: Board
  readonly workspaceRoot: string
  readonly adapter: SwarmAgentAdapter
  readonly variant?: SwarmPromptVariant
  readonly isClosed: () => boolean
  readonly resumeLiveMonitorTimers: () => void
  readonly stopAllMonitorTimers: () => void
  readonly onActivated?: () => void
  readonly onMemberActivated?: (memberName: string) => void
  readonly onSwarmFinished?: () => void
  readonly onMemberTurnEnd?: (memberName: string) => void
  readonly clearRecoveryNotices?: () => void
  readonly emitStateChanged: () => void
  readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
  readonly wakeCoordinatorOnQuotaPause?: (pausedMember: SwarmMemberRecord) => Promise<void> | void
}

export class SwarmLifecycle {
  private readonly board: Board
  private readonly workspaceRoot: string
  private readonly adapter: SwarmAgentAdapter
  private readonly variant: SwarmPromptVariant
  private readonly isClosed: () => boolean
  private readonly resumeLiveMonitorTimers: () => void
  private readonly stopAllMonitorTimers: () => void
  private readonly onActivated: (() => void) | undefined
  private readonly onMemberActivated: ((memberName: string) => void) | undefined
  private readonly onSwarmFinished: (() => void) | undefined
  private readonly onMemberTurnEnd: ((memberName: string) => void) | undefined
  private readonly clearRecoveryNotices: (() => void) | undefined
  private readonly emitStateChanged: () => void
  private readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
  private readonly wakeCoordinatorOnQuotaPause:
    ((pausedMember: SwarmMemberRecord) => Promise<void> | void) | undefined
  private finishPending = false
  private finishInFlight: Promise<void> | null = null
  private reopenInFlight: Promise<SwarmMemberRecord> | null = null

  constructor(deps: SwarmLifecycleDeps) {
    this.board = deps.board
    this.workspaceRoot = deps.workspaceRoot
    this.adapter = deps.adapter
    this.variant = deps.variant ?? 'base'
    this.isClosed = deps.isClosed
    this.resumeLiveMonitorTimers = deps.resumeLiveMonitorTimers
    this.stopAllMonitorTimers = deps.stopAllMonitorTimers
    this.onActivated = deps.onActivated
    this.onMemberActivated = deps.onMemberActivated
    this.onSwarmFinished = deps.onSwarmFinished
    this.onMemberTurnEnd = deps.onMemberTurnEnd
    this.clearRecoveryNotices = deps.clearRecoveryNotices
    this.emitStateChanged = deps.emitStateChanged
    this.assembleMemberPrompt = deps.assembleMemberPrompt
    this.wakeCoordinatorOnQuotaPause = deps.wakeCoordinatorOnQuotaPause
  }

  ensureCoordinator(options: EnsureCoordinatorOptions = {}): SwarmMemberRecord {
    const existing = this.board.member('coordinator')
    const model = options.model ?? existing?.model ?? 'default'
    const workspace = existing?.workspace ?? {
      kind: 'inherit' as const,
      path: this.workspaceRoot,
      owned: false,
    }
    const assembled = this.assembleMemberPrompt({
      role: 'coordinator',
      name: 'coordinator',
      workspace,
    })
    const created: CreatedMemberBinding | undefined = this.adapter.createCoordinator?.({
      model,
      systemPrompt: assembled.fullText,
      promptSections: assembled.sections,
      workspace,
    })
    if (existing !== null) {
      const metadataPatch = buildCoordinatorMetadataPatch(existing, options, created)
      const updated =
        Object.keys(metadataPatch).length > 0
          ? this.board.updateMemberMetadata('coordinator', metadataPatch)
          : existing
      if (updated.boardToolsUnlocked) {
        this.adapter.onBoardToolsUnlocked?.(updated)
      }
      if (!this.board.finished) {
        this.resumeLiveMonitorTimers()
        this.onActivated?.()
        this.emitStateChanged()
      }
      return options.isRunning === true ? (this.onTurnStart('coordinator') ?? updated) : updated
    }
    const added = this.board.addMember(
      buildCoordinatorMemberInput({
        swarmId: this.board.swarmId,
        model,
        workspace,
        options,
        created,
      }),
    )
    this.resumeLiveMonitorTimers()
    if (!this.board.finished) {
      this.onActivated?.()
    }
    this.emitStateChanged()
    if (options.isRunning === true) {
      return this.onTurnStart('coordinator') ?? added
    }
    return added
  }

  isFinishing(): boolean {
    return this.finishPending || this.finishInFlight !== null
  }

  isClosingOrFinished(): boolean {
    return this.isFinishing() || this.board.finished || this.isClosed()
  }

  finishFromCoordinatorPost(
    coordinator: SwarmMemberRecord,
    options: {
      readonly hasPendingAdds: boolean
      readonly postMessage: () => Promise<AppendPostResult>
    },
  ): Promise<AppendPostResult> {
    if (this.isClosingOrFinished()) {
      throw new Error('the swarm is already closed')
    }
    if (options.hasPendingAdds) {
      throw new Error('cannot finish while adding members')
    }
    if (!hasTaskAssignmentThisRound(this.board, this.variant)) {
      throw new Error(
        'Delegate this round to a task worker before closing. Add a worker or mention an existing owner and wait for results.',
      )
    }
    this.finishPending = true
    let settled: Promise<void> | null = null
    const finishTask = finishRound(
      {
        board: this.board,
        adapter: this.adapter,
        clearRecoveryNotices: this.clearRecoveryNotices,
        stopAllMonitorTimers: this.stopAllMonitorTimers,
        onSwarmFinished: this.onSwarmFinished,
        emitStateChanged: this.emitStateChanged,
      },
      coordinator,
      options.postMessage,
    ).finally(() => {
      this.finishPending = false
      if (settled !== null && this.finishInFlight === settled) {
        this.finishInFlight = null
      }
    })
    settled = finishTask.then(
      () => undefined,
      () => undefined,
    )
    this.finishInFlight = settled
    return finishTask
  }

  reopenSwarm(options: { readonly model?: string } = {}): Promise<SwarmMemberRecord> {
    if (this.reopenInFlight !== null) {
      return this.reopenInFlight
    }
    const reopenTask = this.executeReopenSwarm(options).finally(() => {
      if (this.reopenInFlight === reopenTask) {
        this.reopenInFlight = null
      }
    })
    this.reopenInFlight = reopenTask
    return reopenTask
  }

  private async executeReopenSwarm(
    options: { readonly model?: string } = {},
  ): Promise<SwarmMemberRecord> {
    while (this.finishInFlight !== null) {
      await this.finishInFlight.catch(() => undefined)
    }
    if (this.isClosed()) {
      throw new Error('the swarm is already closed')
    }
    if (!this.board.finished) {
      return this.ensureCoordinator(options)
    }
    return reopenRound(
      {
        board: this.board,
        adapter: this.adapter,
        ensureCoordinator: (opts) => this.ensureCoordinator(opts),
        clearRecoveryNotices: this.clearRecoveryNotices,
        resumeLiveMonitorTimers: this.resumeLiveMonitorTimers,
        onActivated: this.onActivated,
        emitStateChanged: this.emitStateChanged,
      },
      options,
    )
  }

  onTurnStart(memberName: string): SwarmMemberRecord | null {
    if (this.isClosed()) return null
    const member = this.board.member(memberName)
    if (
      member === null ||
      member.killed ||
      member.finished ||
      member.manual_pause ||
      isMemberBlockedAfterFinish(this.board, member)
    )
      return null
    const { member: updated, unlockedBoardTools } = this.board.transitionMemberDetailed(
      member.name,
      { type: 'start_turn' },
    )
    this.onMemberActivated?.(updated.name)
    if (unlockedBoardTools) {
      this.adapter.onBoardToolsUnlocked?.(updated)
    }
    this.emitStateChanged()
    return updated
  }

  markFirstTurnUnlockPending(memberName: string): void {
    if (this.isClosed()) return
    const member = this.board.member(memberName)
    if (
      member === null ||
      member.killed ||
      member.finished ||
      !getRoleCapabilities(member).requiresBoardToolUnlock ||
      member.boardToolsUnlocked ||
      member.board_tools_unlock_pending === true
    ) {
      return
    }
    this.board.transitionMember(member.name, { type: 'mark_unlock_pending' })
  }

  onTurnEnd(memberName: string): SwarmMemberRecord | null {
    if (this.isClosed()) return null
    const member = this.board.member(memberName)
    if (member === null || isMemberBlockedAfterFinish(this.board, member)) return member
    if (!member.killed) {
      this.onMemberTurnEnd?.(member.name)
    }
    if (
      member.killed ||
      member.finished ||
      !getRoleCapabilities(member).requiresBoardToolUnlock ||
      member.boardToolsUnlocked
    ) {
      return member
    }
    const { member: updated, unlockedBoardTools } = this.board.transitionMemberDetailed(
      member.name,
      { type: 'unlock_board_tools' },
    )
    if (unlockedBoardTools) {
      this.adapter.onBoardToolsUnlocked?.(updated)
    }
    this.emitStateChanged()
    return updated
  }

  async handleTurnError(memberName: string, error: unknown): Promise<void> {
    if (this.isClosed()) return
    const member = this.board.member(memberName)
    if (
      member === null ||
      member.killed ||
      member.finished ||
      member.manual_pause ||
      isMemberBlockedAfterFinish(this.board, member)
    )
      return
    if (isQuotaError(error)) {
      const pausedMember = this.board.transitionMember(member.name, {
        type: 'pause_quota',
        waitSince: this.board.head,
      })
      const warning = buildQuotaWarningNotice({ model: member.model })
      await this.adapter.injectNotice?.(pausedMember, warning, {
        summary: `Low quota on ${member.model}`,
        reason: 'quota_warning',
      })
      if (member.name !== 'coordinator') {
        await this.wakeCoordinatorOnQuotaPause?.(pausedMember)
      }
      this.markFirstTurnUnlockPending(member.name)
      this.emitStateChanged()
      return
    }
    const message = formatTurnErrorMessage(error)
    this.board.transitionMember(member.name, {
      type: 'fail_turn',
      waitSince: this.board.head,
    })
    const prefix = member.role === 'coordinator' ? '' : '@coordinator '
    await this.board.postSystem(
      `${prefix}[error] ${member.name} failed its turn: ${message.slice(0, 300)}`,
    )
    this.markFirstTurnUnlockPending(member.name)
    this.emitStateChanged()
  }

  handleTurnAborted(memberName: string): void {
    if (this.isClosed()) return
    const member = this.board.member(memberName)
    if (
      member === null ||
      member.finished ||
      member.paused ||
      member.phase === 'failed' ||
      isMemberBlockedAfterFinish(this.board, member) ||
      deriveMemberState(member) !== 'working'
    )
      return
    this.board.transitionMember(member.name, {
      type: 'park',
      since: member.last_read_seq > 0 ? member.last_read_seq : this.board.head,
      mentionsOnly: true,
    })
    this.markFirstTurnUnlockPending(member.name)
    this.emitStateChanged()
  }
}
