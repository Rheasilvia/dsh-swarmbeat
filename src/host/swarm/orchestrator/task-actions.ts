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

const s = z.string()
const sOpt = s.optional()
const idStr = s.min(1)
const titleStr = s.trim().min(1)
const min0 = z.number().int().min(0)
const revField = { expected_revision: z.number().int().min(1).optional() }

export const SwarmTaskArgsSchema = z.object({
  task_op: z.string(),
  owner: z.string().optional(),
  reviewer_id: z.string().optional(),
  task_id: z.string().optional(),
  thread_id: z.string().optional(),
  submission_id: z.string().optional(),
  decision: z.enum(VERDICT_DECISIONS).optional(),
  title: z.string().optional(),
  acceptance: z.string().optional(),
  review_policy: z.enum(REVIEW_POLICIES).optional(),
  state: z.enum(TASK_STATES).optional(),
  expected_revision: z.number().int().min(1).optional(),
  payload: z.string().optional(),
})

export type SwarmTaskArgs = z.infer<typeof SwarmTaskArgsSchema>

function mergeTaskPayload(raw: string | undefined, input: SwarmTaskArgs): Record<string, unknown> {
  let base: Record<string, unknown> = {}
  if (raw !== undefined && raw.trim().length > 0) {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('task payload must be JSON object')
    }
    base = { ...(parsed as Record<string, unknown>) }
  }
  const op = input.task_op.trim().toLowerCase()
  const alias = op === 'assign' ? 'worker' : op === 'assign_reviewer' ? 'reviewer' : null
  if (alias && base[alias] !== undefined) {
    const key = alias === 'worker' ? 'owner' : 'reviewer_id'
    const name = base[alias]
    if (typeof name !== 'string' || !name.trim())
      throw new Error(`Expected a member name in ${key}`)
    if (base[key] !== undefined && base[key] !== name) throw new Error(`conflicting ${key}`)
    base[key] = name
    delete base[alias]
  }
  for (const key of [
    'task_id',
    'thread_id',
    'submission_id',
    'decision',
    'owner',
    'reviewer_id',
    'title',
    'acceptance',
    'review_policy',
    'state',
    'expected_revision',
  ] as const) {
    const top = input[key]
    if (top === undefined) continue
    const inPayload = base[key]
    if (inPayload !== undefined && inPayload !== top) {
      throw new Error(`conflicting ${key}`)
    }
    base[key] = top
  }
  return base
}

function requireCoordinator(actor: SwarmMemberRecord, op: string): void {
  if (resolvePublicRole(actor) !== 'coordinator') {
    throw new Error(`coordinator required for task op "${op}"`)
  }
}

function requireTaskMember(board: Board, rawName: string): SwarmMemberRecord {
  const name = rawName.trim().replace(/^@/u, '').toLowerCase()
  const member = board.member(name)
  if (member === null || member.killed || member.retired === true) {
    throw new Error(`member ${JSON.stringify(name)} not active`)
  }
  return member
}

