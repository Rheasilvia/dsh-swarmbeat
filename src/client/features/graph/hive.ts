import {
  computeTaskProgressSummary,
  isCoordinatorMember,
  type DecoratedBoardMessage,
  type SwarmGraphSnapshot,
  type SwarmMemberView,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
  type TaskBoardSnapshot,
} from '@shared'
import { extractLeadingBoardStatusTag } from '@client/domain/board-wake-parser'
import {
  isHeldOrPausedDisplayState,
  resolveMemberDisplayRole,
  resolveMemberDisplayState,
  type MemberDisplayRole,
  type MemberDisplayState,
} from '@client/domain/member-display'
import { isEligibleWorkstreamOwner, matchWorkstreamOwners } from '@client/domain/workstream-owners'
import {
  buildCurrentRoundDoneAgents,
  isReopenedSystemPost,
  resolveBoardRoundStartSeq,
} from '@client/domain/workstream-state'

export type HiveGroupState = 'done' | 'active' | 'blocked' | 'stopped' | 'queued'

export interface HiveMemberItem {
  readonly id: string
  readonly displayName: string
  readonly displayRole: MemberDisplayRole
  readonly displayState: MemberDisplayState
  readonly killed: boolean
  readonly isSending: boolean
}

export interface HiveGroup {
  readonly id: string
  readonly title: string
  readonly state: HiveGroupState
  readonly doneCount: number
  readonly totalCount: number
  readonly members: readonly HiveMemberItem[]
  readonly latestSeq: number | null
  readonly isSending: boolean
  readonly threadId?: string | undefined
  readonly threadGoal?: string | undefined
}

export interface HiveSummary {
  readonly coordinatorId: string | null
  readonly coordinatorName: string
  readonly groups: readonly HiveGroup[]
  readonly doneGroups: number
  readonly totalGroups: number
  readonly doneTasks: number
  readonly totalTasks: number
  readonly hasHostTasks?: boolean
}

export interface DeriveHiveSummaryInput {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly fallbackGraph?: SwarmGraphSnapshot
  readonly overview: SwarmOverviewView | null
  readonly cursorIndex: number
  readonly tasks?: TaskBoardSnapshot | null | undefined
}

const EXPLICIT_HIVE_STATE: Readonly<
  Record<SwarmOverviewView['workstreams'][number]['state'], HiveGroupState>
> = {
  done: 'done',
  blocked: 'blocked',
  failed: 'blocked',
  active: 'active',
  review: 'active',
  stopped: 'stopped',
  queued: 'queued',
}

function groupStateFromMembers(
  members: readonly HiveMemberItem[],
  explicitState?: SwarmOverviewView['workstreams'][number]['state'],
  boardFinished = false,
): HiveGroupState {
  if (explicitState !== undefined) return EXPLICIT_HIVE_STATE[explicitState]
  if (members.length > 0 && members.every((m) => m.displayState === 'done' || m.killed)) {
    return 'done'
  }
  if (
    members.some((m) => m.displayState === 'failed' || isHeldOrPausedDisplayState(m.displayState))
  ) {
    return 'blocked'
  }
  if (members.some((m) => m.displayState === 'working')) return 'active'
  if (members.length > 0 && (members.some((m) => m.displayState === 'stopped') || boardFinished)) {
    return 'stopped'
  }
  return 'queued'
}

function resolveActiveNonDefaultChannel(
  member: Pick<SwarmMemberView, 'channels' | 'home_channel'>,
  archivedChannels: ReadonlySet<string>,
): string {
  for (const raw of member.channels) {
    const trimmed = raw.trim()
    const lower = trimmed.toLowerCase()
    if (lower.length > 0 && lower !== 'main' && !archivedChannels.has(lower)) {
      return trimmed
    }
  }
  const home = member.home_channel.trim()
  const homeLower = home.toLowerCase()
  if (homeLower.length > 0 && homeLower !== 'main' && !archivedChannels.has(homeLower)) {
    return home
  }
  return 'main'
}

function createIndividualGroup(
  item: HiveMemberItem,
  latestSeqByMember: ReadonlyMap<string, number>,
  boardFinished: boolean,
): HiveGroup {
  const doneCount = item.displayState === 'done' || item.killed ? 1 : 0
  return {
    id: `hex-${item.id}`,
    title: item.displayName,
    state: groupStateFromMembers([item], undefined, boardFinished),
    doneCount,
    totalCount: 1,
    members: [item],
    latestSeq: latestSeqByMember.get(item.id) ?? null,
    isSending: item.isSending,
  }
}

