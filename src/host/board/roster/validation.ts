import { isValidChannelName, SWARM_MAX_POST_BYTES, type SwarmMemberRecord } from '@shared'
import { byteLength } from '@host/persistence'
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

export function prepareBoardPost(
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  homeChannelOfMember: (member: SwarmMemberRecord) => string,
  input: AppendPostInput,
): {
  readonly agent: string
  readonly text: string
  readonly channel: string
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
  return { agent, text: body, channel: chName }
}
