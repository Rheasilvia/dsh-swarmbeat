import {
  matchGroupMembers,
  type BoardSearchDirection,
  type DecoratedBoardMessage,
  type SwarmMemberView,
  type SwarmProjectionSnapshot,
} from '@shared'
import { extractLeadingBoardStatusTag } from '@client/domain/board-wake-parser'
import {
  colorForBoardAgent,
  resolveBoardAuthorAppearance,
  type MemberDisplayRole,
} from '@client/domain/member-display'

const LONG_CHAR_THRESHOLD = 320
const LONG_LINE_THRESHOLD = 6

export type BoardChannelFilter =
  { readonly kind: 'all' } | { readonly kind: 'channel'; readonly channel: string }

export type BoardQuickFilter =
  | { readonly kind: 'all' }
  | { readonly kind: 'milestones' }
  | { readonly kind: 'checkpoint' }
  | { readonly kind: 'done' }
  | { readonly kind: 'agent'; readonly agent: string }

export interface AnnotatedBoardMessage {
  readonly message: DecoratedBoardMessage
  readonly statusTag: '[done]' | '[checkpoint]' | null
  readonly displayBody: string
  readonly collapsible: boolean
  readonly accent: string
  readonly displayRole: MemberDisplayRole | null
  readonly killed: boolean
  readonly lowerAgent: string
  readonly lowerText: string
  readonly seqToken: string
}

export interface BoardMessageFilterCriteria {
  readonly channel: BoardChannelFilter
  readonly quick: BoardQuickFilter
  readonly query: string
  readonly threadId?: string | null
  readonly memberDirection?: BoardSearchDirection
  readonly rosterNames?: readonly string[]
}

export function isQuickFilterEqual(left: BoardQuickFilter, right: BoardQuickFilter): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'agent' && right.kind === 'agent') {
    return left.agent.toLowerCase() === right.agent.toLowerCase()
  }
  return true
}

export function isLongBoardMessage(text: string): boolean {
  if (text.length > LONG_CHAR_THRESHOLD) return true
  let lines = 1
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\n') {
      lines += 1
      if (lines > LONG_LINE_THRESHOLD) return true
    }
  }
  return false
}

export function deriveBoardChannels(
  snapshot: SwarmProjectionSnapshot | null,
  messages: readonly DecoratedBoardMessage[],
): readonly string[] {
  const names = new Set<string>(['main'])
  if (snapshot !== null) {
    for (const ch of snapshot.channels) {
      names.add(ch.name)
    }
  }
  for (const msg of messages) {
    if (msg.channel.length > 0) names.add(msg.channel)
  }
  return [...names]
}

export function deriveBoardAuthors(
  messages: readonly DecoratedBoardMessage[],
  snapshot?: SwarmProjectionSnapshot | null,
): readonly string[] {
  const namesByLower = new Map<string, string>()
  for (const msg of messages) {
    const key = msg.agent.toLowerCase()
    if (!namesByLower.has(key)) namesByLower.set(key, msg.agent)
  }
  for (const m of snapshot?.members ?? []) {
    const key = m.name.toLowerCase()
    if (!namesByLower.has(key)) namesByLower.set(key, m.name)
  }
  return [...namesByLower.values()]
}

const EMPTY_ROSTER_MAP: ReadonlyMap<
  string,
  Pick<SwarmMemberView, 'name' | 'role' | 'killed'>
> = new Map()

export function annotateBoardMessages(
  messages: readonly DecoratedBoardMessage[],
  membersByLowerName: ReadonlyMap<
    string,
    Pick<SwarmMemberView, 'name' | 'role' | 'killed'>
  > = EMPTY_ROSTER_MAP,
): readonly AnnotatedBoardMessage[] {
  return messages.map((message) => {
    const extracted = extractLeadingBoardStatusTag(message.text)
    const displayBody = extracted.body.length > 0 ? extracted.body : message.text
    const isSystem = message.agent.trim().toLowerCase() === 'system'
    const appearance = isSystem
      ? { displayRole: null, killed: false }
      : resolveBoardAuthorAppearance(message.agent, membersByLowerName)
    return {
      message,
      statusTag: extracted.statusTag,
      displayBody,
      collapsible: isLongBoardMessage(message.text),
      accent: colorForBoardAgent(message.agent),
      displayRole: appearance.displayRole,
      killed: appearance.killed,
      lowerAgent: message.agent.toLowerCase(),
      lowerText: message.text.toLowerCase(),
      seqToken: `#${String(message.seq)}`,
    }
  })
}

export function filterBoardMessages(
  annotated: readonly AnnotatedBoardMessage[],
  criteria: BoardMessageFilterCriteria,
): readonly AnnotatedBoardMessage[] {
  const needle = criteria.query.trim().toLowerCase()
  const targetAgentLower =
    criteria.quick.kind === 'agent' ? criteria.quick.agent.toLowerCase() : null
  const direction: BoardSearchDirection = criteria.memberDirection ?? 'authored'
  const roster = criteria.rosterNames ?? []

  return annotated.filter((item) => {
    if (criteria.threadId != null && item.message.thread_id !== criteria.threadId) {
      return false
    }
    if (criteria.channel.kind === 'channel' && item.message.channel !== criteria.channel.channel) {
      return false
    }
    if (
      criteria.quick.kind === 'milestones' &&
      item.message.agent !== 'system' &&
      item.statusTag === null
    ) {
      return false
    }
    if (criteria.quick.kind === 'checkpoint' && item.statusTag !== '[checkpoint]') {
      return false
    }
    if (criteria.quick.kind === 'done' && item.statusTag !== '[done]') {
      return false
    }
    if (targetAgentLower !== null) {
      const isAuthor = item.lowerAgent === targetAgentLower
      if (direction === 'authored') {
        if (!isAuthor) return false
      } else {
        const msg = item.message
        const direct =
          msg.addressed_members !== undefined
            ? msg.addressed_members.some((m) => m.toLowerCase() === targetAgentLower)
            : msg.mentions.some((m) => {
                const lm = m.toLowerCase()
                if (lm === targetAgentLower) return true
                return (
                  roster.length > 0 &&
                  matchGroupMembers(lm, roster).some((g) => g.toLowerCase() === targetAgentLower)
                )
              }) ||
              (msg.via_channel?.some((m) => m.toLowerCase() === targetAgentLower) ?? false) ||
              (msg.all === true && !isAuthor)
        if (direction === 'addressed' && !direct) return false
        if (direction === 'either' && !isAuthor && !direct) return false
      }
    }
    if (needle.length === 0) return true
    return (
      item.lowerText.includes(needle) ||
      item.lowerAgent.includes(needle) ||
      item.seqToken.includes(needle)
    )
  })
}

export function buildLatestPostByAgentMap(
  messages: readonly DecoratedBoardMessage[],
): ReadonlyMap<string, DecoratedBoardMessage> {
  const map = new Map<string, DecoratedBoardMessage>()
  for (const msg of messages) {
    map.set(msg.agent.toLowerCase(), msg)
  }
  return map
}
