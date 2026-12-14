import {
  addressesChannel,
  addressesMember,
  deriveMemberState,
  formatMemberParkedOn,
  parseMentions,
  seesAllChannels,
  SWARM_DEFAULT_PAGE_BYTES,
  type BoardPostRecord,
  type DecoratedBoardMessage,
  type ParsedMentions,
  type SwarmMemberRecord,
  type SwarmMemberState,
} from '@shared'
import { fitMessages } from './fs-store.ts'
import {
  postsFromMessages,
  type BoardReadView,
  type ReadBoardOptions,
  type ReadBoardResult,
} from './types.ts'
import { channelsForMemberAt, isChannelActiveAt } from './channels.ts'

export function memberStateOf(member: SwarmMemberRecord | null | undefined): SwarmMemberState {
  return deriveMemberState(member)
}

export function memberParkedOn(member: SwarmMemberRecord | null | undefined): string {
  return formatMemberParkedOn(member)
}

export function decorateBoardMessage(
  state: BoardReadView,
  msg: BoardPostRecord,
): DecoratedBoardMessage {
  const { records, membersMap, channelsMap } = state
  const seq = Number(msg.seq) || 0
  const parsed = parseMentions(msg.text, {
    roster: [...membersMap.keys()],
    channels: channelsMap.keys(),
    acceptUnknownChannels: true,
  })
  const mentions = [...parsed.names]
  const channelMentions: string[] = []
  const viaSet = new Set<string>()
  for (const chName of parsed.channels) {
    if (!isChannelActiveAt(records, channelsMap, chName, seq)) continue
    channelMentions.push(chName)
    for (const member of membersMap.values()) {
      if (member.killed || member.name === msg.agent || mentions.includes(member.name)) {
        continue
      }
      if (seesAllChannels(member) || channelsForMemberAt(records, member, seq).includes(chName)) {
        viaSet.add(member.name)
      }
    }
  }
  return {
    seq: msg.seq,
    agent: msg.agent,
    text: msg.text,
    time: msg.time,
    channel: msg.channel ?? 'main',
    mentions,
    ...(parsed.all ? { all: true as const } : {}),
    ...(channelMentions.length > 0
      ? {
          channel_mentions: channelMentions,
          via_channel: [...viaSet],
        }
      : {}),
  }
}

export function visibleMessagesForMember(
  state: BoardReadView,
  memberOrName: SwarmMemberRecord | string,
  options: { readonly channel?: string | null } = {},
): readonly DecoratedBoardMessage[] {
  const { records, membersMap, channelsMap } = state
  const view = options.channel ?? ''
  const allPosts = postsFromMessages(records)
  if (view === '*') {
    return allPosts.map((msg) => decorateBoardMessage(state, msg))
  }
  if (view.length > 0) {
    const targetChannel = view.toLowerCase()
    return allPosts
      .filter((msg) => (msg.channel ?? 'main') === targetChannel)
      .map((msg) => decorateBoardMessage(state, msg))
  }
  const member =
    typeof memberOrName === 'string'
      ? (membersMap.get(memberOrName.toLowerCase()) ?? null)
      : memberOrName
  if (member === null) return []
  if (seesAllChannels(member)) {
    return allPosts.map((msg) => decorateBoardMessage(state, msg))
  }
  const parsedCache = new Map<number, ParsedMentions>()
  const memberNames = [...membersMap.keys()]
  return allPosts
    .filter((msg) => {
      const ch = msg.channel ?? 'main'
      if (ch === 'main' || msg.agent === member.name) return true
      const seq = Number(msg.seq) || 0
      const subscribed = new Set(channelsForMemberAt(records, member, seq))
      if (subscribed.has(ch)) return true
      let parsed = parsedCache.get(seq)
      if (parsed === undefined) {
        parsed = parseMentions(msg.text, {
          roster: memberNames,
          channels: channelsMap.keys(),
          acceptUnknownChannels: true,
        })
        parsedCache.set(seq, parsed)
      }
      if (addressesMember(parsed, member)) return true
      const activeParsed: ParsedMentions = {
        ...parsed,
        channels: parsed.channels.filter((chName) =>
          isChannelActiveAt(records, channelsMap, chName, seq),
        ),
      }
      return addressesChannel(activeParsed, { ...member, channels: [...subscribed] })
    })
    .map((msg) => decorateBoardMessage(state, msg))
}

