import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SwarmOrchestrator, type SwarmTurnDelivery } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

function setup() {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'monitor-incident-'))
  const deliveries: SwarmTurnDelivery[] = []
  const errors: string[] = []
  const mount = () => {
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: dir,
      models: ['mock-fast'],
      onDeliverTurn: (_, delivery) => {
        deliveries.push(delivery)
      },
    })
    const swarm = new SwarmOrchestrator({
      dir,
      workspaceRoot: dir,
      swarmId: 'incident',
      adapter,
      monitorIntervalMs: 1000,
      coordinatorCoalesceMs: 1500,
      logger: { warn: () => undefined, error: (msg) => errors.push(msg) },
    })
    adapter.attachOrchestrator(swarm)
    swarm.ensureCoordinator({ model: 'mock-fast' })
    return swarm
  }
  const swarm = mount()
  const { board } = swarm
  onTestFinished(() => {
    swarm.close()
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })
  const mode = (mode: 'passive' | 'active' | 'off') =>
    swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode, threshold_ms: 2000 })
  const park = (name: string) =>
    board.transitionMember(name, { type: 'park', since: board.head, mentionsOnly: true })
  const add = async (name: string, role: 'monitor' | 'worker' | 'verifier' = 'worker') => {
    const result = await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name,
      role,
      brief: 'Check work',
    })
    expect(result.ok).toBe(true)
    park(name)
  }
  const task = (action: string, attrs: Record<string, unknown>) =>
    swarm.executeTool('coordinator', 'swarm_task', { action, ...attrs })
  const thread = () =>
    swarm.executeTool('coordinator', 'swarm_thread', {
      action: 'create',
      id: 'main',
      title: 'Work',
    })
  const ticks = () => deliveries.filter((d) => d.kind === 'monitor_tick')
  return { swarm, errors, dir, board, mount, mode, park, add, task, thread, ticks, deliveries }
}

it('does not spend a Monitor turn on an empty team or a retired Worker', async () => {
  const { add, swarm, ticks } = setup()
  await add('watch', 'monitor')
  await vi.advanceTimersByTimeAsync(4000)
  expect(ticks()).toHaveLength(0)
  await add('worker')
  swarm.acceptUserInput('user-retire', 'confirm retire @worker')
  expect(
    (await swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'worker' })).ok,
  ).toBe(true)
  expect(swarm.board.member('worker')?.retired).toBe(true)
  await vi.advanceTimersByTimeAsync(4000)
  expect(ticks()).toHaveLength(0)
})

it.each(['user', 'external', 'done', 'quota', 'manual'] as const)(
  'ignores %s work even when an unrelated Worker is idle',
  async (state) => {
    const { add, board, ticks, thread, task, park } = setup()
    await add('watch', 'monitor')
    await add('worker')
    await add('spare')
    await thread()
    await task('create', { thread_id: 'main', id: 'job', title: 'Job', owner: 'worker' })
    if (state === 'manual')
      board.transitionMember('worker', {
        type: 'hold',
        pause: { id: 'p', session: 's', turn: 1, state: 'paused', brief: '' },
      })
    else if (state === 'quota')
      board.transitionMember('worker', { type: 'pause_quota', waitSince: board.head })
    else if (state === 'done') await task('update', { task_id: 'job', state: 'done' })
    else
      await task('update', {
        task_id: 'job',
        state: 'waiting',
        waiting: { reason: 'Pending input', provider_type: state },
      })
    park('coordinator')
    await vi.advanceTimersByTimeAsync(10000)
    expect(ticks()).toHaveLength(0)
  },
)

