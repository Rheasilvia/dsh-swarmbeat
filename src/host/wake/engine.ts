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
import type {
  ParkResult,
  SettleTurnResult,
  StopCheckResult,
  WakeContext,
  WakeDelivery,
  WakeEngineOptions,
  WakeLogger,
} from './types.ts'

function parkGuardNote(member: SwarmMemberRecord, firstUnread: DecoratedBoardMessage): string {
  return `Unread #${String(firstUnread.seq)} calls on you. Call read_board with since=${String(member.last_read_seq)} and continue to the head before you swarm_wait.`
}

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

  unreadMentions(member: SwarmMemberRecord): readonly DecoratedBoardMessage[] {
    return this.unreadFor(member, Math.max(member.last_read_seq, 0), { mentionsOnly: true })
  }

  park(
    name: string,
    options: { readonly since: number; readonly mentionsOnly?: boolean },
  ): ParkResult {
    const member = this.board.member(name)
    if (member === null) {
      throw new Error(`no swarm member named ${JSON.stringify(name)}`)
    }
    if (member.killed) {
      throw new Error(`member ${JSON.stringify(name)} has been killed`)
    }
    const rawSince = Number(options.since)
    if (!Number.isFinite(rawSince) || rawSince < 0) {
      throw new Error('swarm_wait requires since: the highest board sequence number you have read')
    }
    const lastReadSeq = Math.max(Number(member.last_read_seq) || 0, 0)
    const sinceSeq = Math.max(rawSince, lastReadSeq)
    const mentionsOnly = options.mentionsOnly !== false

    const behind = this.unreadFor(member, lastReadSeq, {
      mentionsOnly: true,
      maxSeq: sinceSeq,
    })
    const firstBehind = behind[0]
    if (firstBehind !== undefined) {
      this.cancelPendingTimer(name)
      this.board.markParkBlocked(name, sinceSeq)
      this.board.transitionMember(name, { type: 'block_park' })
      return {
        parked: false,
        blocked: true,
        reason: 'unread_before_since',
        messages: behind,
        note: parkGuardNote(member, firstBehind),
      }
    }

    const already = this.unreadFor(member, sinceSeq, { mentionsOnly })
    if (already.length > 0) {
      this.cancelPendingTimer(name)
      this.board.transitionMember(name, { type: 'resume_working' })
      return {
        parked: false,
        blocked: false,
        reason: 'unread',
        messages: already,
      }
    }

    this.cancelPendingTimer(name)
    this.board.transitionMember(name, { type: 'park', since: sinceSeq, mentionsOnly })
    return { parked: true, since: sinceSeq, mentionsOnly }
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
    const member = this.board.member(name)
    if (
      member === null ||
      member.killed ||
      member.finished ||
      member.paused ||
      member.phase === 'failed'
    ) {
      return { allow: true }
    }
    const maxSeq =
      deriveMemberState(member) === 'waiting' && member.wake_mode !== 'working'
        ? member.wait_since
        : undefined
    const unread = this.unreadFor(member, Math.max(member.last_read_seq, 0), {
      mentionsOnly: true,
      ...(maxSeq !== undefined ? { maxSeq } : {}),
    })
    const firstUnread = unread[0]
    if (firstUnread === undefined) {
      return { allow: true }
    }
    this.board.markParkBlocked(name, firstUnread.seq)
    return {
      allow: false,
      unread,
      note: parkGuardNote(member, firstUnread),
    }
  }

  async settleAfterTurn(
    name: string,
    options: { readonly finished?: boolean } = {},
  ): Promise<SettleTurnResult> {
    const member = this.board.member(name)
    if (member === null || member.killed || options.finished === true) {
      return { action: 'none' }
    }
    if (member.paused || member.phase === 'failed') {
      return { action: 'none' }
    }
    const guard = this.checkStop(name)
    if (!guard.allow) {
      const lastUnread = guard.unread[guard.unread.length - 1]
      const delivered = await this.wake(name, {
        reason: 'park_guard',
        triggerSeq: lastUnread?.seq ?? null,
      })
      if (!delivered) return { action: 'none' }
      return {
        action: 'woke',
        blocked: true,
        messages: guard.unread,
        note: guard.note,
      }
    }
    if (deriveMemberState(member) === 'waiting' && member.wake_mode !== 'working') {
      const mentionsOnly = member.wake_mode !== 'anything'
      const pendingAfterWait = this.unreadFor(member, member.wait_since, { mentionsOnly })
      if (pendingAfterWait.length > 0) {
        return this.wakeTurnMessages(name, pendingAfterWait, mentionsOnly ? 'mention' : 'anything')
      }
      return { action: 'parked' }
    }
    const unread = this.unreadFor(member, Math.max(member.last_read_seq, 0), {
      mentionsOnly: false,
    })
    if (unread.length > 0) {
      return this.wakeTurnMessages(name, unread, 'turn_end')
    }
    this.board.transitionMember(name, {
      type: 'park',
      since: member.last_read_seq > 0 ? member.last_read_seq : this.board.head,
      mentionsOnly: true,
    })
    return { action: 'parked' }
  }

  private async wakeTurnMessages(
    name: string,
    messages: readonly DecoratedBoardMessage[],
    reason: string,
  ): Promise<SettleTurnResult> {
    const last = messages[messages.length - 1]
    if (last !== undefined) {
      const delivered = await this.wake(name, { reason, triggerSeq: last.seq })
      if (!delivered) return { action: 'none' }
    }
    return { action: 'woke', messages }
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
