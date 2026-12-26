import {
  isValidChannelName,
  matchGroupMembers,
  parseMentions,
  SWARM_MAX_POST_BYTES,
  type SwarmMemberRecord,
} from '@shared'
import { byteLength } from '../storage/fs-store.ts'
import type { AppendPostInput, InternalChannelState, MutableMemberRecord } from '../types.ts'

export function addressText(post: { text: string; directed_brief?: true }): string {
  if (!post.directed_brief) return post.text
  return /^@#?[a-z0-9_-]+(?:[ \t,，、]+@#?[a-z0-9_-]+)*/iu.exec(post.text)?.[0] ?? ''
}

export function validateChannelNameInput(channel: string): string {
  const lower = channel.toLowerCase()
  if (!isValidChannelName(lower)) {
    throw new Error(
      `invalid channel ${JSON.stringify(channel)}: lowercase, starting with a letter, up to 24 of a-z, 0-9 and -; not main, all or here`,
    )
  }
  return lower
}

export function validatePostInput(
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  homeChannelOfMember: (member: SwarmMemberRecord) => string,
  input: {
    readonly agent: string
    readonly text: string
    readonly channel?: string | null
  },
): { readonly body: string; readonly channel: string } {
  const author = membersMap.get(input.agent.toLowerCase()) ?? null
  if (author === null) {
    throw new Error(`no swarm member named ${JSON.stringify(input.agent)}`)
  }
  if (author.killed) {
    throw new Error(`member ${JSON.stringify(input.agent)} has been killed`)
  }
  const body = input.text
  if (body.trim().length === 0) {
    throw new Error('the message to post is empty')
  }
  const bytes = byteLength(body)
  if (bytes > SWARM_MAX_POST_BYTES) {
    throw new Error(
      `message is ${String(bytes)} bytes; the limit is ${String(SWARM_MAX_POST_BYTES)}`,
    )
  }
  const chName = (input.channel ?? homeChannelOfMember(author)).toLowerCase()
  const ch = channelsMap.get(chName)
  if (ch === undefined) {
    throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
  }
  if (ch.archived) {
    throw new Error(`channel ${JSON.stringify(chName)} is archived`)
  }
  return { body, channel: chName }
}

function formatPlaceholderMentionError(placeholder: string): string {
  return `invalid argument: placeholder mention: \`@${placeholder}\` addresses nobody; name a swarm member or \`@all\` (wrap placeholders in backticks to quote them)`
}

function rosterKeys(
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  extra?: readonly string[],
): Iterable<string> {
  return extra && extra.length > 0 ? [...membersMap.keys(), ...extra] : membersMap.keys()
}

function checkPostMentions(
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  body: string,
  additionalRosterNames: readonly string[] = [],
): readonly string[] {
  const additionalSet = new Set(additionalRosterNames.map((entry) => entry.toLowerCase()))
  const parsed = parseMentions(body, {
    roster: rosterKeys(membersMap, additionalRosterNames),
    channels: channelsMap.keys(),
    acceptUnknownChannels: true,
  })
  const warnings: string[] = []
  const warnNobody = (target: string, reason: string): void => {
    warnings.push(`\`@${target}\` addressed nobody (${reason})`)
  }
  for (const entry of parsed.ordered) {
    if (entry.type === 'all') continue
    if (entry.type === 'main-channel') {
      throw new Error('invalid argument: `@#main` is everyone; write `@all`')
    }
    if (entry.type === 'placeholder') {
      throw new Error(formatPlaceholderMentionError(entry.value))
    }
    if (entry.type === 'channel') {
      const ch = channelsMap.get(entry.value)
      if (ch === undefined) warnNobody(`#${entry.value}`, 'unknown channel')
      else if (ch.archived) warnNobody(`#${entry.value}`, 'archived channel')
      continue
    }
    if (entry.type === 'unknown') {
      warnNobody(entry.value, 'unknown member')
      continue
    }
    const token = entry.value
    const exact = membersMap.get(token)
    const candidates =
      exact !== undefined
        ? [exact]
        : matchGroupMembers(token, membersMap.keys())
            .map((name) => membersMap.get(name))
            .filter((member): member is MutableMemberRecord => member !== undefined)
    if (candidates.length === 0) {
      if (!additionalSet.has(token)) warnNobody(token, 'unknown member')
      continue
    }
    if (candidates.every((member) => member.killed)) warnNobody(token, 'killed member')
  }
  return [...new Set(warnings)]
}

export function validatePostPreflight(
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  homeChannelOfMember: (member: SwarmMemberRecord) => string,
  input: {
    readonly agent: string
    readonly text: string
    readonly channel?: string | null
    readonly additionalRosterNames?: readonly string[]
  },
): { readonly body: string; readonly channel: string } {
  const validated = validatePostInput(membersMap, channelsMap, homeChannelOfMember, input)
  const parsed = parseMentions(validated.body, {
    roster: rosterKeys(membersMap, input.additionalRosterNames),
    channels: channelsMap.keys(),
  })
  const firstPlaceholder = parsed.placeholders[0]
  if (firstPlaceholder !== undefined) {
    throw new Error(formatPlaceholderMentionError(firstPlaceholder))
  }
  return validated
}

export function prepareBoardPost(
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  homeChannelOfMember: (member: SwarmMemberRecord) => string,
  input: AppendPostInput,
  options: { readonly additionalRosterNames?: readonly string[] } = {},
): {
  readonly agent: string
  readonly text: string
  readonly channel: string
  readonly warnings: readonly string[]
} {
  let body: string
  let chName: string
  if (input.system === true) {
    body = input.text
    chName = (input.channel ?? 'main').toLowerCase()
    if (body.trim().length === 0) {
      throw new Error('the message to post is empty')
    }
    if (!channelsMap.has(chName)) {
      throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
    }
  } else {
    const validated = validatePostInput(membersMap, channelsMap, homeChannelOfMember, {
      agent: input.agent,
      text: input.text,
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
    })
    body = validated.body
    chName = validated.channel
  }

  const agent = input.system === true ? 'system' : input.agent.toLowerCase()
  const shouldValidateMentions = input.validateMentions ?? input.system !== true
  const warnings = shouldValidateMentions
    ? checkPostMentions(membersMap, channelsMap, addressText(input), options.additionalRosterNames)
    : []
  return { agent, text: body, channel: chName, warnings }
}