it('shows a passive alert for other blocked work without writing any board file', async () => {
  const { dir, add, board, thread, task, mode, park, deliveries } = setup()
  await mode('passive')
  await add('worker')
  await thread()
  await task('create', { thread_id: 'main', id: 'first', title: 'First' })
  await task('update', {
    task_id: 'first',
    state: 'waiting',
    waiting: { reason: 'Ask user', provider_type: 'user' },
  })
  await task('create', { thread_id: 'main', id: 'second', title: 'Unowned work' })
  park('coordinator')
  const snapshot = () =>
    readdirSync(dir, { withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => [f.name, readFileSync(join(dir, f.name), 'hex')])
  const files = snapshot()
  deliveries.length = 0
  await vi.advanceTimersByTimeAsync(10000)
  expect(board.projectionSummary().stall_alert).toMatchObject({ board_seq: board.head })
  expect(snapshot()).toEqual(files)
  expect(deliveries).toEqual([])
})

it('does not touch files when a passive diagnostic appears', async () => {
  const { dir, add, board, mode, park } = setup()
  await mode('passive')
  await add('worker')
  park('coordinator')
  const file = join(dir, 'runtime.json')
  const before = readFileSync(file, 'utf8')
  await vi.advanceTimersByTimeAsync(5000)
  expect(board.stallAlert?.board_seq).toBe(board.head)
  expect(readFileSync(file, 'utf8')).toBe(before)
})

it('sends one Tick for unanswered work across reads, parking, polling and restart', async () => {
  const { add, board, mount, park, swarm, ticks } = setup()
  await add('worker')
  await add('watch', 'monitor')
  park('coordinator')
  await vi.advanceTimersByTimeAsync(1000)
  expect(ticks()).toHaveLength(1)
  swarm.onTurnStart('watch')
  await swarm.executeTool('watch', 'read_board', { since: 0 })
  park('watch')
  swarm.onTurnEnd('watch')
  await vi.advanceTimersByTimeAsync(1200000)
  expect(ticks()).toHaveLength(1)
  const first = board.head
  swarm.close()
  const restarted = mount()
  try {
    await vi.advanceTimersByTimeAsync(60000)
    expect(ticks()).toHaveLength(1)
    await restarted.executeTool('coordinator', 'post_message', { to: [], text: 'New facts' })
    await vi.advanceTimersByTimeAsync(2000)
    expect(restarted.board.head).toBe(first + 1)
    expect(ticks()).toHaveLength(2)
  } finally {
    restarted.close()
  }
})

it('defers the Monitor while a normal message is awaiting coalescing', async () => {
  const { swarm, add, park, ticks, deliveries } = setup()
  await add('worker')
  await add('watch', 'monitor')
  park('coordinator')
  await swarm.executeTool('worker', 'post_message', { to: ['@coordinator'], text: 'Ready' })
  await vi.advanceTimersByTimeAsync(1000)
  expect(ticks()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1000)
  expect(deliveries.filter((d) => d.kind === 'wake')).toHaveLength(1)
  expect(ticks()).toHaveLength(0)
})

it.each(['passive', 'off'] as const)('keeps the Monitor dormant in explicit %s mode', async (m) => {
  const { add, swarm, board, deliveries, mode } = setup()
  await add('watch', 'monitor')
  swarm.onTurnStart('coordinator')
  await mode(m)
  const head = board.head
  deliveries.length = 0
  const result = await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    role: 'monitor',
    name: 'second',
    brief: 'Watch',
  })
  expect(result.ok).toBe(false)
  expect(board.head).toBe(head)
  expect(board.member('second')).toBeNull()
  await swarm.executeTool('coordinator', 'post_message', { to: ['@watch'], text: 'Read this' })
  await vi.advanceTimersByTimeAsync(10000)
  expect(deliveries).toEqual([])
  expect(board.member('watch')?.status).toBe('waiting')
})

async function investigation() {
  const test = setup()
  await test.add('worker')
  await test.add('watch', 'monitor')
  test.park('coordinator')
  const alert = (id: string, name = 'coordinator') =>
    test.swarm.executeTool('watch', 'post_message', {
      to: ['@' + name],
      text: '[stall] #1 waiting for 1 minute',
      request_id: id,
    })
  return { ...test, alert }
}