function latestSeqForMembers(
  members: readonly HiveMemberItem[],
  latestSeqByMember: ReadonlyMap<string, number>,
): number | null {
  let latestSeq: number | null = null
  for (const member of members) {
    const seq = latestSeqByMember.get(member.id)
    if (seq !== undefined && (latestSeq === null || seq > latestSeq)) {
      latestSeq = seq
    }
  }
  return latestSeq
}

export function deriveHiveSummary({
  snapshot,
  messages,
  fallbackGraph,
  overview,
  cursorIndex,
  tasks,
}: DeriveHiveSummaryInput): HiveSummary {
  const clamped = Math.max(0, Math.min(messages.length, Math.trunc(cursorIndex)))
  const visible = messages.slice(0, clamped)
  const isAtLive = clamped === messages.length
  const currentSender = visible[visible.length - 1]?.agent.toLowerCase() ?? null

  const doneByVisible = new Set<string>()
  const latestSeqByMember = new Map<string, number>()
  for (const msg of visible) {
    if (isReopenedSystemPost(msg)) {
      doneByVisible.clear()
      continue
    }
    const author = msg.agent.toLowerCase()
    latestSeqByMember.set(author, msg.seq)
    if (extractLeadingBoardStatusTag(msg.text).statusTag === '[done]') {
      doneByVisible.add(author)
    } else {
      doneByVisible.delete(author)
    }
  }
  const roundStartSeq = resolveBoardRoundStartSeq(snapshot, messages)
  const doneInCurrentRound = buildCurrentRoundDoneAgents(messages, roundStartSeq)
  const liveBoardFinished = isAtLive && snapshot?.finished === true

  const archivedChannels = new Set<string>()
  if (snapshot !== null) {
    for (const ch of snapshot.channels) {
      if (ch.archived) {
        archivedChannels.add(ch.name.trim().toLowerCase())
      }
    }
  }

  const sourceMembers: readonly Pick<
    SwarmMemberView,
    | 'name'
    | 'role'
    | 'duty'
    | 'public_role'
    | 'state'
    | 'phase'
    | 'finished'
    | 'paused'
    | 'pauseState'
    | 'retired'
    | 'killed'
    | 'thread_id'
    | 'channels'
    | 'home_channel'
  >[] =
    snapshot !== null
      ? snapshot.members
      : (fallbackGraph?.nodes ?? []).map((node) => ({
          name: node.id,
          role: node.role,
          state: node.state,
          finished: false,
          paused: false,
          killed: node.state === 'killed',
          channels: ['main'],
          home_channel: 'main',
        }))

  const coordinator = sourceMembers.find((member) => isCoordinatorMember(member)) ?? null
  const coordinatorId = coordinator !== null ? coordinator.name.toLowerCase() : null
  const coordinatorName = coordinator !== null ? coordinator.name : 'coordinator'

  const workers = sourceMembers.filter(
    (member) => member.name.trim().toLowerCase() !== 'system' && isEligibleWorkstreamOwner(member),
  )

  const workerMap = new Map<string, HiveMemberItem>()
  const workerChannelMap = new Map<string, string>()

  for (const member of workers) {
    const id = member.name.toLowerCase()
    if (workerMap.has(id)) continue
    const baseState = resolveMemberDisplayState(member)
    const isLiveDone =
      baseState === 'done' ||
      ((baseState === 'waiting' || baseState === 'stopped') && doneInCurrentRound.has(id))
    const displayState: MemberDisplayState = !isAtLive
      ? doneByVisible.has(id)
        ? 'done'
        : currentSender === id
          ? 'working'
          : member.killed && baseState === 'killed'
            ? 'killed'
            : 'waiting'
      : isLiveDone
        ? 'done'
        : baseState

    workerMap.set(id, {
      id,
      displayName: member.name,
      displayRole: resolveMemberDisplayRole(member),
      displayState,
      killed: member.killed,
      isSending: currentSender === id,
    })
    workerChannelMap.set(id, resolveActiveNonDefaultChannel(member, archivedChannels))
  }

  const groups: HiveGroup[] = []
  const hasHostTasks = tasks !== undefined && tasks !== null && tasks.tasks.length > 0

  if (hasHostTasks) {
    const byThread = new Map<string, typeof tasks.tasks>()
    for (const task of tasks.tasks) {
      const list = byThread.get(task.thread_id)
      if (list !== undefined) list.push(task)
      else byThread.set(task.thread_id, [task])
    }
    for (const [threadId, threadTasks] of byThread) {
      const thread = tasks.threads.find((th) => th.id === threadId)
      const memberIds = new Set<string>()
      for (const task of threadTasks) {
        if (task.owner !== null) memberIds.add(task.owner.toLowerCase())
        if (task.reviewer_id !== null) memberIds.add(task.reviewer_id.toLowerCase())
      }
      for (const member of sourceMembers) {
        if (member.thread_id === threadId) memberIds.add(member.name.toLowerCase())
      }
      const members = [...memberIds]
        .map((id) => workerMap.get(id))
        .filter((item): item is HiveMemberItem => item !== undefined)
      const doneCount = threadTasks.filter((t) => t.state === 'done').length
      const state: HiveGroupState =
        doneCount === threadTasks.length
          ? 'done'
          : threadTasks.some((t) => t.state === 'blocked' || t.state === 'waiting')
            ? 'blocked'
            : threadTasks.some((t) => t.state === 'in_progress' || t.state === 'review')
              ? 'active'
              : 'queued'
      groups.push({
        id: threadId.startsWith('th-') ? threadId : `th-${threadId}`,
        title: thread?.title ?? threadId,
        threadId,
        threadGoal: thread?.goal,
        state,
        doneCount,
        totalCount: threadTasks.length,
        members,
        latestSeq: latestSeqForMembers(members, latestSeqByMember),
        isSending: members.some((m) => m.isSending),
      })
    }
  } else if (overview !== null && overview.workstreams.length > 0) {
    const assigned = new Set<string>()
    for (const ws of overview.workstreams) {
      const matched = matchWorkstreamOwners(ws, workers)
      const members: HiveMemberItem[] = []
      for (const owner of matched) {
        const id = owner.name.toLowerCase()
        const item = workerMap.get(id)
        if (item !== undefined) {
          members.push(item)
          assigned.add(id)
        }
      }
      const doneFromMembers = members.filter((m) => m.displayState === 'done' || m.killed).length
      const doneCount = isAtLive && ws.progress !== undefined ? ws.progress.done : doneFromMembers
      const totalCount =
        isAtLive && ws.progress !== undefined ? ws.progress.total : Math.max(1, members.length)
      groups.push({
        id: ws.id,
        title: ws.short.title,
        state: groupStateFromMembers(members, isAtLive ? ws.state : undefined, liveBoardFinished),
        doneCount,
        totalCount,
        members,
        latestSeq: latestSeqForMembers(members, latestSeqByMember),
        isSending: members.some((m) => m.isSending),
      })
    }

    for (const [id, item] of workerMap) {
      if (!assigned.has(id)) {
        groups.push(createIndividualGroup(item, latestSeqByMember, liveBoardFinished))
      }
    }
  } else {
    const hasNonMainChannel = [...workerChannelMap.values()].some((ch) => ch !== 'main')
    if (hasNonMainChannel) {
      const byChannel = new Map<string, { display: string; members: HiveMemberItem[] }>()
      for (const [id, item] of workerMap) {
        const ch = workerChannelMap.get(id) ?? 'main'
        if (ch === 'main') {
          groups.push(createIndividualGroup(item, latestSeqByMember, liveBoardFinished))
        } else {
          const chKey = ch.toLowerCase()
          const existing = byChannel.get(chKey)
          if (existing !== undefined) {
            existing.members.push(item)
          } else {
            byChannel.set(chKey, { display: ch, members: [item] })
          }
        }
      }
      for (const [chKey, entry] of byChannel) {
        const doneCount = entry.members.filter((m) => m.displayState === 'done' || m.killed).length
        groups.push({
          id: `ch-${chKey}`,
          title: `#${entry.display}`,
          state: groupStateFromMembers(entry.members, undefined, liveBoardFinished),
          doneCount,
          totalCount: entry.members.length,
          members: entry.members,
          latestSeq: latestSeqForMembers(entry.members, latestSeqByMember),
          isSending: entry.members.some((m) => m.isSending),
        })
      }
    } else {
      for (const item of workerMap.values()) {
        groups.push(createIndividualGroup(item, latestSeqByMember, liveBoardFinished))
      }
    }
  }

  const doneGroups = groups.filter((g) => g.state === 'done').length
  const taskTotals = hasHostTasks ? computeTaskProgressSummary(tasks) : null
  const doneTasks =
    taskTotals !== null ? taskTotals.done : groups.reduce((sum, g) => sum + g.doneCount, 0)
  const totalTasks =
    taskTotals !== null ? taskTotals.total : groups.reduce((sum, g) => sum + g.totalCount, 0)

  return {
    coordinatorId,
    coordinatorName,
    groups,
    doneGroups,
    totalGroups: groups.length,
    doneTasks,
    totalTasks,
    hasHostTasks,
  }
}
