import type { Board } from '../../board/index.ts'
import {
  seesAllChannels,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '../../protocol/index.ts'

export interface WakeLogger {
  readonly warn: (message: string) => void
  readonly error: (message: string) => void
}

export interface WakeDelivery {
  readonly text: string
  readonly messages: readonly DecoratedBoardMessage[]
  readonly reason: string
  readonly triggerSeq: number | null
  readonly seqs: readonly number[]
}

export interface WakeEngineOptions {
  readonly board: Board
  readonly swarmId?: string
  readonly coordinatorCoalesceMs?: number
  readonly logger?: WakeLogger
  readonly onWake?: (member: SwarmMemberRecord, delivery: WakeDelivery) => Promise<void> | void
}

export type ParkResult =
  | {
      readonly parked: true
      readonly since: number
      readonly mentionsOnly: boolean
    }
  | {
      readonly parked: false
      readonly blocked: true
      readonly reason: 'unread_before_since'
      readonly messages: readonly DecoratedBoardMessage[]
      readonly note: string
    }
  | {
      readonly parked: false
      readonly blocked: false
      readonly reason: 'unread'
      readonly messages: readonly DecoratedBoardMessage[]
    }

export type StopCheckResult =
  | { readonly allow: true }
  | {
      readonly allow: false
      readonly unread: readonly DecoratedBoardMessage[]
      readonly note: string
    }

export type SettleTurnResult =
  | { readonly action: 'none' }
  | { readonly action: 'parked' }
  | {
      readonly action: 'woke'
      readonly blocked?: true
      readonly messages: readonly DecoratedBoardMessage[]
      readonly note?: string
    }

interface WakeContext {
  readonly reason: string
  readonly triggerSeq: number | null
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

  concerns(
    member: SwarmMemberRecord,
    msg: DecoratedBoardMessage,
    options: { readonly mentionsOnly?: boolean } = {},
  ): boolean {
    return this.board.concerns(member, msg, options)
  }

  unreadFor(
    member: SwarmMemberRecord,
    afterSeq: number,
    options: { readonly mentionsOnly?: boolean } = {},
  ): readonly DecoratedBoardMessage[] {
    const out: DecoratedBoardMessage[] = []
    for (const post of this.board.posts()) {
      if (post.seq <= afterSeq || post.agent === member.name) continue
      const decorated = this.board.decorateMessage(post)
      if (this.concerns(member, decorated, options)) {
        out.push(decorated)
      }
    }
    return out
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
    const sinceSeq = Number(options.since)
    if (!Number.isFinite(sinceSeq) || sinceSeq < 0) {
      throw new Error('swarm_wait requires since: the highest board sequence number you have read')
    }
    const mentionsOnly = options.mentionsOnly !== false

    const behind: DecoratedBoardMessage[] = []
    for (const post of this.board.posts()) {
      if (post.seq <= member.last_read_seq || post.seq > sinceSeq || post.agent === member.name) {
        continue
      }
      const decorated = this.board.decorateMessage(post)
      if (this.concerns(member, decorated, { mentionsOnly: true })) {
        behind.push(decorated)
      }
    }
    const firstBehind = behind[0]
    if (firstBehind !== undefined) {
      this.cancelPendingTimer(name)
      this.board.markParkBlocked(name, sinceSeq)
      this.board.updateMember(name, {
        status: 'waiting',
        wake_mode: 'working',
        wait_since: 0,
      })
      return {
        parked: false,
        blocked: true,
        reason: 'unread_before_since',
        messages: behind,
        note: `Unread #${String(firstBehind.seq)} calls on you and is not below since #${String(sinceSeq)}; read on from it with since=${String(firstBehind.seq)} until you reach the head before you swarm_wait.`,
      }
    }

    const already = this.unreadFor(member, sinceSeq, { mentionsOnly })
    if (already.length > 0) {
      this.cancelPendingTimer(name)
      this.board.updateMember(name, {
        status: 'working',
        wake_mode: 'working',
        wait_since: 0,
      })
      return {
        parked: false,
        blocked: false,
        reason: 'unread',
        messages: already,
      }
    }

    this.board.updateMember(name, {
      status: 'waiting',
      wake_mode: mentionsOnly ? 'mentions' : 'anything',
      wait_since: sinceSeq,
      paused: false,
    })
    return { parked: true, since: sinceSeq, mentionsOnly }
  }

  evaluatePost(msg: DecoratedBoardMessage): void {
    if (this.closed) return
    for (const member of this.board.allMembers()) {
      if (this.isWakeBlocked(member)) continue
      if (member.name === msg.agent) {
        this.board.markRead(member.name, Math.max(member.last_read_seq, msg.seq))
        continue
      }

      const paused = this.board.isPaused(member)
      const parked = member.wake_mode !== 'working' && !paused
      if (paused) {
        if (msg.agent === 'system' && /\[quota\]/.test(msg.text)) continue
        const ch = msg.channel
        const visible =
          ch === 'main' ||
          seesAllChannels(member) ||
          member.channels.map((entry) => entry.toLowerCase()).includes(ch.toLowerCase())
        if (visible && msg.seq > member.wait_since) {
          this.scheduleWake(member.name, { reason: 'board_moved', triggerSeq: msg.seq })
        }
        continue
      }

      if (!parked) continue

      const mentionsOnly = member.wake_mode !== 'anything'
      if (!this.concerns(member, msg, { mentionsOnly })) continue

      const waitSince = member.wait_since
      if (msg.seq > waitSince) {
        this.scheduleWake(member.name, {
          reason: member.wake_mode === 'anything' ? 'anything' : 'mention',
          triggerSeq: msg.seq,
        })
      } else if (msg.seq > member.last_read_seq) {
        this.logger.warn(
          `native swarm: swarm ${this.swarmId}: #${String(msg.seq)} by ${JSON.stringify(msg.agent)} mentions parked member ${JSON.stringify(member.name)} (wake=${member.wake_mode}, wait_since=${String(waitSince)}, last_read=${String(member.last_read_seq)}) but rings no doorbell`,
        )
      }
    }
  }

  scheduleWake(name: string, context: WakeContext): void {
    if (this.closed) return
    const member = this.board.member(name)
    if (member === null || this.isWakeBlocked(member)) return
    const delayMs = member.role === 'coordinator' ? this.coordinatorCoalesceMs : 0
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

  async wake(
    name: string,
    context: { readonly reason?: string; readonly triggerSeq?: number | null } = {},
  ): Promise<WakeDelivery | null> {
    const member = this.board.member(name)
    if (member === null || this.isWakeBlocked(member)) return null
    this.cancelPendingTimer(name)
    const wakeReason = member.status === 'stopped' ? 'revive' : (context.reason ?? 'mention')
    const messages = this.unreadFor(member, Math.max(member.last_read_seq, 0), {
      mentionsOnly: false,
    })
    const lastMessage = messages[messages.length - 1]
    if (lastMessage !== undefined) {
      this.board.markSeen(name, lastMessage.seq)
    }
    this.board.updateMember(name, {
      status: 'working',
      wake_mode: 'working',
      wait_since: 0,
      paused: false,
    })
    const delivery = this.buildDelivery(member, messages, {
      reason: wakeReason,
      triggerSeq: context.triggerSeq ?? null,
    })
    try {
      await this.onWake?.(member, delivery)
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error)
      this.logger.error(`wake ${name} failed: ${text}`)
    }
    return delivery
  }

  buildDelivery(
    member: SwarmMemberRecord,
    messages: readonly DecoratedBoardMessage[],
    context: WakeContext,
  ): WakeDelivery {
    const seqs = messages.map((msg) => msg.seq)
    let header: string
    const firstMsg = messages[0]
    const lastMsg = messages[messages.length - 1]
    if (firstMsg === undefined || lastMsg === undefined) {
      header = 'The swarm board moved, but no post concerns you.'
    } else if (messages.length === 1) {
      header = `1 message from ${firstMsg.agent} (#${String(firstMsg.seq)})`
    } else {
      const senders = [...new Set(messages.map((msg) => msg.agent))]
      header = `${String(messages.length)} messages from ${senders.join(', ')} (#${String(firstMsg.seq)}\u2013#${String(lastMsg.seq)})`
    }
    const body = messages
      .map(
        (msg) =>
          `**#${String(msg.seq)} @${msg.agent}**${msg.channel !== 'main' ? ` [#${msg.channel}]` : ''}: ${msg.text}`,
      )
      .join('\n\n')
    const lines = [
      `[board] ${header}`,
      context.reason === 'anything' ? '(wake mode: anything)' : '(wake mode: mentions)',
      context.triggerSeq !== null ? `trigger: #${String(context.triggerSeq)}` : '',
      messages.length > 0 ? 'You still get every message since your cursor; nothing is lost.' : '',
      '',
      body,
      '',
      `Cursor: you have read up to #${String(member.last_read_seq)}. Use read_board{since:${String(member.last_read_seq)}} to page, then swarm_wait{since:<last seq you read>} when you are done.`,
    ].filter((line, index, arr) => {
      if (line.length > 0) return true
      return index > 0 && arr[index - 1] !== ''
    })

    return {
      text: lines.join('\n'),
      messages,
      reason: context.reason,
      triggerSeq: context.triggerSeq,
      seqs,
    }
  }

  checkStop(name: string): StopCheckResult {
    const member = this.board.member(name)
    if (member === null || member.killed || member.finished) {
      return { allow: true }
    }
    const unread = this.unreadMentions(member)
    const firstUnread = unread[0]
    if (firstUnread === undefined) {
      return { allow: true }
    }
    this.board.markParkBlocked(name, firstUnread.seq)
    return {
      allow: false,
      unread,
      note: `Unread #${String(firstUnread.seq)} calls on you and is not on this page; read on from it with since=${String(firstUnread.seq)} until you reach the head before you swarm_wait.`,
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
    const guard = this.checkStop(name)
    if (!guard.allow) {
      const lastUnread = guard.unread[guard.unread.length - 1]
      await this.wake(name, {
        reason: 'park_guard',
        triggerSeq: lastUnread?.seq ?? null,
      })
      return {
        action: 'woke',
        blocked: true,
        messages: guard.unread,
        note: guard.note,
      }
    }
    const unread = this.unreadFor(member, Math.max(member.last_read_seq, 0), {
      mentionsOnly: false,
    })
    const lastUnread = unread[unread.length - 1]
    if (lastUnread !== undefined) {
      await this.wake(name, {
        reason: 'turn_end',
        triggerSeq: lastUnread.seq,
      })
      return { action: 'woke', messages: unread }
    }
    this.board.updateMember(name, {
      status: 'waiting',
      wake_mode: 'mentions',
      wait_since: member.last_read_seq > 0 ? member.last_read_seq : this.board.head,
      paused: false,
    })
    return { action: 'parked' }
  }

  private isWakeBlocked(member: SwarmMemberRecord): boolean {
    if (member.killed || member.finished) return true
    return this.board.finished && member.role !== 'narrator'
  }

  private async flushScheduledWake(name: string, context: WakeContext): Promise<void> {
    this.pending.delete(name)
    if (this.closed) return
    const current = this.board.member(name)
    if (current === null || this.isWakeBlocked(current)) return
    if (current.status === 'working' && current.wake_mode === 'working') return
    await this.wake(name, context)
  }
}
