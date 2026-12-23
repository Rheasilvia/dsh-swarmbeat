import {
  deriveMemberState,
  formatMemberParkedOn,
  getRoleCapabilities,
  isAuxiliaryMember,
  isMonitorMember,
  matchGroupMembers,
  parseSwarmOverviewView,
  type BoardPostRecord,
  type DecoratedBoardMessage,
  type SwarmGraphSnapshot,
  type SwarmLatestPostSummary,
  type SwarmMemberView,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
  type SwarmStatusSnapshot,
} from '@shared'
import { writeJsonAtomic } from '@host/platform'
import { readJson } from './fs-store.ts'
import { formatMonitorStatusMarkdown, formatSwarmStatusMarkdown } from './status-format.ts'
import {
  postsFromMessages,
  summarizePostText,
  type BoardReadView,
  type BoardSnapshot,
  type MutableMemberRecord,
} from './types.ts'
import { homeChannelOfMember, listChannelInfos } from './channels.ts'
import { lastPostOfMember } from './log.ts'
import { decorateBoardMessage, messageConcernsMember } from './queries.ts'

function countUnreadForMember(
  state: BoardReadView,
  member: MutableMemberRecord,
  posts: readonly BoardPostRecord[],
  decoratedCache: Map<number, DecoratedBoardMessage>,
): number {
  if (member.killed) return 0
  const lastReadSeq = Number(member.last_read_seq) || 0
  let count = 0
  for (const post of posts) {
    if (post.seq <= lastReadSeq || post.agent === member.name) continue
    let decorated = decoratedCache.get(post.seq)
    if (decorated === undefined) {
      decorated = decorateBoardMessage(state, post)
      decoratedCache.set(post.seq, decorated)
    }
    if (messageConcernsMember(state, member, decorated, { mentionsOnly: false })) {
      count += 1
    }
  }
  return count
}

function projectMemberForBoardState(
  state: BoardReadView,
  member: MutableMemberRecord,
): MutableMemberRecord {
  if (!state.finished || member.killed || !getRoleCapabilities(member).stoppedOnFinish) {
    return member
  }
  if (
    deriveMemberState(member) === 'stopped' &&
    !member.paused &&
    member.manual_pause === undefined &&
    member.wake_mode === 'mentions' &&
    member.wait_since === 0
  ) {
    return member
  }
  const normalized: MutableMemberRecord = {
    ...member,
    status: 'stopped',
    phase: 'stopped',
    paused: false,
    wake_mode: 'mentions',
    wait_since: 0,
  }
  Reflect.deleteProperty(normalized, 'manual_pause')
  return normalized
}

function buildMemberView(
  state: BoardReadView,
  rawMember: MutableMemberRecord,
  posts: readonly BoardPostRecord[],
  decoratedCache: Map<number, DecoratedBoardMessage>,
): SwarmMemberView {
  const m = projectMemberForBoardState(state, rawMember)
  const last = lastPostOfMember(state.records, m.name)
  return {
    name: m.name,
    role: m.role,
    state: deriveMemberState(m),
    status: m.status,
    paused: m.manual_pause ? m.manual_pause.state === 'paused' : m.paused,
    ...(m.manual_pause ? { pauseState: m.manual_pause.state } : {}),
    finished: m.finished,
    parked_on: formatMemberParkedOn(m),
    read: m.last_read_seq,
    last_post: last !== null ? `#${String(last.seq)} ${last.time}` : '—',
    last_park_blocked_seq: Number(m.last_park_blocked_seq) || 0,
    unread: countUnreadForMember(state, m, posts, decoratedCache),
    model: m.model,
    channels: [...m.channels],
    home_channel: homeChannelOfMember(state.membersMap, state.channelsMap, m),
    workspace: m.workspace,
    ...(m.workspaces !== undefined ? { workspaces: [...m.workspaces] } : {}),
    fork_of: m.fork_of,
    killed: m.killed,
    conversation_id: m.conversation_id,
    ...(m.dsh_session_id !== undefined ? { dsh_session_id: m.dsh_session_id } : {}),
    ...(m.duty !== undefined ? { duty: m.duty } : {}),
    ...(m.public_role !== undefined ? { public_role: m.public_role } : {}),
    ...(m.confinement !== undefined ? { confinement: m.confinement } : {}),
    ...(m.legacy_role_origin !== undefined ? { legacy_role_origin: m.legacy_role_origin } : {}),
    ...(m.retired === true ? { retired: true } : {}),
  }
}

