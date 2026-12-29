import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Board } from '@host/board'

function assignedTask() {
  const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-task-review-'))
  const board = new Board({ dir, swarmId: 'review', workspaceRoot: dir })
  onTestFinished(() => {
    board.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const { tasks } = board
  const thread = tasks.createThread('coordinator', { title: 'Reports' })
  const { id: task_id } = tasks.createTask('coordinator', {
    title: 'Totals',
    thread_id: thread.id,
    review_policy: 'independent',
    reviewer_id: 'qa',
    acceptance: 'Daily totals match',
  })
  tasks.recordTaskAssignment('coordinator', { task_id, owner: 'author', state: 'in_progress' })
  const submit = () => tasks.recordSubmission('author', { task_id, evidence: [{ seq: 1 }] })
  return { board, tasks, task_id, submit }
}

it('advances the projected task version without publishing a board post on update', () => {
  const { board, tasks, task_id } = assignedTask()
  const head = board.head
  const before = board.projectionSummary()
  expect(before.task_version).toBe(tasks.version)

  tasks.updateTask('author', { task_id, state: 'blocked' })

  expect(board.head).toBe(head)
  const projected = board.projectionSummary()
  expect(projected.head).toBe(head)
  expect(projected.task_version).toBeGreaterThan(before.task_version!)
  expect(projected.task_version).toBe(tasks.version)
})

it('accepts progress at the total and rejects progress above it without advancing the task', () => {
  const { tasks, task_id } = assignedTask()
  const update = (done: number) =>
    tasks.updateTask('author', { task_id, progress: { done, total: 2 } })
  expect(update(2).progress).toEqual({ done: 2, total: 2 })
  const before = structuredClone(tasks.snapshot())
  expect(() => update(3)).toThrow(/progress done exceeds total/)
  expect(tasks.snapshot()).toEqual(before)
})

it.each(['waiting', 'blocked', 'in_progress'] as const)(
  'rejects a pending review transition to %s without an explicit reopen',
  (state) => {
    const { tasks, task_id, submit } = assignedTask()
    submit()
    const before = structuredClone(tasks.snapshot())
    expect(() => tasks.updateTask('author', { task_id, state })).toThrow(
      /verdict or Coordinator reopen/,
    )
    expect(tasks.snapshot()).toEqual(before)
  },
)

it('withdraws pending review on explicit reopen without replacing the assignment', () => {
  const { tasks, task_id, submit } = assignedTask()
  const { task, submission } = submit()
  expect(
    tasks.updateTask('coordinator', { task_id, state: 'in_progress' }, 'task_reopened'),
  ).toMatchObject({
    state: 'in_progress',
    assignment_version: task.assignment_version,
    active_submission_id: null,
    accepted_submission_id: null,
  })
  expect(tasks.getSubmission(submission.id)).toEqual(submission)
})

it.each([
  { change: 'owner', method: 'recordTaskAssignment', fields: { owner: 'editor' } },
  { change: 'acceptance', method: 'updateTask', fields: { acceptance: 'Monthly totals match' } },
  { change: 'reviewer', method: 'updateTask', fields: { reviewer_id: 'auditor' } },
] as const)('invalidates a pending submission when the $change changes', ({ method, fields }) => {
  const { tasks, task_id, submit } = assignedTask()
  const { task, submission } = submit()
  tasks[method]('coordinator', { task_id, ...fields })
  expect(tasks.requireTask(task_id)).toMatchObject({
    ...fields,
    state: 'in_progress',
    active_submission_id: null,
    accepted_submission_id: null,
    assignment_version: task.assignment_version + 1,
  })
  expect(tasks.snapshot().submissions).toEqual([submission])
})

it.each([
  { change: 'done', fields: { state: 'done' }, error: /requires accepted verdict/ },
  {
    change: 'ordinary',
    fields: { review_policy: 'ordinary' },
    error: /cannot downgrade review_policy/,
  },
] as const)('blocks the $change bypass before and after submission', ({ fields, error }) => {
  const { tasks, task_id, submit } = assignedTask()
  const reject = () => {
    const before = structuredClone(tasks.snapshot())
    expect(() => tasks.updateTask('coordinator', { task_id, ...fields })).toThrow(error)
    expect(tasks.snapshot()).toEqual(before)
  }
  reject()
  submit()
  reject()
})

function pendingVerdict() {
  const { tasks, task_id, submit } = assignedTask()
  const { task, submission } = submit()
  const input = {
    task_id,
    submission_id: submission.id,
    expected_revision: task.revision,
    assignment_version: task.assignment_version,
    decision: 'accepted' as const,
    reason: 'Totals match',
    evidence: submission.evidence,
    request_id: 'approve',
  }
  return { tasks, input }
}

it('accepts only the current assignment version and records one terminal verdict per submission', () => {
  const { tasks, input } = pendingVerdict()
  const pending = structuredClone(tasks.snapshot())
  expect(() =>
    tasks.recordVerdict('qa', { ...input, assignment_version: input.assignment_version - 1 }),
  ).toThrow(/stale.*assignment_version/i)
  expect(tasks.snapshot()).toEqual(pending)
  const { task, verdict } = tasks.recordVerdict('qa', input)
  expect(task).toMatchObject({ state: 'done', accepted_submission_id: input.submission_id })
  const accepted = structuredClone(tasks.snapshot())
  expect(accepted.verdicts).toEqual([verdict])
  expect(() =>
    tasks.recordVerdict('qa', {
      ...input,
      request_id: 'another',
      expected_revision: task.revision,
    }),
  ).toThrow(/already has terminal verdict/)
  expect(tasks.snapshot()).toEqual(accepted)
})

it('replays an identical verdict request without another event', () => {
  const { tasks, input } = pendingVerdict()
  const result = tasks.recordVerdict('qa', input)
  const before = structuredClone(tasks.snapshot())
  expect(tasks.recordVerdict('qa', input)).toEqual({ ...result, duplicate: true })
  expect(tasks.snapshot()).toEqual(before)
})

it.each([
  { change: 'reason', fields: { reason: 'Rechecked' } },
  { change: 'evidence', fields: { evidence: [{ seq: 2 }] } },
])('rejects a verdict request replay that changes only the $change', ({ fields }) => {
  const { tasks, input } = pendingVerdict()
  tasks.recordVerdict('qa', input)
  const before = structuredClone(tasks.snapshot())
  expect(() => tasks.recordVerdict('qa', { ...input, ...fields })).toThrow(
    /verdict request_id.*conflict/,
  )
  expect(tasks.snapshot()).toEqual(before)
})
