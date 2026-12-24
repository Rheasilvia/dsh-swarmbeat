import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Board } from '@host/board'
import {
  ALLOWED_TASK_TRANSITIONS,
  getPublicRoleCapabilities,
  resolvePublicRole,
  type SwarmMemberRecord,
} from '@shared'
import type { TaskActionResult } from './task-actions.ts'

const taskQueues = new WeakMap<Board, Map<string, Promise<void>>>()

export async function runTaskSerialized<T>(
  board: Board,
  taskKey: string,
  work: () => Promise<T>,
): Promise<T> {
  let map = taskQueues.get(board)
  if (map === undefined) {
    map = new Map()
    taskQueues.set(board, map)
  }
  const prev = map.get(taskKey) ?? Promise.resolve()
  const run = prev.then(work, work)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  map.set(taskKey, tail)
  try {
    return await run
  } finally {
    if (map.get(taskKey) === tail) map.delete(taskKey)
  }
}

function hashAssignRequest(taskId: string, owner: string, brief: string | undefined): string {
  return createHash('sha256')
    .update(JSON.stringify({ task_id: taskId, owner, brief: brief ?? null }))
    .digest('hex')
}

export async function executeAssignTask(
  deps: {
    readonly board: Board
    readonly emitStateChanged: () => void
    readonly isRetiring?: (name: string) => boolean
  },
  actor: SwarmMemberRecord,
  payload: Readonly<Record<string, unknown>>,
  requireTaskMember: (board: Board, rawName: string) => SwarmMemberRecord,
): Promise<TaskActionResult> {
  const { board } = deps
  const parsed = z
    .object({
      task_id: z.string().min(1),
      owner: z.string().min(1),
      brief: z.string().min(1).optional(),
      request_id: z.string().min(1).optional(),
      expected_revision: z.number().int().min(1).optional(),
    })
    .parse(payload)

  return runTaskSerialized(board, parsed.task_id, async () => {
    const owner = requireTaskMember(board, parsed.owner)
    if (deps.isRetiring?.(owner.name)) {
      throw new Error(`member @${owner.name} is currently retiring and cannot accept new tasks`)
    }
    if (!getPublicRoleCapabilities(owner).canOwnTask) {
      throw new Error(`${resolvePublicRole(owner)} @${owner.name} cannot own implementation tasks`)
    }
    const current = board.tasks.getTask(parsed.task_id)
    if (current === null) throw new Error(`task ${JSON.stringify(parsed.task_id)} not found`)
    if (current.reviewer_id !== null && current.reviewer_id === owner.name) {
      throw new Error('task owner cannot match its assigned verifier')
    }
    const requestHash =
      parsed.request_id !== undefined
        ? hashAssignRequest(current.id, owner.name, parsed.brief)
        : undefined
    if (parsed.request_id !== undefined && requestHash !== undefined) {
      const prior = board.tasks.lookupAssignRequest(actor.name, parsed.request_id)
      if (prior !== null) {
        if (prior.request_hash !== requestHash) {
          throw new Error(`assign request_id ${JSON.stringify(parsed.request_id)} conflict`)
        }
        if (
          current.owner === prior.owner &&
          current.assignment_version === prior.assignment_version
        ) {
          return {
            ok: true as const,
            task: current,
            ...(prior.brief_seq !== null ? { brief_seq: prior.brief_seq } : {}),
            duplicate: true as const,
          }
        }
        throw new Error(
          `stale assign request_id ${JSON.stringify(parsed.request_id)}: task ${current.id} was already reassigned to @${current.owner ?? 'unassigned'}`,
        )
      }
    }
    if (parsed.expected_revision !== undefined && current.revision !== parsed.expected_revision) {
      throw new Error(
        `revision conflict on task ${current.id}: expected ${String(parsed.expected_revision)}, current ${String(current.revision)}`,
      )
    }
    const nextState =
      current.state === 'todo' || current.state === 'done' ? 'in_progress' : current.state
    if (
      nextState !== current.state &&
      !ALLOWED_TASK_TRANSITIONS[current.state].includes(nextState)
    ) {
      throw new Error(`invalid task state transition: ${current.state} -> ${nextState}`)
    }
    if (parsed.brief !== undefined) {
      if (board.finished) {
        throw new Error('the swarm is finished; reopen it with /swarmit before using swarm tools')
      }
      const dupPost =
        parsed.request_id !== undefined
          ? board.lookupRequestId({
              agent: actor.name,
              text: `@${owner.name} ${parsed.brief}`,
              kind: 'brief',
              task_id: current.id,
              thread_id: current.thread_id,
              request_id: parsed.request_id,
            })
          : null
      if (
        dupPost !== null &&
        current.brief_seq !== null &&
        current.brief_seq > dupPost.seq &&
        current.owner !== owner.name
      ) {
        throw new Error(
          `stale assign request_id ${JSON.stringify(parsed.request_id)}: task ${current.id} was already reassigned`,
        )
      }
      if (dupPost === null) {
        board.validatePost({ agent: actor.name, text: `@${owner.name} ${parsed.brief}` })
      }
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
    }
    const task = board.tasks.recordTaskAssignment(
      actor.name,
      {
        task_id: current.id,
        ...(parsed.expected_revision !== undefined
          ? { expected_revision: parsed.expected_revision }
          : {}),
        owner: owner.name,
        state: nextState,
        brief_seq: briefSeq,
        ...(briefSeq !== null ? { ref_seq: briefSeq } : {}),
        bump_assignment: true,
      },
      parsed.request_id !== undefined && requestHash !== undefined
        ? {
            request_id: parsed.request_id,
            request_hash: requestHash,
            owner: owner.name,
            brief_seq: briefSeq,
          }
        : undefined,
    )
    deps.emitStateChanged()
    return { ok: true as const, task, ...(briefSeq !== null ? { brief_seq: briefSeq } : {}) }
  })
}
