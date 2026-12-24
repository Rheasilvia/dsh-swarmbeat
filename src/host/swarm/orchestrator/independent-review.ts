import type { Board } from '@host/board'
import type { TaskRecord } from '@shared'

function currentSubmission(board: Board, task: TaskRecord) {
  if (!task.active_submission_id) return null
  const sub = board.tasks.getSubmission(task.active_submission_id)
  if (
    !sub ||
    sub.task_id !== task.id ||
    sub.submitted_by !== task.owner ||
    sub.assignment_version !== task.assignment_version ||
    (sub.acceptance ?? '') !== (task.acceptance ?? '')
  )
    return null
  return sub
}

export function reviewAction(board: Board, task: TaskRecord): string | undefined {
  if (task.review_policy !== 'independent') return undefined
  const sub = currentSubmission(board, task)
  if (sub && task.state === 'done' && task.accepted_submission_id === sub.id) {
    const accepted = board
      .tasksSnapshot()
      .verdicts.some(
        (v) =>
          v.task_id === task.id &&
          v.submission_id === sub.id &&
          v.decision === 'accepted' &&
          v.reviewer_id === task.reviewer_id &&
          v.assignment_version === task.assignment_version,
      )
    if (accepted) return undefined
  }
  const owner = task.owner && board.member(task.owner)
  if (!owner || owner.killed || owner.retired) {
    return 'Coordinator must assign this task to a live Worker owner to submit evidence. Use a separate Verifier for review.'
  }
  const reviewer = task.reviewer_id && board.member(task.reviewer_id)
  if (!reviewer || reviewer.killed || reviewer.retired) {
    return 'Coordinator must use assign_reviewer with a live Verifier before owner submission.'
  }
  if (sub && task.state === 'review') {
    return `@${reviewer.name} must check the evidence and issue a verdict on submission_id=${sub.id} using the latest revision and assignment_version.`
  }
  const reopen = task.state === 'done' ? 'Coordinator must reopen this task. ' : ''
  return `${reopen}@${owner.name} must submit current evidence (for files use artifact_id and revision), then notify @${reviewer.name}.`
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

export function assertIndependentReviewsAccepted(board: Board): void {
  const ids = currentRoundTaskIds(
    board,
    board.tasksSnapshot().tasks.filter((t) => t.review_policy === 'independent'),
  )
  if (!ids.size) return
  board.refreshAcceptance(ids)
  const pending: string[] = []
  for (const id of ids) {
    const task = board.tasks.getTask(id)
    if (!task) throw new Error(`Independent task ${id} is missing`)
    const action = reviewAction(board, task)
    if (action) pending.push(`${id}: ${action}`)
  }
  if (pending.length) {
    throw new Error(`Cannot close [done] with pending independent review. ${pending.join(' ')}`)
  }
}
