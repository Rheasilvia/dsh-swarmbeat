import {
  SWARM_TOPIC_MAX_CHARS,
  type BoardRecord,
  type SwarmChannelInfo,
  type SwarmMemberRecord,
} from '#protocol'
import type { BoardLog } from './board-log.ts'
import type { BoardRoster } from './board-roster.ts'
import {
  isControlRecord,
  type ChannelCreateInput,
  type ChannelSubscriptionInput,
  type InternalChannelState,
  type MutableMemberRecord,
} from './board-types.ts'
import { validateChannelNameInput } from './board-validation.ts'

export function homeChannelOfMember(
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  memberOrName: SwarmMemberRecord | string,
): string {
  const member =
    typeof memberOrName === 'string'
      ? (membersMap.get(memberOrName.toLowerCase()) ?? null)
      : memberOrName
  if (member === null) return 'main'
  for (const chName of member.channels) {
    const ch = channelsMap.get(chName.toLowerCase())
    if (ch !== undefined && !ch.archived) return ch.name
  }
  return 'main'
}

export function isChannelActiveAt(
  messages: readonly BoardRecord[],
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  chName: string,
  seq: number,
): boolean {
  const ch = channelsMap.get(chName)
  if (ch === undefined) return false
  let createSeq: number | null = null
  let archiveSeq: number | null = null
  for (const record of messages) {
    if (!isControlRecord(record)) continue
    const control = record.control
    if (control.channel.toLowerCase() !== chName) continue
    if (control.op === 'create' && createSeq === null) {
      createSeq = Number(record.seq) || 0
    }
    if (control.op === 'archive') {
      archiveSeq = Number(record.seq) || 0
    }
  }
  if (createSeq !== null && seq < createSeq) return false
  if (ch.archived) return archiveSeq !== null && seq < archiveSeq
  return true
}

export function channelsForMemberAt(
  messages: readonly BoardRecord[],
  member: SwarmMemberRecord,
  seq: number,
): readonly string[] {
  let channels = [...member.channels]
  for (let index = messages.length - 1; index >= 0; index--) {
    const record = messages[index]
    if (record === undefined) continue
    if ((Number(record.seq) || 0) <= seq) break
    if (!isControlRecord(record)) continue
    const control = record.control
    if (
      (control.op === 'subscribe' || control.op === 'unsubscribe') &&
      control.members.includes(member.name)
    ) {
      const previous = control.prev[member.name]
      if (previous !== undefined) {
        channels = [...previous]
      }
    }
  }
  return channels.map((ch) => ch.toLowerCase())
}

export function listChannelInfos(
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
): readonly SwarmChannelInfo[] {
  return [...channelsMap.values()].map((ch) => ({
    name: ch.name,
    topic: ch.topic,
    created_by: ch.created_by,
    archived: ch.archived,
    default: ch.default,
    subscribers: [...membersMap.values()]
      .filter((m) => m.channels.includes(ch.name))
      .map((m) => m.name),
  }))
}

export interface ChannelRegistryOptions {
  readonly log: BoardLog
  readonly roster: BoardRoster
  readonly onChange: () => void
}

export class ChannelRegistry {
  readonly channelsMap = new Map<string, InternalChannelState>()

  private readonly log: BoardLog
  private readonly roster: BoardRoster
  private readonly onChange: () => void

  constructor(options: ChannelRegistryOptions) {
    this.log = options.log
    this.roster = options.roster
    this.onChange = options.onChange
    this.rebuildFromLog()
  }

  hasChannel(name: string): boolean {
    return this.channelsMap.has(name.toLowerCase())
  }

  getChannel(name: string): SwarmChannelInfo | null {
    const ch = this.channelsMap.get(name.toLowerCase())
    if (ch === undefined) return null
    return {
      name: ch.name,
      topic: ch.topic,
      created_by: ch.created_by,
      archived: ch.archived,
      default: ch.default,
    }
  }

  homeChannelOf(memberOrName: SwarmMemberRecord | string): string {
    return homeChannelOfMember(this.roster.membersMap, this.channelsMap, memberOrName)
  }

  listChannels(): readonly SwarmChannelInfo[] {
    return listChannelInfos(this.channelsMap, this.roster.membersMap)
  }

