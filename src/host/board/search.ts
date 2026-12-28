import {
  addressesMember,
  matchGroupMembers,
  type BoardPostKind,
  type BoardSearchDirection,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'
import type { BoardReceiptStore } from './messaging/receipts.ts'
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
  const norm = (v: unknown, lower = false): string | null => {
    const s = typeof v === 'string' ? v.trim() : ''
    return s.length > 0 ? (lower ? s.toLowerCase() : s) : null
  }
  const member = norm(
    typeof options.member === 'string' ? options.member.trim().replace(/^@/u, '') : '',
    true,
  )
  if (options.direction !== undefined && member === null) {
    throw new Error('read_board direction requires member')
  }
  const direction: BoardSearchDirection = options.direction ?? 'either'
  const kind = norm(options.kind, true) as BoardPostKind | null
  const taskId = norm(options.task_id)
  const threadId = norm(options.thread_id)
  const query = norm(options.query, true)
  const active =
    member !== null || kind !== null || taskId !== null || threadId !== null || query !== null
  return { active, member, direction, kind, taskId, threadId, query }
}

export function collectAddressedMembers(
  membersMap: ReadonlyMap<
    string,
    { readonly name: string; readonly killed: boolean; readonly retired?: boolean }
  >,
  msg: Pick<DecoratedBoardMessage, 'agent' | 'mentions' | 'via_channel' | 'all'>,
  options?: { readonly excludeRetired?: boolean; readonly excludeAuthor?: boolean },
): Set<string> {
  const recipients = new Set<string>()
  const memberNames = [...membersMap.keys()]
  for (const token of msg.mentions) {
    const lower = token.toLowerCase()
    if (membersMap.has(lower)) {
      recipients.add(lower)
    } else {
      for (const matched of matchGroupMembers(lower, memberNames)) {
        recipients.add(matched.toLowerCase())
      }
    }
  }
  for (const via of msg.via_channel ?? []) recipients.add(via.toLowerCase())
  if (msg.all === true) {
    for (const member of membersMap.values()) {
      if (
        !member.killed &&
        (!options?.excludeRetired || member.retired !== true) &&
        member.name !== msg.agent
      ) {
        recipients.add(member.name)
      }
    }
  }
  if (options?.excludeAuthor) recipients.delete(msg.agent.toLowerCase())
  return recipients
}

export function expandMessageRecipients(
  state: BoardReadView,
  msg: DecoratedBoardMessage,
  receiptStore?: BoardReceiptStore,
): { readonly recipients: ReadonlySet<string>; readonly targetingIncomplete: boolean } {
  const recorded = msg.addressed_members ?? receiptStore?.getResolvedTargets(msg.seq)
  if (recorded !== null && recorded !== undefined) {
    return { recipients: new Set(recorded), targetingIncomplete: false }
  }
  return {
    recipients: collectAddressedMembers(state.membersMap, msg),
    targetingIncomplete: true,
  }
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
        isAddressed = addressesMember({ names: msg.mentions, all: msg.all === true }, targetMember)
      }
    }
    if (filter.direction === 'addressed') return isAddressed
    return isAuthor || isAddressed
  }
  return true
}
