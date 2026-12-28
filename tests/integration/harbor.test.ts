import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SwarmOrchestrator, type SwarmTurnDelivery } from '@host/swarm'
import { ScriptedSwarmAdapter } from '../host/swarm/scripted/adapter.ts'
import { historicalPatch, scorePatch } from './harbor/delivery.ts'

const lead = 'coordinator'
const worker = 'author'
const verifier = 'inspector'

async function trial(
  ids: string[],
  policy: 'independent' | 'ordinary' = 'independent',
  maxLiveWorkers = 2,
) {
  const root = mkdtempSync(join(tmpdir(), 'harbor-review-'))
  const dir = join(root, 'board')
  const delivered: SwarmTurnDelivery[] = []
  const adapter = new ScriptedSwarmAdapter({
    workspaceRoot: root,
    swarmDir: dir,
    onDeliverTurn: (_, turn) => {
      delivered.push(turn)
    },
  })
  const swarm = new SwarmOrchestrator({
    adapter,
    workspaceRoot: root,
    dir,
    swarmId: 'quotas',
    maxLiveWorkers,
    monitorIntervalMs: 1000,
  })
  adapter.attachOrchestrator(swarm)
  onTestFinished(() => {
    swarm.close()
    vi.useRealTimers()
    rmSync(root, { recursive: true, force: true })
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  swarm.onTurnStart(lead)
  const { board } = swarm
  const task = (
    actor: string,
    action: string,
    task_id: string,
    props: Record<string, unknown> = {},
  ) => swarm.executeTool(actor, 'swarm_task', { action, task_id, ...props })
  await swarm.executeTool(lead, 'swarm_thread', {
    action: 'create',
    id: 'audit',
    title: 'Quota verification',
  })
  for (const id of ids) {
    await task(lead, 'create', id, {
      thread_id: 'audit',
      title: id,
      review_policy: policy,
      acceptance: 'Check the quota specification',
    })
  }
  const add = async (name: string, role: 'worker' | 'verifier' | 'monitor') => {
    const result = await swarm.executeTool(lead, 'swarm', {
      action: 'add',
      name,
      role,
      workspace: 'inherit',
      brief: 'Check inputs without modifying them',
    })
    expect(result.ok, JSON.stringify(result)).toBe(true)
    if (role === 'verifier') board.updateMemberMetadata(name, { confinement: 'verified' })
    swarm.onTurnStart(name)
  }
  const nextTurn = () => {
    swarm.onTurnEnd(lead)
    swarm.onTurnStart(lead)
  }
  const assign = (id: string) => task(lead, 'assign', id, { owner: worker })
  const bind = (id: string) => task(lead, 'assign_reviewer', id, { reviewer_id: verifier })
  const report = (id: string) =>
    swarm.executeTool(worker, 'post_message', {
      kind: 'done',
      task_id: id,
      text: '[done] Checked the quota boundary',
      to: ['@coordinator'],
      request_id: 'result-' + id,
    })
  const submit = (id: string, seq: number, revision?: number) =>
    task(worker, 'submit', id, { evidence: [{ seq }], expected_revision: revision })
  const accept = (id: string) => {
    const current = board.tasks.requireTask(id)
    return task(verifier, 'verdict', id, {
      submission_id: current.active_submission_id,
      decision: 'accepted',
      reason: 'Independently verified the failing requests',
      assignment_version: current.assignment_version,
      expected_revision: current.revision,
    })
  }
  const finish = () =>
    swarm.executeTool(lead, 'post_message', {
      to: [],
      text: '[done] Findings delivered',
      request_id: 'finish',
    })
  const read = (actor: string) => swarm.executeTool(actor, 'read_board', { since: 0 })
  const wait = (actor: string) => swarm.executeTool(actor, 'swarm_wait', { since: board.head })
  const result = (layout: 'compact' | 'expanded' = 'compact') => {
    const reviews = board.tasksSnapshot().tasks.filter((t) => t.review_policy === 'independent')
    const finished = board.events.all().filter((event) => event.type === 'swarm_finished')
    expect(finished).toHaveLength(board.finished ? 1 : 0)
    if (board.finished) {
      const post = board.posts().at(-1)
      expect(post?.text).toMatch(/^\[done\]/)
      expect(post).toMatchObject({ agent: lead, route: { selectors: [] } })
      expect(finished[0]).toMatchObject({
        actor: lead,
        data: { finished: true, done_seq: post?.seq },
      })
    }
    return {
      reward: scorePatch(historicalPatch(layout)),
      required: reviews.length,
      submitted: reviews.filter((t) => t.active_submission_id).length,
      accepted: reviews.length
        ? reviews.filter((t) => board.tasks.reviewStatus(t) === 'accepted').length
        : null,
      closed: board.finished,
    }
  }
  return {
    swarm,
    board,
    task,
    add,
    assign,
    bind,
    report,
    submit,
    accept,
    finish,
    read,
    wait,
    result,
    delivered,
    nextTurn,
  }
}

it('03 delivers and reads a formal acceptance but a final text answer leaves the board open', async () => {
  const { swarm, board, task, add, assign, bind, report, submit, accept, read, result, nextTurn } =
    await trial(['audit-a'])
  await add(worker, 'worker')
  await assign('audit-a')
  const proof = await report('audit-a')
  await expect(submit('audit-a', proof.seq)).rejects.toThrow(/reviewer|verifier/i)
  nextTurn()
  await read(lead)
  await add(verifier, 'verifier')
  await bind('audit-a')
  await submit('audit-a', proof.seq)
  expect((await task(lead, 'get', 'audit-a')).next_action).toMatch(/verdict/i)
  await accept('audit-a')
  const sent = await swarm.executeTool(verifier, 'post_message', {
    to: ['@coordinator'],
    task_id: 'audit-a',
    kind: 'done',
    text: '[done] Accepted the current submission',
  })
  expect(sent.queued).toEqual([lead])
  const latest = await task(lead, 'get', 'audit-a')
  expect(latest.task?.accepted_submission_id).toBeTruthy()
  expect(latest.next_action).toBeUndefined()
  swarm.onAssistantText(lead)
  expect(swarm.checkStop(lead).allow).toBe(false)
  const received = await read(lead)
  expect('messages' in received && received.messages.some((m) => m.seq === sent.seq)).toBe(true)
  expect(swarm.checkStop(lead).allow).toBe(true)
  await expect(swarm.settleAfterTurn(lead)).resolves.toMatchObject({ action: 'parked' })
  expect(board.events.all().some((e) => e.type === 'swarm_finished')).toBe(false)
  expect(result()).toEqual({ reward: '1', required: 1, submitted: 1, accepted: 1, closed: false })
})

it('04 separates a directed done from submit and refuses to close over a second ownerless task', async () => {
  const { swarm, board, task, add, assign, bind, report, wait, finish, read, result, nextTurn } =
    await trial(['audit-a', 'audit-b'])
  await add(worker, 'worker')
  await expect(
    swarm.executeTool(lead, 'swarm', {
      action: 'add',
      role: 'worker',
      name: 'second',
      brief: 'Audit candidates',
    }),
  ).resolves.toMatchObject({ ok: false, code: 'quota_exceeded' })
  const old = await task(worker, 'get', 'audit-a')
  expect(old.task).toMatchObject({ revision: 1, owner: null, reviewer_id: null })
  await expect(task(worker, 'update', 'audit-a', { owner: worker })).rejects.toThrow(/coordinator/i)
  await add(verifier, 'verifier')
  await assign('audit-a')
  await expect(task(lead, 'assign', 'audit-b', { owner: verifier })).rejects.toThrow(/cannot own/i)
  await bind('audit-a')
  expect(board.tasks.requireTask('audit-a')).toMatchObject({
    revision: 3,
    owner: worker,
    reviewer_id: verifier,
  })
  nextTurn()
  await expect(
    swarm.executeTool(lead, 'swarm', {
      action: 'add',
      name: 'watch',
      role: 'monitor',
      brief: 'Watch unassigned work',
    }),
  ).resolves.toMatchObject({ ok: false, code: 'quota_exceeded' })
  expect(board.member('watch')).toBeNull()
  await swarm.executeTool(verifier, 'post_message', {
    to: ['@coordinator'],
    kind: 'done',
    text: '[done] I checked candidate behavior',
  })
  await read(worker)
  const proof = await report('audit-a')
  expect(proof.queued).toEqual([lead])
  expect(await report('audit-a')).toMatchObject({ duplicate: true, seq: proof.seq })
  await expect(wait(worker)).resolves.toMatchObject({ parked: true })
  await read(lead)
  await swarm.executeTool(lead, 'post_message', {
    to: ['@inspector'],
    task_id: 'audit-a',
    text: 'Confirm the review',
  })
  await read(verifier)
  await swarm.executeTool(verifier, 'post_message', {
    to: ['@coordinator'],
    task_id: 'audit-a',
    kind: 'review',
    text: 'No submission to review',
  })
  await read(lead)
  const stop = await swarm.executeTool(lead, 'post_message', {
    to: ['@author'],
    task_id: 'audit-a',
    text: 'Stop work and wait',
  })
  const denied = () => expect(finish()).rejects.toThrow(/audit-a.*submit.*audit-b.*assign/i)
  const head = board.head
  await denied()
  swarm.onTurnStart(worker)
  const stopped = await read(worker)
  expect('messages' in stopped && stopped.messages.some((m) => m.seq === stop.seq)).toBe(true)
  await expect(wait(worker)).resolves.toMatchObject({ parked: true })
  for (const id of ['audit-a', 'audit-b']) {
    await expect(task(lead, 'update', id, { state: 'done' })).rejects.toThrow()
    await task(lead, 'update', id, {
      state: 'blocked',
      waiting: { reason: 'Unresolved responsibility' },
    })
    await denied()
    if (id === 'audit-a') await denied()
  }
  expect(board.head).toBe(head)
  expect(
    board
      .posts()
      .slice(-5)
      .map((p) => [p.agent, p.route?.selectors]),
  ).toEqual([
    [verifier, ['@coordinator']],
    [worker, ['@coordinator']],
    [lead, ['@inspector']],
    [verifier, ['@coordinator']],
    [lead, ['@author']],
  ])
  expect(board.tasks.requireTask('audit-b').owner).toBeNull()
  expect(result()).toEqual({ reward: '1', required: 2, submitted: 0, accepted: 0, closed: false })
})
it.each([
  ['01', 'expanded', 'worker'],
  ['02', 'compact', 'verifier'],
] as const)(
  '%s never counts an ordinary completion as an independent acceptance',
  async (_, layout, role) => {
    const { add, assign, task, swarm, finish, result, nextTurn } = await trial(
      ['analysis', 'candidate', 'file'],
      'ordinary',
    )
    await add(worker, 'worker')
    await add('checker', role)
    nextTurn()
    for (const id of ['analysis', 'candidate', 'file']) {
      if (id === 'file' && role === 'verifier') {
        await expect(task(lead, 'assign', id, { owner: 'checker' })).rejects.toThrow(/cannot own/i)
        await task(lead, 'assign_reviewer', id, { reviewer_id: 'checker' })
      } else await assign(id)
      await task(lead, 'update', id, { state: 'done' })
    }
    await swarm.executeTool('checker', 'post_message', {
      to: ['@coordinator'],
      kind: 'done',
      text: '[done] Findings checked',
      task_id: 'file',
    })
    await finish()
    expect(result(layout)).toEqual({
      reward: '1',
      required: 0,
      submitted: 0,
      accepted: null,
      closed: true,
    })
  },
)

it('05 reuses the same two seats to submit and verify two tasks before closing', async () => {
  const { add, assign, bind, report, submit, accept, finish, result, wait, read, nextTurn } =
    await trial(['audit-a', 'audit-b'])
  await add(worker, 'worker')
  await assign('audit-a')
  nextTurn()
  const first = await report('audit-a')
  await expect(submit('audit-a', first.seq)).rejects.toThrow(/verifier|reviewer/i)
  await assign('audit-b')
  const second = await report('audit-b')
  await expect(submit('audit-b', second.seq)).rejects.toThrow(/verifier|reviewer/i)
  await read(worker)
  expect(await wait(worker)).toMatchObject({ parked: true })
  await add(verifier, 'verifier')
  await bind('audit-a')
  await bind('audit-b')
  await submit('audit-b', second.seq)
  await submit('audit-a', first.seq)
  await accept('audit-b')
  await accept('audit-a')
  await finish()
  expect(result()).toEqual({ reward: '1', required: 2, submitted: 2, accepted: 2, closed: true })
})

it('incident-1 can recover an early close by assigning the second task and retrying', async () => {
  const { add, assign, bind, report, submit, accept, finish, result, board, nextTurn } =
    await trial(['audit-a', 'audit-b'])
  await add(worker, 'worker')
  await assign('audit-a')
  nextTurn()
  const first = await report('audit-a')
  await add(verifier, 'verifier')
  await bind('audit-a')
  await submit('audit-a', first.seq)
  await accept('audit-a')
  const before = board.head
  await expect(finish()).rejects.toThrow(/audit-b.*assign/i)
  expect(board.head).toBe(before)
  await assign('audit-b')
  await bind('audit-b')
  const second = await report('audit-b')
  await submit('audit-b', second.seq)
  await accept('audit-b')
  await finish()
  expect(result('expanded')).toEqual({
    reward: '1',
    required: 2,
    submitted: 2,
    accepted: 2,
    closed: true,
  })
})
it.each(['off', 'passive', 'active'] as const)(
  'uses %s Monitor policy without submitting for an owner or assigning an unowned task',
  async (mode) => {
    const { board, delivered } = await monitorTrial(mode, 'unassigned')
    const before = board.tasksSnapshot()
    const head = board.head
    await vi.advanceTimersByTimeAsync(12000)
    expect(delivered.map((turn) => turn.kind)).toEqual(mode === 'active' ? ['monitor_tick'] : [])
    if (mode === 'passive') expect(board.stallAlert?.board_seq).toBe(head)
    if (mode === 'off') expect(board.stallAlert).toBeFalsy()
    expect(board.head).toBe(head)
    expect(board.tasksSnapshot()).toEqual(before)
    expect(board.finished).toBe(false)
  },
)

it.each(['accepted', 'paused'] as const)(
  'keeps active Monitor quiet after %s without closing for the Coordinator',
  async (state) => {
    const { board, delivered } = await monitorTrial('active', state)
    await vi.advanceTimersByTimeAsync(12000)
    expect(delivered).toEqual([])
    expect(board.finished).toBe(false)
    expect(board.tasks.reviewStatus(board.tasks.requireTask('audit-a')) === 'accepted').toBe(
      state === 'accepted',
    )
    if (state === 'paused') expect(board.member(verifier)?.manual_pause?.id).toBe('hold')
  },
)
async function monitorTrial(
  mode: 'off' | 'passive' | 'active',
  state: 'unassigned' | 'accepted' | 'paused',
) {
  vi.useFakeTimers()
  const test = await trial(
    state === 'unassigned' ? ['audit-a', 'audit-b'] : ['audit-a'],
    'independent',
    3,
  )
  const { add, bind, assign, board, swarm, delivered, report, submit, accept, read, nextTurn } =
    test
  await add(worker, 'worker')
  await assign('audit-a')
  await add(verifier, 'verifier')
  await bind('audit-a')
  nextTurn()
  await add('watch', 'monitor')
  await swarm.executeTool(lead, 'swarm', { action: 'monitor', mode, threshold_ms: 2000 })
  const proof = await report('audit-a')
  if (state !== 'unassigned') {
    await submit('audit-a', proof.seq)
    if (state === 'accepted') await accept('audit-a')
  }
  await read(lead)
  for (const name of [worker, verifier, lead, 'watch']) {
    board.transitionMember(name, { type: 'park', since: board.head, mentionsOnly: true })
  }
  if (state === 'paused')
    board.transitionMember(verifier, {
      type: 'hold',
      pause: { id: 'hold', session: 'paused', turn: 1, state: 'paused', brief: '' },
    })
  delivered.length = 0
  return test
}
it('can recover from a stale submission immediately after done without a wait intervention', async () => {
  const {
    add,
    assign,
    bind,
    report,
    read,
    task,
    submit,
    accept,
    wait,
    finish,
    result,
    nextTurn,
    board,
    swarm,
  } = await trial(['audit-a'])
  await add(worker, 'worker')
  await assign('audit-a')
  const old = await task(worker, 'get', 'audit-a')
  expect(old.task?.revision).toBe(2)
  await add(verifier, 'verifier')
  await bind('audit-a')
  nextTurn()
  await read(worker)
  const proof = await report('audit-a')
  expect(proof.warnings).toEqual([])
  await expect(
    task(worker, 'submit', 'audit-a', {
      expected_revision: old.task?.revision,
      evidence: [{ seq: proof.seq }],
    }),
  ).rejects.toThrow(/revision conflict/)
  expect(board.tasksSnapshot().submissions).toHaveLength(0)
  const refreshed = await task(worker, 'get', 'audit-a')
  expect(refreshed.task?.revision).toBe(3)
  expect(refreshed.next_action).toMatch(/submit/)
  await submit('audit-a', proof.seq, refreshed.task?.revision)
  expect(await wait(worker)).toMatchObject({ parked: true })
  await accept('audit-a')
  const review = await task(lead, 'get', 'audit-a')
  expect(review.task?.state).toBe('done')
  await swarm.executeTool(lead, 'post_message', { text: '[done] Reviewed', to: ['@author'] })
  expect(board.finished).toBe(false)
  await expect(
    swarm.executeTool(lead, 'post_message', { to: [], text: '[done] @author recheck' }),
  ).rejects.toThrow(/Conflicting/)
  expect(board.finished).toBe(false)
  await finish()
  expect(result()).toEqual({ reward: '1', required: 1, submitted: 1, accepted: 1, closed: true })
})
