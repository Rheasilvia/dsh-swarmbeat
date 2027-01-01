import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
})

function setup(history?: Record<string, unknown>, channels = true) {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'explicit-delivery-'))
  const dir = join(workspaceRoot, 'board')
  cleanup.push(() => rmSync(workspaceRoot, { recursive: true, force: true }))
  if (history) {
    mkdirSync(dir)
    const prior = new Board({ dir, workspaceRoot, swarmId: 'routing' })
    prior.addMember({ name: 'seed', role: 'worker' })
    prior.close()
    const runtime = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as Record<
      string,
      unknown
    >
    runtime['format_version'] = 1
    delete runtime['legacy_through_seq']
    writeFileSync(join(dir, 'runtime.json'), JSON.stringify(runtime))
    writeFileSync(join(dir, 'board.jsonl'), JSON.stringify(history) + '\n')
  }
  const adapter = new ScriptedSwarmAdapter({ workspaceRoot, swarmDir: dir })
  const swarm = new SwarmOrchestrator({ dir, workspaceRoot, adapter, swarmId: 'routing', channels })
  cleanup.push(() => swarm.close())
  const board = swarm.board
  function add(name: string, parent?: string, stopped = false) {
    board.addMember({
      name,
      role: name === 'coordinator' ? 'coordinator' : 'worker',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      boardToolsUnlocked: true,
      dsh_session_id: name + '-session',
      ...(parent ? { added_by: parent } : {}),
    })
    if (stopped) board.transitionMember(name, { type: 'stop', waitSince: board.head })
    else swarm.onTurnStart(name)
  }
  add('coordinator')
  add('lead', 'coordinator')
  const send = (agent: string, input: Record<string, unknown>) =>
    swarm.executeTool(agent, 'post_message', input)
  return { workspaceRoot, dir, swarm, board, add, send }
}

it('keeps the DSH lead label distinct from a real board member named lead', async () => {
  const { board, add, send } = setup()
  add('author', 'lead')
  await expect(send('author', { to: ['lead'], text: 'Ready' })).rejects.toThrow(/@coordinator/i)
  expect(board.head).toBe(0)
  for (const name of ['lead', 'coordinator']) {
    const posted = await send('author', { to: [`@${name}`], text: 'Ready' })
    expect(board.deliveryDetail(posted.seq).recipients.map((entry) => entry.recipient)).toEqual([
      name,
    ])
  }
})

it('delivers a report only to its exact recipient despite a list of stopped members in the text', async () => {
  const { board, add, send } = setup()
  const stopped = ['dev', 'dev-2', 'ops', 'qa', 'watch']
  for (const name of stopped) add(name, 'coordinator', true)
  const result = await send('lead', {
    to: ['@coordinator'],
    text: 'Checked @dev @dev-2 @ops @qa @watch @all.',
  })
  expect(board.deliveryDetail(result.seq).recipients.map((item) => item.recipient)).toEqual([
    'coordinator',
  ])
  expect(board.read('lead', { seqs: [result.seq] }).messages[0]).toMatchObject({
    mentions: ['coordinator'],
    addressed_members: ['coordinator'],
  })
  for (const name of stopped) {
    expect(board.member(name)?.status).toBe('stopped')
    expect(board.concerns(board.member(name), board.posts()[0])).toBe(false)
  }
})

it('stores an explicit empty route, accepts example addresses as prose and never expands later broadcasts', async () => {
  const { dir, board, add, send, swarm, workspaceRoot } = setup()
  await send('lead', { to: [], text: 'Examples @all @#main @worker @unknown' })
  await send('coordinator', { to: ['@all'], text: 'Active reviewers please check.' })
  add('late')
  expect(board.deliveryDetail(1).recipients).toEqual([])
  expect(board.concerns(board.member('lead'), board.posts()[1])).toBe(true)
  expect(board.concerns(board.member('late'), board.posts()[1])).toBe(false)
  expect(board.read('late', { member: 'late', direction: 'addressed' }).messages).toHaveLength(0)
  expect(board.graph().edges.some((e) => e.to === 'late')).toBe(false)
  expect(readFileSync(join(dir, 'board.jsonl'), 'utf8')).toContain('"route"')
  swarm.close()
  const reader = new Board({ dir, workspaceRoot, swarmId: 'routing', readOnly: true })
  cleanup.push(() => reader.close())
  expect(reader.read('lead', { seqs: [1] }).messages[0]?.addressed_members).toEqual([])
  expect(reader.read('lead', { seqs: [2] }).messages[0]?.addressed_members).toEqual(['lead'])
})