function requireLiveTaskActor(board: Board, actorName: string): SwarmMemberRecord {
  const member = requireTaskMember(board, actorName)
  if (member.manual_pause != null) {
    throw new Error(`member ${JSON.stringify(member.name)} is manually paused`)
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
    throw new Error(`@${rev.name} lacks verifier duty`)
  }
  if (ownerName !== null && ownerName.toLowerCase() === rev.name) {
    throw new Error('reviewer must differ from owner')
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
    runTaskSerialized(board, taskId, async () => {
      const liveActor = requireLiveTaskActor(board, actor.name)
      return commit({ task: board.tasks.updateTask(liveActor.name, patch, event) })
    })
  if (op === 'list') {
    const filter = z
      .object({
        thread_id: titleStr.optional(),
        state: z.enum(TASK_STATES).optional(),
        owner: titleStr.optional(),
      })
      .parse(payload)
    const { assign_requests: _omit, ...publicSnap } = board.tasksSnapshot()
    const ownerFilter = filter.owner?.replace(/^@/u, '').toLowerCase()
    if (filter.thread_id === undefined && filter.state === undefined && ownerFilter === undefined) {
      return { ok: true, ...publicSnap }
    }
    const tasks = publicSnap.tasks.filter(
      (t) =>
        (filter.thread_id === undefined || t.thread_id === filter.thread_id) &&
        (filter.state === undefined || t.state === filter.state) &&
        (ownerFilter === undefined || t.owner?.toLowerCase() === ownerFilter),
    )
    const taskIds = new Set(tasks.map((t) => t.id))
    const threadIds = new Set(tasks.map((t) => t.thread_id))
    return {
      ok: true,
      ...publicSnap,
      threads: publicSnap.threads.filter((th) => threadIds.has(th.id)),
      tasks,
      submissions: publicSnap.submissions.filter((sub) => taskIds.has(sub.task_id)),
      verdicts: publicSnap.verdicts.filter((v) => taskIds.has(v.task_id)),
    }
  }
  if (op === 'get') {
    const taskId = typeof payload['task_id'] === 'string' ? payload['task_id'].trim() : ''
    const task = board.tasks.getTask(taskId)
    if (task === null) throw new Error(`task ${JSON.stringify(taskId)} not found`)
    const snap = board.tasksSnapshot()
    const latestVerdict = snap.verdicts.findLast((v) => v.task_id === task.id)
    const keepIds = new Set<string>()
    if (task.active_submission_id !== null) keepIds.add(task.active_submission_id)
    if (latestVerdict !== undefined) keepIds.add(latestVerdict.submission_id)
    return {
      ok: true,
      task,
      submissions: snap.submissions.filter((sub) => keepIds.has(sub.id)),
      verdicts: latestVerdict !== undefined ? [latestVerdict] : [],
    }
  }
  if (actorRole === 'monitor' || actorRole === 'narrator') {
    throw new Error(`${actorRole} members cannot mutate tasks`)
  }

  switch (op) {
    case 'set_goal': {
      requireCoordinator(actor, op)
      const goal = board.tasks.setGoal(
        actor.name,
        z.object({ title: titleStr, line: sOpt }).parse(payload),
      )
      return commit({ goal, version: board.tasks.version })
    }
    case 'create_thread': {
      requireCoordinator(actor, op)
      const thread = board.tasks.createThread(
        actor.name,
        z.object({ id: idStr.optional(), title: titleStr, goal: sOpt }).parse(payload),
      )
      return commit({ thread, version: board.tasks.version })
    }
    case 'update_thread': {
      requireCoordinator(actor, op)
      const thread = board.tasks.updateThread(
        actor.name,
        z.object({ id: idStr, title: titleStr.optional(), goal: sOpt, ...revField }).parse(payload),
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
          acceptance: sOpt,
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
            `${resolvePublicRole(owner)} @${owner.name} cannot own implementation tasks. Use a Worker owner and a separate Verifier as reviewer_id.`,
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
      return executeAssignTask(deps, actor, payload, requireTaskMember, requireLiveTaskActor)
    }
    case 'assign_reviewer': {
      requireCoordinator(actor, op)
      const parsed = z
        .object({ task_id: idStr, reviewer_id: idStr.nullable(), ...revField })
        .parse(payload)
      return runTaskSerialized(board, parsed.task_id, async () => {
        const liveActor = requireLiveTaskActor(board, actor.name)
        const current = board.tasks.getTask(parsed.task_id)
        if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
        const reviewerName = resolveReviewerName(board, parsed.reviewer_id, current.owner)
        if (
          reviewerName === current.reviewer_id &&
          (parsed.expected_revision === undefined || parsed.expected_revision === current.revision)
        ) {
          return { ok: true, task: current, duplicate: true }
        }
        return commit({
          task: board.tasks.updateTask(
            liveActor.name,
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
      if ('owner' in payload || 'reviewer_id' in payload) {
        throw new Error(
          'Use assign to change owner and assign_reviewer to change reviewer_id. No update applied.',
        )
      }
      const parsed = z
        .object({
          task_id: idStr,
          ...revField,
          title: titleStr.optional(),
          acceptance: sOpt,
          state: z.enum(TASK_STATES).optional(),
          review_policy: z.enum(REVIEW_POLICIES).optional(),
          waiting: TaskWaitingSchema.nullable().optional(),
          progress: z.object({ done: min0, total: min0 }).nullable().optional(),
          ref_seq: z.number().int().positive().optional(),
        })
        .parse(payload)
      return runTaskSerialized(board, parsed.task_id, async () => {
        const liveActor = requireLiveTaskActor(board, actor.name)
        const liveRole = resolvePublicRole(liveActor)
        const current = board.tasks.getTask(parsed.task_id)
        if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
        if (liveRole === 'verifier') throw new Error('verifier cannot update task')
        if (liveRole === 'worker' && current.owner !== liveActor.name) {
          throw new Error(
            `only owner @${current.owner ?? 'none'} or coordinator can update ${current.id}`,
          )
        }
        if (
          liveRole !== 'coordinator' &&
          (parsed.review_policy !== undefined || parsed.acceptance !== undefined)
        ) {
          throw new Error('only coordinator can change acceptance or review_policy')
        }
        if (
          liveRole !== 'coordinator' &&
          current.state === 'done' &&
          parsed.state !== undefined &&
          parsed.state !== 'done'
        ) {
          throw new Error('only coordinator can reopen a done task')
        }
        if (parsed.ref_seq !== undefined && !board.hasPostSeq(parsed.ref_seq))
          throw new Error('unknown task reference')
        return commit({ task: board.tasks.updateTask(liveActor.name, parsed) })
      })
    }
    case 'submit':
    case 'verdict': {
      const taskId = typeof payload['task_id'] === 'string' ? payload['task_id'] : ''
      const fn = op === 'submit' ? executeSubmitTask : executeVerdictTask
      return runTaskSerialized(board, taskId, async () => {
        const liveActor = requireLiveTaskActor(board, actor.name)
        return fn(deps, liveActor, payload)
      })
    }
    default:
      throw new Error(`unknown task op ${JSON.stringify(op)}`)
  }
}
