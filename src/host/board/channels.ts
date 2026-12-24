import {
  SWARM_TOPIC_MAX_BYTES,
  type BoardRecord,
  type SwarmChannelInfo,
  type SwarmMemberRecord,
} from '@shared'
import { byteLength } from './fs-store.ts'
import { BoardStorageError } from './diagnostics.ts'
import type { BoardLog } from './log.ts'
import type { BoardRoster } from './roster.ts'
import {
  isControlRecord,
  type ChannelCreateInput,
  type ChannelSubscriptionInput,
  type InternalChannelState,
  type MutableMemberRecord,
} from './types.ts'
import { validateChannelNameInput } from './validation.ts'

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
    const lower = chName.toLowerCase()
    if (lower === '*') continue
    const ch = channelsMap.get(lower)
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
      control.members.some((entry) => entry.toLowerCase() === member.name)
    ) {
      const previous = control.prev[member.name] ?? control.prev[member.name.toLowerCase()]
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
      const diag = this.log.diagnostics()
      if (diag.channelHistoryUncertain && diag.hasMidLogCorruption) {
        throw new BoardStorageError('channel_history_uncertain', 'board')
      }
      const chName = validateChannelNameInput(input.name)
      const rawTopic = input.topic ?? ''
      if (byteLength(rawTopic) > SWARM_TOPIC_MAX_BYTES) {
        throw new Error('topic is longer than 1024 bytes')
      }
      if (/[@\n\r]/.test(rawTopic)) {
        throw new Error("a topic may not contain '@' or line breaks")
      }
      if (this.channelsMap.has(chName)) {
        throw new Error(`channel ${JSON.stringify(chName)} already exists`)
      }
      const cleanTopic = rawTopic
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
      const diag = this.log.diagnostics()
      if (diag.channelHistoryUncertain && diag.hasMidLogCorruption) {
        throw new BoardStorageError('channel_history_uncertain', 'board')
      }
      const chName = input.name.toLowerCase()
      const ch = this.channelsMap.get(chName)
      if (ch === undefined) {
        throw new Error(`no such channel: #${chName}`)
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
      const diag = this.log.diagnostics()
      if (diag.channelHistoryUncertain && diag.hasMidLogCorruption) {
        throw new BoardStorageError('channel_history_uncertain', 'board')
      }
      const actor = (input.by ?? 'coordinator').toLowerCase()
      const rawTarget = input.name ?? actor
      const member = this.roster.mutableMember(rawTarget)
      if (member === null) {
        throw new Error(
          `invalid argument: not a member of this swarm: ${JSON.stringify(rawTarget)}`,
        )
      }
      if (member.killed) {
        throw new Error('invalid argument: member was killed')
      }
      const chName = input.channel.toLowerCase()
      if (chName === 'main') {
        if (op === 'subscribe') return member
        throw new Error(
          'invalid argument: every member is always in #main: it cannot be unsubscribed from',
        )
      }
      if (chName !== '*') {
        const ch = this.channelsMap.get(chName)
        if (ch === undefined) {
          throw new Error(`no such channel: #${chName}`)
        }
        if (ch.archived) {
          throw new Error(`channel #${chName} is archived`)
        }
      }
      if (chName !== '*' && member.channels.includes('*')) {
        throw new Error(
          `invalid argument: ${JSON.stringify(member.name)} is subscribed to every channel (*); unsubscribe it from * first`,
        )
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
          const key = memberName.toLowerCase()
          const current = replayedSubscriptions.get(key) ?? []
          const nextArr = control.next[memberName] ?? control.next[key]
          if (nextArr !== undefined) {
            replayedSubscriptions.set(
              key,
              nextArr.map((entry) => entry.toLowerCase()),
            )
          } else if (control.op === 'subscribe') {
            replayedSubscriptions.set(
              key,
              current.includes(chName) ? current : [...current, chName],
            )
          } else {
            replayedSubscriptions.set(
              key,
              current.filter((entry) => entry !== chName),
            )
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
