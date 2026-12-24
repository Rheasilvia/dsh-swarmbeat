import { z } from 'zod'
import type { Board } from '@host/board'
import {
  getPublicRoleCapabilities,
  resolvePublicRole,
  TaskEvidenceRefSchema,
  VERDICT_DECISIONS,
  type SwarmMemberRecord,
  type TaskEvidenceRef,
} from '@shared'

import type { TaskActionResult } from './task-actions.ts'

function pinEvidenceRef(board: Board, ref: TaskEvidenceRef): TaskEvidenceRef {
  if (ref.artifact_id === undefined) return ref
  const live = board.verifyStageEvidence(ref)
  if (live === null) return ref
  return {
    ...ref,
    revision: ref.revision ?? live.revision,
    ...(ref.generation_id !== undefined
      ? { generation_id: ref.generation_id }
      : live.generationId !== undefined
        ? { generation_id: live.generationId }
        : {}),
  }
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
    throw new Error(`only task owner @${current.owner ?? 'unassigned'} can submit ${current.id}`)
  }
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
    const matching = submissionEvidence.filter((sRef) => sRef.artifact_id === vRef.artifact_id)
    for (const sRef of matching) {
      if (
        sRef.generation_id !== undefined &&
        vRef.generation_id !== undefined &&
        sRef.generation_id !== vRef.generation_id
      ) {
        throw new Error(
          `verdict evidence generation_id conflicts with submission for ${vRef.artifact_id}`,
        )
      }
      if (
        sRef.revision !== undefined &&
        vRef.revision !== undefined &&
        sRef.revision !== vRef.revision
      ) {
        throw new Error(
          `verdict evidence revision conflicts with submission for ${vRef.artifact_id}`,
        )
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
  const parsed = z
    .object({
      task_id: z.string().min(1),
      submission_id: z.string().min(1),
      expected_revision: z.number().int().min(1),
      assignment_version: z.number().int().min(1),
      decision: z.enum(VERDICT_DECISIONS),
      reason: z.string().min(1),
      evidence: z.array(TaskEvidenceRefSchema).default([]),
      request_id: z.string().min(1).optional(),
    })
    .parse(payload)
  if (!getPublicRoleCapabilities(actor).canVerifyTask) {
    throw new Error(`${resolvePublicRole(actor)} members cannot issue independent verdicts`)
  }
  const current = board.tasks.getTask(parsed.task_id)
  if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
  if (current.owner !== null && current.owner.toLowerCase() === actor.name.toLowerCase()) {
    throw new Error('self-review is forbidden')
  }
  if (current.reviewer_id !== actor.name) {
    throw new Error(
      `@${actor.name} is not the assigned verifier for ${current.id} (assigned: @${current.reviewer_id ?? 'none'})`,
    )
  }
  const duplicate = board.tasks.findDuplicateVerdict(actor.name, parsed)
  if (duplicate !== null) {
    return { ok: true, verdict: duplicate, task: current, duplicate: true }
  }
  if (parsed.decision === 'accepted' && actor.confinement !== 'verified') {
    throw new Error('cannot record accepted verdict while verifier confinement is unverified')
  }
  const submission = board.tasks.getSubmission(parsed.submission_id)
  if (submission === null || submission.task_id !== current.id) {
    throw new Error(
      `submission ${JSON.stringify(parsed.submission_id)} not found for task ${current.id}`,
    )
  }
  assertVerdictEvidenceMatchesSubmission(submission.evidence, parsed.evidence)
  if (parsed.decision === 'accepted') {
    for (const ref of [...submission.evidence, ...parsed.evidence]) {
      board.verifyStageEvidence(ref)
    }
  }
  const result = board.tasks.recordVerdict(actor.name, parsed)
  deps.emitStateChanged()
  return { ok: true, ...result }
}
