import type { Board } from '@host/board'
import {
  deriveMemberState,
  isCoordinatorMember,
  isUserTellPost,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import type { WakeContext, WakeDelivery } from './types.ts'

const PER_POST_MAX_UNITS = 900
const NOTICE_MAX_UNITS = 3500
const SINGLE_POST_MAX_JSON_BYTES = 840

export function sliceSafeUtf16(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return ''
  if (text.length <= maxUnits) return text
  return text.slice(0, maxUnits).replace(/[\uD800-\uDBFF]$/u, '')
}

function jsonUtf8Bytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), 'utf8')
}

export function fitUtf8JsonSlice(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (jsonUtf8Bytes(text) <= maxBytes) return text
  let lo = 0
  let hi = text.length
  let best = ''
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const candidate = sliceSafeUtf16(text, mid)
    if (jsonUtf8Bytes(candidate) <= maxBytes) {
      best = candidate
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

function formatWakeLines(
  member: SwarmMemberRecord,
  header: string,
  context: WakeContext,
  body: string,
  hasMessages: boolean,
): string {
  return [
    `[board] ${header}`,
    context.reason === 'anything' ? '(wake mode: anything)' : '(wake mode: mentions)',
    context.triggerSeq !== null ? `trigger: #${String(context.triggerSeq)}` : '',
    hasMessages ? 'You still get every message since your cursor; nothing is lost.' : '',
    '',
    body,
    '',
    `Cursor: you have read up to #${String(member.last_read_seq)}. Use read_board{since:${String(member.last_read_seq)}} to page, then swarm_wait{since:<last seq you read>} when you are done.`,
  ]
    .filter((line, index, arr) => line.length > 0 || (index > 0 && arr[index - 1] !== ''))
    .join('\n')
}

export function resolveWakeReason(member: SwarmMemberRecord, fallbackReason = 'mention'): string {
  return deriveMemberState(member) === 'stopped' ? 'revive' : fallbackReason
}

export function collectUnreadMessages(
  board: Board,
  member: SwarmMemberRecord,
  afterSeq: number,
  options: {
    readonly mentionsOnly?: boolean
    readonly maxSeq?: number
    readonly includeCoordinatorUserTells?: boolean
  } = {},
): readonly DecoratedBoardMessage[] {
  const out: DecoratedBoardMessage[] = []
  const concernOptions =
    options.mentionsOnly !== undefined ? { mentionsOnly: options.mentionsOnly } : {}
  for (const post of board.posts()) {
    if (!board.isUnread(post.seq, member.name, afterSeq)) continue
    const userTellForCoordinator =
      options.includeCoordinatorUserTells === true &&
      isCoordinatorMember(member) &&
      isUserTellPost(post)
    if (post.agent === member.name && !userTellForCoordinator) continue
    if (options.maxSeq !== undefined && post.seq > options.maxSeq) continue
    const decorated = board.decorateMessage(post)
    if (userTellForCoordinator || board.concerns(member, decorated, concernOptions)) {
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
  const omittedSeqs: number[] = []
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

  const messageLines: string[] = []
  const isSingle = messages.length === 1
  const quotaPrefix = quotaNotice.length > 0 ? `${quotaNotice}\n\n` : ''
  let remaining = NOTICE_MAX_UNITS
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    const prefix = `**#${String(msg.seq)} @${msg.agent}**${msg.channel !== 'main' ? ` [#${msg.channel}]` : ''}: `
    const locator = `[omitted, read_board with seqs=[${String(msg.seq)}]]`
    const suffix = `\u2026 ${locator}`
    if (isSingle) {
      const fullLine = `${prefix}${msg.text}`
      if (
        msg.text.length <= PER_POST_MAX_UNITS &&
        jsonUtf8Bytes(
          formatWakeLines(member, header, context, `${quotaPrefix}${fullLine}`, true),
        ) <= SINGLE_POST_MAX_JSON_BYTES
      ) {
        messageLines.push(fullLine)
      } else {
        omittedSeqs.push(msg.seq)
        const shellBytes = jsonUtf8Bytes(
          formatWakeLines(member, header, context, `${quotaPrefix}${prefix}${suffix}`, true),
        )
        const budget = SINGLE_POST_MAX_JSON_BYTES - shellBytes
        const excerpt =
          budget >= 24 ? fitUtf8JsonSlice(sliceSafeUtf16(msg.text, PER_POST_MAX_UNITS), budget) : ''
        messageLines.push(
          excerpt.length > 0 ? `${prefix}${excerpt}${suffix}` : `${prefix}${locator}`,
        )
      }
      break
    }
    const limit = Math.min(PER_POST_MAX_UNITS, remaining - prefix.length - suffix.length)
    if (limit < 80) {
      const trailing = messages.slice(i)
      for (const omitted of trailing) omittedSeqs.push(omitted.seq)
      const range =
        trailing.length === 1
          ? `#${String(msg.seq)}`
          : `#${String(msg.seq)}\u2013#${String(trailing.at(-1)!.seq)}`
      messageLines.push(
        `Omitted posts: ${range}. Use read_board{since:${String(member.last_read_seq)}} or read_board{seqs:[${trailing.map((m) => String(m.seq)).join(',')}]} to read verbatim.`,
      )
      break
    }
    const fits = msg.text.length <= limit
    if (!fits) omittedSeqs.push(msg.seq)
    const line = fits
      ? `${prefix}${msg.text}`
      : `${prefix}${sliceSafeUtf16(msg.text, limit)}${suffix}`
    messageLines.push(line)
    remaining -= line.length + 2
  }

  const body =
    quotaNotice.length > 0 && messages.length > 0
      ? [quotaNotice, ...messageLines].join('\n\n')
      : messageLines.join('\n\n')

  return {
    text: formatWakeLines(member, header, context, body, messages.length > 0),
    messages,
    reason: context.reason,
    triggerSeq: context.triggerSeq,
    seqs,
    ...(context.deliveryId !== undefined ? { deliveryId: context.deliveryId } : {}),
    ...(omittedSeqs.length > 0 ? { omittedSeqs } : {}),
  }
}
