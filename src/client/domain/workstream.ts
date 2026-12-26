import {
  isAuxiliaryMember,
  isCoordinatorMember,
  type DecoratedBoardMessage,
  type SwarmMemberView,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
  type WorkstreamView,
} from '@shared'
import { extractLeadingBoardStatusTag } from './board-messages.ts'
import { resolveMemberDisplayState } from './member-display.ts'

export function workstreamIdForMember(name: string): string {
  return `ws-${name.replace(/[^a-z0-9-]/gu, '-') || 'member'}`
}

export function isEligibleWorkstreamOwner(member: Pick<SwarmMemberView, 'name' | 'role'>): boolean {
  return !isCoordinatorMember(member) && !isAuxiliaryMember(member)
}

function collectMatchedMembers<T extends Pick<SwarmMemberView, 'name' | 'role'>>(
  candidates: Iterable<string>,
  eligibleByLower: ReadonlyMap<string, T>,
): readonly T[] {
  const seen = new Set<string>()
  const matched: T[] = []
  for (const rawName of candidates) {
    const key = rawName.toLowerCase()
    if (seen.has(key)) continue
    const member = eligibleByLower.get(key)
    if (member === undefined) continue
    seen.add(key)
    matched.push(member)
  }
  return matched
}

export function matchWorkstreamOwners<T extends Pick<SwarmMemberView, 'name' | 'role'>>(
  workstream: Pick<WorkstreamView, 'id' | 'owners' | 'short' | 'refs'>,
  members: readonly T[],
): readonly T[] {
  const eligible = members.filter(isEligibleWorkstreamOwner)
  if (eligible.length === 0) return []

  const eligibleByLower = new Map<string, T>()
  for (const member of eligible) {
    const key = member.name.toLowerCase()
    if (!eligibleByLower.has(key)) {
      eligibleByLower.set(key, member)
    }
  }

  if (workstream.owners !== undefined && workstream.owners.length > 0) {
    const ownerCandidates = workstream.owners
      .map((entry) => entry.trim().replace(/^@/u, '').trim())
      .filter((entry) => entry.length > 0)
    const fromOwners = collectMatchedMembers(ownerCandidates, eligibleByLower)
    if (fromOwners.length > 0) return fromOwners
  }

  const refCandidates = workstream.refs
    .map((ref) => ref.trim())
    .filter((ref) => ref.startsWith('@') && !ref.startsWith('@#'))
    .map((ref) => ref.slice(1).trim())
    .filter((name) => name.length > 0)
  if (refCandidates.length > 0) {
    const fromRefs = collectMatchedMembers(refCandidates, eligibleByLower)
    if (fromRefs.length > 0) return fromRefs
  }

  const normalizedTitle = workstream.short.title.trim().replace(/^@/u, '').toLowerCase()
  const wsIdLower = workstream.id.trim().toLowerCase()
  return eligible.filter((member) => {
    const lowerName = member.name.toLowerCase()
    return (
      lowerName === normalizedTitle ||
      wsIdLower === `ws-${lowerName}` ||
      wsIdLower === workstreamIdForMember(member.name).toLowerCase()
    )
  })
}

export type BoardRoundMessage = Pick<DecoratedBoardMessage, 'seq' | 'agent' | 'text'>

const RECONCILE_OPEN_WORKSTREAM_STATES = new Set<WorkstreamView['state']>([
  'active',
  'queued',
  'review',
])

export function isReopenedSystemPost(msg: Pick<DecoratedBoardMessage, 'agent' | 'text'>): boolean {
  return msg.agent.trim().toLowerCase() === 'system' && /^\s*\[reopened\]/i.test(msg.text)
}

export function resolveBoardRoundStartSeq(
  snapshot: Pick<SwarmProjectionSnapshot, 'round_start_seq'> | null | undefined,
  messages: readonly BoardRoundMessage[] | undefined,
): number {
  if (snapshot?.round_start_seq !== undefined && snapshot.round_start_seq > 0) {
    return snapshot.round_start_seq
  }
  if (messages === undefined) return 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (msg !== undefined && isReopenedSystemPost(msg)) {
      return msg.seq
    }
  }
  return 0
}

