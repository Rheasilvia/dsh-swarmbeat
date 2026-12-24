import {
  isAuxiliaryMember,
  matchGroupMembers,
  parseMentions,
  type DecoratedBoardMessage,
  type MemberManualPauseState,
  type SwarmGraphSnapshot,
  type SwarmMemberDuty,
  type SwarmMemberPhase,
  type SwarmMemberRole,
  type SwarmMemberState,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
  type SwarmPublicRole,
  type TaskBoardSnapshot,
  type WorkstreamView,
} from '@shared'
import { matchWorkstreamOwners } from '@client/domain/workstream-owners'
import type { GraphPacingMode, GraphReplaySpeed } from '@client/state/preferences'

interface RosterEntry {
  readonly id: string
  readonly displayName: string
  readonly role: SwarmMemberRole
  readonly duty?: SwarmMemberDuty | undefined
  readonly public_role?: SwarmPublicRole | undefined
  readonly state: SwarmMemberState
  readonly phase?: SwarmMemberPhase | undefined
  readonly paused: boolean
  readonly pauseState?: MemberManualPauseState
  readonly finished: boolean
  readonly retired?: boolean | undefined
  readonly killed: boolean
  readonly threadId?: string | undefined
  readonly channel: string
}

export interface GraphTimelineNode extends Omit<RosterEntry, 'threadId'> {
  readonly postCount: number
  readonly active: boolean
  readonly postedWithoutMention: boolean
  readonly workstreamId: string | null
  readonly workstreamLabel: string | null
}

export interface GraphTimelineEdge {
  readonly from: string
  readonly to: string
  readonly kind: 'mention' | 'all'
  readonly count: number
  readonly latestSeq: number
}

export interface GraphTimelineSnapshot {
  readonly nodes: readonly GraphTimelineNode[]
  readonly edges: readonly GraphTimelineEdge[]
  readonly totalPosts: number
  readonly visiblePostCount: number
  readonly cursorIndex: number
  readonly currentPost: DecoratedBoardMessage | null
  readonly spanMs: number
  readonly allBroadcastCount: number
}

export interface DeriveGraphTimelineInput {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly fallbackGraph: SwarmGraphSnapshot
  readonly cursorIndex: number
  readonly hideInactive: boolean
  readonly expandAll: boolean
  readonly overview?: SwarmOverviewView | null
  readonly tasks?: TaskBoardSnapshot | null | undefined
}

type MutableEdge = {
  from: string
  to: string
  kind: 'mention' | 'all'
  count: number
  latestSeq: number
}

function edgeKey(from: string, to: string, kind: 'mention' | 'all'): string {
  return `${from}\u0000${to}\u0000${kind}`
}

function upsertEdge(
  map: Map<string, MutableEdge>,
  from: string,
  to: string,
  kind: 'mention' | 'all',
  seq: number,
): void {
  const key = edgeKey(from, to, kind)
  const existing = map.get(key)
  if (existing !== undefined) {
    existing.count += 1
    existing.latestSeq = seq
  } else {
    map.set(key, { from, to, kind, count: 1, latestSeq: seq })
  }
}

export function formatDurationSpan(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0
  const totalSeconds = Math.floor(safeMs / 1000)
  if (totalSeconds < 60) {
    return `${String(totalSeconds)}s`
  }
  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalMinutes < 60) {
    return seconds > 0 ? `${String(totalMinutes)}m ${String(seconds)}s` : `${String(totalMinutes)}m`
  }
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes > 0 ? `${String(hours)}h ${String(minutes)}m` : `${String(hours)}h`
}

export function computeReplayStepDelayMs(
  messages: readonly DecoratedBoardMessage[],
  nextIndex: number,
  pacing: GraphPacingMode,
  speed: GraphReplaySpeed,
): number {
  const safeSpeed = speed > 0 ? speed : 1
  if (pacing === 'even') {
    return Math.max(120, Math.round(900 / safeSpeed))
  }
  const prevMsg = messages[nextIndex - 1]
  const nextMsg = messages[nextIndex]
  if (prevMsg === undefined || nextMsg === undefined) {
    return Math.max(120, Math.round(900 / safeSpeed))
  }
  const prevMs = Date.parse(prevMsg.time)
  const nextMs = Date.parse(nextMsg.time)
  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs)) {
    return Math.max(120, Math.round(900 / safeSpeed))
  }
  const rawDelta = Math.max(250, Math.min(4000, Math.abs(nextMs - prevMs)))
  return Math.max(120, Math.round(rawDelta / safeSpeed))
}

