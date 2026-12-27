import { randomUUID } from 'node:crypto'
import type { Board } from '@host/board'
import {
  deriveMemberState,
  evaluateMemberPostWake,
  isMemberStarting,
  isNarratorMember,
  getRoleCapabilities,
  isMemberWakeBlocked,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import { buildWakeDeliveryNotice, collectUnreadMessages, resolveWakeReason } from './delivery.ts'
import { recoverLostWakeHandoffs, WakeHandoffTracker } from './handoff.ts'
import {
  checkMemberStop,
  parkMember,
  settleMemberAfterTurn,
  type WakeSettlementDeps,
} from './settlement.ts'
import type {
  NudgeResult,
  ParkOptions,
  ParkResult,
  SettleTurnOptions,
  SettleTurnResult,
  StopCheckResult,
  WakeContext,
  WakeDelivery,
  WakeEngineOptions,
  WakeLogger,
} from './types.ts'

export class WakeEngine {
  readonly board: Board
  readonly swarmId: string

  readonly #coalesceMs: number
  readonly #logger: WakeLogger
  readonly #onWake?:
    ((member: SwarmMemberRecord, delivery: WakeDelivery) => Promise<void> | void) | undefined
  readonly #getCurrentTurn?: ((member: SwarmMemberRecord) => number | null) | undefined
  readonly #tracksHandoffAdmission: boolean
  readonly #handoff = new WakeHandoffTracker()
  readonly #pending = new Set<string>()
  readonly #ctxMap = new Map<string, WakeContext>()
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #unsub: () => void
  readonly #settleDeps: WakeSettlementDeps
  #closed = false

  constructor(options: WakeEngineOptions) {
    this.board = options.board
    this.swarmId = options.swarmId ?? options.board.swarmId
    this.#coalesceMs = Math.max(0, options.coordinatorCoalesceMs ?? 0)
    const writeErr = (message: string) => process.stderr.write(`${message}\n`)
    this.#logger = options.logger ?? { warn: writeErr, error: writeErr }
    this.#onWake = options.onWake
    this.#getCurrentTurn = options.getCurrentTurn
    this.#tracksHandoffAdmission = options.tracksHandoffAdmission === true
    this.#unsub = this.board.onWake((msg, retry, closesRound) =>
      this.#evaluatePost(msg, retry, closesRound),
    )
    this.#settleDeps = {
      board: this.board,
      unreadFor: (member, afterSeq, opts) => this.#unreadFor(member, afterSeq, opts),
      handedOffSeqs: (member) => this.handedOffSeqs(member),
      cancelPendingTimer: (name) => this.#cancelTimer(name),
      wake: (name, context) => this.#wake(name, context),
    }
  }

  hasPendingWakes(): boolean {
    return this.#pending.size > 0 || this.#ctxMap.size > 0
  }

  close(): void {
    this.#closed = true
    for (const timer of this.#timers.values()) clearTimeout(timer)
    this.#timers.clear()
    this.#ctxMap.clear()
    this.#pending.clear()
    this.#handoff.clearAll()
    this.#unsub()
  }

  clearHandoffs(): void {
    this.#handoff.clearAll()
  }

  handedOffSeqs(member: SwarmMemberRecord): ReadonlySet<number> {
    return this.#handoff.excludedSeqsForTurn(
      member.name,
      this.board.roundEpoch,
      this.#getCurrentTurn?.(member) ?? null,
    )
  }

  #recordDelivery(
    seqs: readonly number[],
    recipient: string,
    status: 'admitted' | 'queued' | 'failed',
    roundStartSeq: number,
    reason?: string,
  ): void {
    for (const seq of seqs) {
      this.board.recordDeliveryOutcome({
        seq,
        recipient,
        status,
        path: 'wake',
        ...(reason !== undefined ? { reason } : {}),
        roundStartSeq,
      })
    }
  }

  #activeMember(name: string): SwarmMemberRecord | null {
    if (this.#closed) return null
    const member = this.board.member(name)
    return member === null || isMemberWakeBlocked(member, this.board.finished) ? null : member
  }

  confirmHandoffAdmitted(
    name: string,
    deliveryId: string | undefined,
    seqs: readonly number[],
  ): void {
    if (deliveryId !== undefined) this.#handoff.take(name, deliveryId)
    if (!this.#tracksHandoffAdmission || seqs.length === 0) return
    this.#recordDelivery(seqs, name, 'admitted', this.board.currentRoundStartSeq())
  }

  handleHandoff(
    name: string,
    kind: 'claimed' | 'discarded' | 'idle' | 'turn_end',
    deliveryId?: string,
    detail?: number | boolean,
  ): void {
    this.#handoff.dispatch(
      name,
      this.board.roundEpoch,
      kind,
      deliveryId,
      detail,
      (lost, reason, reschedule) =>
        recoverLostWakeHandoffs(
          this.board,
          this.#closed,
          this.#tracksHandoffAdmission,
          name,
          lost,
          reason,
          reschedule,
          (member, afterSeq, options) => this.#unreadFor(member, afterSeq, options),
          (target, context) => this.#scheduleWake(target, context),
        ),
    )
  }

  #cancelTimer(name: string): void {
    const timer = this.#timers.get(name)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.#timers.delete(name)
    }
    this.#ctxMap.delete(name)
    this.#pending.delete(name)
  }

  #unreadFor(
    member: SwarmMemberRecord,
    afterSeq: number,
    options: { readonly mentionsOnly?: boolean; readonly maxSeq?: number } = {},
  ): readonly DecoratedBoardMessage[] {
    return collectUnreadMessages(this.board, member, afterSeq, options)
  }

  unreadMentions(member: SwarmMemberRecord): readonly DecoratedBoardMessage[] {
    return this.#unreadFor(member, Math.max(member.last_read_seq, 0), { mentionsOnly: true })
  }

  nudge(name: string, seq?: number | null, working = false): NudgeResult | null {
    const member = this.board.member(name)
    if (member === null || member.killed) return null
    const rawSeq = seq == null ? this.board.head : Number(seq)
    const targetSeq = Number.isFinite(rawSeq) ? rawSeq : 0
    if (working) this.board.transitionMember(member.name, { type: 'resume_working' })
    this.board.markSeen(member.name, targetSeq)
    if (!working) this.#cancelTimer(member.name)
    return { name: member.name, seq: targetSeq, working }
  }

  park(name: string, options: ParkOptions): ParkResult {
    return parkMember(this.#settleDeps, name, options)
  }

  #evaluatePost(msg: DecoratedBoardMessage, retry?: readonly string[], closesRound = false): void {
    if (this.#closed) return
    for (const member of this.board.allMembers()) {
      const late = this.board.hasDeferredRead(msg.seq, member.name)
      if (
        retry &&
        (!retry.includes(member.name) ||
          !this.board.isUnread(msg.seq, member.name, member.last_read_seq))
      )
        continue
      const decision = evaluateMemberPostWake(
        late ? { ...member, wait_since: msg.seq - 1 } : member,
        this.board.finished || (closesRound && msg.agent !== member.name),
        { seq: msg.seq, agent: msg.agent, text: msg.text },
        { concernsMember: (mentionsOnly) => this.board.concerns(member, msg, { mentionsOnly }) },
      )
      if (decision.action === 'self_read') {
        const receivedThrough = Math.max(member.last_read_seq, member.last_nudged_seq)
        const hasBlockingUnread = this.#unreadFor(member, member.last_read_seq, {
          mentionsOnly: true,
        }).some(
          (unread) =>
            unread.seq < decision.seq &&
            (unread.seq > receivedThrough || this.board.isOmittedNotice(unread.seq, member.name)),
        )
        if (!hasBlockingUnread) {
          this.board.markRead(member.name, decision.seq)
        }
      } else if (decision.action === 'schedule_wake') {
        this.#scheduleWake(member.name, {
          reason: decision.reason,
          triggerSeq: decision.triggerSeq,
        })
      } else if (decision.action === 'missed_doorbell') {
        this.#logger.warn(
          `swarm ${this.swarmId}: #${String(msg.seq)} @${msg.agent} mentions @${member.name} (wake=${member.wake_mode}, wait=${String(decision.waitSince)}, read=${String(member.last_read_seq)}) but rings no doorbell`,
        )
      }
    }
  }

  #scheduleWake(name: string, context: WakeContext): void {
    const member = this.#activeMember(name)
    if (member === null) return
    const delayMs = getRoleCapabilities(member).coalescesWakes ? this.#coalesceMs : 0
    if (delayMs > 0) {
      this.#ctxMap.set(name, context)
      if (this.#timers.has(name)) return
      this.#pending.add(name)
      const timer = setTimeout(() => {
        this.#timers.delete(name)
        const latest = this.#ctxMap.get(name) ?? context
        this.#ctxMap.delete(name)
        void this.#flushWake(name, latest)
      }, delayMs)
      this.#timers.set(name, timer)
      return
    }
    if (this.#pending.has(name)) return
    this.#pending.add(name)
    queueMicrotask(() => {
      void this.#flushWake(name, context)
    })
  }

  async wakeQuotaPause(pausedMember: SwarmMemberRecord): Promise<WakeDelivery | null> {
    if (this.#closed || this.board.finished) return null
    const coordinator = this.board.coordinator()
    if (coordinator === null || coordinator.killed || coordinator.finished || coordinator.paused) {
      return null
    }
    return this.#wake('coordinator', {
      reason: 'quota_pause',
      triggerSeq: this.board.head,
      pausedMember,
    })
  }

  async #wake(
    name: string,
    context: {
      readonly reason?: string
      readonly triggerSeq?: number | null
      readonly pausedMember?: SwarmMemberRecord
      readonly excludeSeqs?: ReadonlySet<number>
    } = {},
  ): Promise<WakeDelivery | null> {
    const member = this.board.member(name)
    if (member === null || isMemberWakeBlocked(member, this.board.finished)) return null
    this.#cancelTimer(name)
    const wakeReason = resolveWakeReason(member, context.reason)
    const rawMessages = this.#unreadFor(member, Math.max(member.last_read_seq, 0), {
      mentionsOnly: false,
    })
    const exclude = context.excludeSeqs
    const messages =
      exclude !== undefined && exclude.size > 0
        ? rawMessages.filter((msg) => !exclude.has(msg.seq))
        : rawMessages
    if (messages.length === 0 && wakeReason !== 'quota_pause') return null
    const lastMessage = messages[messages.length - 1]
    const before = { ...member }
    const head = this.board.head
    const roundStartSeq = this.board.currentRoundStartSeq()
    const roundEpoch = this.board.roundEpoch
    const originTurn = this.#getCurrentTurn?.(before) ?? null
    const deliveryId = randomUUID()
    this.board.transitionMember(name, { type: 'wake' })
    const delivery = buildWakeDeliveryNotice(member, messages, {
      reason: wakeReason,
      triggerSeq: context.triggerSeq ?? null,
      deliveryId,
      ...(context.pausedMember !== undefined ? { pausedMember: context.pausedMember } : {}),
    })
    try {
      await this.#onWake?.(before, delivery)
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error)
      this.#logger.error(`wake ${name} failed: ${text}`)
      this.#recordDelivery(
        delivery.seqs,
        name,
        'failed',
        roundStartSeq,
        error instanceof Error ? error.message.slice(0, 120) : 'wake_failed',
      )
      if (
        this.#closed ||
        this.board.member(name) !== member ||
        deriveMemberState(member) !== 'working' ||
        isMemberStarting(member) ||
        isMemberWakeBlocked(member, this.board.finished)
      )
        return null
      if (deriveMemberState(before) === 'stopped') {
        this.board.transitionMember(name, { type: 'stop', waitSince: before.wait_since })
      } else if (before.paused) {
        this.board.transitionMember(name, { type: 'pause_quota', waitSince: before.wait_since })
      } else if (deriveMemberState(before) !== 'working') {
        this.board.transitionMember(name, {
          type: 'park',
          since: before.wait_since,
          mentionsOnly: before.wake_mode !== 'anything',
        })
      }
      const next = this.#unreadFor(member, head, {
        mentionsOnly: member.wake_mode !== 'anything',
      }).filter((m) => m.seq > head)
      if (next.length > 0)
        this.#scheduleWake(name, { reason: 'board_moved', triggerSeq: next.at(-1)?.seq ?? null })
      return null
    }
    for (const seq of delivery.omittedSeqs ?? []) {
      this.board.markOmittedNotice(seq, name)
    }
    if (this.#tracksHandoffAdmission && delivery.seqs.length > 0) {
      this.#handoff.recordQueued({
        deliveryId,
        recipient: name,
        roundEpoch,
        originTurn,
        mentionsOnly: before.wake_mode !== 'anything' && !isNarratorMember(before),
        seqs: delivery.seqs,
      })
    }
    this.#recordDelivery(
      delivery.seqs,
      name,
      this.#tracksHandoffAdmission ? 'queued' : 'admitted',
      roundStartSeq,
    )
    if (lastMessage && this.board.member(name) === member)
      this.board.markSeen(name, lastMessage.seq)
    return delivery
  }

  checkStop(name: string): StopCheckResult {
    return checkMemberStop(this.#settleDeps, name)
  }

  async settleAfterTurn(name: string, options: SettleTurnOptions = {}): Promise<SettleTurnResult> {
    return settleMemberAfterTurn(this.#settleDeps, name, options)
  }

  async #flushWake(name: string, context: WakeContext): Promise<void> {
    this.#pending.delete(name)
    const current = this.#activeMember(name)
    if (current === null) return
    if (deriveMemberState(current) === 'working' && current.wake_mode === 'working') return
    await this.#wake(name, context)
  }
}