async function startTick(swarm: SwarmOrchestrator) {
  await vi.advanceTimersByTimeAsync(1000)
  expect(swarm.board.member('watch')?.status).toBe('working')
  swarm.onTurnStart('watch')
}

it('requires a current host Tick and expires it when the Monitor ends the Turn', async () => {
  const { swarm, alert, board, park } = await investigation()
  swarm.onTurnStart('watch')
  await expect(alert('before')).rejects.toThrow(/tick/i)
  park('watch')
  await startTick(swarm)
  park('watch')
  swarm.onTurnEnd('watch')
  swarm.onTurnStart('watch')
  await expect(alert('later')).rejects.toThrow(/tick/i)
  expect(board.head).toBe(2)
})

it('keeps a Tick spent after its first alert is read before dispatch', async () => {
  const { swarm, board, alert, deliveries } = await investigation()
  await startTick(swarm)
  expect(await alert('first')).toMatchObject({ seq: 3 })
  board.read('coordinator', { seqs: [3], acknowledgeMentions: 'tool' })
  await vi.advanceTimersByTimeAsync(1500)
  expect(board.deliveryDetail(3).recipients[0]?.read_status).toBe('read')
  expect(deliveries.filter((d) => d.kind === 'wake')).toEqual([])
  await expect(alert('second')).rejects.toThrow(/already reported/i)
  expect(board.head).toBe(3)
})

