import type { TaskBoardSnapshot, TaskRecord, TaskSubmission } from '@shared'

export function currentSubmission(submissions: readonly TaskSubmission[], task: TaskRecord) {
  if (!task.active_submission_id) return
  const sub = submissions.find((s) => s.id === task.active_submission_id)
  if (
    sub &&
    sub.task_id === task.id &&
    sub.submitted_by === task.owner &&
    sub.assignment_version === task.assignment_version &&
    (sub.acceptance ?? '') === (task.acceptance ?? '')
  )
    return sub
}

export function assessReview(snapshot: TaskBoardSnapshot, task: TaskRecord) {
  if (!task.reviewer_id || task.owner === task.reviewer_id) return 'open'
  const sub = currentSubmission(snapshot.submissions, task)
  if (!sub) return 'open'
  const verdict = snapshot.verdicts.find((v) => v.submission_id === sub.id)
  if (!verdict) return task.state === 'done' ? 'open' : 'pending'
  return task.state === 'done' &&
    task.accepted_submission_id === sub.id &&
    verdict.task_id === task.id &&
    verdict.decision === 'accepted' &&
    verdict.reviewer_id === task.reviewer_id &&
    verdict.assignment_version === task.assignment_version
    ? 'accepted'
    : 'open'
}

export function projectReview(snapshot: TaskBoardSnapshot, task: TaskRecord): TaskRecord {
  if (task.review_policy !== 'independent') return task
  const status = assessReview(snapshot, task)
  if (status === 'accepted') return { ...task, waiting: null }
  if (status === 'pending')
    return { ...task, state: 'review', accepted_submission_id: null, waiting: null }
  if (
    task.active_submission_id ||
    task.accepted_submission_id ||
    task.state === 'review' ||
    task.state === 'done'
  )
    return {
      ...task,
      state: 'in_progress',
      active_submission_id: null,
      accepted_submission_id: null,
      waiting: null,
    }
  return task
}
