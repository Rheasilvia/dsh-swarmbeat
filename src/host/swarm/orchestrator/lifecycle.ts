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
  readonly #deps: SwarmLifecycleDeps
  readonly #variant: SwarmPromptVariant
  #finishing = false
  #finishP: Promise<void> | null = null
  #reopenP: Promise<SwarmMemberRecord> | null = null

  constructor(deps: SwarmLifecycleDeps) {
    this.#deps = deps
    this.#variant = deps.variant ?? 'base'
  }

  ensureCoordinator(options: EnsureCoordinatorOptions = {}): SwarmMemberRecord {
    const { board, workspaceRoot, adapter } = this.#deps
    const existing = board.member('coordinator')
    const model = options.model ?? existing?.model ?? 'default'
    const workspace = existing?.workspace ?? {
      kind: 'inherit' as const,
      path: workspaceRoot,
      owned: false,
    }
    const assembled = this.#deps.assembleMemberPrompt({
      role: 'coordinator',
      name: 'coordinator',
      workspace,
    })
    const created: CreatedMemberBinding | undefined = adapter.createCoordinator?.({
      model,
      systemPrompt: assembled.fullText,
      promptSections: assembled.sections,
      workspace,
    })
    if (existing !== null) {
      const metadataPatch = buildCoordinatorMetadataPatch(existing, options, created)
      const updated =
        Object.keys(metadataPatch).length > 0
          ? board.updateMemberMetadata('coordinator', metadataPatch)
          : existing
      if (updated.boardToolsUnlocked) {
        adapter.onBoardToolsUnlocked?.(updated)
      }
      if (!board.finished) {
        this.#deps.resumeLiveMonitorTimers()
        this.#deps.onActivated?.()
        this.#deps.emitStateChanged()
      }
      return options.isRunning === true ? (this.onTurnStart('coordinator') ?? updated) : updated
    }
    const added = board.addMember(
      buildCoordinatorMemberInput({
        swarmId: board.swarmId,
        model,
        workspace,
        options,
        created,
      }),
    )
    this.#deps.resumeLiveMonitorTimers()
    if (!board.finished) {
      this.#deps.onActivated?.()
    }
    this.#deps.emitStateChanged()
    if (options.isRunning === true) {
      return this.onTurnStart('coordinator') ?? added
    }
    return added
  }

  isFinishing(): boolean {
    return this.#finishing || this.#finishP !== null
  }

  isClosingOrFinished(): boolean {
    return this.isFinishing() || this.#deps.board.finished || this.#deps.isClosed()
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
    if (!hasTaskAssignmentThisRound(this.#deps.board, this.#variant)) {
      throw new Error(
        'Delegate this round to a task worker before closing. Add a worker or mention an existing owner and wait for results.',
      )
    }
    this.#finishing = true
    let settled: Promise<void> | null = null
    const finishTask = finishRound(this.#deps, coordinator, options.postMessage).finally(() => {
      this.#finishing = false
      if (settled !== null && this.#finishP === settled) {
        this.#finishP = null
      }
    })
    settled = finishTask.then(
      () => undefined,
      () => undefined,
    )
    this.#finishP = settled
    return finishTask
  }

  reopenSwarm(options: { readonly model?: string } = {}): Promise<SwarmMemberRecord> {
    if (this.#reopenP !== null) {
      return this.#reopenP
    }
    const reopenTask = this.#doReopen(options).finally(() => {
      if (this.#reopenP === reopenTask) {
        this.#reopenP = null
      }
    })
    this.#reopenP = reopenTask
    return reopenTask
  }

  async #doReopen(options: { readonly model?: string } = {}): Promise<SwarmMemberRecord> {
    while (this.#finishP !== null) {
      await this.#finishP.catch(() => undefined)
    }
    if (this.#deps.isClosed()) {
      throw new Error('the swarm is already closed')
    }
    if (!this.#deps.board.finished) {
      return this.ensureCoordinator(options)
    }
    return reopenRound(
      { ...this.#deps, ensureCoordinator: (opts) => this.ensureCoordinator(opts) },
      options,
    )
  }

  onTurnStart(memberName: string): SwarmMemberRecord | null {
    const { board, adapter } = this.#deps
    if (this.#deps.isClosed()) return null
    const member = board.member(memberName)
    if (
      member === null ||
      member.killed ||
      member.finished ||
      member.manual_pause ||
      isMemberBlockedAfterFinish(board, member)
    )
      return null
    const { member: updated, unlockedBoardTools } = board.transitionMemberDetailed(member.name, {
      type: 'start_turn',
    })
    this.#deps.onMemberActivated?.(updated.name)
    if (unlockedBoardTools) {
      adapter.onBoardToolsUnlocked?.(updated)
    }
    this.#deps.emitStateChanged()
    return updated
  }

  markFirstTurnUnlockPending(memberName: string): void {
    if (this.#deps.isClosed()) return
    const member = this.#deps.board.member(memberName)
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
    this.#deps.board.transitionMember(member.name, { type: 'mark_unlock_pending' })
  }

  onTurnEnd(memberName: string): SwarmMemberRecord | null {
    const { board, adapter } = this.#deps
    if (this.#deps.isClosed()) return null
    const member = board.member(memberName)
    if (member === null || isMemberBlockedAfterFinish(board, member)) return member
    if (!member.killed) {
      this.#deps.onMemberTurnEnd?.(member.name)
    }
    if (
      member.killed ||
      member.finished ||
      !getRoleCapabilities(member).requiresBoardToolUnlock ||
      member.boardToolsUnlocked
    ) {
      return member
    }
    const { member: updated, unlockedBoardTools } = board.transitionMemberDetailed(member.name, {
      type: 'unlock_board_tools',
    })
    if (unlockedBoardTools) {
      adapter.onBoardToolsUnlocked?.(updated)
    }
    this.#deps.emitStateChanged()
    return updated
  }

  async handleTurnError(memberName: string, error: unknown): Promise<void> {
    const { board, adapter } = this.#deps
    if (this.#deps.isClosed()) return
    const member = board.member(memberName)
    if (
      member === null ||
      member.killed ||
      member.finished ||
      member.manual_pause ||
      isMemberBlockedAfterFinish(board, member)
    )
      return
    if (isQuotaError(error)) {
      const pausedMember = board.transitionMember(member.name, {
        type: 'pause_quota',
        waitSince: board.head,
      })
      const warning = buildQuotaWarningNotice({ model: member.model })
      await adapter.injectNotice?.(pausedMember, warning, {
        summary: `Low quota on ${member.model}`,
        reason: 'quota_warning',
      })
      if (member.name !== 'coordinator') {
        await this.#deps.wakeCoordinatorOnQuotaPause?.(pausedMember)
      }
      this.markFirstTurnUnlockPending(member.name)
      this.#deps.emitStateChanged()
      return
    }
    const message = formatTurnErrorMessage(error)
    board.transitionMember(member.name, {
      type: 'fail_turn',
      waitSince: board.head,
    })
    const isCoordinator = member.role === 'coordinator'
    const prefix = isCoordinator ? '' : '@coordinator '
    const detail = message.slice(0, 300).replaceAll('@', '＠')
    const recovery = isCoordinator
      ? ' Send a new message or mention the coordinator to continue.'
      : ''
    await board.postSystem(`${prefix}[error] ${member.name} failed its turn: ${detail}${recovery}`)
    this.markFirstTurnUnlockPending(member.name)
    this.#deps.emitStateChanged()
  }

  handleTurnAborted(memberName: string): void {
    const { board } = this.#deps
    if (this.#deps.isClosed()) return
    const member = board.member(memberName)
    if (
      member === null ||
      member.finished ||
      member.paused ||
      member.phase === 'failed' ||
      isMemberBlockedAfterFinish(board, member) ||
      deriveMemberState(member) !== 'working'
    )
      return
    board.transitionMember(member.name, {
      type: 'park',
      since: member.last_read_seq > 0 ? member.last_read_seq : board.head,
      mentionsOnly: true,
    })
    this.markFirstTurnUnlockPending(member.name)
    this.#deps.emitStateChanged()
  }
}
