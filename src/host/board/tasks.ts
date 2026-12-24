import { join } from 'node:path'
import { writeJsonAtomic } from '@host/platform'
import {
  TaskBoardSnapshotSchema,
  type AssignRequestRecord,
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
import { nowIso, readJsonStrict } from './fs-store.ts'
import {
  buildCreatedTaskRecord,
  buildGoalRecord,
  buildThreadRecord,
  buildUpdatedThreadRecord,
  findMemberOpenObligations,
  validateTaskSnapshotAgainstEvents,
} from './task-records.ts'
import {
  applyValidatedTaskUpdate,
  buildTaskSubmission,
  buildTaskVerdict,
  findDuplicateVerdict,
  findTasksInvalidatedByArtifact,
  type ArtifactMutationEvent,
  type TaskUpdateInput,
} from './task-verdicts.ts'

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
  private readonly swarmId: string
  private readonly readOnly: boolean
  private readonly assertWritable: (() => void) | undefined
  private readonly events: BoardEventsLog
  private readonly getHead: () => number
  private readonly getCheckpoint:
    ((nextTasks: TaskBoardSnapshot) => Readonly<Record<string, unknown>>) | undefined
  private readonly onChange: () => void
  private state: TaskBoardSnapshot

  constructor(options: BoardTaskStoreOptions) {
    this.swarmId = options.swarmId
    this.filePath = join(options.dir, 'tasks.json')
    this.readOnly = options.readOnly === true
    this.assertWritable = options.assertWritable
    this.events = options.events
    this.getHead = options.getHead
    this.getCheckpoint = options.getCheckpoint
    this.onChange = options.onChange
    const loaded = readJsonStrict(this.filePath, 'tasks', (raw) => {
      const parsed = TaskBoardSnapshotSchema.safeParse(raw)
      return parsed.success ? parsed.data : null
    })
    this.state = validateTaskSnapshotAgainstEvents(this.swarmId, loaded, this.events)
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

  getSubmission(submissionId: string): TaskSubmission | null {
    return this.state.submissions.find((s) => s.id === submissionId) ?? null
  }

  lookupAssignRequest(actor: string, requestId: string): AssignRequestRecord | null {
    return this.state.assign_requests?.[`${actor.toLowerCase()}:${requestId}`] ?? null
  }

  findDuplicateVerdict(
    actor: string,
    input: {
      readonly task_id: string
      readonly submission_id: string
      readonly decision: VerdictDecision
      readonly request_id?: string | undefined
    },
  ): TaskVerdict | null {
    return findDuplicateVerdict(this.state, actor, input)
  }

  hasOpenObligationsForMember(name: string): {
    readonly ownedTasks: readonly string[]
    readonly pendingReviews: readonly string[]
  } {
    return findMemberOpenObligations(this.state.tasks, name)
  }

  private commit(
    actor: string,
    type: string,
    objectId: string | undefined,
    data: Readonly<Record<string, unknown>>,
    next: Omit<TaskBoardSnapshot, 'swarmId' | 'version' | 'eventHead'>,
  ): void {
    if (this.readOnly) throw new Error('read-only board')
    this.assertWritable?.()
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
      checkpoint:
        this.getCheckpoint !== undefined
          ? this.getCheckpoint(baseState)
          : {
              goal: baseState.goal,
              threads: baseState.threads,
              tasks: baseState.tasks,
              submissions: baseState.submissions,
              verdicts: baseState.verdicts,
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
    const goal = buildGoalRecord(this.state.goal, input)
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
    const thread = buildThreadRecord(this.state.threads, input)
    this.commit(
      actor,
      'thread_created',
      thread.id,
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
    const updated = buildUpdatedThreadRecord(this.state.threads, input)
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
    const task = buildCreatedTaskRecord(this.state, input)
    this.commit(
      actor,
      'task_created',
      task.id,
      { task },
      { ...this.state, tasks: [...this.state.tasks, task] },
    )
    return task
  }

  private requireTaskForUpdate(taskId: string, expectedRevision?: number): TaskRecord {
    const existing = this.getTask(taskId)
    if (existing === null) throw new Error(`task ${JSON.stringify(taskId)} not found`)
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new Error(
        `revision conflict on ${taskId}: expected ${String(expectedRevision)}, current ${String(existing.revision)}`,
      )
    }
    return existing
  }

  private commitTaskUpdate(
    actor: string,
    type: string,
    data: Readonly<Record<string, unknown>>,
    nextTask: TaskRecord,
    extra: Partial<Pick<TaskBoardSnapshot, 'submissions' | 'verdicts' | 'assign_requests'>> = {},
  ): void {
    this.commit(actor, type, nextTask.id, data, {
      ...this.state,
      ...extra,
      tasks: this.state.tasks.map((t) => (t.id === nextTask.id ? nextTask : t)),
    })
  }

  updateTask(actor: string, input: TaskUpdateInput, eventType = 'task_updated'): TaskRecord {
    const existing = this.requireTaskForUpdate(input.task_id, input.expected_revision)
    const updated = applyValidatedTaskUpdate(existing, this.state.threads, input)
    this.commitTaskUpdate(actor, eventType, { before: existing, task: updated }, updated)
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
    const existing = this.requireTaskForUpdate(input.task_id, input.expected_revision)
    const updated = applyValidatedTaskUpdate(existing, this.state.threads, input)
    const nextRequests =
      assignRequest !== undefined
        ? {
            ...this.state.assign_requests,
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
        : this.state.assign_requests
    this.commitTaskUpdate(
      actor,
      'task_assigned',
      { before: existing, task: updated },
      updated,
      nextRequests !== undefined ? { assign_requests: nextRequests } : {},
    )
    return updated
  }

  invalidateAcceptanceForArtifact(event: ArtifactMutationEvent): void {
    if (this.readOnly) return
    for (const nextTask of findTasksInvalidatedByArtifact(this.state, event)) {
      this.commitTaskUpdate(
        event.actor,
        'task_acceptance_invalidated',
        { artifact_id: event.artifactId, kind: event.kind, task: nextTask },
        nextTask,
      )
    }
  }

  invalidateAcceptanceForMissingPost(taskId: string, seq: number, actor = 'system'): void {
    if (this.readOnly) return
    const existing = this.getTask(taskId)
    if (existing === null || existing.accepted_submission_id === null) return
    const nextTask: TaskRecord = {
      ...existing,
      state: 'in_progress',
      accepted_submission_id: null,
      active_submission_id: null,
      revision: existing.revision + 1,
      updated_at: nowIso(),
    }
    this.commitTaskUpdate(
      actor,
      'task_acceptance_invalidated',
      { seq, kind: 'missing_post', task: nextTask },
      nextTask,
    )
  }

  applyReadOnlyInvalidations(taskIds: ReadonlySet<string>): void {
    if (!this.readOnly || taskIds.size === 0) return
    this.state = {
      ...this.state,
      tasks: this.state.tasks.map((t) =>
        taskIds.has(t.id) && t.accepted_submission_id !== null
          ? { ...t, state: 'in_progress', accepted_submission_id: null, active_submission_id: null }
          : t,
      ),
    }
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
    this.commitTaskUpdate(actor, 'task_submitted', { submission, task: nextTask }, nextTask, {
      submissions: [...this.state.submissions, submission],
    })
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
    const { verdict, task: nextTask } = buildTaskVerdict(
      existing,
      actor,
      this.state.submissions,
      this.state.verdicts,
      input,
    )
    this.commitTaskUpdate(actor, 'task_verdict', { verdict, task: nextTask }, nextTask, {
      verdicts: [...this.state.verdicts, verdict],
    })
    return { verdict, task: nextTask }
  }
}
