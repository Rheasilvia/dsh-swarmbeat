import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeJsonAtomic } from '@host/platform'
import {
  TaskBoardSnapshotSchema,
  type ReviewPolicy,
  type TaskBoardSnapshot,
  type TaskEvidenceRef,
  type TaskGoal,
  type TaskRecord,
  type TaskSubmission,
  type TaskThread,
  type TaskVerdict,
  type VerdictDecision,
} from '@shared'
import type { BoardEventsLog } from './events-log.ts'
import { nowIso, readJson } from './fs-store.ts'
import {
  applyValidatedTaskUpdate,
  buildTaskSubmission,
  buildTaskVerdict,
  findDuplicateVerdict,
  type TaskUpdateInput,
} from './task-verdicts.ts'

export interface BoardTaskStoreOptions {
  readonly swarmId: string
  readonly dir: string
  readonly readOnly?: boolean
  readonly events: BoardEventsLog
  readonly getHead: () => number
  readonly onChange: () => void
}

function emptyTaskSnapshot(swarmId: string, eventHead: number): TaskBoardSnapshot {
  return {
    swarmId,
    version: 0,
    eventHead,
    goal: null,
    threads: [],
    tasks: [],
    submissions: [],
    verdicts: [],
  }
}

export class BoardTaskStore {
  readonly filePath: string
  private readonly swarmId: string
  private readonly readOnly: boolean
  private readonly events: BoardEventsLog
  private readonly getHead: () => number
  private readonly onChange: () => void
  private state: TaskBoardSnapshot

  constructor(options: BoardTaskStoreOptions) {
    this.swarmId = options.swarmId
    this.filePath = join(options.dir, 'tasks.json')
    this.readOnly = options.readOnly === true
    this.events = options.events
    this.getHead = options.getHead
    this.onChange = options.onChange
    const raw = readJson<unknown>(this.filePath, null)
    const parsed = raw !== null ? TaskBoardSnapshotSchema.safeParse(raw) : null
    this.state = parsed?.success
      ? { ...parsed.data, eventHead: this.events.eventHead }
      : emptyTaskSnapshot(this.swarmId, this.events.eventHead)
  }

  get version(): number {
    return this.state.version
  }

  snapshot(): TaskBoardSnapshot {
    return { ...this.state, eventHead: this.events.eventHead }
  }

  getTask(taskId: string): TaskRecord | null {
    return this.state.tasks.find((t) => t.id === taskId) ?? null
  }

  hasOpenObligationsForMember(name: string): {
    readonly ownedTasks: readonly string[]
    readonly pendingReviews: readonly string[]
  } {
    const lower = name.toLowerCase()
    const ownedTasks = this.state.tasks
      .filter((t) => t.owner?.toLowerCase() === lower && t.state !== 'done')
      .map((t) => t.id)
    const pendingReviews = this.state.tasks
      .filter(
        (t) =>
          t.reviewer_id?.toLowerCase() === lower &&
          t.review_policy === 'independent' &&
          t.state === 'review',
      )
      .map((t) => t.id)
    return { ownedTasks, pendingReviews }
  }

  private commit(
    actor: string,
    type: string,
    objectId: string | undefined,
    data: Readonly<Record<string, unknown>>,
    next: Omit<TaskBoardSnapshot, 'swarmId' | 'version' | 'eventHead'>,
  ): void {
    if (this.readOnly) {
      throw new Error('cannot mutate tasks on a read-only board')
    }
    const nextVersion = this.state.version + 1
    const baseState: TaskBoardSnapshot = {
      ...next,
      swarmId: this.swarmId,
      version: nextVersion,
      eventHead: this.events.eventHead + 1,
    }
    const event = this.events.append({
      boardSeq: this.getHead(),
      cutPhase: 'between_posts',
      actor,
      type,
      ...(objectId !== undefined ? { objectId } : {}),
      data,
      checkpoint: {
        goal: baseState.goal,
        threads: baseState.threads,
        tasks: baseState.tasks,
      },
    })
    this.state = { ...baseState, eventHead: event.event_seq }
    writeJsonAtomic(this.filePath, this.state)
    this.onChange()
  }

  setGoal(
    actor: string,
    input: { readonly title: string; readonly line?: string | undefined },
  ): TaskGoal {
    const prev = this.state.goal
    const goal: TaskGoal = {
      title: input.title.trim(),
      ...(input.line !== undefined ? { line: input.line.trim() } : {}),
      revision: (prev?.revision ?? 0) + 1,
      updated_at: nowIso(),
    }
    this.commit(actor, 'goal_updated', 'goal', { goal }, { ...this.state, goal })
    return goal
  }

  createThread(
    actor: string,
    input: {
      readonly id?: string | undefined
      readonly title: string
      readonly goal?: string | undefined
    },
  ): TaskThread {
    const id = input.id?.trim() || `th-${randomUUID().slice(0, 8)}`
    if (this.state.threads.some((th) => th.id === id)) {
      throw new Error(`thread ${JSON.stringify(id)} already exists`)
    }
    const thread: TaskThread = {
      id,
      title: input.title.trim(),
      ...(input.goal !== undefined ? { goal: input.goal.trim() } : {}),
      revision: 1,
      updated_at: nowIso(),
    }
    this.commit(
      actor,
      'thread_created',
      id,
      { thread },
      { ...this.state, threads: [...this.state.threads, thread] },
    )
    return thread
  }

