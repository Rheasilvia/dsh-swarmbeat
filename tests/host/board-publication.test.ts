import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const fault = vi.hoisted(() => ({ file: '', receipt: '' }))
vi.mock(import('node:fs'), async (original) => {
  const fs = await original()
  return {
    ...fs,
    appendFileSync: (...args: Parameters<typeof fs.appendFileSync>) => {
      if (
        fault.receipt &&
        String(args[0]).endsWith('receipts.jsonl') &&
        String(args[1]).includes('"type":"' + fault.receipt + '"')
      ) {
        fault.receipt = ''
        throw Object.assign(new Error('receipt write failed'), { code: 'EIO' })
      }
      fs.appendFileSync(...args)
    },
  }
})
vi.mock(import('@host/platform'), async (original) => {
  const platform = await original()
  return {
    ...platform,
    writeJsonAtomic: (...args: Parameters<typeof platform.writeJsonAtomic>) => {
      if (args[0] === fault.file) {
        fault.file = ''
        throw Object.assign(new Error('snapshot write failed'), { code: 'EIO' })
      }
      platform.writeJsonAtomic(...args)
    },
  }
})
const cleanup: Array<() => void> = []
afterEach(() => {
  fault.file = ''
  fault.receipt = ''
  while (cleanup.length) cleanup.pop()!()
})

const lead = 'coordinator'
const request = { task_id: 't', owner: 'beta', brief: 'take ownership', request_id: 'assign-t' }
const publicBrief = {
  to: ['@beta'],
  text: '@beta take ownership',
  kind: 'brief',
  task_id: 't',
  thread_id: 'th',
  request_id: request.request_id,
}
const close = { to: [], text: '[done] complete', request_id: 'finish' }

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'swarmbeat-publication-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'board')
  const config = { dir, workspaceRoot: root, swarmId: 'publication' }
  const read = (file: string) => readFileSync(join(dir, file), 'utf8')
  const write = (file: string, data: string) => writeFileSync(join(dir, file), data)
  const mounted = (readOnly = false) => {
    const b = new Board({ ...config, readOnly })
    cleanup.push(() => b.close())
    return b
  }
  const boot = () => {
    const deliveries: string[] = []
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: root,
      models: ['mock-fast'],
      onDeliverTurn: (m, d) => {
        if (m.name === 'beta') deliveries.push(d.text)
      },
    })
    const swarm = new SwarmOrchestrator({ ...config, adapter, maxLiveWorkers: 8 })
    cleanup.push(() => swarm.close())
    swarm.ensureCoordinator({ model: 'mock-fast' })
    const task = (op: string, payload: Record<string, unknown>, actor = lead) =>
      swarm.executeTool(actor, 'swarm', {
        action: 'task',
        task_op: op,
        payload: JSON.stringify(payload),
      })
    const post = (p: Record<string, unknown>) => swarm.executeTool(lead, 'post_message', p)
    const assign = () => task('assign', request)
    return { b: swarm.board, swarm, task, post, assign, deliveries }
  }
  const state = boot()
  for (const name of ['author', 'beta', 'reviewer']) {
    await state.swarm.executeTool(lead, 'swarm', {
      action: 'add',
      name,
      role: name === 'reviewer' ? 'verifier' : 'worker',
      brief: 'Inspect the file',
    })
  }
  state.deliveries.length = 0
  state.swarm.onTurnStart(lead)
  state.b.updateMemberMetadata('reviewer', { confinement: 'verified' })
  await state.task('create_thread', { id: 'th', title: 'Before' })
  await state.task('create', {
    thread_id: 'th',
    id: 't',
    title: 'Task',
    owner: 'author',
    reviewer_id: 'reviewer',
    review_policy: 'independent',
  })
  const failAssign = async () => {
    fault.file = join(dir, 'tasks.json')
    await expect(state.assign()).rejects.toThrow('snapshot write failed')
    expect(fault.file).toBe('')
    return state.b.head
  }
  const completeReview = async () => {
    const owner = state.b.tasks.getTask('t')!.owner!
    const proof = await state.swarm.executeTool(owner, 'post_message', {
      to: ['@reviewer'],
      text: '@reviewer Report ready',
      task_id: 't',
    })
    await state.task('submit', { task_id: 't', evidence: [{ seq: proof.seq }] }, owner)
    const current = state.b.tasks.getTask('t')!
    await state.task(
      'verdict',
      {
        task_id: 't',
        submission_id: current.active_submission_id,
        expected_revision: current.revision,
        assignment_version: current.assignment_version,
        decision: 'accepted',
        reason: 'Verified report',
      },
      'reviewer',
    )
  }
  return { ...state, boot, read, write, mounted, failAssign, completeReview }
}

