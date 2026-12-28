import {
  addressesChannel,
  addressesMember,
  parseMentions,
  seesAllChannels,
  SWARM_DEFAULT_PAGE_BYTES,
  type BoardPostRecord,
  type DecoratedBoardMessage,
  type ParsedMentions,
  type SwarmMemberRecord,
} from '@shared'
import { fitMessages, fitMessagesNewest } from '@host/persistence'
import { addressText } from './roster/validation.ts'
import {
  postsFromMessages,
  type BoardReadView,
  type ReadBoardOptions,
  type ReadBoardResult,
} from './types.ts'
import { channelsForMemberAt, isChannelActiveAt } from './messaging/channels.ts'
import type { BoardReceiptStore } from './messaging/receipts.ts'
import { copyDefined } from './roster/hydration.ts'
import { matchesBoardSearchFilter, validateReadBoardFilters } from './search.ts'

export function decorateBoardMessage(
  state: BoardReadView,
  msg: BoardPostRecord,
): DecoratedBoardMessage {
  const { records, membersMap, channelsMap } = state
  const seq = Number(msg.seq) || 0
  if (msg.route) {
    const { selectors, targets } = msg.route
    const channelMentions = selectors.filter((s) => s.startsWith('@#')).map((s) => s.slice(2))
    const all = selectors.includes('@all')
    return {
      seq: msg.seq,
      agent: msg.agent,
      text: msg.text,
      time: msg.time,
      channel: msg.channel ?? 'main',
      mentions: targets
        .filter((t) => !t.via_channel && (!all || selectors.includes('@' + t.member)))
        .map((t) => t.member),
      addressed_members: targets.map((t) => t.member),
      ...(all ? { all: true as const } : {}),
      ...(channelMentions.length
        ? {
            channel_mentions: channelMentions,
            via_channel: targets.filter((t) => t.via_channel).map((t) => t.member),
          }
        : {}),
      ...copyDefined(msg, ['kind', 'task_id', 'thread_id']),
    }
  }
  const parsed = parseMentions(addressText(msg), {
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
      const memberChannels = channelsForMemberAt(records, member, seq)
      if (
        seesAllChannels(member) ||
        memberChannels.includes('*') ||
        memberChannels.includes(chName)
      ) {
        viaSet.add(member.name)
      }
    }
  }
  const recorded = state.getRecordedTargets?.(msg.seq)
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
    ...copyDefined(msg, ['kind', 'task_id', 'thread_id']),
    ...(recorded != null ? { addressed_members: recorded } : {}),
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
  let filtered: readonly BoardPostRecord[]
  if (view === '*') {
    filtered = allPosts
  } else if (view.length > 0) {
    const targetChannel = view.toLowerCase()
    filtered = allPosts.filter((msg) => (msg.channel ?? 'main') === targetChannel)
  } else {
    const member =
      typeof memberOrName === 'string'
        ? (membersMap.get(memberOrName.toLowerCase()) ?? null)
        : memberOrName
    if (member === null) return []
    if (seesAllChannels(member)) {
      filtered = allPosts
    } else {
      const parsedCache = new Map<number, ParsedMentions>()
      const memberNames = [...membersMap.keys()]
      filtered = allPosts.filter((msg) => {
        const ch = msg.channel ?? 'main'
        if (ch === 'main' || msg.agent === member.name) return true
        const seq = Number(msg.seq) || 0
        const subscribed = new Set(channelsForMemberAt(records, member, seq))
        if (subscribed.has('*') || subscribed.has(ch)) return true
        if (msg.route) return msg.route.targets.some((target) => target.member === member.name)
        const recorded = state.getRecordedTargets?.(seq)
        if (recorded != null) return recorded.includes(member.name)
        let parsed = parsedCache.get(seq)
        if (parsed === undefined) {
          parsed = parseMentions(addressText(msg), {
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
    }
  }
  return filtered.map((msg) => decorateBoardMessage(state, msg))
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
  if ('control' in msg) return false
  if (msg.agent === member.name) return false
  const mentionsOnly = options.mentionsOnly !== false
  const message = 'mentions' in msg ? msg : decorateBoardMessage(state, msg)
  if (
    message.seq <= (state.roundStartSeq ?? 0) ||
    state.allowsDelivery?.(member, message.seq) === false
  )
    return false
  if (message.addressed_members !== undefined) {
    if (message.addressed_members.includes(member.name)) return true
  } else if (
    addressesMember({ names: message.mentions, all: message.all === true }, member) ||
    message.via_channel?.includes(member.name)
  )
    return true
  if (seesAllChannels(member)) {
    return !mentionsOnly
  }
  if (mentionsOnly) return false
  const ch = msg.channel ?? 'main'
  if (ch === 'main') return true
  const memberChannels = channelsForMemberAt(state.records, member, msg.seq)
  return memberChannels.includes('*') || memberChannels.includes(ch)
}

function canAdvanceReadCursor(
  state: BoardReadView,
  member: SwarmMemberRecord,
  allPosts: readonly BoardPostRecord[],
  returnedSeqs: ReadonlySet<number>,
  oldCursor: number,
  tailFromSeq: number,
): boolean {
  const floor = Math.max(oldCursor, state.roundStartSeq ?? 0)
  return !allPosts.some(
    (msg) =>
      msg.seq > floor &&
      msg.seq <= tailFromSeq &&
      !returnedSeqs.has(msg.seq) &&
      msg.agent !== member.name &&
      messageConcernsMember(state, member, msg),
  )
}

function findFirstMissedMention(
  state: BoardReadView,
  member: SwarmMemberRecord,
  allPosts: readonly BoardPostRecord[],
  returnedSeqs: ReadonlySet<number>,
  afterCursor: number,
): number | null {
  for (const msg of allPosts) {
    if (
      !state.isUnread(msg.seq, member.name, afterCursor) ||
      msg.agent === member.name ||
      returnedSeqs.has(msg.seq)
    ) {
      continue
    }
    if (messageConcernsMember(state, member, msg)) {
      return msg.seq
    }
  }
  return null
}

function formatCutNote(
  mode: 'seqs' | 'oldest' | 'newest',
  returnedCount: number,
  chosenCount: number,
  tailFromSeq: number,
  channelView: string,
): string {
  const suffix =
    mode !== 'seqs' && channelView.length > 0
      ? ` Pass channel ${JSON.stringify(channelView)} again.`
      : ''
  const detail =
    mode === 'oldest'
      ? `the oldest ${String(returnedCount)} of ${String(chosenCount)} messages fit in the output; read on with since=${String(tailFromSeq)}.`
      : mode === 'newest'
        ? `the newest ${String(returnedCount)} of ${String(chosenCount)} messages fit in the output; read older ones with since.`
        : `${String(returnedCount)} of ${String(chosenCount)} messages asked for fit in the output; ask for the rest by seqs.`
  return `Only ${detail}${suffix}`
}

export function readMemberBoard(
  state: BoardReadView,
  memberName: string,
  options: ReadBoardOptions,
  markCursor: (name: string, seq: number) => void,
  receiptStore?: BoardReceiptStore,
): ReadBoardResult {
  const member = state.membersMap.get(memberName.toLowerCase()) ?? null
  if (member === null) {
    throw new Error(`no swarm member named ${JSON.stringify(memberName)}`)
  }
  const filter = validateReadBoardFilters(options)
  const hasSeqs = Array.isArray(options.seqs)
  const hasSince =
    options.since !== null && options.since !== undefined && Number.isFinite(Number(options.since))
  const channelView = options.channel?.toLowerCase() ?? ''
  const visible = hasSeqs
    ? visibleMessagesForMember(state, member)
    : visibleMessagesForMember(state, member, { channel: channelView || null })
  const rawLimit =
    options.limit !== undefined && options.limit !== null ? Number(options.limit) : Number.NaN
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.floor(rawLimit)) : 20
  const maxBytes = options.maxBytes ?? SWARM_DEFAULT_PAGE_BYTES

  const wantedSet = hasSeqs ? new Set((options.seqs ?? []).map(Number)) : null
  const sinceSeq = hasSince ? Number(options.since) : -1
  const advance =
    options.advance !== false && hasSince && !hasSeqs && !filter.active && !channelView
  let pool = visible
  if (wantedSet !== null) {
    pool = pool.filter((msg) => wantedSet.has(msg.seq))
  }
  if (filter.active) {
    pool = pool.filter((msg) => matchesBoardSearchFilter(state, msg, filter, receiptStore))
  }

  let chosen: readonly DecoratedBoardMessage[]
  let mode: 'seqs' | 'oldest' | 'newest'
  let nextSince: number | undefined
  if (hasSeqs) {
    chosen = pool
    mode = 'seqs'
  } else if (hasSince) {
    const ordered = pool
      .filter((msg) => msg.seq > sinceSeq)
      .sort((left, right) => left.seq - right.seq)
    chosen = ordered.slice(0, limit)
    if (filter.active) {
      const lastMatched = chosen[chosen.length - 1]
      if (ordered.length > chosen.length && lastMatched !== undefined) {
        nextSince = lastMatched.seq
      } else {
        nextSince = state.head
      }
    }
    mode = 'oldest'
  } else {
    chosen = pool.slice(-limit)
    mode = 'newest'
  }

  const fit =
    mode === 'newest' ? fitMessagesNewest(chosen, maxBytes) : fitMessages(chosen, maxBytes)
  const returned = fit.messages
  const lastReturned = returned[returned.length - 1]
  const tailFromSeq = lastReturned?.seq ?? (hasSince ? sinceSeq : 0)
  if (filter.active && hasSince && fit.trimmed && lastReturned !== undefined) {
    nextSince = lastReturned.seq
  }

  const allPosts = postsFromMessages(state.records)
  const returnedSeqs = new Set(returned.map((msg) => msg.seq))
  const priorReadSeq = Number(member.last_read_seq) || 0
  let resultingReadSeq = priorReadSeq
  const firstMissing = state.firstMissingSeq ?? null
  const safeCursorSeq =
    firstMissing !== null && tailFromSeq >= firstMissing
      ? returned.reduce((max, msg) => (msg.seq < firstMissing && msg.seq > max ? msg.seq : max), 0)
      : tailFromSeq
  if (
    advance &&
    returned.length > 0 &&
    safeCursorSeq > priorReadSeq &&
    canAdvanceReadCursor(state, member, allPosts, returnedSeqs, priorReadSeq, safeCursorSeq)
  ) {
    markCursor(member.name, safeCursorSeq)
    resultingReadSeq = Math.max(priorReadSeq, safeCursorSeq)
  }

  if (advance || (options.acknowledgeMentions && options.advance !== false)) {
    for (const post of returned) {
      if (
        messageConcernsMember(state, member, post) ||
        (hasSeqs && post.addressed_members?.includes(member.name) !== false) ||
        receiptStore?.isOmitted(post.seq, member.name)
      ) {
        receiptStore?.acknowledgeRead(
          post.seq,
          member.name,
          resultingReadSeq,
          options.acknowledgeMentions,
        )
      }
    }
  }
  const cutNote = fit.trimmed
    ? formatCutNote(mode, returned.length, chosen.length, tailFromSeq, channelView)
    : null
  const missedSeq = findFirstMissedMention(state, member, allPosts, returnedSeqs, resultingReadSeq)
  const missedNote =
    missedSeq !== null
      ? `Unread #${String(missedSeq)} calls on you and is not on this page; more after it may too. Read on from it with since=${String(missedSeq - 1)} until you reach the head before you swarm_wait.`
      : null
  const notes = [cutNote, missedNote].filter((entry): entry is string => entry !== null)
  const note = notes.length > 0 ? notes.join('\n') : null
  const targetingIncomplete =
    filter.active &&
    filter.member !== null &&
    filter.direction !== 'authored' &&
    receiptStore !== undefined &&
    returned.some(
      (msg) => msg.addressed_members === undefined && !receiptStore.hasTargetsFor(msg.seq),
    )

  return {
    messages: targetingIncomplete
      ? returned.map((msg) =>
          msg.addressed_members === undefined && !receiptStore.hasTargetsFor(msg.seq)
            ? { ...msg, targeting_incomplete: true }
            : msg,
        )
      : returned,
    head: state.head,
    tail_from_seq: tailFromSeq,
    ...(nextSince !== undefined ? { next_since: nextSince } : {}),
    trimmed: fit.trimmed,
    cut_note: cutNote,
    missed_note: missedNote,
    note,
    ...(targetingIncomplete ? { targeting_incomplete: true } : {}),
  }
}