it('commits one alert under contention and replays only its matching request', async () => {
  const { swarm, alert, board, park, deliveries, ticks } = await investigation()
  await startTick(swarm)
  const responses = await Promise.allSettled([alert('one'), alert('two')])
  expect(responses.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  const seq = board.head
  expect(seq).toBe(3)
  expect(await alert('one')).toMatchObject({ duplicate: true, seq })
  park('watch')
  swarm.onTurnEnd('watch')
  await vi.advanceTimersByTimeAsync(1500)
  expect(deliveries.filter((d) => d.kind === 'wake')).toMatchObject([{ triggerSeq: seq }])
  swarm.onTurnStart('coordinator')
  park('coordinator')
  await vi.advanceTimersByTimeAsync(10000)
  expect(ticks()).toHaveLength(1)
  expect(board.head).toBe(seq)
  expect(await alert('one')).toMatchObject({ duplicate: true, seq })
})

it.each(['progress', 'mode', 'pause'] as const)(
  'invalidates an alert during Coordinator coalescing on %s',
  async (change) => {
    const { swarm, board, alert, mode, park, deliveries } = await investigation()
    await startTick(swarm)
    const { seq } = await alert('one')
    park('watch')
    if (change === 'progress') {
      swarm.onTurnStart('worker')
      park('worker')
    } else if (change === 'mode') {
      await mode('off')
      await mode('active')
    } else
      board.transitionMember('worker', {
        type: 'hold',
        pause: { id: 'p', session: 's', turn: 1, state: 'paused', brief: '' },
      })
    await vi.advanceTimersByTimeAsync(2000)
    expect(deliveries.filter((d) => d.kind === 'wake')).toEqual([])
    expect(board.member('coordinator')?.status).toBe('waiting')
    expect(board.deliveryDetail(seq).recipients[0]).toMatchObject({
      status: 'suppressed',
      reason: 'stall_resolved',
    })
  },
)

it('drops only the expired alert from a coalesced wake', async () => {
  const { swarm, alert, deliveries } = await investigation()
  await startTick(swarm)
  const obsolete = await alert('one')
  const current = await swarm.executeTool('worker', 'post_message', {
    text: 'Please decide',
    to: ['@coordinator'],
  })
  await vi.advanceTimersByTimeAsync(2000)
  const wakes = deliveries.filter((d) => d.kind === 'wake')
  expect(wakes).toHaveLength(1)
  expect(wakes[0]?.triggerSeq).toBe(current.seq)
  expect(wakes[0]?.seqs).not.toContain(obsolete.seq)
})

it('rechecks the alert after asynchronous attachment and rolls back only the provisional wake', async () => {
  const { swarm, alert, board, park } = await investigation()
  await startTick(swarm)
  let refreshed: SwarmTurnDelivery | null | undefined
  vi.spyOn(swarm.adapter, 'deliverTurn').mockImplementation(async (_, __, refresh) => {
    await Promise.resolve()
    swarm.onTurnStart('worker')
    park('worker')
    refreshed = refresh?.()
  })
  const { seq } = await alert('attach')
  await vi.advanceTimersByTimeAsync(1500)
  expect(refreshed).toBeNull()
  expect(board.member('coordinator')?.status).toBe('waiting')
  expect(board.deliveryDetail(seq).recipients[0]).toMatchObject({
    status: 'suppressed',
    reason: 'stall_resolved',
  })
})

async function pendingReview() {
  const state = await investigation()
  const { add, task, thread, swarm, board, park } = state
  await add('verify', 'verifier')
  await thread()
  await task('create', {
    thread_id: 'main',
    id: 'job',
    title: 'Job',
    owner: 'worker',
    review_policy: 'independent',
    reviewer_id: 'verify',
  })
  const { seq } = await swarm.executeTool('worker', 'post_message', { to: [], text: 'Evidence' })
  await swarm.executeTool('worker', 'swarm_task', {
    action: 'submit',
    task_id: 'job',
    summary: 'Ready',
    evidence: [{ seq }],
  })
  expect(board.tasks.reviewStatus(board.tasks.requireTask('job'))).toBe('pending')
  park('coordinator')
  return state
}

it('does not treat a manually paused reviewer as missing', async () => {
  const { board, ticks, park, swarm, alert } = await pendingReview()
  board.transitionMember('verify', {
    type: 'hold',
    pause: { id: 'p', session: 's', turn: 1, state: 'paused', brief: '' },
  })
  await vi.advanceTimersByTimeAsync(3000)
  expect(ticks()).toEqual([])
  expect(board.tasks.requireTask('job').reviewer_id).toBe('verify')
  board.transitionMember('verify', { type: 'release_hold' })
  park('verify')
  await startTick(swarm)
  expect((await alert('resumed', 'verify')).ok).toBe(true)
})

it('leaves a pending independent verdict with the bound Verifier', async () => {
  const { swarm, alert, board } = await pendingReview()
  await startTick(swarm)
  await expect(alert('wrong', 'worker')).rejects.toThrow(/actionable/i)
  const result = await alert('right', 'verify')
  expect(result.ok).toBe(true)
  expect(board.posts().at(-1)?.route?.targets).toEqual([{ member: 'verify', authority: 'monitor' }])
  expect(board.tasks.reviewStatus(board.tasks.requireTask('job'))).toBe('pending')
  await expect(
    swarm.executeTool('coordinator', 'post_message', { to: [], text: '[done] Close' }),
  ).rejects.toThrow(/independent|verdict|review/i)
})

it('retains a single polling clock when the same coordinator is ensured again', async () => {
  const { swarm, ticks } = await investigation()
  await vi.advanceTimersByTimeAsync(750)
  const count = vi.getTimerCount()
  swarm.ensureCoordinator({ model: 'mock-fast' })
  expect(vi.getTimerCount()).toBe(count)
  await vi.advanceTimersByTimeAsync(250)
  expect(ticks()).toHaveLength(1)
})

it('retries a failed Tick without consuming the incident or enabling a stale alert', async () => {
  const { swarm, board, ticks, alert } = await investigation()
  const tries = vi.spyOn(swarm.adapter, 'deliverTurn').mockRejectedValueOnce(new Error('offline'))
  await vi.advanceTimersByTimeAsync(1000)
  expect(board.member('watch')?.status).toBe('waiting')
  await expect(alert('failed')).rejects.toThrow(/tick/i)
  await vi.advanceTimersByTimeAsync(1000)
  expect(tries).toHaveBeenCalledTimes(2)
  expect(ticks()).toHaveLength(1)
})

it('waits for citable evidence in the reopened round before spending a Tick', async () => {
  const { swarm, board, thread, task, park, ticks } = await investigation()
  await thread()
  await task('create', { thread_id: 'main', id: 'old', title: 'Old', owner: 'worker' })
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'post_message', { to: [], text: '[done] Old' })
  await swarm.reopen()
  park('coordinator')
  await vi.advanceTimersByTimeAsync(5000)
  expect(ticks()).toHaveLength(0)
  await task('create', { thread_id: 'main', id: 'new', title: 'New', owner: 'worker' })
  await vi.advanceTimersByTimeAsync(2000)
  expect(board.tasks.requireTask('new').owner).toBe('worker')
  expect(board.currentRoundStartSeq()).toBe(board.head)
  expect(ticks()).toHaveLength(0)
  swarm.onTurnStart('coordinator')
  const { seq } = await swarm.executeTool('coordinator', 'post_message', {
    to: [],
    text: 'Still waiting for the new result',
  })
  park('coordinator')
  await startTick(swarm)
  expect(ticks()).toHaveLength(1)
  expect(
    (
      await swarm.executeTool('watch', 'post_message', {
        to: ['@worker'],
        text: '[stall] #' + seq + ' waiting for 1 minute',
      })
    ).ok,
  ).toBe(true)
})