  updateThread(
    actor: string,
    input: {
      readonly id: string
      readonly title?: string | undefined
      readonly goal?: string | undefined
      readonly expected_revision?: number | undefined
    },
  ): TaskThread {
    const existing = this.state.threads.find((th) => th.id === input.id)
    if (existing === undefined) throw new Error(`thread ${JSON.stringify(input.id)} not found`)
    if (input.expected_revision !== undefined && existing.revision !== input.expected_revision) {
      throw new Error(
        `revision conflict on thread ${input.id}: expected ${String(input.expected_revision)}, current ${String(existing.revision)}`,
      )
    }
    const updated: TaskThread = {
      ...existing,
      ...(input.title !== undefined ? { title: input.title.trim() } : {}),
      ...(input.goal !== undefined ? { goal: input.goal.trim() } : {}),
      revision: existing.revision + 1,
      updated_at: nowIso(),
    }
    this.commit(
      actor,
      'thread_updated',
      updated.id,
      { thread: updated },
      {
        ...this.state,
        threads: this.state.threads.map((th) => (th.id === updated.id ? updated : th)),
      },
    )
    return updated
  }

  createTask(
    actor: string,
    input: {
      readonly id?: string | undefined
      readonly thread_id: string
      readonly title: string
      readonly acceptance?: string | undefined
      readonly review_policy?: ReviewPolicy | undefined
      readonly owner?: string | null | undefined
      readonly reviewer_id?: string | null | undefined
      readonly brief_seq?: number | null | undefined
    },
  ): TaskRecord {
    if (!this.state.threads.some((th) => th.id === input.thread_id)) {
      throw new Error(`thread ${JSON.stringify(input.thread_id)} not found`)
    }
    const id = input.id?.trim() || `task-${randomUUID().slice(0, 8)}`
    if (this.state.tasks.some((t) => t.id === id)) {
      throw new Error(`task ${JSON.stringify(id)} already exists`)
    }
    const now = nowIso()
    const task: TaskRecord = {
      id,
      thread_id: input.thread_id,
      title: input.title.trim(),
      ...(input.acceptance !== undefined ? { acceptance: input.acceptance.trim() } : {}),
      state: 'todo',
      owner: input.owner ?? null,
      review_policy: input.review_policy ?? 'ordinary',
      reviewer_id: input.reviewer_id ?? null,
      assignment_version: 1,
      revision: 1,
      waiting: null,
      brief_seq: input.brief_seq ?? null,
      refs: input.brief_seq != null ? [input.brief_seq] : [],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: now,
      updated_at: now,
    }
    this.commit(
      actor,
      'task_created',
      id,
      { task },
      { ...this.state, tasks: [...this.state.tasks, task] },
    )
    return task
  }

  private requireTaskForUpdate(taskId: string, expectedRevision?: number): TaskRecord {
    const existing = this.getTask(taskId)
    if (existing === undefined || existing === null) {
      throw new Error(`task ${JSON.stringify(taskId)} not found`)
    }
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new Error(
        `revision conflict on task ${taskId}: expected ${String(expectedRevision)}, current ${String(existing.revision)}`,
      )
    }
    return existing
  }

  updateTask(actor: string, input: TaskUpdateInput, eventType = 'task_updated'): TaskRecord {
    const existing = this.requireTaskForUpdate(input.task_id, input.expected_revision)
    const updated = applyValidatedTaskUpdate(existing, this.state.threads, input)
    this.commit(
      actor,
      eventType,
      updated.id,
      { before: existing, task: updated },
      {
        ...this.state,
        tasks: this.state.tasks.map((t) => (t.id === updated.id ? updated : t)),
      },
    )
    return updated
  }

  recordSubmission(
    actor: string,
    input: {
      readonly task_id: string
      readonly expected_revision?: number | undefined
      readonly summary?: string | undefined
      readonly evidence: readonly TaskEvidenceRef[]
      readonly seq?: number | undefined
    },
  ): { readonly submission: TaskSubmission; readonly task: TaskRecord } {
    const existing = this.requireTaskForUpdate(input.task_id, input.expected_revision)
    const { submission, task: nextTask } = buildTaskSubmission(existing, actor, input)
    this.commit(
      actor,
      'task_submitted',
      nextTask.id,
      { submission, task: nextTask },
      {
        ...this.state,
        tasks: this.state.tasks.map((t) => (t.id === nextTask.id ? nextTask : t)),
        submissions: [...this.state.submissions, submission],
      },
    )
    return { submission, task: nextTask }
  }

  recordVerdict(
    actor: string,
    input: {
      readonly task_id: string
      readonly submission_id: string
      readonly expected_revision: number
      readonly assignment_version: number
      readonly decision: VerdictDecision
      readonly reason: string
      readonly evidence: readonly TaskEvidenceRef[]
      readonly request_id?: string | undefined
    },
  ): { readonly verdict: TaskVerdict; readonly task: TaskRecord; readonly duplicate?: boolean } {
    const prior = findDuplicateVerdict(this.state, actor, input)
    if (prior !== null) {
      return { verdict: prior, task: this.getTask(input.task_id)!, duplicate: true }
    }
    const existing = this.requireTaskForUpdate(input.task_id, input.expected_revision)
    const { verdict, task: nextTask } = buildTaskVerdict(existing, actor, input)
    this.commit(
      actor,
      'task_verdict',
      nextTask.id,
      { verdict, task: nextTask },
      {
        ...this.state,
        tasks: this.state.tasks.map((t) => (t.id === nextTask.id ? nextTask : t)),
        verdicts: [...this.state.verdicts, verdict],
      },
    )
    return { verdict, task: nextTask }
  }
}
