import type { Board } from '@host/board'
import {
  deriveMemberState,
  evaluateMemberPostWake,
  isMemberStarting,
  getRoleCapabilities,
  isMemberWakeBlocked,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import { buildWakeDeliveryNotice, collectUnreadMessages, resolveWakeReason } from './delivery.ts'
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

  private readonly coordinatorCoalesceMs: number
  private readonly logger: WakeLogger
  private readonly onWake?:
    ((member: SwarmMemberRecord, delivery: WakeDelivery) => Promise<void> | void) | undefined
  private readonly pending = new Set<string>()
  private readonly pendingContext = new Map<string, WakeContext>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly unsubscribePost: () => void
  private closed = false

  constructor(options: WakeEngineOptions) {
    this.board = options.board
    this.swarmId = options.swarmId ?? options.board.swarmId
    this.coordinatorCoalesceMs = Math.max(0, options.coordinatorCoalesceMs ?? 0)
    this.logger = options.logger ?? {
      warn: (message: string) => process.stderr.write(`${message}\n`),
      error: (message: string) => process.stderr.write(`${message}\n`),
    }
    this.onWake = options.onWake
    this.unsubscribePost = this.board.onPost((msg) => {
      this.evaluatePost(msg)
    })
  }

  hasPendingWakes(): boolean {
    return this.pending.size > 0 || this.pendingContext.size > 0
  }

  close(): void {
    this.closed = true
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.pendingContext.clear()
    this.pending.clear()
    this.unsubscribePost()
  }

  private cancelPendingTimer(name: string): void {
    const timer = this.timers.get(name)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.timers.delete(name)
    }
    this.pendingContext.delete(name)
    this.pending.delete(name)
  }

  private concerns(
    member: SwarmMemberRecord,
    msg: DecoratedBoardMessage,
    options: { readonly mentionsOnly?: boolean } = {},
  ): boolean {
    return this.board.concerns(member, msg, options)
  }

  private unreadFor(
    member: SwarmMemberRecord,
    afterSeq: number,
    options: { readonly mentionsOnly?: boolean; readonly maxSeq?: number } = {},
  ): readonly DecoratedBoardMessage[] {
    return collectUnreadMessages(this.board, member, afterSeq, options)
  }

  private settlementDeps(): WakeSettlementDeps {
    return {
      board: this.board,
      unreadFor: (member, afterSeq, options) => this.unreadFor(member, afterSeq, options),
      cancelPendingTimer: (name) => this.cancelPendingTimer(name),
      wake: (name, context) => this.wake(name, context),
    }
  }

  unreadMentions(member: SwarmMemberRecord): readonly DecoratedBoardMessage[] {
    return this.unreadFor(member, Math.max(member.last_read_seq, 0), { mentionsOnly: true })
  }

  nudge(name: string, seq?: number | null, working = false): NudgeResult | null {
    const member = this.board.member(name)
    if (member === null || member.killed) return null
    const rawSeq = seq === null || seq === undefined ? this.board.head : Number(seq)
    const targetSeq = Number.isFinite(rawSeq) ? rawSeq : 0
    if (working) {
      this.board.transitionMember(member.name, { type: 'resume_working' })
    }
    this.board.markSeen(member.name, targetSeq)
    if (!working) {
      this.cancelPendingTimer(member.name)
    }
    return {
      name: member.name,
      seq: targetSeq,
      working,
    }
  }

  park(name: string, options: ParkOptions): ParkResult {
    return parkMember(this.settlementDeps(), name, options)
  }

  private evaluatePost(msg: DecoratedBoardMessage): void {
    if (this.closed) return
    for (const member of this.board.allMembers()) {
      const decision = evaluateMemberPostWake(
        member,
        this.board.finished,
        { seq: msg.seq, agent: msg.agent, text: msg.text },
        {
          concernsMember: (mentionsOnly) => this.concerns(member, msg, { mentionsOnly }),
        },
      )
      switch (decision.action) {
        case 'ignore':
          continue
        case 'self_read': {
          const receivedThrough = Math.max(member.last_read_seq, member.last_nudged_seq)
          if (
            decision.seq === receivedThrough + 1 ||
            this.unreadFor(member, receivedThrough, { mentionsOnly: true }).length === 0
          ) {
            this.board.markRead(member.name, decision.seq)
          }
          continue
        }
        case 'schedule_wake':
          this.scheduleWake(member.name, {
            reason: decision.reason,
            triggerSeq: decision.triggerSeq,
          })
          continue
        case 'missed_doorbell':
          this.logger.warn(
            `native swarm: swarm ${this.swarmId}: #${String(msg.seq)} by ${JSON.stringify(msg.agent)} mentions parked member ${JSON.stringify(member.name)} (wake=${member.wake_mode}, wait_since=${String(decision.waitSince)}, last_read=${String(member.last_read_seq)}) but rings no doorbell`,
          )
          continue
      }
    }
  }

  private scheduleWake(name: string, context: WakeContext): void {
    if (this.closed) return
    const member = this.board.member(name)
    if (member === null || isMemberWakeBlocked(member, this.board.finished)) return
    const delayMs = getRoleCapabilities(member).coalescesWakes ? this.coordinatorCoalesceMs : 0
    if (delayMs > 0) {
      this.pendingContext.set(name, context)
      if (this.timers.has(name)) return
      this.pending.add(name)
      const timer = setTimeout(() => {
        this.timers.delete(name)
        const latest = this.pendingContext.get(name) ?? context
        this.pendingContext.delete(name)
        void this.flushScheduledWake(name, latest)
      }, delayMs)
      this.timers.set(name, timer)
      return
    }
    if (this.pending.has(name)) return
    this.pending.add(name)
    queueMicrotask(() => {
      void this.flushScheduledWake(name, context)
    })
  }

  async wakeQuotaPause(pausedMember: SwarmMemberRecord): Promise<WakeDelivery | null> {
    if (this.closed || this.board.finished) return null
    const coordinator = this.board.coordinator()
    if (coordinator === null || coordinator.killed || coordinator.finished || coordinator.paused) {
      return null
    }
    return this.wake('coordinator', {
      reason: 'quota_pause',
      triggerSeq: this.board.head,
      pausedMember,
    })
  }

  private async wake(
    name: string,
    context: {
      readonly reason?: string
      readonly triggerSeq?: number | null
      readonly pausedMember?: SwarmMemberRecord
    } = {},
  ): Promise<WakeDelivery | null> {
    const member = this.board.member(name)
    if (member === null || isMemberWakeBlocked(member, this.board.finished)) return null
    this.cancelPendingTimer(name)
    const wakeReason = resolveWakeReason(member, context.reason)
    const messages = this.unreadFor(member, Math.max(member.last_read_seq, 0), {
      mentionsOnly: false,
    })
    const lastMessage = messages[messages.length - 1]
    const before = { ...member }
    const head = this.board.head
    const roundStartSeq = this.board.currentRoundStartSeq()
    this.board.transitionMember(name, { type: 'wake' })
    const delivery = this.buildDelivery(member, messages, {
      reason: wakeReason,
      triggerSeq: context.triggerSeq ?? null,
      ...(context.pausedMember !== undefined ? { pausedMember: context.pausedMember } : {}),
    })
    try {
      await this.onWake?.(before, delivery)
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error)
      this.logger.error(`wake ${name} failed: ${text}`)
      for (const msg of messages) {
        this.board.recordDeliveryOutcome({
          seq: msg.seq,
          recipient: name,
          status: 'failed',
          path: 'wake',
          reason: error instanceof Error ? error.message.slice(0, 120) : 'wake_failed',
          roundStartSeq,
        })
      }
      if (
        this.closed ||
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
      const next = this.unreadFor(member, head, { mentionsOnly: member.wake_mode !== 'anything' })
      if (next.length > 0)
        this.scheduleWake(name, { reason: 'board_moved', triggerSeq: next.at(-1)?.seq ?? null })
      return null
    }
    for (const msg of messages) {
      this.board.recordDeliveryOutcome({
        seq: msg.seq,
        recipient: name,
        status: 'admitted',
        path: 'wake',
        roundStartSeq,
      })
    }
    if (lastMessage && this.board.member(name) === member)
      this.board.markSeen(name, lastMessage.seq)
    return delivery
  }

  private buildDelivery(
    member: SwarmMemberRecord,
    messages: readonly DecoratedBoardMessage[],
    context: WakeContext,
  ): WakeDelivery {
    return buildWakeDeliveryNotice(member, messages, context)
  }

  checkStop(name: string): StopCheckResult {
    return checkMemberStop(this.settlementDeps(), name)
  }

  async settleAfterTurn(name: string, options: SettleTurnOptions = {}): Promise<SettleTurnResult> {
    return settleMemberAfterTurn(this.settlementDeps(), name, options)
  }

  private async flushScheduledWake(name: string, context: WakeContext): Promise<void> {
    this.pending.delete(name)
    if (this.closed) return
    const current = this.board.member(name)
    if (current === null || isMemberWakeBlocked(current, this.board.finished)) return
    if (deriveMemberState(current) === 'working' && current.wake_mode === 'working') return
    await this.wake(name, context)
  }
}