export function hasCurrentRoundDonePost(
  latestPost: Pick<DecoratedBoardMessage, 'seq' | 'text'> | undefined,
  roundStartSeq: number,
): boolean {
  return (
    latestPost !== undefined &&
    latestPost.seq > roundStartSeq &&
    extractLeadingBoardStatusTag(latestPost.text).statusTag === '[done]'
  )
}

export function buildCurrentRoundDoneAgents(
  messages: readonly BoardRoundMessage[],
  roundStartSeq: number,
): ReadonlySet<string> {
  const latestByAgent = new Map<string, BoardRoundMessage>()
  for (const msg of messages) {
    if (msg.seq <= roundStartSeq) continue
    const key = msg.agent.toLowerCase()
    const prev = latestByAgent.get(key)
    if (prev === undefined || msg.seq >= prev.seq) {
      latestByAgent.set(key, msg)
    }
  }
  const doneAgents = new Set<string>()
  for (const [key, post] of latestByAgent) {
    if (extractLeadingBoardStatusTag(post.text).statusTag === '[done]') {
      doneAgents.add(key)
    }
  }
  return doneAgents
}

export function resolveWorkstreamStateForMember(
  member: Pick<SwarmMemberView, 'killed' | 'finished' | 'paused' | 'pauseState' | 'state'>,
  options: { readonly hasCurrentRoundDone: boolean; readonly boardFinished: boolean },
): WorkstreamView['state'] {
  if (member.killed || member.finished) return 'done'
  if (member.paused || member.pauseState !== undefined) return 'blocked'
  if (member.state === 'working') return 'active'
  if (options.hasCurrentRoundDone) return 'done'
  if (member.state === 'stopped' || options.boardFinished) return 'stopped'
  return 'queued'
}

export function reconcileOverviewWithSnapshot(
  view: SwarmOverviewView,
  snapshot: SwarmProjectionSnapshot,
  messages: readonly BoardRoundMessage[] = [],
): SwarmOverviewView {
  if (!snapshot.finished) return view
  const roundStart = resolveBoardRoundStartSeq(snapshot, messages)
  const doneInRound = buildCurrentRoundDoneAgents(messages, roundStart)
  const isStalePriorRoundView = roundStart > 0 && view.as_of_seq <= roundStart
  let changed = false
  const workstreams = view.workstreams.map((ws): WorkstreamView => {
    const canReconcile =
      RECONCILE_OPEN_WORKSTREAM_STATES.has(ws.state) ||
      (isStalePriorRoundView && ws.state === 'done')
    if (!canReconcile) return ws
    const matchedOwners = matchWorkstreamOwners(ws, snapshot.members)
    const hasUnfinishedStoppedOwner = matchedOwners.some(
      (owner) =>
        resolveMemberDisplayState(owner) === 'stopped' &&
        !doneInRound.has(owner.name.toLowerCase()),
    )
    const nextState: WorkstreamView['state'] = hasUnfinishedStoppedOwner ? 'stopped' : 'done'
    if (isStalePriorRoundView && nextState === 'stopped' && ws.progress !== undefined) {
      changed = true
      return {
        id: ws.id,
        state: nextState,
        ...(ws.owners !== undefined ? { owners: ws.owners } : {}),
        short: ws.short,
        refs: ws.refs,
      }
    }
    if (ws.state === nextState) return ws
    changed = true
    return { ...ws, state: nextState }
  })
  const needsPhaseUpdate =
    view.as_of_seq < snapshot.head && view.phase.label.toLowerCase() !== 'done'
  if (!changed && !needsPhaseUpdate) return view
  return {
    ...view,
    workstreams: changed ? workstreams : view.workstreams,
    phase: needsPhaseUpdate
      ? { label: 'Done', index: view.phase.total, total: view.phase.total }
      : view.phase,
  }
}
