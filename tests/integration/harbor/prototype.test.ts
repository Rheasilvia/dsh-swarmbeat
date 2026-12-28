import { expect, it } from 'vitest'
import { prefixes } from '@fixtures/harbor/prefixes'
import { probe, renderReceipt, type Arm } from './prototype.ts'

const observations = (arm: Arm) =>
  Object.entries(prefixes).flatMap(([run, edges]) =>
    probe(edges, arm).map(({ kind, call, copies }) => [run, kind, call, copies]),
  )

it('distinguishes an accepted open board from an attempted but refused finish', () => {
  const all = Object.values(prefixes).flat()
  expect(all.filter((e) => e[0] === 'wait')).toHaveLength(31)
  expect(all.filter((e) => e[0] === 'wait' && e[3] === 'parked')).toHaveLength(28)
  expect(all.filter((e) => e[0] === 'done')).toHaveLength(17)
  expect(prefixes['03'].some((e) => (e[0] as string) === 'finish')).toBe(false)
  expect(prefixes['04'].filter((e) => e[0] === 'finish')).toHaveLength(4)
  expect(prefixes['incident-1'].filter((e) => e[0] === 'finish').map((e) => e[2])).toEqual([
    false,
    true,
  ])
  expect(observations('existing')).toEqual([])
})

it('counts both helpful and unnecessary receipts, including copies in later requests', () => {
  expect(observations('receipt')).toEqual([
    ['03', 'close', 141, 6],
    ['04', 'assign', 52, 30],
    ['04', 'submit', 99, 4],
    ['05', 'close', 240, 6],
    ['05', 'close', 268, 2],
    ['incident-1', 'submit', 269, 7],
    ['incident-1', 'close', 262, 2],
  ])
})

it('blocks just the first otherwise admissible wait for a posted, submittable assignment', () => {
  expect(observations('guard')).toEqual([['04', 'guard', 104, 3]])
})
it('coalesces repeated acceptance reads and gives existing unread warnings priority', () => {
  expect(observations('compact')).toEqual([
    ['03', 'close', 141, 6],
    ['04', 'assign', 52, 30],
    ['04', 'submit', 99, 4],
    ['05', 'close', 240, 6],
    ['incident-1', 'close', 262, 2],
  ])
})

it('keeps the stop-only observation separate from explicit waits', () => {
  expect(observations('stop')).toEqual([['03', 'stop', 174, 0]])
})

it('shows why a wait guard without a reviewer check blocks successful histories', () => {
  expect(observations('broad')).toEqual([
    ['03', 'guard', 87, 7],
    ['04', 'guard', 104, 3],
    ['04', 'guard', 129, 0],
    ['05', 'guard', 218, 9],
    ['incident-1', 'guard', 142, 26],
  ])
})

