import { assessReview, projectReview } from './review.ts'
import { join } from 'node:path'
import { writeJsonAtomic } from '@host/platform'
import type {
  AssignRequestRecord,
  BoardEventRecord,
  TaskBoardSnapshot,
  TaskGoal,
  TaskRecord,
  TaskSubmission,
  TaskThread,
  TaskVerdict,
} from '@shared'
import { nowIso, readJsonStrict, type BoardEventsLog } from '@host/persistence'
import {
  assertExpectedRevision,
  buildCreatedTaskRecord,
  buildGoalRecord,
  buildThreadRecord,
  buildUpdatedThreadRecord,
  findMemberOpenObligations,
  parsePersistedTaskSnapshot,
  validateTaskSnapshotAgainstEvents,
} from './records.ts'
import {
  applyValidatedTaskUpdate,
  buildTaskSubmission,
  buildTaskVerdict,
  findDuplicateVerdict,
  findTasksInvalidatedByArtifact,
  invalidateTaskRecord,
  type ArtifactMutationEvent,
  type TaskUpdateInput,
} from './verdicts.ts'

export interface BoardTaskStoreOptions {
  readonly swarmId: string
  readonly dir: string
  readonly readOnly?: boolean
  readonly assertWritable?: () => void
  readonly events: BoardEventsLog
  readonly getHead: () => number
  readonly getCheckpoint?: (nextTasks: TaskBoardSnapshot) => Readonly<Record<string, unknown>>
  readonly onChange: () => void
}

export class BoardTaskStore {
  readonly filePath: string
  readonly #opts: BoardTaskStoreOptions
  readonly #baseState: TaskBoardSnapshot
  #state: TaskBoardSnapshot

  constructor(options: BoardTaskStoreOptions) {
    this.#opts = options
    this.filePath = join(options.dir, 'tasks.json')
    const loaded = readJsonStrict(this.filePath, 'tasks', parsePersistedTaskSnapshot)
    const snapshot = validateTaskSnapshotAgainstEvents(options.swarmId, loaded, options.events, {
      readOnly: options.readOnly === true,
      ...(options.getCheckpoint !== undefined ? { getCheckpoint: options.getCheckpoint } : {}),
    })
    this.#state = { ...snapshot, tasks: snapshot.tasks.map((t) => projectReview(snapshot, t)) }
    this.#baseState = this.#state
  }

