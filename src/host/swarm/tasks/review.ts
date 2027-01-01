import type { AppendPostInput, Board } from '@host/board'
import {
  getPublicRoleCapabilities,
  isMemberStarting,
  isVerifierMember,
  PUBLIC_ROLE_CAPABILITIES,
  type PostRoute,
  type ResolvedAddIdentity,
  type SwarmMemberRecord,
  type TaskRecord,
} from '@shared'

export function reviewerIssue(
  board: Board,
  name: string | null,
  owner: string | null,
  isRetiring?: (name: string) => boolean,
) {
  const member = name && board.member(name)
  if (
    !member ||
    member.killed ||
    member.retired ||
    !getPublicRoleCapabilities(member).canVerifyTask
  )
    return 'Coordinator must assign_reviewer with a live Verifier before submit.'
  if (name === owner) return 'Verifier must differ from owner'
  if (member.manual_pause) return `Verifier @${name} is manually paused.`
  if (isRetiring?.(member.name) || (isMemberStarting(member) && !member.conversation_id))
    return `Verifier @${name} is retiring or starting.`
  return undefined
}

export function reviewAction(
  board: Board,
  task: TaskRecord,
  isRetiring?: (name: string) => boolean,
  actor?: SwarmMemberRecord,
): string | undefined {
  if (task.review_policy !== 'independent') {
    if (!task.owner && actor && getPublicRoleCapabilities(actor).canOwnTask)
      return 'Unassigned. This revision expires on assignment. Follow your brief. Get again before update and use the new revision only if you own the task. Do not poll.'
    return undefined
  }
  const status = board.tasks.reviewStatus(task)
  if (status === 'accepted') return undefined
  if (
    actor?.role === 'worker' &&
    (!task.owner || !task.reviewer_id) &&
    board.member('coordinator')?.boardToolsUnlocked === false
  ) {
    return 'Initial assignment may still be in progress. A reference does not assign work. On standby, park without polling or flagging missing assignments. Otherwise follow the brief and get fresh ownership and revision before changes.'
  }
  const owner = task.owner && board.member(task.owner)
  if (!owner || owner.killed || owner.retired) {
    return 'Coordinator must assign a live Worker to submit evidence.'
  }
  const issue = reviewerIssue(board, task.reviewer_id, task.owner, isRetiring)
  if (issue) return issue
  if (actor && isVerifierMember(actor)) {
    if (actor.name !== task.reviewer_id)
      return 'Another reviewer is assigned. Do not issue a verdict.'
    if (status !== 'pending') return 'Wait for a new submission before formal review. Do not poll.'
    if (actor.confinement !== 'verified')
      return 'Unverified confinement. Do not accept. Alert @coordinator.'
    return `Verify submission_id=${task.active_submission_id} in memory. No temporary copies or disk builds. Request missing proof from a Worker. Issue a verdict with current revision and assignment_version.`
  }
  if (status === 'pending') {
    if (actor?.name === task.owner)
      return `Send submission_id=${task.active_submission_id} to @${task.reviewer_id} or via @coordinator as instructed.`
    return `@${task.reviewer_id} must verify evidence and issue a verdict on submission_id=${task.active_submission_id} with current revision and assignment_version.`
  }
  if (actor?.name === task.owner)
    return 'Follow your brief. When ready, get the current revision, submit evidence and send submission_id to the reviewer or via @coordinator as instructed.'
  return `@${owner.name} must submit current evidence (for files use artifact_id and revision), then notify @${task.reviewer_id}.`
}

export function currentRoundTaskIds(board: Board, tasks: readonly TaskRecord[]): Set<string> {
  if (!tasks.length) return new Set()
  const start = board.currentRoundStartSeq()
  if (start === 0) return new Set(tasks.map((t) => t.id))
  const events = board.events.all()
  const reopened = events.findLast((e) => e.type === 'swarm_reopened')?.event_seq ?? 0
  const touched = new Set(
    events
      .filter(
        (e) =>
          e.event_seq > reopened &&
          e.board_seq >= start &&
          e.type.startsWith('task_') &&
          e.type !== 'task_acceptance_invalidated',
      )
      .map((e) => e.object_id),
  )
  return new Set(tasks.filter((t) => touched.has(t.id)).map((t) => t.id))
}

