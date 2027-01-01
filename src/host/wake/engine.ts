import type { Board } from '@host/board'
import {
  deriveMemberState,
  evaluateMemberPostWake,
  isCoordinatorMember,
  isNarratorMember,
  getRoleCapabilities,
  isMemberWakeBlocked,
  isUserTellPost,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import { collectUnreadMessages } from './delivery.ts'
import { dispatchWake, recordDelivery } from './dispatch.ts'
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
  BoardWake,
  WakeRequest,
  WakeDelivery,
  WakeEngineOptions,
  WakeLogger,
} from './types.ts'

interface PendingWake {
  readonly member: SwarmMemberRecord
  readonly roundEpoch: number
  readonly paused: boolean
  readonly triggers: Set<number>
  readonly reason: BoardWake['reason']
  timer?: ReturnType<typeof setTimeout>
}

export class WakeEngine {
  readonly board: Board
  readonly swarmId: string

  readonly #coalesceMs: number
  readonly #logger: WakeLogger
  readonly #onWake: WakeEngineOptions['onWake']
  readonly #getCurrentTurn: WakeEngineOptions['getCurrentTurn']
  readonly #tracksHandoffAdmission: boolean
  readonly #handoff = new WakeHandoffTracker()
  readonly #pending = new Map<string, PendingWake>()
  readonly #unsubscribeChanges: () => void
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
    this.#unsub = this.board.onWake((msg, retry, closesRound, skipSelfRead) =>
      this.#evaluatePost(msg, retry, closesRound, skipSelfRead),
    )
    this.#unsubscribeChanges = this.board.onChange(() => {
      this.#handoff.invalidate(this.board)
      for (const [name, entry] of this.#pending) {
        if (
          this.#activeMember(name) !== entry.member ||
          entry.paused !== entry.member.paused ||
          (entry.roundEpoch !== this.board.roundEpoch &&
            !(this.board.finished && isNarratorMember(entry.member)))
        )
          this.#cancelTimer(name)
      }
    })
    this.#settleDeps = {
      board: this.board,
      unreadFor: (member, afterSeq, opts) => this.#unreadFor(member, afterSeq, opts),
      handedOffSeqs: (member) => this.handedOffSeqs(member),
      preparing: (member) => this.#handoff.preparing(member),
      guardExclusions: (member) =>
        this.#handoff.excludedSeqs(member, {
          guardTurn: this.#getCurrentTurn?.(member) ?? null,
        }),
      cancelPendingTimer: (name) => this.#cancelTimer(name),
      wake: (name, context) => this.#wake(name, context),
    }
  }

  hasPendingWakes(): boolean {
    return this.#pending.size > 0 || this.#handoff.pending
  }

  close(): void {
    this.#closed = true
    this.clearHandoffs()
    this.#unsub()
    this.#unsubscribeChanges()
  }

  clearHandoffs(): void {
    for (const name of this.#pending.keys()) this.#cancelTimer(name)
    this.#handoff.clearAll()
  }

  handedOffSeqs(member: SwarmMemberRecord): ReadonlySet<number> {
    return this.#handoff.excludedSeqs(member)
  }

  #activeMember(name: string): SwarmMemberRecord | null {
    if (this.#closed || this.board.isClosed) return null
    const member = this.board.member(name)
    return member === null || isMemberWakeBlocked(member, this.board.finished) ? null : member
  }

  confirmHandoffAdmitted(
    name: string,
    deliveryId: string | undefined,
    seqs: readonly number[],
  ): boolean {
    if (this.#closed || this.board.isClosed) return false
    if (!this.#tracksHandoffAdmission) return true
    const round = this.board.currentRoundStartSeq()
    if (deliveryId !== undefined) {
      const entry = this.#handoff.get(name, deliveryId)
      if (
        !entry ||
        entry.roundStartSeq !== round ||
        entry.seqs.length !== seqs.length ||
        !seqs.every((seq, i) => seq === entry.seqs[i])
      )
        return false
      entry.admission.confirmed = true
      this.#handoff.take(name, deliveryId)
    }
    recordDelivery(
      this.board,
      seqs.filter((seq) => seq > round),
      name,
      'admitted',
      round,
    )
    return true
  }

  handleHandoff(
    name: string,
    kind: 'claimed' | 'discarded' | 'idle' | 'turn_end',
    deliveryId?: string,
    detail?: number | boolean,
  ): void {
    if (this.#closed || this.board.isClosed) return
    const member = this.#activeMember(name)
    if (!member) return
    this.#handoff.dispatch(name, kind, deliveryId, detail, (lost, reason, reschedule) =>
      recoverLostWakeHandoffs(
        this.board,
        lost,
        reason,
        reschedule,
        this.handedOffSeqs(member),
        (target, request) => this.#scheduleWake(target, request),
      ),
    )
  }

  #cancelTimer(name: string): void {
    const pending = this.#pending.get(name)
    if (pending?.timer !== undefined) clearTimeout(pending.timer)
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

  #evaluatePost(
    msg: DecoratedBoardMessage,
    retry?: readonly string[],
    closesRound = false,
    skipSelfRead = false,
  ): void {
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
        if (skipSelfRead) continue
        const receivedThrough = Math.max(member.last_read_seq, member.last_nudged_seq)
        const inFlight = this.handedOffSeqs(member)
        const hasBlockingUnread =
          this.#unreadFor(member, member.last_read_seq, {
            mentionsOnly: true,
          }).some(
            (unread) =>
              unread.seq < decision.seq &&
              (unread.seq > receivedThrough ||
                inFlight.has(unread.seq) ||
                this.board.isOmittedNotice(unread.seq, member.name)),
          ) ||
          (isCoordinatorMember(member) &&
            this.board
              .posts()
              .some(
                (post) =>
                  post.seq > member.last_read_seq &&
                  post.seq < decision.seq &&
                  isUserTellPost(post),
              ))
        if (!hasBlockingUnread) {
          this.board.markRead(member.name, decision.seq)
        }
      } else if (decision.action === 'schedule_wake') {
        this.#scheduleWake(member.name, {
          reason: decision.reason,
          triggerSeqs: [decision.triggerSeq],
        })
      } else if (decision.action === 'missed_doorbell') {
        this.#logger.warn(
          `swarm ${this.swarmId}: #${String(msg.seq)} @${msg.agent} mentions @${member.name} (wake=${member.wake_mode}, wait=${String(decision.waitSince)}, read=${String(member.last_read_seq)}) but rings no doorbell`,
        )
      }
    }
  }

  #scheduleWake(name: string, request: BoardWake): void {
    const member = this.#activeMember(name)
    if (member === null) return
    const pending = this.#pending.get(name)
    if (pending) {
      for (const seq of request.triggerSeqs) pending.triggers.add(seq)
      return
    }
    const entry: PendingWake = {
      member,
      roundEpoch: this.board.roundEpoch,
      paused: member.paused,
      triggers: new Set(request.triggerSeqs),
      reason: request.reason,
    }
    this.#pending.set(name, entry)
    const flush = () => {
      if (this.#pending.get(name) !== entry) return
      this.#pending.delete(name)
      if (
        this.#activeMember(name) !== member ||
        (deriveMemberState(member) === 'working' && member.wake_mode === 'working')
      )
        return
      void this.#wake(name, { reason: entry.reason, triggerSeqs: [...entry.triggers] })
    }
    const delayMs = getRoleCapabilities(member).coalescesWakes ? this.#coalesceMs : 0
    if (delayMs > 0) entry.timer = setTimeout(flush, delayMs)
    else queueMicrotask(flush)
  }

  async wakeQuotaPause(pausedMember: SwarmMemberRecord): Promise<WakeDelivery | null> {
    if (
      this.#closed ||
      this.board.finished ||
      !pausedMember.paused ||
      isMemberWakeBlocked(pausedMember, this.board.finished) ||
      this.board.member(pausedMember.name) !== pausedMember
    )
      return null
    const coordinator = this.board.coordinator()
    if (coordinator === null || coordinator.killed || coordinator.finished || coordinator.paused) {
      return null
    }
    return this.#wake('coordinator', {
      reason: 'quota_pause',
      pausedMember,
    })
  }

  async #wake(name: string, request: WakeRequest): Promise<WakeDelivery | null> {
    const member = this.#activeMember(name)
    if (member === null) return null
    this.#cancelTimer(name)
    return dispatchWake(
      {
        board: this.board,
        logger: this.#logger,
        handoff: this.#handoff,
        onWake: this.#onWake,
        getCurrentTurn: this.#getCurrentTurn,
        tracksAdmission: this.#tracksHandoffAdmission,
        scheduleWake: (target, request) => this.#scheduleWake(target, request),
      },
      member,
      request,
    )
  }

  checkStop(name: string): StopCheckResult {
    return checkMemberStop(this.#settleDeps, name)
  }

  async settleAfterTurn(name: string, options: SettleTurnOptions = {}): Promise<SettleTurnResult> {
    return settleMemberAfterTurn(this.#settleDeps, name, options)
  }
}