it.each(['partial', 'unterminated'])(
  'preserves a verdict and the next committed event after a %s tail',
  async (mode) => {
    const { b, task, swarm, read, write, mounted } = await setup()
    await task('submit', { task_id: 't', evidence: [{ seq: 1 }] }, 'author')
    const current = b.tasks.getTask('t')!
    const file = 'events.jsonl'
    const before = read(file)
    await task(
      'verdict',
      {
        task_id: 't',
        submission_id: current.active_submission_id,
        expected_revision: current.revision,
        assignment_version: current.assignment_version,
        decision: 'accepted',
        reason: 'OK',
      },
      'reviewer',
    )
    const head = b.events.eventHead
    swarm.close()
    const full = read(file)
    const cut = mode === 'partial' ? full.slice(0, before.length + 43) : full.trimEnd()
    write(file, cut)
    const board = mounted()
    expect(board.events.eventHead).toBe(head)
    board.tasks.updateTask(lead, { task_id: 't', title: 'After' })
    board.close()
    expect(read(file).startsWith(cut + '\n')).toBe(true)
    const next = mounted()
    expect(next.tasks.getTask('t')).toMatchObject({ title: 'After', state: 'done' })
    expect(
      next.events
        .all()
        .filter((e) => e.type === 'task_verdict')
        .map((e) => e.event_seq),
    ).toEqual([head])
    expect(next.events.eventHead).toBe(head + 1)
    expect(next.events.incomplete).toBe(mode === 'partial')
    next.close()
    write(
      file,
      read(file)
        .split('\n')
        .filter((l) => !l.includes('"type":"task_verdict"'))
        .join('\n'),
    )
    expect(() => mounted()).toThrow(/verdict/)
  },
)

it.each(['assign', 'goal', 'thread'])(
  'reads the complete previous version of an interrupted %s update without writing',
  async (op) => {
    const { b, swarm, assign, mounted, write, read } = await setup()
    b.tasks.setGoal(lead, { title: 'Old' })
    const before = b.tasks.snapshot()
    const events = read('events.jsonl')
    if (op === 'assign') await assign()
    if (op === 'goal') b.tasks.setGoal(lead, { title: 'New' })
    if (op === 'thread') b.tasks.updateThread(lead, { id: 'th', title: 'After' })
    const committedEvents = read('events.jsonl')
    swarm.close()
    write('events.jsonl', events)
    const tasks = read('tasks.json')
    const ro = mounted(true)
    const { assign_requests, ...snapshot } = ro.tasks.snapshot()
    expect(snapshot).toEqual(before)
    expect(Object.keys(assign_requests ?? {})).toEqual([])
    expect(ro.posts().some((p) => p.request_id === request.request_id)).toBe(false)
    expect(read('events.jsonl')).toBe(events)
    expect(read('tasks.json')).toBe(tasks)
    ro.close()
    const writable = mounted()
    expect(read('events.jsonl')).toBe(committedEvents)
    expect(writable.tasks.version).toBe(before.version + 1)
    if (op === 'assign') expect(writable.tasks.getTask('t')?.owner).toBe('beta')
    if (op === 'goal') expect(writable.tasks.snapshot().goal?.title).toBe('New')
    if (op === 'thread') expect(writable.tasks.snapshot().threads[0]?.title).toBe('After')
  },
)