function pendingVerifierReviews(board: Board, name: string): readonly TaskRecord[] {
  const pending = board.tasks
    .hasOpenObligationsForMember(name)
    .pendingReviews.map((id) => board.tasks.requireTask(id))
  const current = currentRoundTaskIds(board, pending)
  return pending.filter((task) => current.has(task.id))
}

export function stoppedVerifierHint(board: Board): string | undefined {
  const stopped = board
    .liveWorkers()
    .filter(
      (member) => member.status === 'stopped' && !member.manual_pause && isVerifierMember(member),
    )
  if (!stopped.length) return undefined
  const pending = stopped.flatMap(({ name }) => {
    const count = pendingVerifierReviews(board, name).length
    return count ? [`@${name} (${String(count)})`] : []
  })
  return `Board wake. Never repeat past standby requests. Leave stopped verifiers offline unless assigned a pending review this round. Pending now: ${pending.join(', ') || 'none'}.`
}

export function assertVerifierRevival(
  board: Board,
  route: PostRoute,
  links: Pick<AppendPostInput, 'task_id' | 'thread_id'>,
): void {
  for (const target of route.targets) {
    if (target.suppressed || target.authority !== 'coordinator') continue
    const member = board.member(target.member)
    if (member?.status !== 'stopped' || !isVerifierMember(member)) continue
    const matches = pendingVerifierReviews(board, member.name).filter(
      (task) => links.task_id == null || task.id === links.task_id,
    )
    if (matches.length > 1) {
      throw new Error(`Multiple pending reviews for @${member.name}. Specify task_id.`)
    }
    if (!matches.length || (links.thread_id != null && matches[0]?.thread_id !== links.thread_id)) {
      throw new Error(
        `No matching pending review for stopped verifier @${member.name}. Use an active independent submission or leave the verifier offline.`,
      )
    }
  }
}

function independentTasks(board: Board) {
  return currentRoundTaskIds(
    board,
    board.tasksSnapshot().tasks.filter((t) => t.review_policy === 'independent'),
  )
}

export function reviewCapacityError(
  board: Board,
  limit: number,
  reservations: ReadonlyMap<string, ResolvedAddIdentity>,
  proposed: ReadonlyMap<string, ResolvedAddIdentity>,
): string | undefined {
  if (limit <= 0) return
  const seats = board.liveWorkers().map(getPublicRoleCapabilities)
  for (const [name, identity] of reservations) {
    if (!board.member(name)) seats.push(PUBLIC_ROLE_CAPABILITIES[identity.publicRole])
  }
  const occupied = seats.length
  const remaining = limit - occupied - proposed.size
  if (remaining >= 2) return
  const demand = [...independentTasks(board)].some(
    (id) => board.tasks.reviewStatus(board.tasks.requireTask(id)) !== 'accepted',
  )
  const reason = `Cannot add ${proposed.size}. ${occupied} live or reserved (limit ${limit}).`
  if (demand) {
    if (limit < 2) return reason + ' Independent review needs two seats, Worker and Verifier.'
    if (remaining >= 0) {
      for (const identity of proposed.values())
        seats.push(PUBLIC_ROLE_CAPABILITIES[identity.publicRole])
    }
    const missing = []
    if (!seats.some((s) => s.canOwnTask)) missing.push('Worker')
    if (!seats.some((s) => s.canVerifyTask)) missing.push('Verifier')
    if (missing.length && missing.length > remaining) {
      const need = reason + ' Independent review needs ' + missing.join(' and ') + '.'
      if (remaining >= 0) return need + ' Reuse members or add that role.'
      const owners = board
        .tasksSnapshot()
        .tasks.filter((t) => t.owner && t.state !== 'done')
        .slice(0, 4)
        .map((t) => t.id + '=@' + t.owner)
      return (
        need +
        ' Consolidate tasks on one Worker, then retire an idle member after handoff. ' +
        owners.join(', ')
      )
    }
  }
  if (remaining < 0)
    return reason + ' Reuse workers or add fewer. Coordinator can retire idle ones after handoff.'
}

export function assertIndependentReviewsAccepted(board: Board): void {
  const ids = independentTasks(board)
  if (!ids.size) return
  board.refreshAcceptance(ids)
  const pending: string[] = []
  for (const id of ids) {
    const action = reviewAction(board, board.tasks.requireTask(id))
    if (action) pending.push(`${id}: ${action}`)
  }
  if (pending.length) {
    throw new Error(`Cannot close [done] with pending independent review. ${pending.join(' ')}`)
  }
}
