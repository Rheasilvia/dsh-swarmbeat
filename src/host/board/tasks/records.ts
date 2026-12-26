import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  TaskBoardSnapshotSchema,
  TaskRecordSchema,
  TaskGoalSchema,
  TaskThreadSchema,
  type BoardEventRecord,
  type ReviewPolicy,
  type TaskBoardSnapshot,
  type TaskGoal,
  type TaskRecord,
  type TaskThread,
} from '@shared'
import { BoardStorageError } from '../diagnostics.ts'
import type { BoardEventsLog } from '../storage/events-log.ts'
import { nowIso } from '../storage/fs-store.ts'

export interface PendingTaskEvent extends BoardEventRecord {
  readonly prev_task?: TaskRecord
}

export type PersistedTaskSnapshot = TaskBoardSnapshot & {
  readonly pending_event?: PendingTaskEvent
}

const s = z.string()
const PersistedTaskSnapshotSchema = TaskBoardSnapshotSchema.extend({
  pending_event: z
    .object({
      event_seq: z.number().int().positive(),
      board_seq: z.number().int().min(0),
      cut_phase: z.literal('between_posts'),
      time: s,
      actor: s.min(1),
      type: s.min(1),
      object_id: s.optional(),
      data: z.record(s, z.unknown()),
      prev_task: TaskRecordSchema.optional(),
    })
    .optional(),
})

export function parsePersistedTaskSnapshot(raw: unknown): PersistedTaskSnapshot | null {
  const parsed = PersistedTaskSnapshotSchema.safeParse(raw)
  return parsed.success ? (parsed.data as PersistedTaskSnapshot) : null
}

const TASK_EVENT_TYPES = new Set(
  'goal_updated thread_created thread_updated task_created task_updated task_assigned task_reviewer_assigned task_moved task_reopened task_acceptance_invalidated task_submitted task_verdict'.split(
    ' ',
  ),
)

function requireNonEmptyTitle(raw: string, label: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) throw new Error(`${label} title empty`)
  return trimmed
}

function normalizeOptionalMemberId(raw: string | null | undefined, label: string): string | null {
  if (raw == null) return null
  const normalized = raw.trim().replace(/^@/u, '').toLowerCase()
  if (normalized.length === 0) throw new Error(`${label} empty`)
  return normalized
}

function revertPendingEventReadOnly(
  clean: TaskBoardSnapshot,
  pe: PendingTaskEvent,
  eventHead: number,
  history: readonly BoardEventRecord[],
): TaskBoardSnapshot {
  const drop = <T extends { readonly id: string }>(arr: T[], k: string, fb?: string): T[] => {
    const id = fb ?? (pe.data[k] as { readonly id?: string } | undefined)?.id
    return id !== undefined ? arr.filter((x) => x.id !== id) : arr
  }
  const t = pe.type
  const thread =
    t === 'thread_updated'
      ? TaskThreadSchema.parse(
          history.findLast(
            (e) =>
              e.object_id === pe.object_id &&
              (e.type === 'thread_updated' || e.type === 'thread_created'),
          )?.data['thread'],
        )
      : null
  const requests = clean.assign_requests
  return {
    ...clean,
    ...(t === 'task_assigned' && requests && pe.prev_task
      ? {
          assign_requests: Object.fromEntries(
            Object.entries(requests).filter(
              ([, r]) => r.task_id !== pe.object_id || r.task_revision <= pe.prev_task!.revision,
            ),
          ),
        }
      : {}),
    goal:
      t === 'goal_updated'
        ? TaskGoalSchema.nullable().parse(
            history.findLast((e) => e.type === 'goal_updated')?.data['goal'] ?? null,
          )
        : clean.goal,
    version: Math.max(0, clean.version - 1),
    eventHead,
    tasks:
      pe.prev_task !== undefined
        ? clean.tasks.map((x) => (x.id === pe.prev_task!.id ? pe.prev_task! : x))
        : t === 'task_created'
          ? drop(clean.tasks, 'task', pe.object_id)
          : clean.tasks,
    verdicts: t === 'task_verdict' ? drop(clean.verdicts, 'verdict') : clean.verdicts,
    submissions: t === 'task_submitted' ? drop(clean.submissions, 'submission') : clean.submissions,
    threads: thread
      ? clean.threads.map((th) => (th.id === thread.id ? thread : th))
      : t === 'thread_created'
        ? drop(clean.threads, 'thread')
        : clean.threads,
  }
}

