import { randomUUID } from 'node:crypto'
import type { ReviewPolicy, TaskBoardSnapshot, TaskGoal, TaskRecord, TaskThread } from '@shared'
import { BoardStorageError } from './diagnostics.ts'
import type { BoardEventsLog } from './events-log.ts'
import { nowIso } from './fs-store.ts'

const TASK_EVENT_TYPES = new Set([
  'goal_updated',
  'thread_created',
  'thread_updated',
  'task_created',
  'task_updated',
  'task_assigned',
  'task_reviewer_assigned',
  'task_moved',
  'task_reopened',
  'task_acceptance_invalidated',
  'task_submitted',
  'task_verdict',
])

function requireNonEmptyTitle(raw: string, label: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new Error(`${label} title must not be empty`)
  }
  return trimmed
}

function normalizeOptionalMemberId(raw: string | null | undefined, label: string): string | null {
  if (raw == null) return null
  const normalized = raw.trim().replace(/^@/u, '').toLowerCase()
  if (normalized.length === 0) {
    throw new Error(`${label} must not be empty`)
  }
  return normalized
}

export function validateTaskSnapshotAgainstEvents(
  swarmId: string,
  loaded: { readonly found: true; readonly value: TaskBoardSnapshot } | { readonly found: false },
  events: BoardEventsLog,
): TaskBoardSnapshot {
  const taskEvents = events.all().filter((ev) => TASK_EVENT_TYPES.has(ev.type))
  const latestTaskEventSeq = taskEvents[taskEvents.length - 1]?.event_seq ?? 0
  if (!loaded.found) {
    if (latestTaskEventSeq > 0) {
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
  if (snap.eventHead < latestTaskEventSeq) {
    fail(
      `tasks.json eventHead ${String(snap.eventHead)} < committed task event ${String(latestTaskEventSeq)}`,
    )
  }
  const taskIds = new Set(snap.tasks.map((t) => t.id))
  const verdictIds = new Set(snap.verdicts.map((v) => v.id))
  for (const ev of taskEvents) {
    const check =
      ev.type === 'task_created'
        ? (['task', taskIds] as const)
        : ev.type === 'task_verdict'
          ? (['verdict', verdictIds] as const)
          : null
    if (check === null) continue
    const id = (ev.data[check[0]] as { readonly id?: unknown } | undefined)?.id
    if (typeof id === 'string' && !check[1].has(id)) {
      fail(`tasks.json missing committed ${check[0]} ${JSON.stringify(id)}`)
    }
  }
  return { ...snap, eventHead: events.eventHead }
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
  if (input.expected_revision !== undefined && existing.revision !== input.expected_revision) {
    throw new Error(
      `revision conflict on thread ${input.id}: expected ${String(input.expected_revision)}, current ${String(existing.revision)}`,
    )
  }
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
