import {
  SWARM_TOPIC_MAX_CHARS,
  type BoardControlOperation,
  type BoardControlRecord,
  type BoardRecord,
  type SwarmChannelInfo,
  type SwarmMemberRecord,
} from '#protocol'
import { appendJsonLine, nowIso } from './fs-store.ts'
import {
  isControlRecord,
  persistBoardDiskState,
  type BoardMutableState,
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

function appendControlRecord(
  state: BoardMutableState,
  input: {
    readonly agent: string
    readonly control: BoardControlOperation
  },
): BoardControlRecord {
  const seq = state.getHead() + 1
  const record: BoardControlRecord = {
    seq,
    agent: input.agent.toLowerCase(),
    time: nowIso(),
    control: input.control,
  }
  appendJsonLine(state.boardFile, record)
  state.messages.push(record)
  state.setHead(seq)
  state.emitter.emit('change')
  return record
}

export function rebuildChannelsFromLog(
  messages: readonly BoardRecord[],
  channelsMap: Map<string, InternalChannelState>,
  membersMap: Map<string, MutableMemberRecord>,
): void {
  channelsMap.clear()
  channelsMap.set('main', {
    name: 'main',
    topic: 'Everyone is a member of main.',
    created_by: 'system',
    archived: false,
    default: true,
  })

  const replayedSubscriptions = new Map<string, string[]>()
  for (const record of messages) {
    if (!isControlRecord(record)) continue
    const control = record.control
    const chName = control.channel.toLowerCase()
    if (control.op === 'create' && chName.length > 0 && !channelsMap.has(chName)) {
      channelsMap.set(chName, {
        name: chName,
        topic: control.topic,
        created_by: record.agent,
        archived: false,
        default: false,
      })
    } else if (control.op === 'archive' && chName.length > 0) {
      const existing = channelsMap.get(chName)
      if (existing === undefined) {
        channelsMap.set(chName, {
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
    const member = membersMap.get(name.toLowerCase())
    if (member !== undefined) {
      member.channels = channels
    }
  }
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

export function createChannelRecord(
  state: BoardMutableState,
  input: {
    readonly name: string
    readonly topic?: string
    readonly by?: string
    readonly archived?: boolean
  },
): SwarmChannelInfo {
  const chName = validateChannelNameInput(input.name)
  if (state.channelsMap.has(chName)) {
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
  state.channelsMap.set(chName, created)
  appendControlRecord(state, {
    agent: creator,
    control: { op: 'create', channel: chName, topic: cleanTopic },
  })
  if (input.archived === true) {
    appendControlRecord(state, {
      agent: creator,
      control: { op: 'archive', channel: chName },
    })
  }
  return { ...created }
}

export function archiveChannelRecord(
  state: BoardMutableState,
  input: { readonly name: string; readonly by?: string },
): SwarmChannelInfo {
  const chName = input.name.toLowerCase()
  const ch = state.channelsMap.get(chName)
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
  appendControlRecord(state, {
    agent: actor,
    control: { op: 'archive', channel: chName },
  })
  return { ...ch }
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

function updateChannelSubscription(
  state: BoardMutableState,
  op: 'subscribe' | 'unsubscribe',
  channel: string,
  targetName: string,
  actorName: string,
): SwarmMemberRecord {
  const member = state.membersMap.get(targetName.toLowerCase())
  if (member === undefined) {
    throw new Error(`no swarm member named ${JSON.stringify(targetName)}`)
  }
  const chName = channel.toLowerCase()
  if (op === 'subscribe') {
    if (chName === 'main') return member
    if (!state.channelsMap.has(chName)) {
      throw new Error(`channel ${JSON.stringify(chName)} does not exist`)
    }
  }
  const prevList = [...member.channels]
  if (op === 'subscribe') {
    if (!member.channels.includes(chName)) {
      member.channels.push(chName)
    }
  } else {
    member.channels = member.channels.filter((entry) => entry !== chName)
  }
  const nextList = [...member.channels]
  member.updated_at = nowIso()

  appendControlRecord(state, {
    agent: actorName,
    control: {
      op,
      channel: chName,
      members: [member.name],
      prev: { [member.name]: prevList },
      next: { [member.name]: nextList },
    },
  })
  persistBoardDiskState(state)
  return member
}

export function getChannelInfo(
  channelsMap: ReadonlyMap<string, InternalChannelState>,
  name: string,
): SwarmChannelInfo | null {
  const ch = channelsMap.get(name.toLowerCase())
  if (ch === undefined) return null
  return {
    name: ch.name,
    topic: ch.topic,
    created_by: ch.created_by,
    archived: ch.archived,
    default: ch.default,
  }
}

export function subscribeMemberToChannel(
  state: BoardMutableState,
  input: { readonly name?: string; readonly channel: string; readonly by?: string },
): SwarmMemberRecord {
  const actor = (input.by ?? 'coordinator').toLowerCase()
  const target = (input.name ?? actor).toLowerCase()
  return updateChannelSubscription(state, 'subscribe', input.channel, target, actor)
}

export function unsubscribeMemberFromChannel(
  state: BoardMutableState,
  input: { readonly name?: string; readonly channel: string; readonly by?: string },
): SwarmMemberRecord {
  const actor = (input.by ?? 'coordinator').toLowerCase()
  const target = (input.name ?? actor).toLowerCase()
  return updateChannelSubscription(state, 'unsubscribe', input.channel, target, actor)
}
