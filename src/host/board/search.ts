import {
  addressesMember,
  matchGroupMembers,
  parseMentions,
  type BoardPostKind,
  type BoardSearchDirection,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import type { BoardReceiptStore } from './receipts.ts'
import type { BoardReadView, ReadBoardOptions } from './types.ts'

export interface ValidatedSearchFilter {
  readonly active: boolean
  readonly member: string | null
  readonly direction: BoardSearchDirection
  readonly kind: BoardPostKind | null
  readonly taskId: string | null
  readonly threadId: string | null
  readonly query: string | null
}

export function validateReadBoardFilters(options: ReadBoardOptions): ValidatedSearchFilter {
  const rawMember =
    typeof options.member === 'string' ? options.member.trim().replace(/^@/u, '').toLowerCase() : ''
  const member = rawMember.length > 0 ? rawMember : null
  if (options.direction !== undefined && member === null) {
    throw new Error('read_board direction requires member')
  }
  const direction: BoardSearchDirection = options.direction ?? 'either'
  const rawKind = typeof options.kind === 'string' ? options.kind.trim().toLowerCase() : ''
  const kind = rawKind.length > 0 ? (rawKind as BoardPostKind) : null
  const rawTaskId = typeof options.task_id === 'string' ? options.task_id.trim() : ''
  const taskId = rawTaskId.length > 0 ? rawTaskId : null
  const rawThreadId = typeof options.thread_id === 'string' ? options.thread_id.trim() : ''
  const threadId = rawThreadId.length > 0 ? rawThreadId : null
  const rawQuery = typeof options.query === 'string' ? options.query.trim().toLowerCase() : ''
  const query = rawQuery.length > 0 ? rawQuery : null
  const active =
    member !== null || kind !== null || taskId !== null || threadId !== null || query !== null
  return { active, member, direction, kind, taskId, threadId, query }
}

export function expandMessageRecipients(
  state: BoardReadView,
  msg: DecoratedBoardMessage,
  receiptStore?: BoardReceiptStore,
): { readonly recipients: ReadonlySet<string>; readonly targetingIncomplete: boolean } {
  const recorded = receiptStore?.getResolvedTargets(msg.seq)
  if (recorded !== null && recorded !== undefined) {
    return { recipients: new Set(recorded), targetingIncomplete: false }
  }
  const recipients = new Set<string>()
  const memberNames = [...state.membersMap.keys()]
  for (const token of msg.mentions) {
    const lower = token.toLowerCase()
    if (state.membersMap.has(lower)) {
      recipients.add(lower)
    } else {
      for (const matched of matchGroupMembers(lower, memberNames)) {
        recipients.add(matched.toLowerCase())
      }
    }
  }
  for (const via of msg.via_channel ?? []) {
    recipients.add(via.toLowerCase())
  }
  if (msg.all === true) {
    for (const member of state.membersMap.values()) {
      if (!member.killed && member.name !== msg.agent) {
        recipients.add(member.name)
      }
    }
  }
  return { recipients, targetingIncomplete: true }
}

export function matchesBoardSearchFilter(
  state: BoardReadView,
  msg: DecoratedBoardMessage,
  filter: ValidatedSearchFilter,
  receiptStore?: BoardReceiptStore,
): boolean {
  if (!filter.active) return true
  if (filter.kind !== null && msg.kind !== filter.kind) return false
  if (filter.taskId !== null && msg.task_id !== filter.taskId) return false
  if (filter.threadId !== null && msg.thread_id !== filter.threadId) return false
  if (filter.query !== null) {
    const seqToken = `#${String(msg.seq)}`
    const hay = `${msg.text}\n${msg.agent}\n${seqToken}`.toLowerCase()
    if (!hay.includes(filter.query)) return false
  }
  if (filter.member !== null) {
    const target = filter.member
    const isAuthor = msg.agent.toLowerCase() === target
    if (filter.direction === 'authored') return isAuthor
    const expanded = expandMessageRecipients(state, msg, receiptStore)
    let isAddressed = expanded.recipients.has(target)
    if (!isAddressed && expanded.targetingIncomplete) {
      const targetMember: SwarmMemberRecord | undefined = state.membersMap.get(target)
      if (targetMember !== undefined && targetMember.name !== msg.agent) {
        const parsed = parseMentions(msg.text, {
          roster: state.membersMap.keys(),
          channels: state.channelsMap.keys(),
          acceptUnknownChannels: true,
        })
        isAddressed = addressesMember(parsed, targetMember)
      }
    }
    if (filter.direction === 'addressed') return isAddressed
    return isAuthor || isAddressed
  }
  return true
}
