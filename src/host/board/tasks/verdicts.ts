import { randomUUID } from 'node:crypto'
import {
  ALLOWED_TASK_TRANSITIONS,
  isVerifiableEvidenceRef,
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
import { copyDefined, nowIso } from '@host/persistence'
import { currentSubmission } from './review.ts'

const TASK_UPDATE_COPY_KEYS = [
  'owner',
  'thread_id',
  'review_policy',
  'reviewer_id',
  'waiting',
  'brief_seq',
  'progress',
] as const

export interface ArtifactMutationEvent {
  readonly kind: 'upserted' | 'removed'
  readonly artifactId: string
  readonly generationId?: string | undefined
  readonly revision?: number | undefined
  readonly actor: string
}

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
}

export function applyValidatedTaskUpdate(
  existing: TaskRecord,
  threads: TaskBoardSnapshot['threads'],
  input: TaskUpdateInput,
  reopen = false,
): TaskRecord {
  if (input.title !== undefined && input.title.trim().length === 0) {
    throw new Error('task title empty')
  }
  if (input.thread_id !== undefined && !threads.some((th) => th.id === input.thread_id)) {
    throw new Error(`thread ${JSON.stringify(input.thread_id)} not found`)
  }
  const substantiveChange =
    (input.acceptance !== undefined && input.acceptance.trim() !== (existing.acceptance ?? '')) ||
    (input.owner !== undefined && input.owner !== existing.owner) ||
    (input.reviewer_id !== undefined && input.reviewer_id !== existing.reviewer_id) ||
    (input.review_policy === 'independent' && existing.review_policy !== 'independent')
  const bumpAssignment = input.bump_assignment === true || substantiveChange
  const independent = (input.review_policy ?? existing.review_policy) === 'independent'
  const reset =
    bumpAssignment && (existing.state === 'done' || (independent && existing.state === 'review'))
  if (reset && input.state === 'done') {
    throw new Error('cannot keep done on assignment or acceptance change')
  }
  const nextState = input.state ?? (reset ? 'in_progress' : existing.state)
  if (independent && input.state === 'review')
    throw new Error('Use submit to enter independent review.')
  if (
    independent &&
    existing.state === 'review' &&
    nextState !== 'review' &&
    nextState !== 'done' &&
    !reset &&
    !reopen
  ) {
    throw new Error('Pending review requires a verdict or Coordinator reopen.')
  }
  const reviewHint =
    existing.state === 'review' && existing.active_submission_id
      ? 'Ask the assigned Verifier for a verdict on ' + existing.active_submission_id + '.'
      : 'Confirm assign_reviewer, then have the owner submit evidence to the Verifier.'
  if (nextState !== existing.state) {
    if (!ALLOWED_TASK_TRANSITIONS[existing.state].includes(nextState)) {
      throw new Error(`invalid transition: ${existing.state} -> ${nextState}`)
    }
    if (nextState === 'done' && independent) {
      throw new Error('independent review requires accepted verdict before done. ' + reviewHint)
    }
  }
  if (input.review_policy === 'ordinary' && existing.review_policy === 'independent') {
    throw new Error(
      existing.state === 'done'
        ? 'cannot downgrade review_policy'
        : 'cannot downgrade review_policy. ' + reviewHint,
    )
  }
  if (input.progress != null && input.progress.done > input.progress.total) {
    throw new Error('progress done exceeds total')
  }
  const nextRefs =
    input.ref_seq !== undefined && !existing.refs.includes(input.ref_seq)
      ? [...existing.refs, input.ref_seq]
      : existing.refs
  const changed = nextState !== existing.state
  const clearWaiting =
    independent &&
    (nextState === 'done' ||
      nextState === 'review' ||
      (input.waiting === undefined && (bumpAssignment || changed)))
  return {
    ...existing,
    ...copyDefined(input, TASK_UPDATE_COPY_KEYS),
    ...(input.title !== undefined ? { title: input.title.trim() } : {}),
    ...(input.acceptance !== undefined ? { acceptance: input.acceptance.trim() } : {}),
    state: nextState,
    ...((changed && existing.state === 'done') || reopen || bumpAssignment
      ? { accepted_submission_id: null, active_submission_id: null }
      : {}),
    ...(clearWaiting ? { waiting: null } : {}),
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
  if (
    existing.state === 'done' ||
    (existing.state !== 'review' && !ALLOWED_TASK_TRANSITIONS[existing.state].includes('review'))
  ) {
    throw new Error(`cannot submit ${existing.id} in state ${existing.state}; reopen required`)
  }
  if (
    existing.review_policy === 'independent' &&
    (actor !== existing.owner || !existing.reviewer_id || actor === existing.reviewer_id)
  ) {
    throw new Error('Owner and Verifier required')
  }
  if (input.evidence.some((ref) => !isVerifiableEvidenceRef(ref))) {
    throw new Error('evidence requires artifact_id or seq')
  }
  const submission: TaskSubmission = {
    id: `sub-${randomUUID().slice(0, 8)}`,
    task_id: existing.id,
    task_revision: existing.revision + 1,
    assignment_version: existing.assignment_version,
    ...(existing.acceptance !== undefined ? { acceptance: existing.acceptance } : {}),
    submitted_by: actor,
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    evidence: [...input.evidence],
    created_at: nowIso(),
    ...(input.seq !== undefined ? { seq: input.seq } : {}),
  }
  const task: TaskRecord = {
    ...existing,
    state: 'review',
    waiting: null,
    active_submission_id: submission.id,
    accepted_submission_id: null,
    revision: existing.revision + 1,
    updated_at: nowIso(),
  }
  return { submission, task }
}

const EVIDENCE_PIN_KEYS = ['revision', 'generation_id', 'content_sha256', 'file_identity'] as const

function evidenceRefsMatch(
  prior: readonly TaskEvidenceRef[],
  incoming: readonly TaskEvidenceRef[],
): boolean {
  return (
    prior.length === incoming.length &&
    incoming.every((ref, i) => {
      const p = prior[i]!
      return (
        (['artifact_id', 'seq', 'label'] as const).every(
          (k) => (ref[k] ?? null) === (p[k] ?? null),
        ) && EVIDENCE_PIN_KEYS.every((k) => ref[k] === undefined || ref[k] === p[k])
      )
    })
  )
}

export function findDuplicateVerdict(
  state: TaskBoardSnapshot,
  actor: string,
  input: {
    readonly task_id: string
    readonly submission_id: string
    readonly decision: VerdictDecision
    readonly reason: string
    readonly evidence: readonly TaskEvidenceRef[]
    readonly request_id?: string | undefined
  },
): TaskVerdict | null {
  if (input.request_id === undefined) return null
  const prior = state.verdicts.find(
    (v) => v.reviewer_id === actor && v.request_id === input.request_id,
  )
  if (prior === undefined) return null
  const sub = state.submissions.find((s) => s.id === input.submission_id)
  const expectedEvidence = input.evidence.length > 0 ? input.evidence : (sub?.evidence ?? [])
  if (
    prior.task_id !== input.task_id ||
    prior.submission_id !== input.submission_id ||
    prior.decision !== input.decision ||
    prior.reason.trim() !== input.reason.trim() ||
    !evidenceRefsMatch(prior.evidence, expectedEvidence)
  ) {
    throw new Error(`verdict request_id ${JSON.stringify(input.request_id)} conflict`)
  }
  return prior
}

export function buildTaskVerdict(
  existing: TaskRecord,
  actor: string,
  submissions: readonly TaskSubmission[],
  existingVerdicts: readonly TaskVerdict[],
  input: {
    readonly submission_id: string
    readonly assignment_version: number
    readonly decision: VerdictDecision
    readonly reason: string
    readonly evidence: readonly TaskEvidenceRef[]
    readonly request_id?: string | undefined
  },
): { readonly verdict: TaskVerdict; readonly task: TaskRecord } {
  if (existingVerdicts.some((v) => v.submission_id === input.submission_id)) {
    throw new Error(`submission ${input.submission_id} already has terminal verdict`)
  }
  const submission = currentSubmission(submissions, existing)
  if (actor !== existing.reviewer_id || actor === existing.owner)
    throw new Error('Only the assigned Verifier can decide')
  if (
    existing.state !== 'review' ||
    submission?.id !== input.submission_id ||
    input.assignment_version !== existing.assignment_version
  ) {
    throw new Error('Stale submission or assignment_version. Check the current task.')
  }
  const trimmedReason = input.reason.trim()
  if (trimmedReason.length === 0) throw new Error('verdict reason empty')
  if (input.evidence.some((ref) => !isVerifiableEvidenceRef(ref))) {
    throw new Error('evidence requires artifact_id or seq')
  }
  const effectiveEvidence = input.evidence.length > 0 ? input.evidence : submission.evidence
  if (
    input.decision === 'accepted' &&
    submission.seq === undefined &&
    ![...submission.evidence, ...input.evidence].some(isVerifiableEvidenceRef)
  ) {
    throw new Error('accepted verdict requires verifiable evidence')
  }
  const verdict: TaskVerdict = {
    id: `vrd-${randomUUID().slice(0, 8)}`,
    task_id: existing.id,
    submission_id: input.submission_id,
    assignment_version: existing.assignment_version,
    reviewer_id: actor,
    decision: input.decision,
    reason: trimmedReason,
    evidence: [...effectiveEvidence],
    decided_at: nowIso(),
    ...(input.request_id !== undefined ? { request_id: input.request_id } : {}),
  }
  const task: TaskRecord = {
    ...existing,
    state: input.decision === 'accepted' ? 'done' : 'in_progress',
    waiting: null,
    active_submission_id: input.decision === 'accepted' ? input.submission_id : null,
    accepted_submission_id: input.decision === 'accepted' ? input.submission_id : null,
    revision: existing.revision + 1,
    updated_at: nowIso(),
  }
  return { verdict, task }
}

function refMatchesMutation(ref: TaskEvidenceRef, event: ArtifactMutationEvent): boolean {
  if (ref.artifact_id !== event.artifactId) return false
  if (event.kind === 'removed') return true
  if (ref.generation_id === undefined && ref.revision === undefined) return true
  if (ref.generation_id !== undefined && event.generationId !== ref.generation_id) return true
  if (ref.revision !== undefined && event.revision !== ref.revision) return true
  return false
}

function invalidateTaskRecord(task: TaskRecord, now: string): TaskRecord {
  return {
    ...task,
    state: 'in_progress',
    accepted_submission_id: null,
    active_submission_id: null,
    revision: task.revision + 1,
    updated_at: now,
  }
}

export function collectAcceptedEvidence(
  state: TaskBoardSnapshot,
  subId: string,
): { readonly submission: TaskSubmission | undefined; readonly refs: readonly TaskEvidenceRef[] } {
  const submission = state.submissions.find((s) => s.id === subId)
  const verdict = state.verdicts.find((v) => v.submission_id === subId && v.decision === 'accepted')
  return {
    submission,
    refs: [...(submission?.evidence ?? []), ...(verdict?.evidence ?? [])],
  }
}

export function findTasksInvalidatedByArtifact(
  state: TaskBoardSnapshot,
  event: ArtifactMutationEvent,
): readonly TaskRecord[] {
  const updated: TaskRecord[] = []
  const now = nowIso()
  for (const task of state.tasks) {
    if (task.accepted_submission_id === null) continue
    if (
      collectAcceptedEvidence(state, task.accepted_submission_id).refs.some((ref) =>
        refMatchesMutation(ref, event),
      )
    ) {
      updated.push(invalidateTaskRecord(task, now))
    }
  }
  return updated
}

export { invalidateTaskRecord }
