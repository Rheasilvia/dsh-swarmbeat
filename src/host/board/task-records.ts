import { randomUUID } from 'node:crypto'
import type { ReviewPolicy, TaskBoardSnapshot, TaskGoal, TaskRecord, TaskThread } from '@shared'
import { nowIso } from './fs-store.ts'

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
    title: input.title.trim(),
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
    title: input.title.trim(),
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
    ...(input.title !== undefined ? { title: input.title.trim() } : {}),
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
}