export function buildStatusSnapshot(state: BoardReadView): SwarmStatusSnapshot {
  const allMembers = [...state.membersMap.values()]
  const killedCount = allMembers.filter((m) => m.killed).length
  const posts = postsFromMessages(state.records)
  const decoratedCache = new Map<number, DecoratedBoardMessage>()
  const rows: SwarmMemberView[] = allMembers
    .filter((m) => !m.killed)
    .map((m) => buildMemberView(state, m, posts, decoratedCache))
  return {
    title: state.title,
    head: state.head,
    tail_from_seq: state.head,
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
    .map((raw) => {
      const m = projectMemberForBoardState(state, raw)
      return {
        id: m.name,
        role: m.role,
        state: deriveMemberState(m),
      }
    })
  const nodeIds = new Set(nodes.map((node) => node.id))
  const edgeWeights = new Map<string, number>()

  for (const msg of postsFromMessages(state.records)) {
    const author = state.membersMap.get(msg.agent.toLowerCase()) ?? null
    if (isAuxiliaryMember(author)) continue
    const decorated = decorateBoardMessage(state, msg)
    const expandedMentions = decorated.mentions.flatMap((mention) =>
      nodeIds.has(mention) ? [mention] : matchGroupMembers(mention, nodeIds),
    )
    const targets = new Set<string>([...expandedMentions, ...(decorated.via_channel ?? [])])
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
  let roundStartSeq = 0
  for (let index = allPosts.length - 1; index >= 0; index -= 1) {
    const post = allPosts[index]!
    if (post.agent.toLowerCase() === 'system' && /^\s*\[reopened\]/i.test(post.text)) {
      roundStartSeq = post.seq
      break
    }
  }
  const decoratedCache = new Map<number, DecoratedBoardMessage>()
  const projectionMembers = [...state.membersMap.values()].map((m) =>
    buildMemberView(state, m, allPosts, decoratedCache),
  )
  const hasLiveMonitor = [...state.membersMap.values()].some(
    (member) => !member.killed && member.retired !== true && isMonitorMember(member),
  )
  const effectiveMonitorMode = state.monitorMode ?? (hasLiveMonitor ? 'active' : 'passive')
  return {
    swarmId: state.swarmId,
    title: state.title,
    head: state.head,
    ...(roundStartSeq > 0 ? { round_start_seq: roundStartSeq } : {}),
    finished: state.finished,
    counts: st.counts,
    members: projectionMembers,
    channels: listChannelInfos(state.channelsMap, state.membersMap),
    latest_post: latestPost,
    ...(state.promptSuggestion !== null ? { prompt_suggestion: state.promptSuggestion } : {}),
    ...(state.taskVersion !== undefined ? { task_version: state.taskVersion } : {}),
    ...(state.eventHead !== undefined ? { event_head: state.eventHead } : {}),
    monitor_mode: effectiveMonitorMode,
    monitor_threshold_ms: state.monitorThresholdMs ?? 1_200_000,
    ...(state.stallAlert !== undefined ? { stall_alert: state.stallAlert } : {}),
    ...(state.monitorStatusNote !== undefined
      ? { monitor_status_note: state.monitorStatusNote }
      : {}),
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

export function formatBoardStatus(
  view: BoardReadView,
  status: SwarmStatusSnapshot,
  channelsEnabled: boolean,
): string {
  return formatSwarmStatusMarkdown(status, {
    swarmId: view.swarmId,
    channels: [...view.channelsMap.keys()],
    channelsEnabled,
  })
}

export function formatBoardMonitorStatus(
  view: BoardReadView,
  status: SwarmStatusSnapshot,
  channelsEnabled: boolean,
): string {
  return formatMonitorStatusMarkdown(status, {
    head: status.head,
    channels: [...view.channelsMap.keys()],
    channelsEnabled,
  })
}
