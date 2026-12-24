import { z } from 'zod'
import type { Board } from '@host/board'
import {
  getPublicRoleCapabilities,
  resolvePublicRole,
  REVIEW_POLICIES,
  TASK_STATES,
  TaskWaitingSchema,
  VERDICT_DECISIONS,
  type SwarmMemberRecord,
} from '@shared'
import { executeAssignTask, runTaskSerialized } from './task-assign-action.ts'
import { executeSubmitTask, executeVerdictTask } from './task-verdict-actions.ts'
import type { SwarmTaskToolOutcome } from './tool-outcomes.ts'

export const SwarmTaskArgsSchema = z.object({
  task_op: z.string(),
  task_id: z.string().optional(),
  thread_id: z.string().optional(),
  submission_id: z.string().optional(),
  decision: z.enum(VERDICT_DECISIONS).optional(),
  payload: z.string().optional(),
})

export type SwarmTaskArgs = z.infer<typeof SwarmTaskArgsSchema>

function mergeTaskPayload(raw: string | undefined, input: SwarmTaskArgs): Record<string, unknown> {
  let base: Record<string, unknown> = {}
  if (raw !== undefined && raw.trim().length > 0) {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('task payload must be a JSON object')
    }
    base = { ...(parsed as Record<string, unknown>) }
  }
  for (const key of ['task_id', 'thread_id', 'submission_id', 'decision'] as const) {
    const top = input[key]
    if (top === undefined) continue
    const inPayload = base[key]
    if (inPayload !== undefined && inPayload !== top) {
      throw new Error(
        `conflicting ${key}: top-level ${JSON.stringify(top)} vs payload ${JSON.stringify(inPayload)}`,
      )
    }
    base[key] = top
  }
  return base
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

function resolveReviewerName(
  board: Board,
  rawName: string | null | undefined,
  ownerName: string | null,
): string | null {
  if (rawName == null) return null
  const rev = requireTaskMember(board, rawName)
  if (!getPublicRoleCapabilities(rev).canVerifyTask) {
    throw new Error(`@${rev.name} does not hold verifier duty`)
  }
  if (ownerName !== null && ownerName.toLowerCase() === rev.name) {
    throw new Error('reviewer must be separate from task owner')
  }
  return rev.name
}

export type TaskActionResult = Omit<SwarmTaskToolOutcome, 'open_board'>

export async function executeTaskAction(
  deps: {
    readonly board: Board
    readonly emitStateChanged: () => void
    readonly isRetiring?: (name: string) => boolean
  },
  actor: SwarmMemberRecord,
  input: SwarmTaskArgs,
): Promise<TaskActionResult> {
  const { board } = deps
  const op = input.task_op.trim().toLowerCase()
  const actorRole = resolvePublicRole(actor)
  const payload = mergeTaskPayload(input.payload, input)
  const commit = <T extends Record<string, unknown>>(res: T): T & { readonly ok: true } => {
    deps.emitStateChanged()
    return { ok: true, ...res }
  }
  const updateSerialized = (
    taskId: string,
    patch: Parameters<Board['tasks']['updateTask']>[1],
    event?: Parameters<Board['tasks']['updateTask']>[2],
  ) =>
    runTaskSerialized(board, taskId, async () =>
      commit({ task: board.tasks.updateTask(actor.name, patch, event) }),
    )
  const revField = { expected_revision: z.number().int().min(1).optional() }
  const idStr = z.string().min(1)
  const titleStr = z.string().trim().min(1)

  if (op === 'list') return { ok: true, ...board.tasksSnapshot() }
  if (op === 'get') {
    const taskId = typeof payload['task_id'] === 'string' ? payload['task_id'].trim() : ''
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
      const goal = board.tasks.setGoal(
        actor.name,
        z.object({ title: titleStr, line: z.string().optional() }).parse(payload),
      )
      return commit({ goal, version: board.tasks.version })
    }
    case 'create_thread': {
      requireCoordinator(actor, op)
      const thread = board.tasks.createThread(
        actor.name,
        z
          .object({ id: idStr.optional(), title: titleStr, goal: z.string().optional() })
          .parse(payload),
      )
      return commit({ thread, version: board.tasks.version })
    }
    case 'update_thread': {
      requireCoordinator(actor, op)
      const thread = board.tasks.updateThread(
        actor.name,
        z
          .object({
            id: idStr,
            title: titleStr.optional(),
            goal: z.string().optional(),
            ...revField,
          })
          .parse(payload),
      )
      return commit({ thread, version: board.tasks.version })
    }
    case 'create': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({
          id: idStr.optional(),
          thread_id: idStr,
          title: titleStr,
          acceptance: z.string().optional(),
          review_policy: z.enum(REVIEW_POLICIES).optional(),
          owner: idStr.nullable().optional(),
          reviewer_id: idStr.nullable().optional(),
        })
        .parse(payload)
      let ownerName: string | null = null
      if (parsed.owner != null) {
        const owner = requireTaskMember(board, parsed.owner)
        if (!getPublicRoleCapabilities(owner).canOwnTask) {
          throw new Error(
            `${resolvePublicRole(owner)} @${owner.name} cannot own implementation tasks`,
          )
        }
        ownerName = owner.name
      }
      const reviewerName = resolveReviewerName(board, parsed.reviewer_id, ownerName)
      const task = board.tasks.createTask(actor.name, {
        ...parsed,
        owner: ownerName,
        reviewer_id: reviewerName,
      })
      return commit({ task, version: board.tasks.version })
    }
    case 'assign': {
      requireCoordinator(actor, op)
      return executeAssignTask(deps, actor, payload, requireTaskMember)
    }
    case 'assign_reviewer': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({ task_id: idStr, reviewer_id: idStr.nullable(), ...revField })
        .parse(payload)
      return runTaskSerialized(board, parsed.task_id, async () => {
        const current = board.tasks.getTask(parsed.task_id)
        if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
        const reviewerName = resolveReviewerName(board, parsed.reviewer_id, current.owner)
        return commit({
          task: board.tasks.updateTask(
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
          ),
        })
      })
    }
    case 'move': {
      requireCoordinator(actor, op)
      const p = z.object({ task_id: idStr, thread_id: idStr, ...revField }).parse(payload)
      return updateSerialized(p.task_id, p, 'task_moved')
    }
    case 'reopen': {
      requireCoordinator(actor, op)
      const p = z.object({ task_id: idStr, ...revField }).parse(payload)
      return updateSerialized(p.task_id, { ...p, state: 'in_progress' }, 'task_reopened')
    }
    case 'update': {
      const parsed = z
        .object({
          task_id: idStr,
          ...revField,
          title: titleStr.optional(),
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
        .parse(payload)
      return runTaskSerialized(board, parsed.task_id, async () => {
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
        return commit({ task: board.tasks.updateTask(actor.name, parsed) })
      })
    }
    case 'submit':
    case 'verdict': {
      const taskId = typeof payload['task_id'] === 'string' ? payload['task_id'] : ''
      const fn = op === 'submit' ? executeSubmitTask : executeVerdictTask
      return runTaskSerialized(board, taskId, async () => fn(deps, actor, payload))
    }
    default:
      throw new Error(`unknown task op ${JSON.stringify(op)}`)
  }
}