it('rejects missing, unknown and malformed selectors without consuming board sequence', async () => {
  const { board, send } = setup()
  for (const to of [
    undefined,
    null,
    'lead',
    ['lead'],
    ['@unknown'],
    ['group:unknown'],
    ['@#unknown'],
    ['@#main'],
    ['@dev extra'],
  ]) {
    await expect(send('coordinator', { text: '@lead', to })).rejects.toThrow(
      /to|target|recipient|unknown|channel/i,
    )
  }
  await expect(send('coordinator', { text: '@lead', request_id: 'absent' })).rejects.toThrow(
    /\bto\b/i,
  )
  expect(board.head).toBe(0)
})

it('includes normalized recipient intent in idempotency and does not redeliver a changed request', async () => {
  const { board, add, send } = setup()
  add('qa')
  const args = { request_id: 'check', text: 'Please check', to: ['@qa', '@lead'] }
  const result = await send('coordinator', args)
  expect(await send('coordinator', { ...args, to: ['@LEAD', '@qa', '@qa'] })).toMatchObject({
    seq: result.seq,
    duplicate: true,
  })
  await expect(send('coordinator', { ...args, to: ['@qa'] })).rejects.toThrow(/request_id|conflict/)
  expect(board.head).toBe(1)
})

it('accepts only a matching old committed request without to and keeps the original row', async () => {
  const text = '@lead legacy'
  const record = {
    seq: 1,
    time: '2026-12-27T08:00:00Z',
    agent: 'coordinator',
    text,
    request_id: 'legacy',
    request_hash: createHash('sha256')
      .update(JSON.stringify([text, false, null, null, null, null, null]))
      .digest('hex'),
  }
  const { dir, board, send } = setup(record)
  await expect(send('coordinator', { text, request_id: 'legacy' })).resolves.toMatchObject({
    seq: 1,
    duplicate: true,
  })
  await expect(send('coordinator', { text, request_id: 'other' })).rejects.toThrow(/\bto\b/)
  await expect(send('coordinator', { text, to: [], request_id: 'legacy' })).rejects.toThrow(
    /request_id|conflict/,
  )
  expect(readFileSync(join(dir, 'board.jsonl'), 'utf8')).toBe(JSON.stringify(record) + '\n')
  expect(board.head).toBe(1)
})

it('keeps unproven legacy addresses visible without activating a current member', () => {
  const { board } = setup({
    seq: 1,
    time: '2026-12-27T08:00:00Z',
    agent: 'coordinator',
    text: '@lead legacy @all',
  })
  const old = board.posts()[0]!
  expect(board.deliveryDetail(1).legacy).toBe(true)
  expect(board.decorateMessage(old).text).toContain('@lead')
  expect(board.concerns(board.member('lead'), old)).toBe(false)
  expect(board.concerns(board.member('lead'), old, { mentionsOnly: false })).toBe(false)
})

it('freezes exact and group addressing separately and suppresses offline broadcasts', async () => {
  const { board, add, send } = setup()
  add('dev')
  add('dev-2', 'coordinator', true)
  await send('coordinator', { to: ['@dev'], text: '@dev call' })
  expect(board.concerns(board.member('dev-2'), board.posts()[0])).toBe(false)
  const group = await send('coordinator', { to: ['group:dev'], text: 'Review' })
  expect(group.suppressed).toEqual(['dev-2'])
  expect(board.deliveryDetail(group.seq).recipients).toMatchObject([
    { recipient: 'dev-2', status: 'suppressed', reason: 'broadcast' },
  ])
  expect(board.concerns(board.member('dev-2'), board.posts()[1])).toBe(false)
  expect(await send('coordinator', { to: ['@all'], text: 'Group' })).toMatchObject({
    suppressed: ['dev-2'],
  })
  expect(board.member('dev-2')?.status).toBe('stopped')
})

