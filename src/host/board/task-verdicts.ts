import { randomUUID } from 'node:crypto'
import {
  ALLOWED_TASK_TRANSITIONS,
  type ReviewPolicy,
  type TaskBoardSnapshot,
  type TaskEvidenceRef,
  type TaskRecord,
  type TaskState,
  type TaskSubmission,
  type TaskVerdict,
  type TaskWaiting,
  type VerdictDecision,
} from '@shared'
import { nowIso } from './fs-store.ts'

export interface TaskUpdateInput {
  readonly task_id: string
  readonly expected_revision?: number | undefined
  readonly title?: string | undefined
  readonly acceptance?: string | undefined
  readonly state?: TaskState | undefined
  readonly owner?: string | null | undefined
  readonly thread_id?: string | undefined
  readonly review_policy?: ReviewPolicy | undefined
  readonly reviewer_id?: string | null | undefined
  readonly bump_assignment?: boolean | undefined
  readonly waiting?: TaskWaiting | null | undefined
  readonly brief_seq?: number | null | undefined
  readonly ref_seq?: number | undefined
  readonly progress?: { readonly done: number; readonly total: number } | null | undefined
  readonly allow_done_bypass?: boolean | undefined
}

export function applyValidatedTaskUpdate(
  existing: TaskRecord,
  threads: TaskBoardSnapshot['threads'],
  input: TaskUpdateInput,
): TaskRecord {
  if (input.thread_id !== undefined && !threads.some((th) => th.id === input.thread_id)) {
    throw new Error(`thread ${JSON.stringify(input.thread_id)} not found`)
  }
  if (input.state !== undefined && input.state !== existing.state) {
    if (!ALLOWED_TASK_TRANSITIONS[existing.state].includes(input.state)) {
      throw new Error(`invalid task state transition: ${existing.state} -> ${input.state}`)
    }
    if (
      input.state === 'done' &&
      existing.review_policy === 'independent' &&
      !input.allow_done_bypass
    ) {
      throw new Error('independent review policy requires an accepted verdict before marking done')
    }
  }
  if (
    input.review_policy === 'ordinary' &&
    existing.review_policy === 'independent' &&
    existing.state === 'review'
  ) {
    throw new Error('cannot downgrade review_policy to ordinary while pending independent review')
  }
  if (
    input.progress !== undefined &&
    input.progress !== null &&
    input.progress.done > input.progress.total
  ) {
    throw new Error('task progress done cannot exceed total')
  }
  const nextRefs =
    input.ref_seq !== undefined && !existing.refs.includes(input.ref_seq)
      ? [...existing.refs, input.ref_seq]
      : existing.refs
  const acceptanceChanged =
    input.acceptance !== undefined && input.acceptance.trim() !== (existing.acceptance ?? '')
  const bumpAssignment =
    input.bump_assignment === true ||
    acceptanceChanged ||
    (input.owner !== undefined && input.owner !== existing.owner) ||
    (input.reviewer_id !== undefined && input.reviewer_id !== existing.reviewer_id)
  return {
    ...existing,
    ...(input.title !== undefined ? { title: input.title.trim() } : {}),
    ...(input.acceptance !== undefined ? { acceptance: input.acceptance.trim() } : {}),
    ...(input.state !== undefined ? { state: input.state } : {}),
    ...(input.owner !== undefined ? { owner: input.owner } : {}),
    ...(input.thread_id !== undefined ? { thread_id: input.thread_id } : {}),
    ...(input.review_policy !== undefined ? { review_policy: input.review_policy } : {}),
    ...(input.reviewer_id !== undefined ? { reviewer_id: input.reviewer_id } : {}),
    ...(input.waiting !== undefined ? { waiting: input.waiting } : {}),
    ...(input.brief_seq !== undefined ? { brief_seq: input.brief_seq } : {}),
    ...(input.progress !== undefined ? { progress: input.progress } : {}),
    refs: nextRefs,
    assignment_version: bumpAssignment
      ? existing.assignment_version + 1
      : existing.assignment_version,
    revision: existing.revision + 1,
    updated_at: nowIso(),
  }
}

export function buildTaskSubmission(
  existing: TaskRecord,
  actor: string,
  input: {
    readonly summary?: string | undefined
    readonly evidence: readonly TaskEvidenceRef[]
    readonly seq?: number | undefined
  },
): { readonly submission: TaskSubmission; readonly task: TaskRecord } {
  const submission: TaskSubmission = {
    id: `sub-${randomUUID().slice(0, 8)}`,
    task_id: existing.id,
    task_revision: existing.revision + 1,
    submitted_by: actor,
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    evidence: [...input.evidence],
    created_at: nowIso(),
    ...(input.seq !== undefined ? { seq: input.seq } : {}),
  }
  const task: TaskRecord = {
    ...existing,
    state: 'review',
    active_submission_id: submission.id,
    revision: existing.revision + 1,
    updated_at: nowIso(),
  }
  return { submission, task }
}

export function findDuplicateVerdict(
  state: TaskBoardSnapshot,
  actor: string,
  input: {
    readonly task_id: string
    readonly submission_id: string
    readonly decision: VerdictDecision
    readonly request_id?: string | undefined
  },
): TaskVerdict | null {
  if (input.request_id === undefined) return null
  const prior = state.verdicts.find(
    (v) => v.reviewer_id === actor && v.request_id === input.request_id,
  )
  if (prior === undefined) return null
  if (
    prior.task_id !== input.task_id ||
    prior.submission_id !== input.submission_id ||
    prior.decision !== input.decision
  ) {
    throw new Error(`verdict request_id ${JSON.stringify(input.request_id)} conflict`)
  }
  return prior
}

export function buildTaskVerdict(
  existing: TaskRecord,
  actor: string,
  input: {
    readonly submission_id: string
    readonly assignment_version: number
    readonly decision: VerdictDecision
    readonly reason: string
    readonly evidence: readonly TaskEvidenceRef[]
    readonly request_id?: string | undefined
  },
): { readonly verdict: TaskVerdict; readonly task: TaskRecord } {
  if (existing.assignment_version !== input.assignment_version) {
    throw new Error(
      `stale assignment_version: expected ${String(existing.assignment_version)}, got ${String(input.assignment_version)}`,
    )
  }
  if (existing.active_submission_id !== input.submission_id) {
    throw new Error(
      `submission ${JSON.stringify(input.submission_id)} is not the active submission for task ${existing.id}`,
    )
  }
  const verdict: TaskVerdict = {
    id: `vrd-${randomUUID().slice(0, 8)}`,
    task_id: existing.id,
    submission_id: input.submission_id,
    assignment_version: existing.assignment_version,
    reviewer_id: actor,
    decision: input.decision,
    reason: input.reason.trim(),
    evidence: [...input.evidence],
    decided_at: nowIso(),
    ...(input.request_id !== undefined ? { request_id: input.request_id } : {}),
  }
  const task: TaskRecord = {
    ...existing,
    state: input.decision === 'accepted' ? 'done' : 'in_progress',
    accepted_submission_id:
      input.decision === 'accepted' ? input.submission_id : existing.accepted_submission_id,
    revision: existing.revision + 1,
    updated_at: nowIso(),
  }
  return { verdict, task }
}
