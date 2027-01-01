import type { Board } from '@host/board'
import {
  deriveMemberState,
  isMemberWakeBlocked,
  listensToBoardActivity,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import { buildWakeDeliveryNotice, collectUnreadMessages, resolveWakeReason } from './delivery.ts'
import type { WakeDelivery, WakeRequest } from './types.ts'

export function pendingNotifications(
  board: Board,
  member: SwarmMemberRecord,
  messages: readonly DecoratedBoardMessage[],
  excluded?: ReadonlySet<number>,
): readonly DecoratedBoardMessage[] {
  const notified = new Set(member.notified_seqs)
  return messages.filter(({ seq }) => {
    if (notified.has(seq) || excluded?.has(seq)) return false
    const receipt = board.deliveryDetail(seq).recipients.find((r) => r.recipient === member.name)
    if (receipt?.status === 'suppressed')
      return receipt.reason === 'manual_pause' && !member.manual_pause
    return receipt?.status !== 'admitted'
  })
}

export interface WakePlan {
  readonly delivery: WakeDelivery
  readonly triggerSeqs: readonly number[]
}

export function planWake(
  board: Board,
  before: SwarmMemberRecord,
  request: WakeRequest,
  excluded: ReadonlySet<number>,
  deliveryId: string,
  head: number,
): WakePlan | null {
  const current = board.member(before.name)
  if (!current || isMemberWakeBlocked(current, board.finished)) return null
  const messages = pendingNotifications(
    board,
    current,
    collectUnreadMessages(board, before, current.last_read_seq, {
      mentionsOnly: false,
      maxSeq: head,
      includeCoordinatorUserTells: true,
    }),
    excluded,
  )
  const triggerSeqs: number[] = []
  if (request.reason === 'quota_pause') {
    const paused = request.pausedMember
    if (
      board.finished ||
      board.member(paused.name) !== paused ||
      !paused.paused ||
      isMemberWakeBlocked(paused, board.finished) ||
      deriveMemberState(before) === 'stopped'
    )
      return null
  } else {
    const candidates = new Set(request.triggerSeqs)
    const mentionsOnly = !listensToBoardActivity(before)
    for (const message of messages) {
      if (!candidates.has(message.seq)) continue
      if (
        message.seq <= before.wait_since &&
        request.reason !== 'park_guard' &&
        !board.hasDeferredRead(message.seq, before.name)
      )
        continue
      if (mentionsOnly && !board.concerns(before, message, { mentionsOnly })) continue
      triggerSeqs.push(message.seq)
    }
    if (!triggerSeqs.length) return null
  }
  const delivery = buildWakeDeliveryNotice(current, messages, {
    reason: resolveWakeReason(before, request.reason),
    triggerSeq: triggerSeqs.at(-1) ?? null,
    deliveryId,
    ...(request.reason === 'quota_pause' ? { pausedMember: request.pausedMember } : {}),
  })
  return { delivery, triggerSeqs }
}