  async createChannel(input: ChannelCreateInput): Promise<SwarmChannelInfo> {
    return this.log.runSerialized(() => {
      const chName = validateChannelNameInput(input.name)
      if (this.channelsMap.has(chName)) {
        throw new Error(`channel ${JSON.stringify(chName)} already exists`)
      }
      const cleanTopic = (input.topic ?? '').slice(0, SWARM_TOPIC_MAX_CHARS)
      const creator = (input.by ?? 'coordinator').toLowerCase()
      const created: InternalChannelState = {
        name: chName,
        topic: cleanTopic,
        created_by: creator,
        archived: input.archived === true,
        default: false,
      }
      this.channelsMap.set(chName, created)
      this.log.appendControl({
        agent: creator,
        control: { op: 'create', channel: chName, topic: cleanTopic },
      })
      if (input.archived === true) {
        this.log.appendControl({
          agent: creator,
          control: { op: 'archive', channel: chName },
        })
      }
      this.onChange()
      return { ...created }
    })
  }

  async archiveChannel(input: {
    readonly name: string
    readonly by?: string
  }): Promise<SwarmChannelInfo> {
    return this.log.runSerialized(() => {
      const chName = input.name.toLowerCase()
      const ch = this.channelsMap.get(chName)
      if (ch === undefined) {
        throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
      }
      if (ch.default) {
        throw new Error('channel "main" cannot be archived')
      }
      const actor = (input.by ?? 'coordinator').toLowerCase()
      if (actor !== 'coordinator' && ch.created_by !== actor) {
        throw new Error(`only the coordinator or the channel creator can archive #${chName}`)
      }
      ch.archived = true
      this.log.appendControl({
        agent: actor,
        control: { op: 'archive', channel: chName },
      })
      this.onChange()
      return { ...ch }
    })
  }

  async subscribe(input: ChannelSubscriptionInput): Promise<SwarmMemberRecord> {
    return this.updateSubscription('subscribe', input)
  }

  async unsubscribe(input: ChannelSubscriptionInput): Promise<SwarmMemberRecord> {
    return this.updateSubscription('unsubscribe', input)
  }

  private async updateSubscription(
    op: 'subscribe' | 'unsubscribe',
    input: ChannelSubscriptionInput,
  ): Promise<SwarmMemberRecord> {
    return this.log.runSerialized(() => {
      const actor = (input.by ?? 'coordinator').toLowerCase()
      const target = (input.name ?? actor).toLowerCase()
      const member = this.roster.mutableMember(target)
      if (member === null) {
        throw new Error(`no swarm member named ${JSON.stringify(target)}`)
      }
      const chName = input.channel.toLowerCase()
      if (op === 'subscribe') {
        if (chName === 'main') return member
        if (!this.channelsMap.has(chName)) {
          throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
        }
      }
      const prevList = [...member.channels]
      const nextList =
        op === 'subscribe'
          ? member.channels.includes(chName)
            ? [...member.channels]
            : [...member.channels, chName]
          : member.channels.filter((entry) => entry !== chName)

      this.log.appendControl({
        agent: actor,
        control: {
          op,
          channel: chName,
          members: [member.name],
          prev: { [member.name]: prevList },
          next: { [member.name]: nextList },
        },
      })
      return this.roster.setMemberChannels(member.name, nextList)
    })
  }

  private rebuildFromLog(): void {
    this.channelsMap.clear()
    this.channelsMap.set('main', {
      name: 'main',
      topic: 'Everyone is a member of main.',
      created_by: 'system',
      archived: false,
      default: true,
    })

    const replayedSubscriptions = new Map<string, string[]>()
    for (const record of this.log.records) {
      if (!isControlRecord(record)) continue
      const control = record.control
      const chName = control.channel.toLowerCase()
      if (control.op === 'create' && chName.length > 0 && !this.channelsMap.has(chName)) {
        this.channelsMap.set(chName, {
          name: chName,
          topic: control.topic,
          created_by: record.agent,
          archived: false,
          default: false,
        })
      } else if (control.op === 'archive' && chName.length > 0) {
        const existing = this.channelsMap.get(chName)
        if (existing === undefined) {
          this.channelsMap.set(chName, {
            name: chName,
            topic: '',
            created_by: '',
            archived: true,
            default: false,
          })
        } else {
          existing.archived = true
        }
      } else if (control.op === 'subscribe' || control.op === 'unsubscribe') {
        for (const memberName of control.members) {
          const nextArr = control.next[memberName]
          if (nextArr !== undefined) {
            replayedSubscriptions.set(memberName, [...nextArr])
          }
        }
      }
    }

    for (const [name, channels] of replayedSubscriptions.entries()) {
      const member = this.roster.mutableMember(name)
      if (member !== null) {
        member.channels = channels
      }
    }
  }
}