it('requires a quiet interval after new work and ignores unrelated thread edits', async () => {
  const { swarm, add, board, thread, task, park, ticks } = setup()
  await add('worker')
  await add('watch', 'monitor')
  await thread()
  await vi.advanceTimersByTimeAsync(900)
  await task('create', { thread_id: 'main', id: 'job', title: 'Job', owner: 'worker' })
  park('coordinator')
  await vi.advanceTimersByTimeAsync(100)
  expect(ticks()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1000)
  expect(ticks()).toHaveLength(1)
  park('watch')
  await swarm.executeTool('coordinator', 'swarm_thread', {
    action: 'create',
    id: 'notes',
    title: 'Notes',
  })
  await vi.advanceTimersByTimeAsync(5000)
  expect(board.tasksSnapshot().threads).toHaveLength(2)
  expect(ticks()).toHaveLength(1)
})

it('directs an unaddressed answer to the Coordinator instead of pinging its author again', async () => {
  const { swarm, board, alert, park } = await investigation()
  await swarm.executeTool('worker', 'post_message', { to: [], text: '[done] Ready for review' })
  park('worker')
  await startTick(swarm)
  await expect(alert('worker', 'worker')).rejects.toThrow(/actionable/i)
  expect((await alert('coordinator')).ok).toBe(true)
  expect(board.posts().at(-1)?.route?.targets[0]?.member).toBe('coordinator')
})

it('does not infer an informal assignment from a broadcast or a quoted name', async () => {
  const { swarm, board, ticks, add, park } = setup()
  await add('watch', 'monitor')
  board.addMember({ name: 'helper', role: 'worker', status: 'working' })
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'post_message', {
    to: ['@all'],
    text: 'For reference: @helper',
  })
  await vi.advanceTimersByTimeAsync(0)
  park('helper')
  park('coordinator')
  park('watch')
  await vi.advanceTimersByTimeAsync(4000)
  expect(ticks()).toHaveLength(0)
})

