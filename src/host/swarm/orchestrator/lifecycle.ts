import type { Board, AddMemberInput, MemberMetadataPatch } from '@host/board'
import { getRoleCapabilities, type SwarmMemberRecord } from '@shared'
import { assembleSystemPrompt, type PromptCapabilities } from '@shared/prompts'
import type { CreatedMemberBinding, SwarmAgentAdapter } from '../adapter.ts'
import { isQuotaError, type EnsureCoordinatorOptions } from './helpers.ts'

export interface SwarmLifecycleDeps {
  readonly board: Board
  readonly workspaceRoot: string
  readonly adapter: SwarmAgentAdapter
  readonly isClosed: () => boolean
  readonly resumeLiveMonitorTimers: () => void
  readonly stopAllMonitorTimers: () => void
  readonly emitStateChanged: () => void
  readonly promptCapabilities?: Partial<PromptCapabilities>
}

export class SwarmLifecycle {
  private readonly board: Board
  private readonly workspaceRoot: string
  private readonly adapter: SwarmAgentAdapter
  private readonly isClosed: () => boolean
  private readonly resumeLiveMonitorTimers: () => void
  private readonly stopAllMonitorTimers: () => void
  private readonly emitStateChanged: () => void
  private readonly promptCapabilities: Partial<PromptCapabilities> | undefined

  constructor(deps: SwarmLifecycleDeps) {
    this.board = deps.board
    this.workspaceRoot = deps.workspaceRoot
    this.adapter = deps.adapter
    this.isClosed = deps.isClosed
    this.resumeLiveMonitorTimers = deps.resumeLiveMonitorTimers
    this.stopAllMonitorTimers = deps.stopAllMonitorTimers
    this.emitStateChanged = deps.emitStateChanged
    this.promptCapabilities = deps.promptCapabilities
  }

  ensureCoordinator(options: EnsureCoordinatorOptions = {}): SwarmMemberRecord {
    const existing = this.board.member('coordinator')
    const model = options.model ?? existing?.model ?? 'default'
    const workspace = existing?.workspace ?? {
      kind: 'inherit' as const,
      path: this.workspaceRoot,
      owned: false,
    }
    const assembled = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      capabilities: this.promptCapabilities,
      workspace,
    })
    const created: CreatedMemberBinding | undefined = this.adapter.createCoordinator?.({
      model,
      systemPrompt: assembled.fullText,
      promptSections: assembled.sections,
      workspace,
    })
    if (existing !== null) {
      const metadataPatch: MemberMetadataPatch = {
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
      }
      const updated = this.board.updateMemberMetadata('coordinator', metadataPatch)
      if (updated.boardToolsUnlocked) {
        this.adapter.onBoardToolsUnlocked?.(updated)
      }
      this.resumeLiveMonitorTimers()
      this.emitStateChanged()
      return updated
    }
    const conversationId =
      options.conversationId ?? created?.conversationId ?? `conv-coordinator-${this.board.swarmId}`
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
    this.resumeLiveMonitorTimers()
    this.emitStateChanged()
    return added
  }

  async finishSwarm(coordinator: SwarmMemberRecord, doneSeq: number): Promise<void> {
    this.board.setFinished(true)
    this.board.transitionMember(coordinator.name, {
      type: 'finish',
      waitSince: doneSeq,
    })
    this.stopAllMonitorTimers()
    for (const name of this.board.memberNames()) {
      const entry = this.board.member(name)
      if (entry === null || entry.killed || !getRoleCapabilities(entry).stoppedOnFinish) {
        continue
      }
      const stopped = this.board.transitionMember(entry.name, {
        type: 'stop',
        waitSince: doneSeq,
      })
      await this.adapter.stopMember(stopped)
    }
    await this.adapter.onSwarmFinished?.()
  }

  async reopenSwarm(options: { readonly model?: string } = {}): Promise<SwarmMemberRecord> {
    this.ensureCoordinator(options)
    await this.board.postSystem('[reopened] Starting a new swarm round on this board.')
    this.board.setFinished(false)
    const updated = this.board.transitionMember('coordinator', {
      type: 'reopen',
      ...(options.model !== undefined ? { model: options.model } : {}),
    })
    this.adapter.onSwarmReopened?.()
    this.resumeLiveMonitorTimers()
    this.emitStateChanged()
    return updated
  }

  onTurnStart(memberName: string): SwarmMemberRecord | null {
    if (this.isClosed()) return null
    const member = this.board.member(memberName)
    if (member === null || member.killed || member.finished) return null
    const { member: updated, unlockedBoardTools } = this.board.transitionMemberDetailed(
      member.name,
      { type: 'start_turn' },
    )
    if (unlockedBoardTools) {
      this.adapter.onBoardToolsUnlocked?.(updated)
    }
    this.emitStateChanged()
    return updated
  }

  async handleTurnError(memberName: string, error: unknown): Promise<void> {
    const member = this.board.member(memberName)
    if (member === null || member.killed) return
    if (isQuotaError(error)) {
      this.board.transitionMember(member.name, {
        type: 'pause_quota',
        waitSince: this.board.head,
      })
      const notice = await this.board.postSystem(
        `@coordinator [quota] ${member.name} exhausted its quota on ${member.model}. Switch its model or post to it; it will not restart on its own.`,
      )
      this.board.transitionMember(member.name, {
        type: 'pause_quota',
        waitSince: notice.seq,
      })
      this.emitStateChanged()
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    this.board.transitionMember(member.name, {
      type: 'fail_turn',
      waitSince: this.board.head,
    })
    await this.board.postSystem(
      `@coordinator [error] ${member.name} failed its turn: ${message.slice(0, 300)}`,
    )
    this.emitStateChanged()
  }
}