it('keeps denied requests suppressed after a later activation and across an explicit reopen', async () => {
  const { board, add, send } = setup()
  add('other', 'coordinator', true)
  const result = await send('lead', { to: ['@other'], text: 'Question' })
  expect(result.suppressed).toEqual(['other'])
  expect(board.deliveryDetail(result.seq).recipients[0]?.reason).toBe('no_current_collaboration')
  board.transitionMember('other', { type: 'start_turn' })
  expect(board.concerns(board.member('other'), board.posts()[0])).toBe(false)
  add('child', 'lead', true)
  const valid = await send('lead', { to: ['@child'], text: 'Please continue' })
  expect(valid.suppressed).toBeUndefined()
  board.setFinished(true)
  board.setFinished(false)
  await board.postSystem('[reopened] New round')
  board.transitionMember('child', { type: 'stop', waitSince: board.head })
  const current = await board.append({ agent: 'lead', to: ['@child'], text: 'Old relationship' })
  expect(board.deliveryDetail(current.seq).recipients[0]).toMatchObject({
    status: 'suppressed',
    reason: 'no_current_collaboration',
  })
  expect(board.concerns(board.member('child'), board.posts()[valid.seq - 1])).toBe(false)
})

it('routes generated assignment text to its actual new owner', async () => {
  const { board, swarm } = setup()
  await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    name: 'owner',
    workspace: 'inherit',
    brief: '@lead wrote this example',
  })
  const brief = board.posts().find((p) => p.directed_brief)
  expect(brief).toBeDefined()
  expect(board.deliveryDetail(brief!.seq).recipients.map((r) => r.recipient)).toEqual(['owner'])
})

it('does not close a round on a directed done, or silently close a conflicting completion', async () => {
  const { board, send } = setup()
  await send('coordinator', { to: ['@lead'], text: '[done] Check the result again' })
  expect(board.finished).toBe(false)
  await expect(
    send('coordinator', { to: [], text: '[done] @lead please recheck' }),
  ).rejects.toThrow(/done/i)
  expect(board.finished).toBe(false)
})

it('rejects a channel recipient on a board reopened with channels disabled before committing', async () => {
  const { board, send } = setup(undefined, false)
  await board.createChannel({ name: 'ops', topic: 'Rollout', by: 'coordinator' })
  await board.subscribe({ name: 'lead', channel: 'ops', by: 'coordinator' })
  const head = board.head
  await expect(send('coordinator', { to: [' @#OPS '], text: 'Check' })).rejects.toThrow(
    /channels are disabled/,
  )
  expect(board.head).toBe(head)
  await expect(send('coordinator', { to: [], text: 'Notes on @#ops' })).resolves.toMatchObject({
    ok: true,
  })
})

it('freezes a channel audience before subscription changes and protects stopped members', async () => {
  const { board, send, add } = setup()
  add('dev', 'coordinator', true)
  await board.createChannel({ name: 'ops', topic: 'Ops', by: 'coordinator' })
  for (const name of ['lead', 'dev'])
    await board.subscribe({ name, channel: 'ops', by: 'coordinator' })
  const result = await send('coordinator', { to: ['@#ops'], text: 'check' })
  expect(result.suppressed).toEqual(['dev'])
  expect(board.member('dev')?.status).toBe('stopped')
  await board.unsubscribe({ name: 'lead', channel: 'ops', by: 'coordinator' })
  add('after')
  await board.subscribe({ name: 'after', channel: 'ops', by: 'coordinator' })
  const message = board.read('coordinator', { seqs: [result.seq] }).messages[0]
  expect(message?.addressed_members).toEqual(['lead', 'dev'])
  expect(board.concerns(board.member('lead'), message)).toBe(true)
  expect(board.concerns(board.member('after'), message)).toBe(false)
})

