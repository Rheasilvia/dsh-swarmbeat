import type { Board } from '@host/board'
import { deriveMemberState, type DecoratedBoardMessage, type SwarmMemberRecord } from '@shared'
import type { WakeContext, WakeDelivery } from './types.ts'

export function resolveWakeReason(member: SwarmMemberRecord, fallbackReason = 'mention'): string {
  return deriveMemberState(member) === 'stopped' ? 'revive' : fallbackReason
}

export function collectUnreadMessages(
  board: Board,
  member: SwarmMemberRecord,
  afterSeq: number,
  options: { readonly mentionsOnly?: boolean; readonly maxSeq?: number } = {},
): readonly DecoratedBoardMessage[] {
  const out: DecoratedBoardMessage[] = []
  const concernOptions =
    options.mentionsOnly !== undefined ? { mentionsOnly: options.mentionsOnly } : {}
  for (const post of board.posts()) {
    if (
      (post.seq <= afterSeq && !board.hasDeferredRead(post.seq, member.name)) ||
      post.agent === member.name
    )
      continue
    if (options.maxSeq !== undefined && post.seq > options.maxSeq) continue
    const decorated = board.decorateMessage(post)
    if (board.concerns(member, decorated, concernOptions)) {
      out.push(decorated)
    }
  }
  return out
}

export function buildWakeDeliveryNotice(
  member: SwarmMemberRecord,
  messages: readonly DecoratedBoardMessage[],
  context: WakeContext,
): WakeDelivery {
  const seqs = messages.map((msg) => msg.seq)
  const quotaNotice =
    context.reason === 'quota_pause' && context.pausedMember !== undefined
      ? `@${context.pausedMember.name} paused on quota (${context.pausedMember.model}). Switch its model with swarm{action:"model", name:${JSON.stringify(context.pausedMember.name)}} or post to it; it will not restart on its own.`
      : ''
  let header: string
  const firstMsg = messages[0]
  const lastMsg = messages[messages.length - 1]
  if (firstMsg === undefined || lastMsg === undefined) {
    header =
      quotaNotice.length > 0 ? quotaNotice : 'The swarm board moved, but no post concerns you.'
  } else if (messages.length === 1) {
    header = `1 message from ${firstMsg.agent} (#${String(firstMsg.seq)})`
  } else {
    const senders = [...new Set(messages.map((msg) => msg.agent))]
    header = `${String(messages.length)} messages from ${senders.join(', ')} (#${String(firstMsg.seq)}\u2013#${String(lastMsg.seq)})`
  }
  const messageLines = messages.map(
    (msg) =>
      `**#${String(msg.seq)} @${msg.agent}**${msg.channel !== 'main' ? ` [#${msg.channel}]` : ''}: ${msg.text}`,
  )
  const body =
    quotaNotice.length > 0 && messages.length > 0
      ? [quotaNotice, ...messageLines].join('\n\n')
      : messageLines.join('\n\n')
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