export function validateTaskSnapshotAgainstEvents(
  swarmId: string,
  loaded:
    { readonly found: true; readonly value: PersistedTaskSnapshot } | { readonly found: false },
  events: BoardEventsLog,
  options: {
    readonly readOnly?: boolean
    readonly getCheckpoint?: (nextTasks: TaskBoardSnapshot) => Readonly<Record<string, unknown>>
  } = {},
): TaskBoardSnapshot {
  const taskEvents = events.all().filter((ev) => TASK_EVENT_TYPES.has(ev.type))
  const latestSeq = taskEvents[taskEvents.length - 1]?.event_seq ?? 0
  if (!loaded.found) {
    if (latestSeq > 0) {
      throw new BoardStorageError(
        'missing_required_file',
        'tasks',
        'tasks.json missing with committed task events',
      )
    }
    return emptyTaskSnapshot(swarmId, events.eventHead)
  }
  const snap = loaded.value
  const fail = (msg: string): never => {
    throw new BoardStorageError('invalid_schema', 'tasks', msg)
  }
  if (snap.swarmId !== swarmId) {
    fail(
      `tasks.json belongs to ${JSON.stringify(snap.swarmId)}, expected ${JSON.stringify(swarmId)}`,
    )
  }
  if (snap.eventHead < latestSeq) {
    fail(
      `tasks.json eventHead ${String(snap.eventHead)} < committed task event ${String(latestSeq)}`,
    )
  }
  const { pending_event: pe, ...cleanSnap } = snap
  if (snap.eventHead > events.eventHead) {
    if (
      pe === undefined ||
      pe.event_seq !== snap.eventHead ||
      snap.eventHead !== events.eventHead + 1
    ) {
      fail(
        `tasks.json eventHead ${String(snap.eventHead)} > events.jsonl head ${String(events.eventHead)}`,
      )
    }
    if (options.readOnly === true) {
      return revertPendingEventReadOnly(cleanSnap, pe!, events.eventHead, taskEvents)
    }
    const { prev_task: _pt, ...baseEvent } = pe!
    events.appendPrepared(baseEvent as BoardEventRecord, options.getCheckpoint?.(cleanSnap))
    taskEvents.push(baseEvent as BoardEventRecord)
  }
  const ids = {
    task: new Set(cleanSnap.tasks.map((t) => t.id)),
    verdict: new Set(cleanSnap.verdicts.map((v) => v.id)),
  }
  for (const ev of taskEvents) {
    const k = ev.type === 'task_created' ? 'task' : ev.type === 'task_verdict' ? 'verdict' : null
    if (k === null) continue
    const id = (ev.data[k] as { readonly id?: unknown } | undefined)?.id
    if (typeof id === 'string' && !ids[k].has(id)) {
      fail(`tasks.json missing committed ${k} ${JSON.stringify(id)}`)
    }
    if (k === 'verdict' && typeof id === 'string') ids.verdict.delete(id)
  }
  if (ids.verdict.size) fail('tasks.json verdict missing from events.jsonl')
  return { ...cleanSnap, eventHead: events.eventHead }
}

export function emptyTaskSnapshot(swarmId: string, eventHead: number): TaskBoardSnapshot {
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

export function findMemberOpenObligations(
  tasks: readonly TaskRecord[],
  name: string,
): { readonly ownedTasks: readonly string[]; readonly pendingReviews: readonly string[] } {
  const lower = name.toLowerCase()
  return {
    ownedTasks: tasks
      .filter((t) => t.owner?.toLowerCase() === lower && t.state !== 'done')
      .map((t) => t.id),
    pendingReviews: tasks
      .filter(
        (t) =>
          t.reviewer_id?.toLowerCase() === lower &&
          t.review_policy === 'independent' &&
          t.state === 'review',
      )
      .map((t) => t.id),
  }
}

export function buildGoalRecord(
  prev: TaskGoal | null,
  input: { readonly title: string; readonly line?: string | undefined },
): TaskGoal {
  return {
    title: requireNonEmptyTitle(input.title, 'goal'),
    ...(input.line !== undefined ? { line: input.line.trim() } : {}),
    revision: (prev?.revision ?? 0) + 1,
    updated_at: nowIso(),
  }
}

export function buildThreadRecord(
  threads: readonly TaskThread[],
  input: {
    readonly id?: string | undefined
    readonly title: string
    readonly goal?: string | undefined
  },
): TaskThread {
  const id = input.id?.trim() || `th-${randomUUID().slice(0, 8)}`
  if (threads.some((th) => th.id === id)) {
    throw new Error(`thread ${JSON.stringify(id)} already exists`)
  }
  return {
    id,
    title: requireNonEmptyTitle(input.title, 'thread'),
    ...(input.goal !== undefined ? { goal: input.goal.trim() } : {}),
    revision: 1,
    updated_at: nowIso(),
  }
}

export function assertExpectedRevision(
  id: string,
  actual: number,
  expected: number | undefined,
): void {
  if (expected !== undefined && actual !== expected) {
    throw new Error(
      `revision conflict on ${id}: expected ${String(expected)}, current ${String(actual)}`,
    )
  }
}

export function buildUpdatedThreadRecord(
  threads: readonly TaskThread[],
  input: {
    readonly id: string
    readonly title?: string | undefined
    readonly goal?: string | undefined
    readonly expected_revision?: number | undefined
  },
): TaskThread {
  const existing = threads.find((th) => th.id === input.id)
  if (existing === undefined) throw new Error(`thread ${JSON.stringify(input.id)} not found`)
  assertExpectedRevision(input.id, existing.revision, input.expected_revision)
  return {
    ...existing,
    ...(input.title !== undefined ? { title: requireNonEmptyTitle(input.title, 'thread') } : {}),
    ...(input.goal !== undefined ? { goal: input.goal.trim() } : {}),
    revision: existing.revision + 1,
    updated_at: nowIso(),
  }
}

export function buildCreatedTaskRecord(
  state: TaskBoardSnapshot,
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
  if (!state.threads.some((th) => th.id === input.thread_id)) {
    throw new Error(`thread ${JSON.stringify(input.thread_id)} not found`)
  }
  const id = input.id?.trim() || `task-${randomUUID().slice(0, 8)}`
  if (state.tasks.some((t) => t.id === id)) {
    throw new Error(`task ${JSON.stringify(id)} already exists`)
  }
  const now = nowIso()
  return {
    id,
    thread_id: input.thread_id,
    title: requireNonEmptyTitle(input.title, 'task'),
    ...(input.acceptance !== undefined ? { acceptance: input.acceptance.trim() } : {}),
    state: 'todo',
    owner: normalizeOptionalMemberId(input.owner, 'owner'),
    review_policy: input.review_policy ?? 'ordinary',
    reviewer_id: normalizeOptionalMemberId(input.reviewer_id, 'reviewer_id'),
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
}
