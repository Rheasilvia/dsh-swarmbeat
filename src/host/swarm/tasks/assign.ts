import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Board } from '@host/board'
import { KeyedAsyncLock } from '@host/platform'
import {
  getPublicRoleCapabilities,
  isMemberStarting,
  resolvePublicRole,
  type SwarmMemberRecord,
} from '@shared'
import { currentRoundTaskIds, reviewerIssue } from './review.ts'
import type { SwarmTaskToolOutcome } from '../commands/outcomes.ts'

export type TaskActionResult = Omit<SwarmTaskToolOutcome, 'open_board'>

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

export interface TaskDependencies {
  readonly board: Board
  readonly emitStateChanged: () => void
  readonly isRetiring?: (name: string) => boolean
}

function requireTaskMember(deps: TaskDependencies, rawName: string): SwarmMemberRecord {
  const name = rawName.trim().replace(/^@/u, '').toLowerCase()
  const member = deps.board.member(name)
  if (member === null || member.killed || member.retired === true) {
    throw new Error(`member ${JSON.stringify(name)} not active`)
  }
  if (deps.isRetiring?.(name) || (isMemberStarting(member) && !member.conversation_id)) {
    throw new Error(`@${name} is retiring or starting`)
  }
  return member
}

export function requireLiveTaskActor(deps: TaskDependencies, actorName: string): SwarmMemberRecord {
  const member = requireTaskMember(deps, actorName)
  if (member.manual_pause != null) {
    throw new Error(`member ${JSON.stringify(member.name)} is manually paused`)
  }
  return member
}

export function resolveReviewerName(
  deps: TaskDependencies,
  rawName: string | null | undefined,
  ownerName: string | null,
): string | null {
  if (rawName == null) return null
  const name = rawName.trim().replace(/^@/u, '').toLowerCase()
  const issue = reviewerIssue(deps.board, name, ownerName, deps.isRetiring)
  if (issue) throw new Error(issue)
  return name
}

export function requireOwner(deps: TaskDependencies, name: string) {
  const owner = requireTaskMember(deps, name)
  if (!getPublicRoleCapabilities(owner).canOwnTask) {
    throw new Error(
      `${resolvePublicRole(owner)} @${owner.name} cannot own tasks. Assign a Worker and use assign_reviewer for the Verifier.`,
    )
  }
  return owner
}

export async function executeAssignTask(
  deps: TaskDependencies,
  actor: SwarmMemberRecord,
  payload: Readonly<Record<string, unknown>>,
): Promise<TaskActionResult> {
  const { board } = deps
  const parsed = ASSIGN_TASK_SCHEMA.parse(payload)

  return runTaskSerialized(board, parsed.task_id, async (assertActive) => {
    const validate = () => {
      assertActive()
      requireLiveTaskActor(deps, actor.name)
      const owner = requireOwner(deps, parsed.owner)
      const prior =
        parsed.request_id && board.tasks.lookupAssignRequest(actor.name, parsed.request_id)
      const current = board.tasks.requireTask(
        parsed.task_id,
        prior ? undefined : parsed.expected_revision,
      )
      if (current.reviewer_id !== null && current.reviewer_id === owner.name) {
        throw new Error('owner cannot match verifier')
      }
      const request = parsed.request_id
        ? {
            request_id: parsed.request_id,
            request_hash: hashAssignRequest(current.id, owner.name, parsed.brief),
          }
        : undefined
      if (prior) {
        if (prior.request_hash !== request?.request_hash) {
          throw new Error(`assign request_id ${JSON.stringify(parsed.request_id)} conflict`)
        }
        if (
          current.owner !== prior.owner ||
          current.assignment_version !== prior.assignment_version
        ) {
          throw new Error(`stale assign request_id ${JSON.stringify(parsed.request_id)}`)
        }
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
      return { kind: 'ready' as const, owner, current, request }
    }

    const firstCheck = validate()
    if (firstCheck.kind === 'duplicate') {
      if (firstCheck.result.brief_seq !== undefined) {
        board.flushPendingBroadcast(firstCheck.result.brief_seq)
      }
      return firstCheck.result
    }
    const { owner, current, request } = firstCheck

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
          expected_revision: parsed.expected_revision,
          owner: owner.name,
          state: current.state === 'todo' ? 'in_progress' : undefined,
          brief_seq: briefSeq,
          ...(briefSeq !== null ? { ref_seq: briefSeq } : {}),
          bump_assignment: true,
        },
        request && { ...request, owner: owner.name, brief_seq: briefSeq },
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
