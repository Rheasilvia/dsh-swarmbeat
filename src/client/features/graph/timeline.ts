import {
  isMonitorName,
  isNarratorName,
  matchGroupMembers,
  parseMentions,
  type DecoratedBoardMessage,
  type SwarmGraphSnapshot,
  type SwarmMemberRole,
  type SwarmMemberState,
  type SwarmProjectionSnapshot,
} from '@shared'
import type { GraphPacingMode, GraphReplaySpeed } from '@client/state/preferences'

export interface GraphTimelineNode {
  readonly id: string
  readonly displayName: string
  readonly role: SwarmMemberRole
  readonly state: SwarmMemberState
  readonly paused: boolean
  readonly finished: boolean
  readonly killed: boolean
  readonly postCount: number
  readonly active: boolean
  readonly postedWithoutMention: boolean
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
}

interface RosterEntry {
  readonly id: string
  readonly displayName: string
  readonly role: SwarmMemberRole
  readonly state: SwarmMemberState
  readonly paused: boolean
  readonly finished: boolean
  readonly killed: boolean
}

function isAuxiliaryMember(name: string, role?: SwarmMemberRole): boolean {
  if (role === 'narrator' || role === 'monitor') return true
  return isNarratorName(name) || isMonitorName(name)
}

function edgeKey(from: string, to: string, kind: 'mention' | 'all'): string {
  return `${from}\u0000${to}\u0000${kind}`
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

export function deriveGraphTimeline({
  snapshot,
  messages,
  fallbackGraph,
  cursorIndex,
  hideInactive,
  expandAll,
}: DeriveGraphTimelineInput): GraphTimelineSnapshot {
  const rosterMap = new Map<string, RosterEntry>()

  if (snapshot !== null) {
    for (const member of snapshot.members) {
      const id = member.name.toLowerCase()
      if (id === 'system' || isAuxiliaryMember(id, member.role)) continue
      rosterMap.set(id, {
        id,
        displayName: member.name,
        role: member.role,
        state: member.killed ? 'killed' : member.state,
        paused: member.paused,
        finished: member.finished,
        killed: member.killed,
      })
    }
  }

  for (const node of fallbackGraph.nodes) {
    const id = node.id.toLowerCase()
    if (id === 'system' || isAuxiliaryMember(id, node.role) || rosterMap.has(id)) continue
    rosterMap.set(id, {
      id,
      displayName: node.id,
      role: node.role,
      state: node.state,
      paused: false,
      finished: false,
      killed: node.state === 'killed',
    })
  }

  for (const msg of messages) {
    const author = msg.agent.toLowerCase()
    if (author === 'system' || isAuxiliaryMember(author) || rosterMap.has(author)) continue
    rosterMap.set(author, {
      id: author,
      displayName: msg.agent,
      role: author === 'coordinator' ? 'coordinator' : 'worker',
      state: 'waiting',
      paused: false,
      finished: false,
      killed: false,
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
  const edgesMap = new Map<
    string,
    { from: string; to: string; kind: 'mention' | 'all'; count: number; latestSeq: number }
  >()
  let allBroadcastCount = 0

  for (const msg of visible) {
    const sender = msg.agent.toLowerCase()
    if (sender === 'system' || !rosterMap.has(sender)) continue
    postCounts.set(sender, (postCounts.get(sender) ?? 0) + 1)

    const isBroadcast = msg.all === true || parseMentions(msg.text).all
    if (isBroadcast) {
      allBroadcastCount += 1
    }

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
    if (msg.via_channel !== undefined) {
      for (const target of msg.via_channel) {
        const normalized = target.toLowerCase()
        if (normalized !== sender && rosterMap.has(normalized)) {
          directTargets.add(normalized)
        }
      }
    }

    if (directTargets.size > 0) {
      for (const target of directTargets) {
        const key = edgeKey(sender, target, 'mention')
        const existing = edgesMap.get(key)
        if (existing !== undefined) {
          existing.count += 1
          existing.latestSeq = msg.seq
        } else {
          edgesMap.set(key, {
            from: sender,
            to: target,
            kind: 'mention',
            count: 1,
            latestSeq: msg.seq,
          })
        }
      }
    } else if (isBroadcast) {
      if (expandAll) {
        for (const entry of orderedEntries) {
          if (entry.id === sender) continue
          const key = edgeKey(sender, entry.id, 'all')
          const existing = edgesMap.get(key)
          if (existing !== undefined) {
            existing.count += 1
            existing.latestSeq = msg.seq
          } else {
            edgesMap.set(key, {
              from: sender,
              to: entry.id,
              kind: 'all',
              count: 1,
              latestSeq: msg.seq,
            })
          }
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

  const allNodes: GraphTimelineNode[] = orderedEntries.map((entry) => ({
    id: entry.id,
    displayName: entry.displayName,
    role: entry.role,
    state: entry.state,
    paused: entry.paused,
    finished: entry.finished,
    killed: entry.killed,
    postCount: postCounts.get(entry.id) ?? 0,
    active: activeNodeSet.has(entry.id),
    postedWithoutMention: postedWithoutMentionSet.has(entry.id),
  }))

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