function resolveActiveHomeChannel(
  homeChannel: string,
  channels: readonly string[],
  archivedChannels: ReadonlySet<string>,
): string {
  const trimmedHome = homeChannel.trim()
  if (trimmedHome.length > 0 && !archivedChannels.has(trimmedHome.toLowerCase())) {
    return trimmedHome
  }
  for (const ch of channels) {
    const trimmed = ch.trim()
    if (trimmed.length > 0 && !archivedChannels.has(trimmed.toLowerCase())) {
      return trimmed
    }
  }
  return 'main'
}

function truncateSectorLabel(title: string): string {
  const trimmed = title.trim()
  return trimmed.length > 24 ? `${trimmed.slice(0, 23)}…` : trimmed
}

function formatWorkstreamSectorLabel(ws: Pick<WorkstreamView, 'id' | 'short'>): string {
  const title = ws.short.title.trim()
  if (title.length > 0) return truncateSectorLabel(title)
  return ws.id.startsWith('ws-') ? ws.id.slice(3) : ws.id
}

export function deriveGraphTimeline({
  snapshot,
  messages,
  fallbackGraph,
  cursorIndex,
  hideInactive,
  expandAll,
  overview = null,
  tasks = null,
}: DeriveGraphTimelineInput): GraphTimelineSnapshot {
  const rosterMap = new Map<string, RosterEntry>()
  const archivedChannels = new Set<string>()
  if (snapshot !== null) {
    for (const ch of snapshot.channels) {
      if (ch.archived) archivedChannels.add(ch.name.toLowerCase())
    }
    for (const member of snapshot.members) {
      const id = member.name.toLowerCase()
      if (id === 'system' || isAuxiliaryMember({ name: id, role: member.role })) continue
      rosterMap.set(id, {
        id,
        displayName: member.name,
        role: member.role,
        duty: member.duty,
        public_role: member.public_role,
        state: member.killed ? 'killed' : member.state,
        phase: member.phase,
        paused: member.paused,
        ...(member.pauseState !== undefined ? { pauseState: member.pauseState } : {}),
        finished: member.finished,
        retired: member.retired,
        killed: member.killed,
        threadId: member.thread_id,
        channel: resolveActiveHomeChannel(member.home_channel, member.channels, archivedChannels),
      })
    }
  }

  for (const node of fallbackGraph.nodes) {
    const id = node.id.toLowerCase()
    if (id === 'system' || isAuxiliaryMember({ name: id, role: node.role }) || rosterMap.has(id)) {
      continue
    }
    rosterMap.set(id, {
      id,
      displayName: node.id,
      role: node.role,
      state: node.state,
      paused: false,
      finished: false,
      killed: node.state === 'killed',
      channel: 'main',
    })
  }

  for (const msg of messages) {
    const author = msg.agent.toLowerCase()
    if (author === 'system' || isAuxiliaryMember({ name: author }) || rosterMap.has(author))
      continue
    rosterMap.set(author, {
      id: author,
      displayName: msg.agent,
      role: author === 'coordinator' ? 'coordinator' : 'worker',
      state: 'waiting',
      paused: false,
      finished: false,
      killed: false,
      channel: 'main',
    })
  }

  const orderedEntries = [...rosterMap.values()].sort((a, b) => {
    if (a.role === 'coordinator' && b.role !== 'coordinator') return -1
    if (a.role !== 'coordinator' && b.role === 'coordinator') return 1
    return 0
  })

  const totalPosts = messages.length
  const clampedCursor = Math.max(0, Math.min(totalPosts, Math.trunc(cursorIndex)))
  const visible = messages.slice(0, clampedCursor)
  const rosterIds = [...rosterMap.keys()]

  const postCounts = new Map<string, number>()
  const postedWithoutMentionSet = new Set<string>()
  const edgesMap = new Map<string, MutableEdge>()
  let allBroadcastCount = 0

  for (const msg of visible) {
    const sender = msg.agent.toLowerCase()
    if (sender === 'system' || !rosterMap.has(sender)) continue
    postCounts.set(sender, (postCounts.get(sender) ?? 0) + 1)
    const isBroadcast = msg.all === true || parseMentions(msg.text).all
    if (isBroadcast) allBroadcastCount += 1
    const directTargets = new Set<string>()
    for (const target of msg.mentions) {
      const normalized = target.toLowerCase()
      if (rosterMap.has(normalized)) {
        if (normalized !== sender) directTargets.add(normalized)
      } else {
        for (const memberId of matchGroupMembers(normalized, rosterIds)) {
          if (memberId !== sender) directTargets.add(memberId)
        }
      }
    }
    for (const target of msg.via_channel ?? []) {
      const normalized = target.toLowerCase()
      if (normalized !== sender && rosterMap.has(normalized)) directTargets.add(normalized)
    }
    if (directTargets.size > 0) {
      for (const target of directTargets) upsertEdge(edgesMap, sender, target, 'mention', msg.seq)
    } else if (isBroadcast) {
      if (expandAll) {
        for (const entry of orderedEntries) {
          if (entry.id !== sender) upsertEdge(edgesMap, sender, entry.id, 'all', msg.seq)
        }
      }
    } else {
      postedWithoutMentionSet.add(sender)
    }
  }

  if (messages.length === 0 && fallbackGraph.edges.length > 0) {
    for (const edge of fallbackGraph.edges) {
      const from = edge.from.toLowerCase()
      const to = edge.to.toLowerCase()
      if (!rosterMap.has(from) || !rosterMap.has(to)) continue
      const key = edgeKey(from, to, 'mention')
      edgesMap.set(key, {
        from,
        to,
        kind: 'mention',
        count: Math.max(1, edge.weight),
        latestSeq: 0,
      })
    }
  }

  const allEdges: GraphTimelineEdge[] = [...edgesMap.values()]
  const activeNodeSet = new Set<string>()
  for (const [id, count] of postCounts) {
    if (count > 0) activeNodeSet.add(id)
  }
  for (const edge of allEdges) {
    activeNodeSet.add(edge.from)
    activeNodeSet.add(edge.to)
  }

  const memberToWorkstream = new Map<string, { readonly id: string; readonly label: string }>()
  if (tasks !== null && tasks.tasks.length > 0) {
    const threadById = new Map(tasks.threads.map((th) => [th.id, th]))
    const assign = (raw: string | null | undefined, threadId: string) => {
      if (!raw) return
      const key = raw.toLowerCase()
      if (memberToWorkstream.has(key)) return
      const title = threadById.get(threadId)?.title ?? threadId
      memberToWorkstream.set(key, {
        id: threadId.startsWith('th-') ? threadId : `th-${threadId}`,
        label: truncateSectorLabel(title),
      })
    }
    for (const task of tasks.tasks) {
      assign(task.owner, task.thread_id)
      assign(task.reviewer_id, task.thread_id)
    }
    for (const entry of orderedEntries) {
      if (entry.threadId !== undefined) assign(entry.id, entry.threadId)
    }
  } else if (overview !== null && overview.workstreams.length > 0) {
    const eligibleEntries = orderedEntries.map((entry) => ({
      name: entry.displayName,
      role: entry.role,
    }))
    for (const ws of overview.workstreams) {
      const matched = matchWorkstreamOwners(ws, eligibleEntries)
      const label = formatWorkstreamSectorLabel(ws)
      for (const owner of matched) {
        const lower = owner.name.toLowerCase()
        if (!memberToWorkstream.has(lower)) {
          memberToWorkstream.set(lower, { id: ws.id, label })
        }
      }
    }
  }

  const allNodes: GraphTimelineNode[] = orderedEntries.map((entry) => {
    const matchedWs = memberToWorkstream.get(entry.id)
    const { threadId: _, ...base } = entry
    return {
      ...base,
      postCount: postCounts.get(entry.id) ?? 0,
      active: activeNodeSet.has(entry.id),
      postedWithoutMention: postedWithoutMentionSet.has(entry.id),
      workstreamId: matchedWs?.id ?? null,
      workstreamLabel: matchedWs?.label ?? null,
    }
  })

  const shouldFilterInactive = hideInactive && visible.length > 0
  const nodes = shouldFilterInactive ? allNodes.filter((node) => node.active) : allNodes
  const keptIds = new Set(nodes.map((node) => node.id))
  const edges = shouldFilterInactive
    ? allEdges.filter((edge) => keptIds.has(edge.from) && keptIds.has(edge.to))
    : allEdges

  let spanMs = 0
  const firstVisible = visible[0]
  const lastVisible = visible[visible.length - 1]
  if (firstVisible !== undefined && lastVisible !== undefined) {
    const startMs = Date.parse(firstVisible.time)
    const endMs = Date.parse(lastVisible.time)
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      spanMs = endMs - startMs
    }
  }

  return {
    nodes,
    edges,
    totalPosts,
    visiblePostCount: visible.length,
    cursorIndex: clampedCursor,
    currentPost: lastVisible ?? null,
    spanMs,
    allBroadcastCount,
  }
}