it.each([
  ['ordinary', 'dispatched'],
  ['assign', 'dispatched'],
  ['ordinary', 'notified'],
  ['assign', 'notified'],
] as const)(
  'restores %s delivery after %s without repeating acknowledged callbacks',
  async (op, boundary) => {
    const { post, assign, swarm, read, write, boot, b } = await setup()
    const msg = { to: ['@beta'], text: '@beta deliver this', request_id: 'ordinary' }
    b.transitionMember('beta', { type: 'park', since: b.head, mentionsOnly: true })
    if (op === 'assign') await assign()
    else await post(msg)
    const seq = b.head
    const log = read('receipts.jsonl')
    const lines = log.trimEnd().split('\n')
    const cut = lines.findLastIndex((s) => s.includes('"type":"' + boundary + '"'))
    expect(cut).toBeGreaterThan(0)
    swarm.close()
    write('receipts.jsonl', lines.slice(0, cut + 1).join('\n') + '\n')
    for (const first of [true, false]) {
      const next = boot()
      next.swarm.onTurnStart(lead)
      next.b.transitionMember('beta', { type: 'park', since: seq - 1, mentionsOnly: true })
      const seen: number[] = []
      next.b.onPost((m) => seen.push(m.seq))
      const retry = () => (op === 'assign' ? next.assign() : next.post(msg))
      await retry()
      await retry()
      if (first) await vi.waitFor(() => expect(next.deliveries).toHaveLength(1))
      expect(seen).toEqual(first && boundary === 'dispatched' ? [seq] : [])
      expect(next.b.deliveryDetail(seq).recipients[0]?.status).toBe('admitted')
      expect(next.b.head).toBe(seq)
      next.swarm.close()
    }
  },
)

it.each(['pending', 'dispatched'])(
  'recovers the original keyed post after %s EIO',
  async (receipt) => {
    const { b, post, swarm, boot } = await setup()
    const msg = { to: ['@beta'], text: '@beta deliver', request_id: 'post' }
    fault.receipt = receipt
    await expect(post(msg)).rejects.toThrow('receipt write failed')
    const seq = b.head
    swarm.close()
    const next = boot()
    next.swarm.onTurnStart(lead)
    next.b.transitionMember('beta', { type: 'park', since: seq - 1, mentionsOnly: true })
    const seen: number[] = []
    next.b.onPost((m) => seen.push(m.seq))
    await next.post(msg)
    await next.post(msg)
    await vi.waitFor(() => expect(next.deliveries).toHaveLength(1))
    expect(seen).toEqual([seq])
    expect(next.b.head).toBe(seq)
  },
)

it('reconstructs the unique finish event after an interrupted runtime commit', async () => {
  const { b, swarm, post, read, write, mounted, completeReview } = await setup()
  await completeReview()
  const before = read('events.jsonl')
  await post(close)
  const seq = b.head
  swarm.close()
  write('events.jsonl', before)
  expect(() => mounted(true)).toThrow(/lifecycle/)
  expect(read('events.jsonl')).toBe(before)
  for (let n = 0; n < 2; n++) {
    const board = mounted()
    expect(board.finished).toBe(true)
    expect(
      board.events
        .all()
        .filter((e) => e.type === 'swarm_finished')
        .map((e) => e.data['done_seq']),
    ).toEqual([seq])
    board.close()
  }
})

it('rejects finish recovery if the original closing post was lost', async () => {
  const { swarm, post, read, write, mounted, completeReview } = await setup()
  await completeReview()
  const events = read('events.jsonl')
  const posts = read('board.jsonl')
  await post(close)
  swarm.close()
  write('board.jsonl', posts)
  write('events.jsonl', events)
  expect(() => mounted()).toThrow(/lifecycle/)
  expect(read('events.jsonl')).toEqual(events)
})

it('keeps failed instructions out of evidence, task references, replay, counters and graph', async () => {
  const { b, failAssign, task, post, assign } = await setup()
  const original = b.status().members
  const graph = b.graph()
  const seq = await failAssign()
  expect(b.posts().some((p) => p.seq === seq)).toBe(false)
  expect(b.hasPostSeq(seq)).toBe(false)
  expect(b.graph()).toEqual(graph)
  expect(b.status().members).toEqual(original)
  await expect(task('submit', { task_id: 't', evidence: [{ seq }] }, 'author')).rejects.toThrow(
    /evidence/,
  )
  await expect(task('update', { task_id: 't', ref_seq: seq }, 'author')).rejects.toThrow(
    /reference/,
  )
  expect(() =>
    b.lookupRequestId({
      ...publicBrief,
      kind: 'brief',
      agent: lead,
      directed_brief: true,
      assign_ver: b.tasks.getTask('t')!.assignment_version,
    }),
  ).toThrow(/assignment brief not committed; retry via swarm task assign/i)
  await expect(post(publicBrief)).rejects.toMatchObject({
    diagnostic: { code: 'request_conflict', file: 'board' },
  })
  expect(b.tasks.getTask('t')).toMatchObject({ state: 'todo', owner: 'author' })
  await assign()
  expect(b.posts().filter((p) => p.seq === seq)).toHaveLength(1)
  expect(b.hasPostSeq(seq)).toBe(true)
  await task('assign', { ...request, owner: 'author', request_id: 'return' })
  expect(b.hasPostSeq(seq)).toBe(true)
})

