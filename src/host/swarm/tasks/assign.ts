import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Board } from '@host/board'
import { KeyedAsyncLock } from '@host/platform'
import {
  ALLOWED_TASK_TRANSITIONS,
  getPublicRoleCapabilities,
  resolvePublicRole,
  type SwarmMemberRecord,
} from '@shared'
import { currentRoundTaskIds } from './review.ts'
import type { SwarmTaskToolOutcome } from '../commands/outcomes.ts'

export type TaskActionResult = Omit<SwarmTaskToolOutcome, 'open_board'>

export function requireTask(board: Board, taskId: string) {
  const task = board.tasks.getTask(taskId)
  if (task === null) throw new Error(`task ${JSON.stringify(taskId)} not found`)
  return task
}

const ASSIGN_TASK_SCHEMA = z.object({
  task_id: z.string().min(1),
  owner: z.string().min(1),
  brief: z.string().min(1).optional(),
  request_id: z.string().min(1).optional(),
  expected_revision: z.number().int().min(1).optional(),
})

const taskLocks = new WeakMap<Board, KeyedAsyncLock>()

export function assertTaskMutationActive(board: Board, startEpoch: number): void {
  if (board.isClosed) throw new Error('board is closed')
  if (board.finished) throw new Error('swarm is finished')
  if (board.roundEpoch !== startEpoch) throw new Error('swarm round changed')
  board.assertWritable()
}

export function runTaskSerialized<T>(
  board: Board,
  taskKey: string,
  work: (assertActive: () => void) => Promise<T>,
): Promise<T> {
  const startEpoch = board.roundEpoch
  const assertActive = () => assertTaskMutationActive(board, startEpoch)
  let lock = taskLocks.get(board)
  if (lock === undefined) {
    lock = new KeyedAsyncLock()
    taskLocks.set(board, lock)
  }
  return lock.withLock(taskKey, async () => {
    await Promise.resolve()
    assertActive()
    return work(assertActive)
  })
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
  requireLiveActor: (board: Board, name: string) => SwarmMemberRecord = requireTaskMember,
): Promise<TaskActionResult> {
  const { board } = deps
  const parsed = ASSIGN_TASK_SCHEMA.parse(payload)

  return runTaskSerialized(board, parsed.task_id, async (assertActive) => {
    const validate = () => {
      assertActive()
      requireLiveActor(board, actor.name)
      const owner = requireTaskMember(board, parsed.owner)
      if (deps.isRetiring?.(owner.name)) {
        throw new Error(`@${owner.name} is retiring`)
      }
      if (!getPublicRoleCapabilities(owner).canOwnTask) {
        throw new Error(
          `${resolvePublicRole(owner)} @${owner.name} cannot own tasks. Assign the implementing Worker as owner and use assign_reviewer for the Verifier.`,
        )
      }
      const current = requireTask(board, parsed.task_id)
      if (current.reviewer_id !== null && current.reviewer_id === owner.name) {
        throw new Error('owner cannot match verifier')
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
              kind: 'duplicate' as const,
              result: {
                ok: true as const,
                task: current,
                ...(prior.brief_seq !== null ? { brief_seq: prior.brief_seq } : {}),
                duplicate: true as const,
              },
            }
          }
          throw new Error(`stale assign request_id ${JSON.stringify(parsed.request_id)}`)
        }
      }
      if (parsed.expected_revision !== undefined && current.revision !== parsed.expected_revision) {
        throw new Error(
          `revision conflict on ${current.id}: expected ${String(parsed.expected_revision)}, current ${String(current.revision)}`,
        )
      }
      const nextState =
        current.state === 'todo' || current.state === 'done' ? 'in_progress' : current.state
      if (
        nextState !== current.state &&
        !ALLOWED_TASK_TRANSITIONS[current.state].includes(nextState)
      ) {
        throw new Error(`invalid transition: ${current.state} -> ${nextState}`)
      }
      return { kind: 'ready' as const, owner, current, nextState, requestHash }
    }

    const firstCheck = validate()
    if (firstCheck.kind === 'duplicate') {
      if (firstCheck.result.brief_seq !== undefined) {
        board.flushPendingBroadcast(firstCheck.result.brief_seq)
      }
      return firstCheck.result
    }
    const { owner, current, nextState, requestHash } = firstCheck

    if (
      parsed.brief === undefined &&
      parsed.request_id === undefined &&
      current.owner === owner.name &&
      current.state !== 'todo' &&
      currentRoundTaskIds(board, [current]).has(current.id)
    ) {
      return {
        ok: true as const,
        task: current,
        duplicate: true as const,
        ...(current.brief_seq !== null ? { brief_seq: current.brief_seq } : {}),
      }
    }

    const commitAssignment = (briefSeq: number | null) =>
      board.tasks.recordTaskAssignment(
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

    if (parsed.brief !== undefined) {
      const briefText = `@${owner.name} ${parsed.brief}`
      const postReq = {
        agent: actor.name,
        to: [`@${owner.name}`],
        text: briefText,
        kind: 'brief' as const,
        directed_brief: true as const,
        task_id: current.id,
        thread_id: current.thread_id,
        assign_ver: current.assignment_version,
        ...(parsed.request_id !== undefined ? { request_id: parsed.request_id } : {}),
      }
      const dupPost =
        parsed.request_id !== undefined
          ? board.lookupRequestId({ ...postReq, deferBroadcast: true })
          : null
      if (dupPost !== null) {
        const rawRec = board.rawPostBySeq(dupPost.seq)
        if (
          dupPost.seq < board.currentRoundStartSeq() ||
          current.assignment_version !== rawRec?.assign_ver ||
          (current.brief_seq !== null &&
            current.brief_seq > dupPost.seq &&
            current.owner !== owner.name)
        ) {
          throw new Error(`stale assign request_id ${JSON.stringify(parsed.request_id)}`)
        }
      }
      if (dupPost === null) board.validatePost({ agent: actor.name, text: briefText })
      let committedTask: ReturnType<typeof commitAssignment> | undefined
      const posted = await board.append({
        ...postReq,
        deferBroadcast: true,
        beforeCommit: () => {
          if (validate().kind === 'duplicate') {
            throw new Error(`assign request_id ${JSON.stringify(parsed.request_id)} conflict`)
          }
        },
        onCommitted: (rec) => {
          committedTask = commitAssignment(rec.seq)
        },
      })
      if (committedTask === undefined) {
        const recheck = validate()
        if (recheck.kind === 'duplicate') {
          board.flushPendingBroadcast(posted.seq)
          return recheck.result
        }
        committedTask = commitAssignment(posted.seq)
      }
      board.flushPendingBroadcast(posted.seq)
      deps.emitStateChanged()
      return { ok: true as const, task: committedTask, brief_seq: posted.seq }
    }

    const task = commitAssignment(current.brief_seq)
    deps.emitStateChanged()
    return {
      ok: true as const,
      task,
      ...(current.brief_seq !== null ? { brief_seq: current.brief_seq } : {}),
    }
  })
}
