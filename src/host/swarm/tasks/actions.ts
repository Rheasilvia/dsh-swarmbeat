import { z } from 'zod'
import type { Board } from '@host/board'
import {
  getPublicRoleCapabilities,
  resolvePublicRole,
  REVIEW_POLICIES,
  SWARM_THREAD_OPS,
  TASK_STATES,
  TaskEvidenceRefSchema,
  TaskWaitingSchema,
  VERDICT_DECISIONS,
  type SwarmMemberRecord,
} from '@shared'
import {
  executeAssignTask,
  requireTask,
  runTaskSerialized,
  type TaskActionResult,
} from './assign.ts'
import { executeSubmitTask, executeVerdictTask } from './verdict.ts'

const s = z.string()
const sOpt = s.optional()
const sNullOpt = s.nullable().optional()
const idStr = s.min(1)
const titleStr = s.trim().min(1)
const min0 = z.number().int().min(0)
const min1 = z.number().int().min(1)
const stateOpt = z.enum(TASK_STATES).optional()
const policyOpt = z.enum(REVIEW_POLICIES).optional()
const waitingOpt = TaskWaitingSchema.nullable().optional()
const progressOpt = z.object({ done: min0, total: min0 }).nullable().optional()
const revField = { expected_revision: min1.optional() }

const TASK_FLAT_FIELDS = {
  id: sOpt,
  owner: sNullOpt,
  reviewer_id: sNullOpt,
  task_id: sOpt,
  thread_id: sOpt,
  submission_id: sOpt,
  decision: z.enum(VERDICT_DECISIONS).optional(),
  title: sOpt,
  goal: sOpt,
  line: sOpt,
  acceptance: sOpt,
  review_policy: policyOpt,
  state: stateOpt,
  waiting: waitingOpt,
  progress: progressOpt,
  ref_seq: min1.optional(),
  brief: sOpt,
  request_id: sOpt,
  summary: sOpt,
  assignment_version: min1.optional(),
  reason: sOpt,
  seq: min1.optional(),
  evidence: z.array(TaskEvidenceRefSchema).optional(),
  ...revField,
  payload: sOpt,
}

export const SwarmTaskArgsSchema = z.object({
  task_op: s,
  ...TASK_FLAT_FIELDS,
})

export const SwarmThreadToolArgsSchema = z.object({ action: z.enum(SWARM_THREAD_OPS) }).loose()

export const SwarmTaskToolArgsSchema = z.object({ action: s }).loose()

const optTitle = titleStr.optional()
const optId = idStr.optional()
const LIST_FILTER_SCHEMA = z.object({ thread_id: optTitle, state: stateOpt, owner: optTitle })
const SET_GOAL_SCHEMA = z.object({ title: titleStr, line: sOpt })
const CREATE_THREAD_SCHEMA = z.object({ id: optId, title: titleStr, goal: sOpt })
const UPDATE_THREAD_SCHEMA = z.object({ id: idStr, title: optTitle, goal: sOpt, ...revField })
const CREATE_TASK_SCHEMA = z.object({
  id: optId,
  thread_id: idStr,
  title: titleStr,
  acceptance: sOpt,
  review_policy: policyOpt,
  owner: idStr.nullable().optional(),
  reviewer_id: idStr.nullable().optional(),
})
const ASSIGN_REVIEWER_SCHEMA = z.object({
  task_id: idStr,
  reviewer_id: idStr.nullable(),
  ...revField,
})
const MOVE_TASK_SCHEMA = z.object({ task_id: idStr, thread_id: idStr, ...revField })
const REOPEN_TASK_SCHEMA = z.object({ task_id: idStr, ...revField })
const UPDATE_TASK_SCHEMA = z.object({
  task_id: idStr,
  ...revField,
  title: optTitle,
  acceptance: sOpt,
  state: stateOpt,
  review_policy: policyOpt,
  waiting: waitingOpt,
  progress: progressOpt,
  ref_seq: min1.optional(),
})

export type SwarmTaskArgs = z.infer<typeof SwarmTaskArgsSchema>

const TASK_FLAT_KEYS = (
  Object.keys(TASK_FLAT_FIELDS) as Array<keyof typeof TASK_FLAT_FIELDS>
).filter((key): key is Exclude<keyof typeof TASK_FLAT_FIELDS, 'payload'> => key !== 'payload')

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
  for (const key of TASK_FLAT_KEYS) {
    const top = input[key]
    if (top === undefined) continue
    const inPayload = base[key]
    if (inPayload !== undefined && JSON.stringify(inPayload) !== JSON.stringify(top)) {
      throw new Error(`conflicting ${key}`)
    }
    base[key] = top
  }
  if (op === 'set_goal' && typeof base['goal'] === 'string') {
    if (base['title'] === undefined && base['goal'].trim().length > 0) {
      base['title'] = base['goal']
    } else if (base['line'] === undefined) {
      base['line'] = base['goal']
    }
  }
  if (op === 'create' && base['id'] === undefined && typeof base['task_id'] === 'string') {
    base['id'] = base['task_id']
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
    const filter = LIST_FILTER_SCHEMA.parse(payload)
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
    const task = requireTask(board, taskId)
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
      const goal = board.tasks.setGoal(actor.name, SET_GOAL_SCHEMA.parse(payload))
      return commit({ goal, version: board.tasks.version })
    }
    case 'create_thread': {
      requireCoordinator(actor, op)
      const thread = board.tasks.createThread(actor.name, CREATE_THREAD_SCHEMA.parse(payload))
      return commit({ thread, version: board.tasks.version })
    }
    case 'update_thread': {
      requireCoordinator(actor, op)
      const thread = board.tasks.updateThread(actor.name, UPDATE_THREAD_SCHEMA.parse(payload))
      return commit({ thread, version: board.tasks.version })
    }
    case 'create': {
      requireCoordinator(actor, op)
      const rawTh = payload['thread_id']
      if (rawTh === undefined || (typeof rawTh === 'string' && rawTh.trim() === '')) {
        const ths = board.tasksSnapshot().threads
        if (ths.length === 1) payload['thread_id'] = ths[0]!.id
        else if (ths.length === 0)
          throw new Error('thread_id required: call swarm_thread{action:"create", title} first')
        else
          throw new Error(`thread_id required (open threads: ${ths.map((t) => t.id).join(', ')})`)
      }
      const parsed = CREATE_TASK_SCHEMA.parse(payload)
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
      const parsed = ASSIGN_REVIEWER_SCHEMA.parse(payload)
      return runTaskSerialized(board, parsed.task_id, async () => {
        const liveActor = requireLiveTaskActor(board, actor.name)
        const current = requireTask(board, parsed.task_id)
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
      const p = MOVE_TASK_SCHEMA.parse(payload)
      return updateSerialized(p.task_id, p, 'task_moved')
    }
    case 'reopen': {
      requireCoordinator(actor, op)
      const p = REOPEN_TASK_SCHEMA.parse(payload)
      return updateSerialized(p.task_id, { ...p, state: 'in_progress' }, 'task_reopened')
    }
    case 'update': {
      if ('owner' in payload || 'reviewer_id' in payload) {
        throw new Error(
          'Use assign to change owner and assign_reviewer to change reviewer_id. No update applied.',
        )
      }
      const parsed = UPDATE_TASK_SCHEMA.parse(payload)
      return runTaskSerialized(board, parsed.task_id, async () => {
        const liveActor = requireLiveTaskActor(board, actor.name)
        const liveRole = resolvePublicRole(liveActor)
        const current = requireTask(board, parsed.task_id)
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