  reviewStatus(task: TaskRecord): 'open' | 'pending' | 'accepted' {
    return assessReview(this.#state, task)
  }

  get version(): number {
    return this.#state.version
  }

  snapshot(): TaskBoardSnapshot {
    return { ...this.#state, eventHead: this.#opts.events.eventHead }
  }

  baseSnapshot(): TaskBoardSnapshot {
    return this.#opts.readOnly === true
      ? { ...this.#baseState, eventHead: this.#opts.events.eventHead }
      : this.snapshot()
  }

  getTask(taskId: string): TaskRecord | null {
    return this.#state.tasks.find((t) => t.id === taskId) ?? null
  }

  getSubmission(submissionId: string): TaskSubmission | null {
    return this.#state.submissions.find((s) => s.id === submissionId) ?? null
  }

  lookupAssignRequest(actor: string, requestId: string): AssignRequestRecord | null {
    return this.#state.assign_requests?.[`${actor.toLowerCase()}:${requestId}`] ?? null
  }

  findDuplicateVerdict(
    actor: string,
    input: Parameters<typeof findDuplicateVerdict>[2],
  ): TaskVerdict | null {
    return findDuplicateVerdict(this.#state, actor, input)
  }

  hasOpenObligationsForMember(name: string): {
    readonly ownedTasks: readonly string[]
    readonly pendingReviews: readonly string[]
  } {
    return findMemberOpenObligations(this.#state, name)
  }

  #commit(
    actor: string,
    type: string,
    objectId: string | undefined,
    data: Readonly<Record<string, unknown>>,
    next: Omit<TaskBoardSnapshot, 'swarmId' | 'version' | 'eventHead'>,
    prevTask?: TaskRecord,
  ): void {
    if (this.#opts.readOnly === true) throw new Error('read-only board')
    this.#opts.assertWritable?.()
    const prevState = this.#state
    const nextEventSeq = this.#opts.events.eventHead + 1
    const nextState: TaskBoardSnapshot = {
      ...next,
      swarmId: this.#opts.swarmId,
      version: this.#state.version + 1,
      eventHead: nextEventSeq,
    }
    const baseEvent: BoardEventRecord = {
      event_seq: nextEventSeq,
      board_seq: this.#opts.getHead(),
      cut_phase: 'between_posts',
      time: nowIso(),
      actor,
      type,
      ...(objectId !== undefined ? { object_id: objectId } : {}),
      data: { ...data },
    }
    writeJsonAtomic(this.filePath, {
      ...nextState,
      pending_event: prevTask !== undefined ? { ...baseEvent, prev_task: prevTask } : baseEvent,
    })
    try {
      this.#opts.events.appendPrepared(baseEvent, this.#opts.getCheckpoint?.(nextState))
    } catch (err) {
      try {
        writeJsonAtomic(this.filePath, prevState)
      } catch {
        throw err
      }
      throw err
    }
    this.#state = nextState
    this.#opts.onChange()
  }

  setGoal(
    actor: string,
    input: { readonly title: string; readonly line?: string | undefined },
  ): TaskGoal {
    const goal = buildGoalRecord(this.#state.goal, input)
    this.#commit(actor, 'goal_updated', 'goal', { goal }, { ...this.#state, goal })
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
    const thread = buildThreadRecord(this.#state.threads, input)
    this.#commit(
      actor,
      'thread_created',
      thread.id,
      { thread },
      {
        ...this.#state,
        threads: [...this.#state.threads, thread],
      },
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
    const updated = buildUpdatedThreadRecord(this.#state.threads, input)
    this.#commit(
      actor,
      'thread_updated',
      updated.id,
      { thread: updated },
      {
        ...this.#state,
        threads: this.#state.threads.map((th) => (th.id === updated.id ? updated : th)),
      },
    )
    return updated
  }

  createTask(actor: string, input: Parameters<typeof buildCreatedTaskRecord>[1]): TaskRecord {
    const task = buildCreatedTaskRecord(this.#state, input)
    this.#commit(
      actor,
      'task_created',
      task.id,
      { task },
      {
        ...this.#state,
        tasks: [...this.#state.tasks, task],
      },
    )
    return task
  }

  requireTask(taskId: string, expectedRevision?: number): TaskRecord {
    const existing = this.getTask(taskId)
    if (existing === null) throw new Error(`task ${JSON.stringify(taskId)} not found`)
    assertExpectedRevision(taskId, existing.revision, expectedRevision)
    return existing
  }

  #commitTask(
    actor: string,
    type: string,
    data: Readonly<Record<string, unknown>>,
    nextTask: TaskRecord,
    extra: Partial<Pick<TaskBoardSnapshot, 'submissions' | 'verdicts' | 'assign_requests'>> = {},
  ): void {
    const prevTask = this.getTask(nextTask.id) ?? undefined
    this.#commit(
      actor,
      type,
      nextTask.id,
      data,
      {
        ...this.#state,
        ...extra,
        tasks: this.#state.tasks.map((t) => (t.id === nextTask.id ? nextTask : t)),
      },
      prevTask,
    )
  }

  updateTask(actor: string, input: TaskUpdateInput, eventType = 'task_updated'): TaskRecord {
    const existing = this.requireTask(input.task_id, input.expected_revision)
    const updated = applyValidatedTaskUpdate(
      existing,
      this.#state.threads,
      input,
      eventType === 'task_reopened',
    )
    this.#commitTask(actor, eventType, { before: existing, task: updated }, updated)
    return updated
  }

  recordTaskAssignment(
    actor: string,
    input: TaskUpdateInput,
    assignRequest?: {
      readonly request_id: string
      readonly request_hash: string
      readonly owner: string
      readonly brief_seq: number | null
    },
  ): TaskRecord {
    const existing = this.requireTask(input.task_id, input.expected_revision)
    const updated = applyValidatedTaskUpdate(existing, this.#state.threads, input)
    const nextRequests =
      assignRequest !== undefined
        ? {
            ...this.#state.assign_requests,
            [`${actor.toLowerCase()}:${assignRequest.request_id}`]: {
              actor: actor.toLowerCase(),
              task_id: updated.id,
              owner: assignRequest.owner,
              brief_seq: assignRequest.brief_seq,
              task_revision: updated.revision,
              assignment_version: updated.assignment_version,
              request_hash: assignRequest.request_hash,
            },
          }
        : this.#state.assign_requests
    this.#commitTask(
      actor,
      'task_assigned',
      { before: existing, task: updated },
      updated,
      nextRequests !== undefined ? { assign_requests: nextRequests } : {},
    )
    return updated
  }

  invalidateAcceptanceForArtifact(event: ArtifactMutationEvent): readonly string[] {
    if (this.#opts.readOnly === true) return []
    const invalidated = findTasksInvalidatedByArtifact(this.#state, event)
    for (const nextTask of invalidated) {
      this.#commitTask(
        event.actor,
        'task_acceptance_invalidated',
        { artifact_id: event.artifactId, kind: event.kind, task: nextTask },
        nextTask,
      )
    }
    return invalidated.map((task) => task.id)
  }

  invalidateAcceptanceForMissingPost(taskId: string, seq: number, actor = 'system'): void {
    if (this.#opts.readOnly === true) return
    const existing = this.getTask(taskId)
    if (existing === null || existing.accepted_submission_id === null) return
    const nextTask = invalidateTaskRecord(existing, nowIso())
    this.#commitTask(
      actor,
      'task_acceptance_invalidated',
      { seq, kind: 'missing_post', task: nextTask },
      nextTask,
    )
  }

  applyReadOnlyInvalidations(taskIds: ReadonlySet<string>): void {
    if (this.#opts.readOnly !== true) return
    this.#state =
      taskIds.size === 0
        ? this.#baseState
        : {
            ...this.#baseState,
            tasks: this.#baseState.tasks.map((t) =>
              taskIds.has(t.id) && t.accepted_submission_id !== null
                ? {
                    ...t,
                    state: 'in_progress',
                    accepted_submission_id: null,
                    active_submission_id: null,
                  }
                : t,
            ),
          }
  }

  recordSubmission(
    actor: string,
    input: Parameters<typeof buildTaskSubmission>[2] & {
      readonly task_id: string
      readonly expected_revision?: number | undefined
    },
  ): { readonly submission: TaskSubmission; readonly task: TaskRecord } {
    const existing = this.requireTask(input.task_id, input.expected_revision)
    const { submission, task: nextTask } = buildTaskSubmission(existing, actor, input)
    this.#commitTask(actor, 'task_submitted', { submission, task: nextTask }, nextTask, {
      submissions: [...this.#state.submissions, submission],
    })
    return { submission, task: nextTask }
  }

  recordVerdict(
    actor: string,
    input: Parameters<typeof buildTaskVerdict>[4] & {
      readonly task_id: string
      readonly expected_revision: number
    },
  ): { readonly verdict: TaskVerdict; readonly task: TaskRecord; readonly duplicate?: boolean } {
    const prior = findDuplicateVerdict(this.#state, actor, input)
    if (prior !== null) {
      return { verdict: prior, task: this.getTask(input.task_id)!, duplicate: true }
    }
    const existing = this.requireTask(input.task_id, input.expected_revision)
    const { verdict, task: nextTask } = buildTaskVerdict(
      existing,
      actor,
      this.#state.submissions,
      this.#state.verdicts,
      input,
    )
    this.#commitTask(actor, 'task_verdict', { verdict, task: nextTask }, nextTask, {
      verdicts: [...this.#state.verdicts, verdict],
    })
    return { verdict, task: nextTask }
  }
}