it('never adds a turn when an explicit group has no other recipients', async () => {
  const { board, swarm, send, add } = setup()
  add('dev-1', 'lead')
  board.transitionMember('coordinator', { type: 'park', since: board.head, mentionsOnly: true })
  await send('dev-1', { to: ['group:dev'], text: 'Self report' })
  expect(swarm.checkStop('dev-1')).toEqual({ allow: true })
})

it('requires a single peer for direct parent recovery even when both targets helped this round', async () => {
  const { board, send, add } = setup()
  add('helper-a', 'lead', true)
  add('helper-b', 'lead', true)
  expect(await send('lead', { to: ['@helper-b', '@helper-a'], text: 'Both' })).toMatchObject({
    suppressed: ['helper-a', 'helper-b'],
  })
  for (const name of ['helper-a', 'helper-b']) {
    expect(board.member(name)?.status).toBe('stopped')
    expect(board.concerns(board.member(name), board.posts()[0])).toBe(false)
  }
  expect((await send('lead', { to: ['@helper-a'], text: 'Only A' })).suppressed).toBeUndefined()
  expect(board.member('helper-b')?.status).toBe('stopped')
})

it('does not grant recovery from a monitor quoting a stall tag or posting without board evidence', async () => {
  vi.useFakeTimers()
  cleanup.push(() => vi.useRealTimers())
  const { board, send, add, swarm } = setup()
  board.addMember({
    name: 'monitor',
    role: 'monitor',
    status: 'working',
    phase: 'running',
    wake_mode: 'working',
    boardToolsUnlocked: true,
  })
  swarm.onTurnStart('monitor')
  add('helper', 'coordinator')
  await swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode: 'active' })
  await expect(send('monitor', { to: ['@helper'], text: '[stall] check this' })).rejects.toThrow(
    /cite/,
  )
  await send('coordinator', { to: ['@helper'], text: 'A live task' })
  board.transitionMember('helper', { type: 'stop', waitSince: board.head })
  for (const name of ['coordinator', 'lead', 'monitor']) {
    board.transitionMember(name, { type: 'park', since: board.head, mentionsOnly: true })
  }
  await vi.advanceTimersByTimeAsync(30_000)
  swarm.onTurnStart('monitor')
  await expect(
    send('monitor', { to: ['@helper'], text: 'The example in #1 says "[stall]"' }),
  ).rejects.toThrow(/stall/i)
  expect(board.member('helper')?.status).toBe('stopped')
  const allowed = await send('monitor', { to: ['@helper'], text: '[stall] #1 needs a decision' })
  expect(allowed.suppressed).toBeUndefined()
  expect(board.posts().at(-1)?.route?.targets).toEqual([{ member: 'helper', authority: 'monitor' }])
})

it('remounts self-addressed and board-only posts with empty audiences', async () => {
  const { board, swarm, dir, workspaceRoot } = setup()
  await board.append({ agent: 'lead', to: ['@lead'], text: 'Self report' })
  await board.append({ agent: 'lead', to: [], text: 'Board notice' })
  swarm.close()
  for (const readOnly of [true, false]) {
    const next = new Board({ dir, workspaceRoot, swarmId: 'routing', readOnly })
    cleanup.push(() => next.close())
    expect(next.posts().map((post) => post.route)).toEqual([
      { selectors: ['@lead'], targets: [] },
      { selectors: [], targets: [] },
    ])
  }
})

it('rejects new format routes with missing exact targets while retaining legitimately empty audiences', async () => {
  const { dir, board, send, swarm, workspaceRoot } = setup()
  await send('coordinator', { to: ['@lead'], text: 'Private request' })
  const row = board.posts()[0]!
  const file = board.boardFile
  swarm.close()
  writeFileSync(
    file,
    JSON.stringify({ ...row, route: { selectors: ['@lead'], targets: [] } }) + '\n',
  )
  expect(() => new Board({ dir, workspaceRoot, swarmId: 'routing', readOnly: true })).toThrow(
    /route/,
  )
})
