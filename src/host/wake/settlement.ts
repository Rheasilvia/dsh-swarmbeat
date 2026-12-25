import type { Board } from '@host/board'
import {
  deriveMemberState,
  isNarratorMember,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import type {
  ParkOptions,
  ParkResult,
  SettleTurnOptions,
  SettleTurnResult,
  StopCheckResult,
  WakeDelivery,
} from './types.ts'

export interface WakeSettlementDeps {
  readonly board: Board
  readonly unreadFor: (
    member: SwarmMemberRecord,
    afterSeq: number,
    options?: { readonly mentionsOnly?: boolean; readonly maxSeq?: number },
  ) => readonly DecoratedBoardMessage[]
  readonly handedOffSeqs?: (member: SwarmMemberRecord) => ReadonlySet<number>
  readonly cancelPendingTimer: (name: string) => void
  readonly wake: (
    name: string,
    context?: {
      readonly reason?: string
      readonly triggerSeq?: number | null
      readonly excludeSeqs?: ReadonlySet<number>
    },
  ) => Promise<WakeDelivery | null>
}

function parkGuardNote(member: SwarmMemberRecord, firstUnread: DecoratedBoardMessage): string {
  return `Unread #${String(firstUnread.seq)} calls on you. Read it with read_board{seqs:[${String(firstUnread.seq)}]} or page with since=${String(Math.min(member.last_read_seq, firstUnread.seq - 1))} before you swarm_wait.`
}

export function parkMember(
  deps: WakeSettlementDeps,
  name: string,
  options: ParkOptions,
): ParkResult {
  const member = deps.board.member(name)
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
  const bypassWaitCheck = options.bypassWaitCheck === true

  const behind = bypassWaitCheck
    ? []
    : deps.unreadFor(member, lastReadSeq, {
        mentionsOnly: true,
        maxSeq: sinceSeq,
      })
  const firstBehind = behind[0]
  if (firstBehind !== undefined) {
    deps.cancelPendingTimer(member.name)
    deps.board.markParkBlocked(member.name, sinceSeq)
    deps.board.transitionMember(member.name, { type: 'block_park' })
    return {
      parked: false,
      blocked: true,
      reason: 'unread_before_since',
      messages: behind,
      note: parkGuardNote(member, firstBehind),
    }
  }

  const already = bypassWaitCheck ? [] : deps.unreadFor(member, sinceSeq, { mentionsOnly })
  if (already.length > 0) {
    deps.cancelPendingTimer(member.name)
    deps.board.transitionMember(member.name, { type: 'resume_working' })
    return {
      parked: false,
      blocked: false,
      reason: 'unread',
      messages: already,
    }
  }

  deps.cancelPendingTimer(member.name)
  deps.board.transitionMember(member.name, { type: 'park', since: sinceSeq, mentionsOnly })
  return { parked: true, since: sinceSeq, mentionsOnly }
}

export function checkMemberStop(deps: WakeSettlementDeps, name: string): StopCheckResult {
  const member = deps.board.member(name)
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
  const excluded = deps.handedOffSeqs?.(member)
  const unread = deps
    .unreadFor(member, Math.max(member.last_read_seq, 0), {
      mentionsOnly: true,
      ...(maxSeq !== undefined ? { maxSeq } : {}),
    })
    .filter((post) => !excluded?.has(post.seq))
  const firstUnread = unread[0]
  if (firstUnread === undefined) {
    return { allow: true }
  }
  deps.board.markParkBlocked(member.name, firstUnread.seq)
  return {
    allow: false,
    unread,
    note: parkGuardNote(member, firstUnread),
  }
}

async function wakeTurnMessages(
  deps: WakeSettlementDeps,
  name: string,
  messages: readonly DecoratedBoardMessage[],
  reason: string,
  excludeSeqs?: ReadonlySet<number>,
): Promise<SettleTurnResult> {
  const last = messages[messages.length - 1]
  if (last !== undefined) {
    const delivered = await deps.wake(name, {
      reason,
      triggerSeq: last.seq,
      ...(excludeSeqs !== undefined && excludeSeqs.size > 0 ? { excludeSeqs } : {}),
    })
    if (!delivered) return { action: 'none' }
  }
  return { action: 'woke', messages }
}

export async function settleMemberAfterTurn(
  deps: WakeSettlementDeps,
  name: string,
  options: SettleTurnOptions = {},
): Promise<SettleTurnResult> {
  const member = deps.board.member(name)
  if (member === null || member.killed || options.finished === true) {
    return { action: 'none' }
  }
  if (member.paused || member.phase === 'failed') {
    return { action: 'none' }
  }
  if (options.bypassParkGuard === true) {
    if (deriveMemberState(member) !== 'waiting' || member.wake_mode === 'working') {
      deps.board.transitionMember(member.name, {
        type: 'park',
        since: member.last_read_seq > 0 ? member.last_read_seq : deps.board.head,
        mentionsOnly: !isNarratorMember(member),
      })
    }
    return { action: 'parked', bypassed: true }
  }
  if (options.boardToolsLocked !== true) {
    const guard = checkMemberStop(deps, member.name)
    if (!guard.allow) {
      const lastUnread = guard.unread[guard.unread.length - 1]
      const delivered = await deps.wake(member.name, {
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
  }
  if (options.deferredPark === true) {
    deps.board.transitionMember(member.name, {
      type: 'park',
      since: member.last_read_seq > 0 ? member.last_read_seq : deps.board.head,
      mentionsOnly: options.deferredMentionsOnly !== false,
    })
    return { action: 'parked' }
  }
  const excluded = deps.handedOffSeqs?.(member)
  if (deriveMemberState(member) === 'waiting' && member.wake_mode !== 'working') {
    const mentionsOnly = member.wake_mode !== 'anything'
    const pendingAfterWait = deps
      .unreadFor(member, member.wait_since, { mentionsOnly })
      .filter((post) => !excluded?.has(post.seq))
    if (pendingAfterWait.length > 0) {
      return wakeTurnMessages(
        deps,
        member.name,
        pendingAfterWait,
        mentionsOnly ? 'mention' : 'anything',
        excluded,
      )
    }
    return { action: 'parked' }
  }
  const unread = deps
    .unreadFor(member, Math.max(member.last_read_seq, 0), {
      mentionsOnly: false,
    })
    .filter((post) => !excluded?.has(post.seq))
  const notified = new Set(member.notified_seqs)
  if (unread.some((post) => !notified.has(post.seq))) {
    return wakeTurnMessages(deps, member.name, unread, 'turn_end', excluded)
  }
  deps.board.transitionMember(member.name, {
    type: 'park',
    since: member.last_read_seq > 0 ? member.last_read_seq : deps.board.head,
    mentionsOnly: !isNarratorMember(member),
  })
  return { action: 'parked' }
}
