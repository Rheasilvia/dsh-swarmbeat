import {
  addressesChannel,
  addressesMember,
  parseMentions,
  seesAllChannels,
  SWARM_DEFAULT_PAGE_BYTES,
  type BoardPostRecord,
  type BoardRecord,
  type DecoratedBoardMessage,
  type ParsedMentions,
  type SwarmMemberRecord,
  type SwarmMemberState,
} from '#protocol'
import { fitMessages } from './fs-store.ts'
import {
  isControlRecord,
  postsFromMessages,
  type BoardMutableState,
  type ReadBoardOptions,
  type ReadBoardResult,
} from './board-types.ts'
import { channelsForMemberAt, isChannelActiveAt } from './board-channels.ts'

export function lastPostOfMember(
  messages: readonly BoardRecord[],
  name: string,
): BoardPostRecord | null {
  const target = name.toLowerCase()
  for (let index = messages.length - 1; index >= 0; index--) {
    const msg = messages[index]
    if (msg !== undefined && !isControlRecord(msg) && msg.agent === target) {
      return msg
    }
  }
  return null
}

export function memberStateOf(member: SwarmMemberRecord | null | undefined): SwarmMemberState {
  if (member === null || member === undefined) return 'stopped'
  if (member.killed) return 'killed'
  if (member.status === 'working' || member.status === 'starting') return 'working'
  if (member.status === 'stopped') return 'stopped'
  return 'waiting'
}

export function memberParkedOn(member: SwarmMemberRecord | null | undefined): string {
  if (
    member === null ||
    member === undefined ||
    member.wake_mode === 'working' ||
    member.killed ||
    member.wait_since === 0
  ) {
    return ''
  }
  return `${member.wake_mode === 'anything' ? 'anything' : 'mentions'} after #${String(member.wait_since)}`
}

export function decorateBoardMessage(
  state: BoardMutableState,
  msg: BoardPostRecord,
): DecoratedBoardMessage {
  const { messages, membersMap, channelsMap } = state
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
    if (!isChannelActiveAt(messages, channelsMap, chName, seq)) continue
    channelMentions.push(chName)
    for (const member of membersMap.values()) {
      if (member.killed || member.name === msg.agent || mentions.includes(member.name)) {
        continue
      }
      if (seesAllChannels(member) || channelsForMemberAt(messages, member, seq).includes(chName)) {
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
  state: BoardMutableState,
  memberOrName: SwarmMemberRecord | string,
  options: { readonly channel?: string | null } = {},
): readonly DecoratedBoardMessage[] {
  const { messages, membersMap, channelsMap } = state
  const view = options.channel ?? ''
  const allPosts = postsFromMessages(messages)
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
      const subscribed = new Set(channelsForMemberAt(messages, member, seq))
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
          isChannelActiveAt(messages, channelsMap, chName, seq),
        ),
      }
      return addressesChannel(activeParsed, { ...member, channels: [...subscribed] })
    })
    .map((msg) => decorateBoardMessage(state, msg))
}

export function messageConcernsMember(
  state: BoardMutableState,
  member: SwarmMemberRecord | null | undefined,
  msg: BoardPostRecord | DecoratedBoardMessage | null | undefined,
  options: { readonly mentionsOnly?: boolean } = {},
): boolean {
  if (member === null || member === undefined || msg === null || msg === undefined) {
    return false
  }
  if (msg.agent === member.name) return false
  const { messages, membersMap, channelsMap } = state
  const mentionsOnly = options.mentionsOnly !== false
  const seq = Number(msg.seq) || 0
  const parsed = parseMentions(msg.text, {
    roster: [...membersMap.keys()],
    channels: channelsMap.keys(),
    acceptUnknownChannels: true,
  })
  if (addressesMember(parsed, member)) return true
  const activeChannels = parsed.channels.filter((chName) =>
    isChannelActiveAt(messages, channelsMap, chName, seq),
  )
  if (addressesChannel({ ...parsed, channels: activeChannels }, member)) return true
  if (seesAllChannels(member)) {
    return !mentionsOnly
  }
  if (mentionsOnly) return false
  const ch = msg.channel ?? 'main'
  if (ch === 'main') return true
  return channelsForMemberAt(messages, member, seq).includes(ch)
}

export function readMemberBoard(
  state: BoardMutableState,
  memberName: string,
  options: ReadBoardOptions,
  markRead: (name: string, seq: number) => void,
): ReadBoardResult {
  const member = state.membersMap.get(memberName.toLowerCase()) ?? null
  if (member === null) {
    throw new Error(`no swarm member named ${JSON.stringify(memberName)}`)
  }
  const visible = visibleMessagesForMember(state, member, {
    ...(options.channel !== undefined ? { channel: options.channel } : {}),
  })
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
  if (options.advance !== false && returned.length > 0) {
    markRead(memberName, tailFromSeq)
  }
  return {
    messages: returned,
    head: state.getHead(),
    tail_from_seq: tailFromSeq,
    trimmed: fit.trimmed,
    note: fit.trimmed
      ? `page trimmed to fit ${String(maxBytes)} bytes; read on from #${String(tailFromSeq)} with since=${String(tailFromSeq)}`
      : null,
  }
}
