import {
  deriveMemberState,
  formatMemberParkedOn,
  isAuxiliaryMember,
  parseSwarmOverviewView,
  type BoardPostRecord,
  type BoardRecord,
  type SwarmGraphSnapshot,
  type SwarmLatestPostSummary,
  type SwarmMemberView,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
  type SwarmStatusSnapshot,
} from '#protocol'
import { readJson, writeJsonAtomic } from './fs-store.ts'
import {
  isControlRecord,
  postsFromMessages,
  summarizePostText,
  type BoardReadView,
  type BoardSnapshot,
  type MutableMemberRecord,
} from './board-types.ts'
import { homeChannelOfMember, listChannelInfos } from './board-channels.ts'
import { decorateBoardMessage } from './board-queries.ts'

function lastPostOfMember(records: readonly BoardRecord[], name: string): BoardPostRecord | null {
  const target = name.toLowerCase()
  for (let index = records.length - 1; index >= 0; index--) {
    const msg = records[index]
    if (msg !== undefined && !isControlRecord(msg) && msg.agent === target) {
      return msg
    }
  }
  return null
}

function buildMemberView(state: BoardReadView, m: MutableMemberRecord): SwarmMemberView {
  const last = lastPostOfMember(state.records, m.name)
  return {
    name: m.name,
    role: m.role,
    state: deriveMemberState(m),
    status: m.status,
    paused: m.paused,
    finished: m.finished,
    parked_on: formatMemberParkedOn(m),
    read: m.last_read_seq,
    last_post: last !== null ? `#${String(last.seq)} ${last.time}` : '—',
    model: m.model,
    channels: [...m.channels],
    home_channel: homeChannelOfMember(state.membersMap, state.channelsMap, m),
    workspace: m.workspace,
    fork_of: m.fork_of,
    killed: m.killed,
    conversation_id: m.conversation_id,
    ...(m.dsh_session_id !== undefined ? { dsh_session_id: m.dsh_session_id } : {}),
  }
}

export function buildStatusSnapshot(state: BoardReadView): SwarmStatusSnapshot {
  const allMembers = [...state.membersMap.values()]
  const killedCount = allMembers.filter((m) => m.killed).length
  const rows: SwarmMemberView[] = allMembers
    .filter((m) => !m.killed)
    .map((m) => buildMemberView(state, m))
  return {
    title: state.title,
    head: state.head,
    finished: state.finished,
    killedCount,
    counts: {
      members: allMembers.length,
      live: rows.length,
      waiting: rows.filter((row) => row.state === 'waiting').length,
      working: rows.filter((row) => row.state === 'working').length,
      killed: killedCount,
    },
    members: rows,
  }
}

export function buildGraphSnapshot(state: BoardReadView): SwarmGraphSnapshot {
  const nodes = [...state.membersMap.values()]
    .filter((m) => !isAuxiliaryMember(m))
    .map((m) => ({
      id: m.name,
      role: m.role,
      state: deriveMemberState(m),
    }))
  const nodeIds = new Set(nodes.map((node) => node.id))
  const edgeWeights = new Map<string, number>()

  for (const msg of postsFromMessages(state.records)) {
    const author = state.membersMap.get(msg.agent.toLowerCase()) ?? null
    if (isAuxiliaryMember(author)) continue
    const decorated = decorateBoardMessage(state, msg)
    const targets = new Set<string>([...decorated.mentions, ...(decorated.via_channel ?? [])])
    if (decorated.all === true) {
      for (const id of nodeIds) {
        targets.add(id)
      }
    }
    for (const target of targets) {
      if (target === msg.agent || !nodeIds.has(target)) continue
      const key = `${msg.agent}\u0000${target}`
      edgeWeights.set(key, (edgeWeights.get(key) ?? 0) + 1)
    }
  }

  return {
    nodes,
    edges: [...edgeWeights.entries()].map(([key, weight]) => {
      const separator = key.indexOf('\u0000')
      return {
        from: key.slice(0, separator),
        to: key.slice(separator + 1),
        weight,
      }
    }),
  }
}

export function buildBoardSnapshot(state: BoardReadView): BoardSnapshot {
  const st = buildStatusSnapshot(state)
  return {
    swarm_id: state.swarmId,
    title: state.title,
    finished: state.finished,
    head: state.head,
    created_at: state.createdAt,
    killedCount: st.killedCount,
    counts: st.counts,
    members: st.members,
    channels: listChannelInfos(state.channelsMap, state.membersMap),
  }
}

export function buildProjectionSummary(state: BoardReadView): SwarmProjectionSnapshot {
  const st = buildStatusSnapshot(state)
  const allPosts = postsFromMessages(state.records)
  const latest = allPosts[allPosts.length - 1]
  const latestPost: SwarmLatestPostSummary | null =
    latest !== undefined
      ? {
          seq: latest.seq,
          agent: latest.agent,
          channel: latest.channel ?? 'main',
          time: latest.time,
          preview: summarizePostText(latest.text),
        }
      : null
  const projectionMembers = [...state.membersMap.values()].map((m) => buildMemberView(state, m))
  return {
    swarmId: state.swarmId,
    title: state.title,
    head: state.head,
    finished: state.finished,
    counts: st.counts,
    members: projectionMembers,
    channels: listChannelInfos(state.channelsMap, state.membersMap),
    latest_post: latestPost,
  }
}

export function readOverviewViewFromDisk(viewFile: string): SwarmOverviewView | null {
  const raw = readJson<unknown>(viewFile, null)
  if (raw === null) return null
  return parseSwarmOverviewView(raw)
}

export function writeOverviewViewToDisk(viewFile: string, view: SwarmOverviewView): void {
  const validated = parseSwarmOverviewView(view)
  writeJsonAtomic(viewFile, validated)
}
