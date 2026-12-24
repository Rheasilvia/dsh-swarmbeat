import { describe, expect, it } from 'vitest'
import type { TaskBoardSnapshot } from '@shared'
import { computeTaskProgressSummary } from '@shared'

const EIGHT_TASK_FIXTURE: TaskBoardSnapshot = {
  swarmId: 't08',
  version: 8,
  eventHead: 8,
  goal: { title: 'Ship parser', revision: 1, updated_at: '2026-12-23T00:00:00Z' },
  threads: [{ id: 'th-1', title: 'Core', revision: 1, updated_at: '2026-12-23T00:00:00Z' }],
  tasks: [
    ...['d1', 'd2', 'd3'].map((id) => ({
      id,
      thread_id: 'th-1',
      title: `Done ${id}`,
      state: 'done' as const,
      owner: 'alpha',
      review_policy: 'ordinary' as const,
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: null,
      brief_seq: 1,
      refs: [1],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    })),
    {
      id: 'w1',
      thread_id: 'th-1',
      title: 'Waiting on beta',
      state: 'waiting',
      owner: 'alpha',
      review_policy: 'ordinary',
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: { reason: 'Need API schema', provider_type: 'member', provider_id: 'beta' },
      brief_seq: 2,
      refs: [2],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    },
    {
      id: 'w2',
      thread_id: 'th-1',
      title: 'Waiting on user',
      state: 'waiting',
      owner: 'alpha',
      review_policy: 'ordinary',
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: { reason: 'Need key', provider_type: 'user' },
      brief_seq: 3,
      refs: [3],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    },
    {
      id: 'r1',
      thread_id: 'th-1',
      title: 'In review',
      state: 'review',
      owner: 'alpha',
      review_policy: 'independent',
      reviewer_id: 'api-reviewer',
      assignment_version: 2,
      revision: 2,
      waiting: null,
      brief_seq: 4,
      refs: [4],
      progress: null,
      active_submission_id: 'sub-1',
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    },
    ...['p1', 'p2'].map((id) => ({
      id,
      thread_id: 'th-1',
      title: `Active ${id}`,
      state: 'in_progress' as const,
      owner: 'alpha',
      review_policy: 'ordinary' as const,
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: null,
      brief_seq: 5,
      refs: [5],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    })),
  ],
  submissions: [],
  verdicts: [],
}

describe('Ticket 08 computeTaskProgressSummary', () => {
  it('computes 37.5% on 8-task fixture, keeps review != done, and separates owner/provider/reviewer', () => {
    const summary = computeTaskProgressSummary(EIGHT_TASK_FIXTURE)
    expect(summary.total).toBe(8)
    expect(summary.done).toBe(3)
    expect(summary.waiting).toBe(2)
    expect(summary.review).toBe(1)
    expect(summary.inProgress).toBe(2)
    expect(summary.percentComplete).toBe(37.5)
    expect(summary.pendingTasks.map((t) => t.id)).toEqual(['w1', 'w2', 'r1', 'p1', 'p2'])
    expect(summary.doneTasks.map((t) => t.id)).toEqual(['d1', 'd2', 'd3'])
    const w1 = summary.pendingTasks.find((t) => t.id === 'w1')!
    expect(w1.owner).toBe('alpha')
    expect(w1.waiting?.provider_id).toBe('beta')
    const r1 = summary.pendingTasks.find((t) => t.id === 'r1')!
    expect(r1.reviewer_id).toBe('api-reviewer')
  })

  it('never reports 100% completion for an empty task board', () => {
    const empty = computeTaskProgressSummary({
      swarmId: 'empty',
      version: 0,
      eventHead: 0,
      goal: null,
      threads: [],
      tasks: [],
      submissions: [],
      verdicts: [],
    })
    expect(empty.total).toBe(0)
    expect(empty.done).toBe(0)
    expect(empty.percentComplete).toBeNull()
  })
})