it('never carries done evidence through a new assignment, a pause or an unrelated task', () => {
  for (const state of [
    'paused',
    'blocked',
    'waiting',
    'submitted',
    'accepted',
    'unbound',
  ] as const) {
    expect(
      probe(
        [
          ['task', 'A', 3, 'ready'],
          ['done', 1, 'worker', 'A', 1, false],
          ['task', 'A', 3, state],
          ['wait', 2, 'worker', 'parked', 0],
        ],
        'guard',
      ),
    ).toEqual([])
  }
  expect(
    probe(
      [
        ['task', 'A', 3, 'ready'],
        ['done', 1, 'worker', 'A', 1, false],
        ['wait', 2, 'worker', 'unread', 1],
        ['task', 'A', 4, 'ready'],
        ['done', 3, 'verifier', 'A', 1, false],
        ['done', 4, 'worker', null, 1, false],
        ['wait', 5, 'worker', 'parked', 1],
        ['done', 6, 'worker', 'A', 1, false],
        ['wait', 7, 'worker', 'parked', 1],
        ['wait', 8, 'worker', 'parked', 0],
      ],
      'guard',
    ),
  ).toEqual([{ kind: 'guard', call: 7, copies: 1 }])
})
it('keeps the compact view within its input byte budget and retains delivery facts', () => {
  const receipt = {
    ok: true,
    seq: 4,
    warnings: [],
    head: 4,
    read_seq: 4,
    delivery_seq: 4,
    queued: ['coordinator'],
    open_board: '',
  }
  const input = JSON.stringify(receipt)
  const verbose = renderReceipt(input, 'submit', 'receipt')
  expect(JSON.parse(verbose)).toMatchObject(receipt)
  expect(verbose).toMatch(/"next_action":".*submit/)
  const compact = renderReceipt(input, 'submit', 'compact')
  expect(Buffer.byteLength(compact)).toBeLessThanOrEqual(Buffer.byteLength(input))
  expect(JSON.parse(compact)).toMatchObject({
    seq: 4,
    head: 4,
    read_seq: 4,
    delivery_seq: 4,
    queued: ['coordinator'],
    warnings: ['Owner, submit'],
  })
  const warned = JSON.stringify({ ...receipt, warnings: ['Unread #10'] })
  expect(renderReceipt(warned, 'submit', 'compact')).toBe(warned)
  const visible = JSON.stringify({ ...receipt, open_board: 'https://local.test/board' })
  expect(renderReceipt(visible, 'submit', 'compact')).toBe(visible)
})

it('only abbreviates empty fields in the accepted view, preserving evidence and decisions', () => {
  for (const form of ['get', 'list']) {
    const task = {
      id: 'A',
      state: 'done',
      waiting: null,
      progress: null,
      accepted_submission_id: 'S',
    }
    const facts = { ok: true, verdicts: [{ decision: 'accepted' }], open_board: '' }
    const input = JSON.stringify({ ...facts, ...(form === 'get' ? { task } : { tasks: [task] }) })
    const output = renderReceipt(input, 'close', 'compact')
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(Buffer.byteLength(input))
    const view: unknown = JSON.parse(output)
    expect(view).toMatchObject({ verdicts: facts.verdicts })
    expect(output).toContain('[done]')
    expect(output).toContain('"accepted_submission_id":"S"')
    expect(renderReceipt(input, 'close', 'existing')).toBe(input)
  }
  const rejection =
    'Error: verifier @r cannot own tasks. Assign a Worker and use assign_reviewer for the Verifier.'
  expect(renderReceipt(rejection, 'assign', 'compact')).toMatch(
    /@r.*unassigned.*Worker.*assign_reviewer/i,
  )
  const park = '{"ok":true,"parked":true,"since":4,"mentionsOnly":true,"open_board":""}'
  const guarded = renderReceipt(park, 'guard', 'guard')
  expect(JSON.parse(guarded)).toMatchObject({ parked: false })
  expect(guarded).toContain('submit')
})
it('drops earlier evidence after a pause, handoff or review even if the version is reused', () => {
  for (const state of ['paused', 'unbound', 'submitted', 'blocked', 'waiting'] as const) {
    expect(
      probe(
        [
          ['task', 'A', 2, 'ready'],
          ['done', 1, 'worker', 'A', 1, false],
          ['task', 'A', 2, state],
          ['task', 'A', 2, 'ready'],
          ['wait', 2, 'worker', 'parked', 0],
        ],
        'guard',
      ),
    ).toEqual([])
  }
})

it('does not turn several missing submissions into a chain of wait denials', () => {
  expect(
    probe(
      [
        ['task', 'A', 3, 'ready'],
        ['task', 'B', 3, 'ready'],
        ['done', 1, 'worker', 'A', 2, false],
        ['done', 2, 'worker', 'B', 1, false],
        ['wait', 3, 'worker', 'parked', 1],
        ['wait', 4, 'worker', 'parked', 0],
      ],
      'guard',
    ),
  ).toEqual([{ kind: 'guard', call: 3, copies: 1 }])
})

it('keeps fresh advice intact and leaves unrelated reads, closed rounds and duplicate posts alone', () => {
  const view =
    '{"ok":true,"task":{"progress":null,"waiting":null},"next_action":"Recheck files","open_board":""}'
  expect(renderReceipt(view, 'close', 'compact')).toBe(view)
  const duplicate = '{"ok":true,"duplicate":true,"seq":1,"warnings":[],"open_board":""}'
  expect(renderReceipt(duplicate, 'submit', 'compact')).toBe(duplicate)
  expect(
    probe(
      [
        ['task', 'A', 2, 'accepted'],
        ['get', 1, 'B', 2],
        ['closed', 2],
        ['list', 3, 'A', 1],
      ],
      'compact',
    ),
  ).toEqual([])
})