it('does not convert a public brief into an assignment with the same request key', async () => {
  const { post, b, assign } = await setup()
  await post(publicBrief)
  await expect(assign()).rejects.toMatchObject({
    diagnostic: { code: 'request_conflict', file: 'board' },
  })
  expect(b.tasks.getTask('t')?.owner).toBe('author')
  expect(b.events.all().some((e) => e.type === 'task_assigned')).toBe(false)
})

it('persists late delivery separately from reading and keeps since paging strict', async () => {
  const { b, failAssign, post, assign, swarm, deliveries, mounted } = await setup()
  const seq = await failAssign()
  await post({ to: [], text: 'unrelated' })
  const cursor = b.head
  expect(b.read('beta', { since: seq - 1 }).messages.map((m) => m.seq)).toEqual([cursor])
  b.transitionMember('beta', { type: 'park', since: cursor, mentionsOnly: true })
  await assign()
  await assign()
  await vi.waitFor(() => expect(deliveries).toHaveLength(1))
  expect(deliveries[0]).toContain(request.brief)
  expect(b.deliveryDetail(seq).recipients[0]).toMatchObject({
    status: 'admitted',
    read_status: 'unread',
  })
  const guard = swarm.wake.park('beta', { since: cursor, mentionsOnly: true })
  expect(guard).toMatchObject({ blocked: true })
  expect('note' in guard && guard.note).toContain('since=' + String(seq - 1))
  swarm.close()
  const next = mounted()
  const missed = next.read('beta', { since: cursor })
  expect(missed.messages).toEqual([])
  expect(missed.missed_note).toContain('Unread #' + String(seq))
  next.read('beta', { seqs: [seq] })
  next.read('beta', { since: seq - 1, advance: false })
  expect(next.deliveryDetail(seq).recipients[0]?.read_status).toBe('unread')
  expect(next.read('beta', { since: seq - 1 }).messages[0]?.seq).toBe(seq)
  expect(next.member('beta')?.last_read_seq).toBe(cursor)
  next.close()
  expect(mounted().deliveryDetail(seq).recipients[0]?.read_status).toBe('read')
})

it('does not wake a reader with a deferred instruction from a previous round', async () => {
  const { b, swarm, post, failAssign, assign, deliveries, boot, completeReview } = await setup()
  const seq = await failAssign()
  await post({ to: [], text: 'unrelated' })
  b.read('beta', { since: seq - 1 })
  b.transitionMember('beta', { type: 'park', since: b.head, mentionsOnly: true })
  await assign()
  await vi.waitFor(() => expect(deliveries).toHaveLength(1))
  await completeReview()
  await post(close)
  await swarm.reopen()
  expect(swarm.wake.unreadMentions(b.member('beta')!).map((m) => m.seq)).not.toContain(seq)
  swarm.close()
  const next = boot()
  expect(next.swarm.wake.unreadMentions(next.b.member('beta')!).map((m) => m.seq)).not.toContain(
    seq,
  )
})

it.each(['lost marker', 'failed assignment'])(
  'requires effective delegation after reopen with a %s',
  async (reason) => {
    const { swarm, post, read, write, boot, b, failAssign, completeReview } = await setup()
    await completeReview()
    await post(close)
    await swarm.reopen()
    const marker = b.head
    const finish = { ...close, request_id: 'fresh' }
    await expect(post(finish)).rejects.toThrow(/Delegate/)
    if (reason === 'lost marker') {
      swarm.close()
      write('board.jsonl', read('board.jsonl').trimEnd().split('\n').slice(0, -1).join('\n') + '\n')
      const next = boot()
      next.swarm.onTurnStart(lead)
      expect(next.b.projectionSummary().round_start_seq).toBe(marker)
      await expect(next.post(finish)).rejects.toThrow(/Delegate/)
      expect(next.b.finished).toBe(false)
    } else {
      await failAssign()
      await post({ to: [], text: 'neutral' })
      b.read('beta', { since: marker })
      await expect(post(finish)).rejects.toThrow(/Delegate/)
      expect(b.finished).toBe(false)
    }
  },
)
