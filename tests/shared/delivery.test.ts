import { expect, it } from 'vitest'
import {
  evaluateMemberPostWake,
  normalizedSelectors,
  PostRouteSchema,
  type SwarmMemberRecord,
} from '@shared'

it('normalizes selectors before deduplicating and sorting the recipient set', () => {
  expect(normalizedSelectors([' @QA ', '@Lead', '@qa', ' @LEAD'])).toEqual(['@lead', '@qa'])
})

const selectors = ['@alpha']
const notify = { member: 'alpha', authority: 'notify' }
const review = { member: 'alpha', authority: 'review' }

it.each([
  ['one exact recipient', selectors, [notify], true],
  ['duplicate selector', ['@alpha', '@alpha'], [notify], false],
  ['duplicate target', selectors, [notify, notify], false],
  ['review without a version', selectors, [review], false],
  ['review with a version', selectors, [{ ...review, assignment_version: 1 }], true],
  ['notify with a version', selectors, [{ ...notify, assignment_version: 1 }], false],
] as const)('validates a stored route with %s', (_, selectors, targets, valid) => {
  expect(PostRouteSchema.safeParse({ selectors, targets }).success).toBe(valid)
})

const worker: SwarmMemberRecord = {
  name: 'alpha',
  role: 'worker',
  conversation_id: 'alpha',
  model: 'mock',
  desired_state: '',
  desired_model: 'mock',
  applied_model: 'mock',
  phase: 'waiting',
  status: 'waiting',
  wake_mode: 'mentions',
  last_read_seq: 1,
  wait_since: 3,
  last_nudged_seq: 0,
  last_park_blocked_seq: 0,
  killed: false,
  added_by: 'coordinator',
  channels: [],
  paused: false,
  finished: false,
  fork_of: null,
  workspace: null,
  boardToolsUnlocked: true,
  step_count: 0,
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
}

it.each([
  [1, { action: 'ignore' }],
  [2, { action: 'missed_doorbell', waitSince: 3 }],
  [3, { action: 'missed_doorbell', waitSince: 3 }],
  [4, { action: 'schedule_wake', reason: 'mention', triggerSeq: 4 }],
] as const)('evaluates an addressed post for a waiting worker at sequence %i', (seq, expected) => {
  const post = { seq, agent: 'coordinator', text: 'Check' }
  expect(evaluateMemberPostWake(worker, false, post, { concernsMember: () => true })).toEqual(
    expected,
  )
})

it.each([
  ['an addressed post at the wait cursor', { seq: 3 }, true, { action: 'ignore' }],
  ['a new channel control', { seq: 4, control: { op: 'create' } }, true, { action: 'ignore' }],
  ['new context', { seq: 4 }, false, { action: 'ignore' }],
  [
    'a new addressed post',
    { seq: 4 },
    true,
    { action: 'schedule_wake', reason: 'board_moved', triggerSeq: 4 },
  ],
] as const)('evaluates a quota-paused worker for %s', (_, input, addressed, expected) => {
  const paused: SwarmMemberRecord = { ...worker, phase: 'paused', paused: true }
  const post = { ...input, agent: 'coordinator', text: 'Check' }
  expect(evaluateMemberPostWake(paused, false, post, { concernsMember: () => addressed })).toEqual(
    expected,
  )
})
