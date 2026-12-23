import { z } from 'zod'
import type { Board } from '@host/board'
import {
  getPublicRoleCapabilities,
  resolvePublicRole,
  REVIEW_POLICIES,
  TASK_STATES,
  TaskWaitingSchema,
  type SwarmMemberRecord,
} from '@shared'
import { executeSubmitTask, executeVerdictTask } from './task-verdict-actions.ts'

export const SwarmTaskArgsSchema = z.object({
  task_op: z.string(),
  task_id: z.string().optional(),
  thread_id: z.string().optional(),
  payload: z.string().optional(),
})

export type SwarmTaskArgs = z.infer<typeof SwarmTaskArgsSchema>

function parsePayload(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined || raw.trim().length === 0) return {}
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('task payload must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

function requireCoordinator(actor: SwarmMemberRecord, op: string): void {
  if (resolvePublicRole(actor) !== 'coordinator') {
    throw new Error(`only the coordinator can execute task op "${op}"`)
  }
}

function requireTaskMember(board: Board, rawName: string): SwarmMemberRecord {
  const name = rawName.trim().replace(/^@/u, '').toLowerCase()
  const member = board.member(name)
  if (member === null || member.killed || member.retired === true) {
    throw new Error(`member ${JSON.stringify(name)} is not an active swarm member`)
  }
  return member
}

import type { SwarmTaskToolOutcome } from './tool-outcomes.ts'

export type TaskActionResult = Omit<SwarmTaskToolOutcome, 'open_board'>

export async function executeTaskAction(
  deps: { readonly board: Board; readonly emitStateChanged: () => void },
  actor: SwarmMemberRecord,
  input: SwarmTaskArgs,
): Promise<TaskActionResult> {
  const { board } = deps
  const op = input.task_op.trim().toLowerCase()
  const actorRole = resolvePublicRole(actor)
  const payload = parsePayload(input.payload)

  if (op === 'list') {
    return { ok: true, ...board.tasksSnapshot() }
  }
  if (op === 'get') {
    const rawId = payload['task_id']
    const taskId = typeof rawId === 'string' ? rawId.trim() : (input.task_id ?? '').trim()
    const task = board.tasks.getTask(taskId)
    if (task === null) throw new Error(`task ${JSON.stringify(taskId)} not found`)
    return { ok: true, task, ...board.tasksSnapshot() }
  }
  if (actorRole === 'monitor' || actorRole === 'narrator') {
    throw new Error(`${actorRole} members cannot mutate tasks`)
  }

  switch (op) {
    case 'set_goal': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({ title: z.string().min(1), line: z.string().optional() })
        .parse(payload)
      const goal = board.tasks.setGoal(actor.name, parsed)
      deps.emitStateChanged()
      return { ok: true, goal, version: board.tasks.version }
    }
    case 'create_thread': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({
          id: z.string().min(1).optional(),
          title: z.string().min(1),
          goal: z.string().optional(),
        })
        .parse(payload)
      const thread = board.tasks.createThread(actor.name, parsed)
      deps.emitStateChanged()
      return { ok: true, thread, version: board.tasks.version }
    }
    case 'update_thread': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({
          id: z.string().min(1),
          title: z.string().min(1).optional(),
          goal: z.string().optional(),
          expected_revision: z.number().int().min(1).optional(),
        })
        .parse(payload)
      const thread = board.tasks.updateThread(actor.name, parsed)
      deps.emitStateChanged()
      return { ok: true, thread, version: board.tasks.version }
    }
    case 'create': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({
          id: z.string().min(1).optional(),
          thread_id: z.string().min(1),
          title: z.string().min(1),
          acceptance: z.string().optional(),
          review_policy: z.enum(REVIEW_POLICIES).optional(),
          owner: z.string().min(1).nullable().optional(),
          reviewer_id: z.string().min(1).nullable().optional(),
        })
        .parse(payload)
      if (parsed.owner != null) {
        const owner = requireTaskMember(board, parsed.owner)
        if (!getPublicRoleCapabilities(owner).canOwnTask) {
          throw new Error(
            `${resolvePublicRole(owner)} @${owner.name} cannot own implementation tasks`,
          )
        }
      }
      if (parsed.reviewer_id != null) {
        const rev = requireTaskMember(board, parsed.reviewer_id)
        if (!getPublicRoleCapabilities(rev).canVerifyTask) {
          throw new Error(`@${rev.name} does not hold verifier duty`)
        }
        if (parsed.owner != null && rev.name === parsed.owner.toLowerCase()) {
          throw new Error('reviewer must be separate from task owner')
        }
      }
      const task = board.tasks.createTask(actor.name, parsed)
      deps.emitStateChanged()
      return { ok: true, task, version: board.tasks.version }
    }
    case 'assign': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({
          task_id: z.string().min(1),
          owner: z.string().min(1),
          brief: z.string().min(1).optional(),
          request_id: z.string().min(1).optional(),
          expected_revision: z.number().int().min(1).optional(),
        })
        .parse({ ...payload, ...(input.task_id ? { task_id: input.task_id } : {}) })
      const owner = requireTaskMember(board, parsed.owner)
      if (!getPublicRoleCapabilities(owner).canOwnTask) {
        throw new Error(
          `${resolvePublicRole(owner)} @${owner.name} cannot own implementation tasks`,
        )
      }
      const current = board.tasks.getTask(parsed.task_id)
      if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
      if (current.reviewer_id !== null && current.reviewer_id === owner.name) {
        throw new Error('task owner cannot match its assigned verifier')
      }
      let briefSeq = current.brief_seq
      if (parsed.brief !== undefined) {
        const posted = await board.append({
          agent: actor.name,
          text: `@${owner.name} ${parsed.brief}`,
          kind: 'brief',
          task_id: current.id,
          thread_id: current.thread_id,
          ...(parsed.request_id !== undefined ? { request_id: parsed.request_id } : {}),
        })
        briefSeq = posted.seq
        if (posted.duplicate && current.owner === owner.name && current.brief_seq === posted.seq) {
          return { ok: true, task: current, brief_seq: posted.seq, duplicate: true }
        }
      }
      const task = board.tasks.updateTask(
        actor.name,
        {
          task_id: current.id,
          ...(parsed.expected_revision !== undefined
            ? { expected_revision: parsed.expected_revision }
            : {}),
          owner: owner.name,
          state: current.state === 'todo' ? 'in_progress' : current.state,
          brief_seq: briefSeq,
          ...(briefSeq !== null ? { ref_seq: briefSeq } : {}),
          bump_assignment: true,
        },
        'task_assigned',
      )
      deps.emitStateChanged()
      return { ok: true, task, ...(briefSeq !== null ? { brief_seq: briefSeq } : {}) }
    }
    case 'assign_reviewer': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({
          task_id: z.string().min(1),
          reviewer_id: z.string().min(1).nullable(),
          expected_revision: z.number().int().min(1).optional(),
        })
        .parse({ ...payload, ...(input.task_id ? { task_id: input.task_id } : {}) })
      const current = board.tasks.getTask(parsed.task_id)
      if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
      let reviewerName: string | null = null
      if (parsed.reviewer_id !== null) {
        const rev = requireTaskMember(board, parsed.reviewer_id)
        if (!getPublicRoleCapabilities(rev).canVerifyTask) {
          throw new Error(`@${rev.name} does not hold verifier duty`)
        }
        if (current.owner !== null && current.owner.toLowerCase() === rev.name) {
          throw new Error('reviewer must be separate from task owner')
        }
        reviewerName = rev.name
      }
      const task = board.tasks.updateTask(
        actor.name,
        {
          task_id: current.id,
          ...(parsed.expected_revision !== undefined
            ? { expected_revision: parsed.expected_revision }
            : {}),
          reviewer_id: reviewerName,
          bump_assignment: true,
        },
        'task_reviewer_assigned',
      )
      deps.emitStateChanged()
      return { ok: true, task }
    }
    case 'move': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({
          task_id: z.string().min(1),
          thread_id: z.string().min(1),
          expected_revision: z.number().int().min(1).optional(),
        })
        .parse({ ...payload, ...(input.task_id ? { task_id: input.task_id } : {}) })
      const task = board.tasks.updateTask(
        actor.name,
        {
          task_id: parsed.task_id,
          thread_id: parsed.thread_id,
          ...(parsed.expected_revision !== undefined
            ? { expected_revision: parsed.expected_revision }
            : {}),
        },
        'task_moved',
      )
      deps.emitStateChanged()
      return { ok: true, task }
    }
    case 'reopen': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({
          task_id: z.string().min(1),
          expected_revision: z.number().int().min(1).optional(),
        })
        .parse({ ...payload, ...(input.task_id ? { task_id: input.task_id } : {}) })
      const task = board.tasks.updateTask(
        actor.name,
        {
          task_id: parsed.task_id,
          state: 'in_progress',
          ...(parsed.expected_revision !== undefined
            ? { expected_revision: parsed.expected_revision }
            : {}),
        },
        'task_reopened',
      )
      deps.emitStateChanged()
      return { ok: true, task }
    }
    case 'update': {
      const parsed = z
        .object({
          task_id: z.string().min(1),
          expected_revision: z.number().int().min(1).optional(),
          title: z.string().min(1).optional(),
          acceptance: z.string().optional(),
          state: z.enum(TASK_STATES).optional(),
          review_policy: z.enum(REVIEW_POLICIES).optional(),
          waiting: TaskWaitingSchema.nullable().optional(),
          progress: z
            .object({ done: z.number().int().min(0), total: z.number().int().min(0) })
            .nullable()
            .optional(),
          ref_seq: z.number().int().positive().optional(),
        })
        .parse({ ...payload, ...(input.task_id ? { task_id: input.task_id } : {}) })
      const current = board.tasks.getTask(parsed.task_id)
      if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
      if (actorRole === 'verifier') {
        throw new Error('verifier members cannot update task execution fields')
      }
      if (actorRole === 'worker' && current.owner !== actor.name) {
        throw new Error(
          `only task owner @${current.owner ?? 'unassigned'} or coordinator can update ${current.id}`,
        )
      }
      if (
        actorRole !== 'coordinator' &&
        (parsed.review_policy !== undefined || parsed.acceptance !== undefined)
      ) {
        throw new Error('only the coordinator can change acceptance criteria or review_policy')
      }
      const task = board.tasks.updateTask(actor.name, parsed)
      deps.emitStateChanged()
      return { ok: true, task }
    }
    case 'submit':
      return executeSubmitTask(deps, actor, payload, input.task_id)
    case 'verdict':
      return executeVerdictTask(deps, actor, payload, input.task_id)
    default:
      throw new Error(`unknown task op ${JSON.stringify(op)}`)
  }
}
