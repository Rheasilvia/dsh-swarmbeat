import {
  isValidChannelName,
  isValidMemberName,
  SWARM_MAX_LIVE_WORKERS_DEFAULT,
  SWARM_MAX_POST_BYTES,
  type SwarmMemberRecord,
} from '#protocol'
import { byteLength } from './fs-store.ts'
import type { InternalChannelState, MutableMemberRecord } from './board-types.ts'

export function validateMemberName(name: string): void {
  if (!isValidMemberName(name)) {
    throw new Error(
      `invalid worker name ${JSON.stringify(name)}: use lowercase letters, digits, - or _, starting with a letter or digit, at most 24 characters; "all", "coordinator", and "coordinator-*" are reserved`,
    )
  }
}

export function validateMemberAdd(
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  liveWorkerCount: number,
  name: string,
  options: { readonly by?: string; readonly maxLiveWorkers?: number } = {},
): void {
  validateMemberName(name)
  if (membersMap.has(name.toLowerCase())) {
    throw new Error(
      `the swarm already has a member named ${JSON.stringify(name)}; killed names cannot be reused`,
    )
  }
  const cap = options.maxLiveWorkers ?? SWARM_MAX_LIVE_WORKERS_DEFAULT
  if (cap > 0 && liveWorkerCount >= cap) {
    throw new Error(
      `cannot add worker(s): swarm already has ${String(liveWorkerCount)} live worker(s) (limit ${String(cap)}); kill a finished worker to free a slot`,
    )
  }
  const adderName = options.by ?? 'coordinator'
  const adder = membersMap.get(adderName.toLowerCase()) ?? null
  if (adder === null || adder.killed) {
    throw new Error(`member ${JSON.stringify(adderName)} cannot add workers`)
  }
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
