import { z } from 'zod'
import type { Board } from '@host/board'
import {
  getPublicRoleCapabilities,
  isVerifiableEvidenceRef,
  resolvePublicRole,
  TaskEvidenceRefSchema,
  VERDICT_DECISIONS,
  type SwarmMemberRecord,
  type TaskEvidenceRef,
} from '@shared'

import type { TaskActionResult } from './task-actions.ts'
import { reviewAction } from './independent-review.ts'

function assertEvidencePostExists(board: Board, seq: number): void {
  if (!board.hasPostSeq(seq)) {
    throw new Error(`evidence post #${String(seq)} does not exist on the board`)
  }
}

function assertVerifiableRef(ref: TaskEvidenceRef): void {
  if (!isVerifiableEvidenceRef(ref)) throw new Error('evidence requires artifact_id or seq')
}

function pinEvidenceRef(board: Board, ref: TaskEvidenceRef): TaskEvidenceRef {
  assertVerifiableRef(ref)
  if (ref.seq !== undefined) assertEvidencePostExists(board, ref.seq)
  if (ref.artifact_id === undefined) return ref
  const live = board.verifyStageEvidence(ref)
  if (live === null) return ref
  const fp = board.stageArtifactFingerprint(live.id)
  const fields: Partial<TaskEvidenceRef> = {
    revision: ref.revision ?? live.revision,
    generation_id: ref.generation_id ?? live.generationId,
    content_sha256: ref.content_sha256 ?? fp?.sha256,
    file_identity: ref.file_identity ?? fp?.identity,
  }
  return Object.fromEntries(
    Object.entries({ ...ref, ...fields }).filter(([, v]) => v !== undefined),
  ) as TaskEvidenceRef
}

export function executeSubmitTask(
  deps: { readonly board: Board; readonly emitStateChanged: () => void },
  actor: SwarmMemberRecord,
  payload: Readonly<Record<string, unknown>>,
): TaskActionResult {
  const { board } = deps
  const parsed = z
    .object({
      task_id: z.string().min(1),
      expected_revision: z.number().int().min(1).optional(),
      summary: z.string().optional(),
      evidence: z.array(TaskEvidenceRefSchema).default([]),
      seq: z.number().int().positive().optional(),
    })
    .parse(payload)
  const current = board.tasks.getTask(parsed.task_id)
  if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
  if (resolvePublicRole(actor) !== 'worker' || current.owner !== actor.name) {
    const owner = current.owner ? ' @' + current.owner : ''
    const hint = reviewAction(board, current)
    throw new Error(`only task owner${owner} can submit ${current.id}${hint ? '. ' + hint : ''}`)
  }
  if (parsed.seq !== undefined) assertEvidencePostExists(board, parsed.seq)
  const pinnedEvidence = parsed.evidence.map((ref) => pinEvidenceRef(board, ref))
  const result = board.tasks.recordSubmission(actor.name, {
    ...parsed,
    evidence: pinnedEvidence,
  })
  deps.emitStateChanged()
  return { ok: true, ...result }
}

function assertVerdictEvidenceMatchesSubmission(
  submissionEvidence: readonly TaskEvidenceRef[],
  verdictEvidence: readonly TaskEvidenceRef[],
): void {
  for (const vRef of verdictEvidence) {
    if (vRef.artifact_id === undefined) continue
    for (const sRef of submissionEvidence) {
      if (sRef.artifact_id !== vRef.artifact_id) continue
      for (const key of ['generation_id', 'revision', 'content_sha256', 'file_identity'] as const) {
        if (sRef[key] !== undefined && vRef[key] !== undefined && sRef[key] !== vRef[key]) {
          throw new Error(
            `verdict evidence ${key} conflicts with submission for ${vRef.artifact_id}`,
          )
        }
      }
    }
  }
}

export function executeVerdictTask(
  deps: { readonly board: Board; readonly emitStateChanged: () => void },
  actor: SwarmMemberRecord,
  payload: Readonly<Record<string, unknown>>,
): TaskActionResult {
  const { board } = deps
  if (typeof payload['task_id'] === 'string' && !payload['submission_id']) {
    const requested = board.tasks.getTask(payload['task_id'])
    if (requested && requested.reviewer_id === actor.name) {
      const hint = reviewAction(board, requested) ?? 'Use get to inspect the active submission.'
      throw new Error(`verdict requires submission_id for ${requested.id}. ${hint}`)
    }
  }
  const parsed = z
    .object({
      task_id: z.string().min(1),
      submission_id: z.string().min(1),
      expected_revision: z.number().int().min(1),
      assignment_version: z.number().int().min(1),
      decision: z.enum(VERDICT_DECISIONS),
      reason: z.string().trim().min(1),
      evidence: z.array(TaskEvidenceRefSchema).default([]),
      request_id: z.string().min(1).optional(),
    })
    .parse(payload)
  if (!getPublicRoleCapabilities(actor).canVerifyTask) {
    throw new Error(`${resolvePublicRole(actor)} cannot issue verdicts`)
  }
  const current = board.tasks.getTask(parsed.task_id)
  if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
  if (current.owner !== null && current.owner.toLowerCase() === actor.name.toLowerCase()) {
    throw new Error('self-review is forbidden')
  }
  if (current.reviewer_id !== actor.name) {
    throw new Error(`@${actor.name} is not assigned verifier for ${current.id}`)
  }
  if (parsed.decision === 'accepted' && actor.confinement !== 'verified') {
    throw new Error('accepted verdict blocked: verifier confinement unverified')
  }
  const duplicate = board.tasks.findDuplicateVerdict(actor.name, parsed)
  if (duplicate !== null) {
    return { ok: true, verdict: duplicate, task: current, duplicate: true }
  }
  const submission = board.tasks.getSubmission(parsed.submission_id)
  if (submission === null || submission.task_id !== current.id) {
    throw new Error(`submission ${parsed.submission_id} not found for ${current.id}`)
  }
  for (const ref of parsed.evidence) assertVerifiableRef(ref)
  assertVerdictEvidenceMatchesSubmission(submission.evidence, parsed.evidence)
  let finalEvidence = parsed.evidence
  if (parsed.decision === 'accepted') {
    finalEvidence = parsed.evidence.map((ref) => pinEvidenceRef(board, ref))
    if (submission.seq !== undefined) assertEvidencePostExists(board, submission.seq)
    let hasDurable = submission.seq !== undefined
    for (const ref of [...submission.evidence, ...finalEvidence]) {
      if (ref.seq !== undefined) {
        assertEvidencePostExists(board, ref.seq)
        hasDurable = true
      }
      const live = board.verifyStageEvidence(ref)
      if (live !== null && live.kind !== 'localhost') hasDurable = true
    }
    if (!hasDurable) {
      throw new Error(
        'accepted verdict requires durable file or board post evidence, not only a localhost preview',
      )
    }
  }
  const result = board.tasks.recordVerdict(actor.name, { ...parsed, evidence: finalEvidence })
  deps.emitStateChanged()
  return { ok: true, ...result }
}