it('revalidates a provider chain and rejects stale submissions in the append queue', async () => {
  const { swarm, board, add, alert, thread, task, park } = await investigation()
  await add('supply')
  await thread()
  await task('create', { thread_id: 'main', id: 'job', title: 'Job', owner: 'worker' })
  await task('update', {
    task_id: 'job',
    state: 'waiting',
    waiting: { reason: 'Missing data', provider_type: 'member', provider_id: '@supply' },
  })
  park('coordinator')
  await startTick(swarm)
  await expect(alert('owner', 'worker')).rejects.toThrow(/actionable/i)
  const head = board.head
  const append = board.append.bind(board)
  vi.spyOn(board, 'append').mockImplementationOnce(async (input) => {
    swarm.onTurnStart('worker')
    park('worker')
    return append(input)
  })
  await expect(alert('provider', 'supply')).rejects.toThrow(/expired/i)
  expect(board.head).toBe(head)
})

it('does not queue an inactive Monitor request for a future activation', async () => {
  const { swarm, board, add, mode, deliveries } = setup()
  await add('watch', 'monitor')
  swarm.onTurnStart('coordinator')
  await mode('passive')
  deliveries.length = 0
  const send = () =>
    swarm.executeTool('coordinator', 'post_message', {
      request_id: 'passive-post',
      to: ['@watch'],
      text: 'Review this',
    })
  const post = await send()
  expect(post.suppressed).toEqual(['watch'])
  await mode('active')
  expect(await send()).toMatchObject({ duplicate: true, seq: post.seq })
  await vi.advanceTimersByTimeAsync(2000)
  expect(deliveries).toEqual([])
  expect(board.deliveryDetail(post.seq).recipients[0]?.status).toBe('suppressed')
})

it('routes a missing independent reviewer to the Coordinator', async () => {
  const { alert, thread, task, swarm, board } = await investigation()
  await thread()
  await task('create', {
    thread_id: 'main',
    id: 'job',
    title: 'Job',
    owner: 'worker',
    review_policy: 'independent',
  })
  await startTick(swarm)
  await expect(alert('wrong', 'worker')).rejects.toThrow(/actionable/i)
  expect((await alert('right')).ok).toBe(true)
  expect(board.tasks.requireTask('job').reviewer_id).toBeNull()
})

it('preserves an authorized alert through duplicate assignment, restore and true admission', async () => {
  const { alert, thread, task, swarm, board, park } = await investigation()
  await thread()
  await task('create', { thread_id: 'main', id: 'job', title: 'Job' })
  const assign = () => task('assign', { task_id: 'job', owner: 'worker', request_id: 'assign' })
  await assign()
  park('worker')
  await startTick(swarm)
  expect(await assign()).toMatchObject({ duplicate: true })
  let refreshed: SwarmTurnDelivery | null | undefined
  vi.spyOn(swarm.adapter, 'deliverTurn').mockImplementation(async (_, __, refresh) => {
    await Promise.resolve()
    refreshed = refresh?.()
  })
  const { seq } = await alert('current')
  await vi.advanceTimersByTimeAsync(1500)
  expect(refreshed).toMatchObject({ triggerSeq: seq })
  swarm.onTurnStart('coordinator')
  expect(board.deliveryDetail(seq).recipients[0]?.status).toBe('admitted')
})

it('handles a failed Tick checkpoint without rejecting the timer or rolling back a sent Turn', async () => {
  const { board, ticks, errors } = await investigation()
  const checkpoint = vi.spyOn(board, 'monitorTickKey', 'set')
  checkpoint.mockImplementationOnce(() => {
    throw new Error('read-only disk')
  })
  await vi.advanceTimersByTimeAsync(1000)
  expect(ticks()).toHaveLength(1)
  expect(errors.join()).toMatch(/read-only disk/i)
  expect(board.member('watch')?.status).toBe('working')
})

it('keeps active monitoring dormant with a task but no worker', async () => {
  const { add, task, thread, park, ticks, swarm } = setup()
  await add('watch', 'monitor')
  await thread()
  await task('create', { thread_id: 'main', id: 'open', title: 'Unowned' })
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'post_message', { to: [], text: 'No worker assigned' })
  park('coordinator')
  await vi.advanceTimersByTimeAsync(4000)
  expect(ticks()).toHaveLength(0)
})