export function messageConcernsMember(
  state: BoardReadView,
  member: SwarmMemberRecord | null | undefined,
  msg: BoardPostRecord | DecoratedBoardMessage | null | undefined,
  options: { readonly mentionsOnly?: boolean } = {},
): boolean {
  if (member === null || member === undefined || msg === null || msg === undefined) {
    return false
  }
  if (msg.agent === member.name) return false
  const mentionsOnly = options.mentionsOnly !== false
  const message = 'mentions' in msg ? msg : decorateBoardMessage(state, msg)
  if (addressesMember({ names: message.mentions, all: message.all === true }, member)) return true
  if (message.via_channel?.includes(member.name)) return true
  if (seesAllChannels(member)) {
    return !mentionsOnly
  }
  if (mentionsOnly) return false
  const ch = msg.channel ?? 'main'
  if (ch === 'main') return true
  return channelsForMemberAt(state.records, member, msg.seq).includes(ch)
}

function unreadMentionNote(unreadSeq: number, sinceSeq: number): string {
  return `Unread #${String(unreadSeq)} calls on you. Call read_board with since=${String(sinceSeq)} and no filters to catch up.`
}

function firstSkippedMention(
  state: BoardReadView,
  member: SwarmMemberRecord,
  messages: readonly DecoratedBoardMessage[],
  returned: readonly DecoratedBoardMessage[],
  tail: number,
): number | null {
  if (tail <= member.last_read_seq + 1) return null
  const included = new Set(returned.map((msg) => msg.seq))
  for (const message of messages) {
    if (message.seq >= tail) break
    if (message.seq <= member.last_read_seq || included.has(message.seq)) continue
    if (messageConcernsMember(state, member, message)) return message.seq
  }
  return null
}

function firstUnreadMention(
  state: BoardReadView,
  member: SwarmMemberRecord,
  messages: readonly DecoratedBoardMessage[],
): number | null {
  for (const message of messages) {
    if (message.seq <= member.last_read_seq) continue
    if (messageConcernsMember(state, member, message)) return message.seq
  }
  return null
}

export function readMemberBoard(
  state: BoardReadView,
  memberName: string,
  options: ReadBoardOptions,
  markRead: (name: string, seq: number) => void,
): ReadBoardResult {
  const member = state.membersMap.get(memberName.toLowerCase()) ?? null
  if (member === null) {
    throw new Error(`no swarm member named ${JSON.stringify(memberName)}`)
  }
  const channel = options.channel?.toLowerCase() ?? ''
  const messages = visibleMessagesForMember(state, member, { channel: channel ? '*' : null })
  const visible =
    channel && channel !== '*' ? messages.filter((msg) => msg.channel === channel) : messages
  const limit = Math.max(1, Number(options.limit) || 20)
  const maxBytes = options.maxBytes ?? SWARM_DEFAULT_PAGE_BYTES
  let chosen: readonly DecoratedBoardMessage[]

  if (Array.isArray(options.seqs)) {
    const wanted = new Set(options.seqs.map(Number))
    chosen = visible.filter((msg) => wanted.has(msg.seq))
  } else if (options.since !== null && options.since !== undefined) {
    const sinceSeq = Number(options.since)
    chosen = visible
      .filter((msg) => msg.seq > sinceSeq)
      .sort((left, right) => left.seq - right.seq)
      .slice(0, limit)
  } else {
    chosen = visible.slice(-limit)
  }

  const fit = fitMessages(chosen, maxBytes)
  const returned = fit.messages
  const lastReturned = returned[returned.length - 1]
  const tailFromSeq = lastReturned !== undefined ? lastReturned.seq : Number(options.since) || 0
  let note = fit.trimmed
    ? `page trimmed to fit ${String(maxBytes)} bytes; read on from #${String(tailFromSeq)} with since=${String(tailFromSeq)}`
    : null
  if (options.advance !== false) {
    if (returned.length > 0) {
      const skipped = firstSkippedMention(state, member, messages, returned, tailFromSeq)
      const readThrough = skipped === null ? tailFromSeq : skipped - 1
      markRead(memberName, readThrough)
      if (skipped !== null) {
        note = unreadMentionNote(skipped, readThrough)
      }
    } else {
      const unread = firstUnreadMention(state, member, messages)
      if (unread !== null) {
        note = unreadMentionNote(unread, member.last_read_seq)
      }
    }
  }
  return {
    messages: returned,
    head: state.head,
    tail_from_seq: tailFromSeq,
    trimmed: fit.trimmed,
    note,
  }
}
