import {
  parseSwarmOverviewView,
  type SwarmGraphSnapshot,
  type SwarmLatestPostSummary,
  type SwarmMemberView,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
  type SwarmStatusSnapshot,
} from '#protocol'
import { readJson, writeJsonAtomic } from './fs-store.ts'
import {
  isAuxiliaryRoleName,
  postsFromMessages,
  summarizePostText,
  type BoardMutableState,
  type BoardSnapshot,
  type MutableMemberRecord,
} from './board-types.ts'
import { homeChannelOfMember, listChannelInfos } from './board-channels.ts'
import {
  decorateBoardMessage,
  lastPostOfMember,
  memberParkedOn,
  memberStateOf,
} from './board-queries.ts'

function buildMemberView(state: BoardMutableState, m: MutableMemberRecord): SwarmMemberView {
  const last = lastPostOfMember(state.messages, m.name)
  return {
    name: m.name,
    role: m.role,
    state: memberStateOf(m),
    status: m.status,
    paused: m.paused,
    finished: m.finished,
    parked_on: memberParkedOn(m),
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

export function buildStatusSnapshot(state: BoardMutableState): SwarmStatusSnapshot {
  const allMembers = [...state.membersMap.values()]
  const killedCount = allMembers.filter((m) => m.killed).length
  const rows: SwarmMemberView[] = allMembers
    .filter((m) => !m.killed)
    .map((m) => buildMemberView(state, m))
  return {
    title: state.getTitle(),
    head: state.getHead(),
    finished: state.getFinished(),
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

export function buildGraphSnapshot(state: BoardMutableState): SwarmGraphSnapshot {
  const nodes = [...state.membersMap.values()]
    .filter((m) => !isAuxiliaryRoleName(m))
    .map((m) => ({
      id: m.name,
      role: m.role,
      state: memberStateOf(m),
    }))
  const nodeIds = new Set(nodes.map((node) => node.id))
  const edgeWeights = new Map<string, number>()

  for (const msg of postsFromMessages(state.messages)) {
    const author = state.membersMap.get(msg.agent.toLowerCase()) ?? null
    if (isAuxiliaryRoleName(author)) continue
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

export function buildBoardSnapshot(state: BoardMutableState): BoardSnapshot {
  const st = buildStatusSnapshot(state)
  return {
    swarm_id: state.swarmId,
    title: state.getTitle(),
    finished: state.getFinished(),
    head: state.getHead(),
    created_at: state.createdAt,
    killedCount: st.killedCount,
    counts: st.counts,
    members: st.members,
    channels: listChannelInfos(state.channelsMap, state.membersMap),
  }
}

export function buildProjectionSummary(state: BoardMutableState): SwarmProjectionSnapshot {
  const st = buildStatusSnapshot(state)
  const allPosts = postsFromMessages(state.messages)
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
    title: state.getTitle(),
    head: state.getHead(),
    finished: state.getFinished(),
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
