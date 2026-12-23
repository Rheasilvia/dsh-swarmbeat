import { z } from 'zod'
import type { Board } from '@host/board'
import {
  getPublicRoleCapabilities,
  resolvePublicRole,
  TaskEvidenceRefSchema,
  VERDICT_DECISIONS,
  type SwarmMemberRecord,
} from '@shared'

import type { TaskActionResult } from './task-actions.ts'

export function executeSubmitTask(
  deps: { readonly board: Board; readonly emitStateChanged: () => void },
  actor: SwarmMemberRecord,
  payload: Readonly<Record<string, unknown>>,
  fallbackTaskId?: string,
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
    .parse({ ...payload, ...(fallbackTaskId ? { task_id: fallbackTaskId } : {}) })
  const current = board.tasks.getTask(parsed.task_id)
  if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
  if (resolvePublicRole(actor) !== 'worker' || current.owner !== actor.name) {
    throw new Error(`only task owner @${current.owner ?? 'unassigned'} can submit ${current.id}`)
  }
  const result = board.tasks.recordSubmission(actor.name, parsed)
  deps.emitStateChanged()
  return { ok: true, ...result }
}

export function executeVerdictTask(
  deps: { readonly board: Board; readonly emitStateChanged: () => void },
  actor: SwarmMemberRecord,
  payload: Readonly<Record<string, unknown>>,
  fallbackTaskId?: string,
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
    .parse({ ...payload, ...(fallbackTaskId ? { task_id: fallbackTaskId } : {}) })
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
  if (parsed.decision === 'accepted' && actor.confinement !== 'verified') {
    throw new Error('cannot record accepted verdict while verifier confinement is unverified')
  }
  for (const ref of parsed.evidence) {
    if (ref.artifact_id !== undefined && ref.generation_id !== undefined) {
      const live = board.stageArtifact(ref.artifact_id)
      if (
        live !== null &&
        live.generationId !== undefined &&
        live.generationId !== ref.generation_id
      ) {
        throw new Error(
          `stale evidence generation_id for artifact ${ref.artifact_id}: expected ${live.generationId}, got ${ref.generation_id}`,
        )
      }
    }
  }
  const result = board.tasks.recordVerdict(actor.name, parsed)
  deps.emitStateChanged()
  return { ok: true, ...result }
}
