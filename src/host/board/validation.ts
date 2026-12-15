import {
  isValidChannelName,
  parseMentions,
  SWARM_MAX_POST_BYTES,
  type SwarmMemberRecord,
} from '@shared'
import { byteLength } from './fs-store.ts'
import type { AppendPostInput, InternalChannelState, MutableMemberRecord } from './types.ts'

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

  const parsed = parseMentions(body, {
    roster:
      options.additionalRosterNames !== undefined && options.additionalRosterNames.length > 0
        ? [...membersMap.keys(), ...options.additionalRosterNames]
        : membersMap.keys(),
    channels: channelsMap.keys(),
  })
  if (parsed.placeholders.length > 0) {
    const firstPlaceholder = parsed.placeholders[0] ?? 'placeholder'
    throw new Error(
      `refusing placeholder mention @${firstPlaceholder}: address a real member by name, or use @all`,
    )
  }

  return {
    agent: input.system === true ? 'system' : input.agent.toLowerCase(),
    text: body,
    channel: chName,
    warnings: parsed.unknown.map((unknownName) => `unknown or inactive member @${unknownName}`),
  }
}
