import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SwarmPromptVariant } from '@shared'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './scripted/adapter.ts'

function setup(
  maxLiveWorkers = 4,
  variant: SwarmPromptVariant = 'base',
  executorConfig?: { readonly provider: string; readonly model: string; readonly effort: string },
) {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'swarm-concurrent-add-'))
  const dir = join(workspaceRoot, 'board')
  const adapter = new ScriptedSwarmAdapter({ swarmDir: dir, workspaceRoot, models: ['mock-fast'] })
  const swarm = new SwarmOrchestrator({
    adapter,
    dir,
    maxLiveWorkers,
    swarmId: 'concurrent-add',
    workspaceRoot,
    variant,
    ...(executorConfig ? { getExecutorModelConfig: () => executorConfig } : {}),
  })
  onTestFinished(() => {
    swarm.close()
    rmSync(workspaceRoot, { recursive: true, force: true })
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  swarm.onTurnStart('coordinator')
  const add = (caller: string, name: string, extra: Readonly<Record<string, unknown>> = {}) =>
    swarm.executeTool(caller, 'swarm', { action: 'add', name, brief: 'check retries', ...extra })
  return { swarm, adapter, add }
}

it('grants the last worker slot to only one concurrent caller', async () => {
  const { swarm, add } = setup(2)
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  swarm.onTurnStart('alpha')

  const results = await Promise.all([add('alpha', 'left'), add('coordinator', 'right')])
  expect(results.filter((result) => result['ok'])).toHaveLength(1)
  const rejected = results.find((result) => !result['ok'])
  expect(rejected).toMatchObject({ ok: false, code: 'quota_exceeded' })
  expect(rejected?.['reason']).toMatch(/limit 2.*reuse.*retire.*handoff/i)
  expect(rejected?.['reason']).not.toMatch(/\bkill\b/i)
  expect(swarm.board.liveWorkerCount()).toBe(2)
  expect(swarm.board.head).toBe(2)
})

it('requires a task worker even for a simple goal and rejects the former solo action', async () => {
  const { swarm, add } = setup()
  const finish = () =>
    swarm.executeTool('coordinator', 'swarm', { action: 'finish', summary: 'Fixed typo' })
  await expect(finish()).rejects.toThrow(/unknown swarm action/)
  expect(await add('coordinator', 'all')).toMatchObject({ ok: false })
  await expect(finish()).rejects.toThrow(/unknown swarm action/)
  expect(swarm.board.head).toBe(0)
  expect(swarm.board.finished).toBe(false)
  expect(await add('coordinator', 'editor')).toMatchObject({ ok: true })
  swarm.onTurnStart('coordinator')
  await expect(finish()).rejects.toThrow(/unknown swarm action/)
  await swarm.executeTool('coordinator', 'post_message', {
    to: [],
    text: '[done] Verified typo fix',
  })
  expect(swarm.board.finished).toBe(true)
})

it('excludes observers and allows closing after a task worker has been cleaned up', async () => {
  const { swarm, add } = setup()
  const close = () =>
    swarm.executeTool('coordinator', 'post_message', { to: [], text: '[done] Verified' })
  await add('coordinator', 'monitor')
  await add('coordinator', 'narrator')
  swarm.onTurnStart('coordinator')
  await expect(close()).rejects.toThrow(/task worker/)
  expect(swarm.board.head).toBe(2)
  expect(swarm.board.finished).toBe(false)
  await add('coordinator', 'author')
  swarm.acceptUserInput('user-kill', 'confirm kill @author')
  await swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: 'author' })
  await expect(close()).resolves.toMatchObject({ ok: true })
})

it('requires delegation again on reopen and allows reusing a stopped owner', async () => {
  const { swarm, add } = setup()
  await add('coordinator', 'owner')
  swarm.onTurnStart('coordinator')
  const post = (text: string, to: string[] = []) =>
    swarm.executeTool('coordinator', 'post_message', { to, text })
  await post('[done] First round')
  await swarm.reopen()
  await expect(post('[done] No assignment')).rejects.toThrow(/task worker/)
  expect(swarm.board.finished).toBe(false)
  await post('check the follow-up', ['@owner'])
  await vi.waitFor(() => expect(swarm.board.member('owner')?.last_nudged_seq).toBe(4))
  await expect(post('[done] Second round')).resolves.toMatchObject({ ok: true })
  expect(swarm.board.memberNames()).toEqual(['coordinator', 'owner'])
})

it('closes a team once, after pending assignments, on an unaddressed coordinator post', async () => {
  const { swarm, add } = setup()
  await add('coordinator', 'alpha')
  swarm.onTurnStart('coordinator')
  const post = (text: string, to: string[] = []) =>
    swarm.executeTool('coordinator', 'post_message', { to, text })
  await swarm.executeTool('coordinator', 'swarm', {
    action: 'channel',
    op: 'create',
    channel: 'api',
  })
  await post('[done] @#api check the change', ['@#api'])
  expect(swarm.board.finished).toBe(false)
  const pending = add('coordinator', 'beta')
  await expect(post('[done] Too early')).rejects.toThrow(/adding/)
  await expect(pending).resolves.toMatchObject({ ok: true })
  const late = () => add('coordinator', 'late')
  const closed = await Promise.allSettled([
    post('[done] Checked'),
    post('[done] Duplicate'),
    late(),
  ])
  expect(closed[0].status).toBe('fulfilled')
  expect(closed[1].status).toBe('rejected')
  expect(closed[2]).toMatchObject({
    status: 'fulfilled',
    value: { ok: false, code: 'invalid_request' },
  })
  await expect(late()).rejects.toThrow(/finished.*\/swarmit/i)
  expect(swarm.board.finished).toBe(true)
  expect(swarm.board.posts().filter((entry) => entry.text.startsWith('[done]'))).toMatchObject([
    { text: '[done] @#api check the change' },
    { text: '[done] Checked' },
  ])
})

it('preserves one worker, its ownership and its brief when callers compete for a name', async () => {
  const { swarm, adapter, add } = setup()
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  swarm.onTurnStart('alpha')

  const results = await Promise.all([add('alpha', 'left'), add('coordinator', 'left')])
  expect(results.filter((result) => result['ok'])).toHaveLength(1)
  expect(results).toContainEqual(expect.objectContaining({ ok: false, code: 'invalid_request' }))
  const session = adapter.getConversationsSnapshot()['left']!
  const caller = results[0]?.['ok'] ? 'alpha' : 'coordinator'
  expect(swarm.board.member('left')).toMatchObject({
    added_by: caller,
    conversation_id: session.id,
  })
  expect(swarm.board.posts().filter((post) => post.text.includes('@left'))).toEqual([
    expect.objectContaining({ agent: caller, text: '@left check retries' }),
  ])
})

it('publishes the cold brief once before a host starts the first turn during creation', async () => {
  const { swarm, adapter, add } = setup()
  const create = adapter.createMember.bind(adapter)
  const atActivation: string[] = []
  let prompt: string | undefined
  vi.spyOn(swarm.adapter, 'createMember').mockImplementationOnce(async (spec) => {
    prompt = await spec.beforeActivate?.()
    atActivation.push(...swarm.board.posts().map((post) => post.text))
    return create(spec)
  })

  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  expect(atActivation).toEqual(['@alpha check retries'])
  expect(prompt).toBe(
    '[board] From @coordinator. Reply address for this assignment: post_message.to=["@coordinator"].\n\n@alpha check retries',
  )
  expect(swarm.board.head).toBe(1)
})

it('uses the real board owner for helper replies even if the host calls the root lead', async () => {
  const { swarm, adapter, add } = setup()
  const create = adapter.createMember.bind(adapter)
  const prompts = new Map<string, string | undefined>()
  vi.spyOn(swarm.adapter, 'createMember').mockImplementation(async (spec) => {
    prompts.set(spec.name, await spec.beforeActivate?.())
    return create(spec)
  })
  await add('coordinator', 'lead')
  swarm.onTurnStart('lead')
  await add('lead', 'helper')
  await add('coordinator', 'inspector', { role: 'verifier' })
  expect(prompts.get('lead')).toContain('post_message.to=["@coordinator"]')
  expect(prompts.get('helper')).toContain(
    'From @lead. Reply address for this assignment: post_message.to=["@lead"]',
  )
  expect(prompts.get('inspector')).toContain('post_message.to=["@coordinator"]')
  expect(swarm.board.posts().map((p) => p.text)).toEqual([
    '@lead check retries',
    '@helper check retries',
    '@inspector check retries',
  ])
})

it('isolates initial references across cold activation, failed forks, retries and competing adds', async () => {
  const { swarm, adapter, add } = setup()
  const create = adapter.createMember.bind(adapter)
  vi.spyOn(swarm.adapter, 'createMember').mockImplementationOnce(async (spec) => {
    await spec.beforeActivate?.()
    expect(swarm.board.member('author')).toMatchObject({ task_id: 'source' })
    return create(spec)
  })
  expect(await add('coordinator', 'author', { task_id: 'source' })).toMatchObject({ ok: true })
  swarm.onTurnStart('author')
  adapter.recordCompletedTurn('author', [{ role: 'assistant', content: 'ready' }])
  vi.spyOn(swarm.adapter, 'deliverTurn').mockRejectedValueOnce(new Error('offline'))
  expect(await add('coordinator', 'helper', { fork: 'author', task_id: 'failed' })).toMatchObject({
    ok: false,
  })
  expect(swarm.board.member('helper')).toBeNull()
  expect(await add('coordinator', 'helper', { fork: 'author', thread_id: 'retry' })).toMatchObject({
    ok: true,
  })
  expect(swarm.board.member('helper')).not.toHaveProperty('task_id')
  const [first, second] = await Promise.all(
    ['x', 'y'].map((task_id) => add('coordinator', 'same', { task_id })),
  )
  expect([first, second].filter((result) => result?.['ok'])).toHaveLength(1)
  expect(swarm.board.member('same')?.task_id).toBe(first?.['ok'] ? 'x' : 'y')
  expect(swarm.board.projectionSummary().members.find((m) => m.name === 'helper')).toMatchObject({
    thread_id: 'retry',
  })
  expect(swarm.board.tasksSnapshot().tasks).toEqual([])
})

it('does not acknowledge a pending mention when the worker posts a progress update', async () => {
  const { swarm, add } = setup()
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  swarm.onTurnStart('alpha')
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'post_message', {
    to: ['@alpha'],
    text: '@alpha use two retries',
  })
  await swarm.executeTool('alpha', 'post_message', {
    to: [],
    text: '[checkpoint] editing the retry loop',
  })

  const stop = swarm.checkStop('alpha')
  expect(stop).toMatchObject({
    allow: false,
    unread: [{ seq: 2, text: '@alpha use two retries' }],
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)
  const wait = await swarm.executeTool('alpha', 'swarm_wait', { since: 3 })
  expect(wait).toMatchObject({ parked: false, blocked: true })
  if (stop.allow) throw new Error('expected a park guard')
  expect(stop.note).toContain('since=1')
  if (wait.parked || !wait.blocked) throw new Error('expected blocked wait result')
  expect(wait.note).toContain('since=1')
  const page = await swarm.executeTool('alpha', 'read_board', { since: 1 })
  if ('status' in page) throw new Error('expected board messages page')
  expect(page.messages).toContainEqual(
    expect.objectContaining({ seq: 2, text: '@alpha use two retries' }),
  )
  expect(swarm.checkStop('alpha')).toEqual({ allow: true })
})

it('keeps a pending correction when a rejected assignment is retried by name', async () => {
  const { swarm, adapter, add } = setup()
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  swarm.onTurnStart('alpha')
  adapter.recordCompletedTurn('alpha', [{ role: 'assistant', content: 'original limit is five' }])
  const create = adapter.createMember.bind(adapter)
  vi.spyOn(swarm.adapter, 'createMember').mockImplementationOnce(async (spec) => {
    const binding = create(spec)
    await swarm.executeTool('alpha', 'post_message', {
      to: ['@helper'],
      text: '@helper use only two',
    })
    return binding
  })
  vi.spyOn(swarm.adapter, 'deliverTurn').mockRejectedValueOnce(new Error('offline'))
  expect(await add('coordinator', 'helper', { fork: 'alpha' })).toMatchObject({ ok: false })
  expect(await add('coordinator', 'helper', { fork: 'alpha' })).toMatchObject({ ok: true })
  const child = adapter.getConversationsSnapshot()['helper']!
  const prompt = child.messages
    .slice(child.fork?.atMessage)
    .map((msg) => msg.content)
    .join(' ')
  expect(prompt.match(/@helper use only two/g)).toHaveLength(1)
  expect(prompt.match(/@helper check retries/g)).toHaveLength(1)
  expect(swarm.board.member('helper')?.last_read_seq).toBe(4)
})

it('delivers corrections received while starting a fork once with its initial assignment', async () => {
  const { swarm, adapter, add } = setup()
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  swarm.onTurnStart('alpha')
  adapter.recordCompletedTurn('alpha', [{ role: 'assistant', content: 'original limit is five' }])
  const create = adapter.createMember.bind(adapter)
  vi.spyOn(swarm.adapter, 'createMember').mockImplementationOnce(async (spec) => {
    const binding = create(spec)
    await swarm.executeTool('alpha', 'post_message', {
      to: ['@helper'],
      text: '@helper use two retries',
    })
    return binding
  })

  expect(await add('coordinator', 'helper', { fork: 'alpha' })).toMatchObject({ ok: true })
  const child = adapter.getConversationsSnapshot()['helper']!
  const inputs = child.messages
    .slice(child.fork?.atMessage)
    .filter((message) => message.role === 'user')
  expect(inputs).toHaveLength(1)
  expect(inputs[0]?.content.match(/@helper use two retries/g)).toHaveLength(1)
  expect(inputs[0]?.content.match(/@helper check retries/g)).toHaveLength(1)
  expect(swarm.board.member('helper')?.last_read_seq).toBe(3)
  swarm.onTurnStart('helper')
  expect(swarm.checkStop('helper')).toEqual({ allow: true })
})

it('reports a rejected initial dispatch, releases all unstarted slots and retries only the missing work', async () => {
  const { swarm, adapter, add } = setup(4)
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  swarm.onTurnStart('alpha')
  adapter.recordCompletedTurn('alpha', [{ role: 'assistant', content: 'original limit is five' }])
  const deliver = adapter.deliverTurn.bind(adapter)
  let reject = true
  let readAtDispatch: number | undefined
  let retainedPath: string | undefined
  vi.spyOn(swarm.adapter, 'deliverTurn').mockImplementation(async (member, delivery) => {
    if (member.name === 'pair-2' && delivery.kind === 'assignment' && reject) {
      readAtDispatch = member.last_read_seq
      retainedPath = member.workspace?.path
      reject = false
      throw new Error('host refused the assignment')
    }
    await deliver(member, delivery)
  })

  const rejected = await add('coordinator', 'pair', {
    fork: 'alpha',
    n: 3,
    workspace: 'share',
    paths: ['.'],
  })
  expect(rejected).toEqual({
    ok: false,
    code: 'partial_failure',
    reason: `host refused the assignment; retained private workspaces for review: ${retainedPath!} (cannot confirm writer stopped)`,
    started: ['pair-1'],
    failed: ['pair-2'],
    unattempted: ['pair-3'],
  })
  expect(readAtDispatch).toBe(2)
  expect(retainedPath).toBeDefined()
  expect(existsSync(retainedPath!)).toBe(true)
  expect(swarm.board.member('pair-2')).toBeNull()
  expect(swarm.board.member('pair-3')).toBeNull()
  expect(adapter.getConversationsSnapshot()['pair-2']).toBeUndefined()
  expect(swarm.board.member('coordinator')?.board_tools_unlock_pending).toBe(true)
  for (const name of ['pair-2', 'pair-3']) {
    expect(
      await add('coordinator', name, { fork: 'alpha', workspace: 'share', paths: ['.'] }),
    ).toMatchObject({
      ok: true,
    })
  }
  expect(swarm.board.member('pair-2')!.workspace!.path).not.toBe(retainedPath)
  expect(existsSync(retainedPath!)).toBe(true)
  for (const name of ['pair-1', 'pair-2', 'pair-3']) {
    const child = adapter.getConversationsSnapshot()[name]!
    expect(
      child.messages.filter((msg) => msg.content.includes(`@${name} check retries`)),
    ).toHaveLength(1)
  }
  expect(swarm.board.liveWorkerCount()).toBe(4)
})

it('does not dispatch a worker killed while its session was being created', async () => {
  const { swarm, adapter, add } = setup()
  const create = adapter.createMember.bind(adapter)
  vi.spyOn(swarm.adapter, 'createMember').mockImplementationOnce(async (spec) => {
    const binding = create(spec)
    swarm.acceptUserInput('user-kill', 'confirm kill @' + spec.name)
    await swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: spec.name })
    return binding
  })
  const delivered: string[] = []
  vi.spyOn(swarm.adapter, 'deliverTurn').mockImplementation((member, delivery) => {
    if (delivery.kind === 'assignment') delivered.push(member.name)
  })

  expect(await add('coordinator', 'alpha')).toMatchObject({
    ok: false,
    code: 'partial_failure',
    started: [],
    failed: ['alpha'],
    unattempted: [],
  })
  expect(delivered).toEqual([])
  expect(swarm.board.member('alpha')?.killed).toBe(true)
  expect(swarm.board.posts().some((message) => message.text.includes('check retries'))).toBe(false)
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: false, code: 'invalid_request' })
  await expect(
    swarm.executeTool('coordinator', 'swarm', { action: 'finish', summary: 'Checked directly' }),
  ).rejects.toThrow(/unknown swarm action/)
  expect(swarm.board.finished).toBe(false)
  expect(await add('coordinator', 'replacement')).toMatchObject({ ok: true })
})

it.each([{ limit: 1 }, { since: 2 }, { seqs: [3] }])(
  'keeps a mention unread when a worker reads only a later checkpoint with %j',
  async (args) => {
    const { swarm, add } = setup()
    await add('coordinator', 'alpha')
    swarm.onTurnStart('alpha')
    swarm.onTurnStart('coordinator')
    await swarm.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha use two retries',
    })
    await swarm.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[checkpoint] reviewing',
    })

    const latest = await swarm.executeTool('alpha', 'read_board', args)
    expect(latest).toMatchObject({ messages: [{ seq: 3 }], tail_from_seq: 3 })
    expect(swarm.checkStop('alpha')).toMatchObject({ allow: false, unread: [{ seq: 2 }] })
    expect(await swarm.executeTool('alpha', 'swarm_wait', { since: 3 })).toMatchObject({
      parked: false,
      blocked: true,
    })

    const page = await swarm.executeTool('alpha', 'read_board', { since: 1 })
    expect(page).toMatchObject({ messages: [{ seq: 2 }, { seq: 3 }] })
    expect(await swarm.executeTool('alpha', 'swarm_wait', { since: 3 })).toMatchObject({
      parked: true,
    })
  },
)

it('points a sparse board read back to the first omitted mention without blocking on ordinary posts', async () => {
  const { swarm, add } = setup()
  await add('coordinator', 'alpha')
  swarm.onTurnStart('alpha')
  swarm.onTurnStart('coordinator')
  for (const [to, text] of [
    [[], 'progress'],
    [['@alpha'], 'check API'],
    [[], 'progress'],
    [['@all'], 'use v2'],
    [[], 'ready'],
  ] as const) {
    await swarm.executeTool('coordinator', 'post_message', { to, text })
  }

  const page = await swarm.executeTool('alpha', 'read_board', { seqs: [3, 6] })
  expect(page).toMatchObject({ messages: [{ seq: 3 }, { seq: 6 }], tail_from_seq: 6 })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)
  expect(swarm.board.member('alpha')?.last_nudged_seq).toBe(0)
  if ('status' in page) throw new Error('expected board messages page')
  expect(page.missed_note).toBe(
    'Unread #5 calls on you and is not on this page; more after it may too. Read on from it with since=4 until you reach the head before you swarm_wait.',
  )
  expect(page.note).toBe(page.missed_note)
  expect(swarm.checkStop('alpha')).toMatchObject({
    allow: false,
    unread: [{ seq: 5 }],
  })

  const jumpBlocked = await swarm.executeTool('alpha', 'read_board', { since: 4 })
  expect(jumpBlocked).toMatchObject({
    messages: [{ seq: 5 }, { seq: 6 }],
    missed_note: null,
  })
  expect(swarm.checkStop('alpha')).toEqual({ allow: true })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)

  const rest = await swarm.executeTool('alpha', 'read_board', { since: 2 })
  expect(rest).toMatchObject({
    messages: [{ seq: 3 }, { seq: 4 }, { seq: 5 }, { seq: 6 }],
    cut_note: null,
    missed_note: null,
    note: null,
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(6)
  expect(swarm.board.member('alpha')?.last_nudged_seq).toBe(6)
  expect(swarm.checkStop('alpha')).toEqual({ allow: true })
})

it('keeps channel mentions readable across filtered pages and subscription changes', async () => {
  const { swarm, add } = setup()
  const channel = (op: string) =>
    swarm.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op,
      channel: 'api',
      name: 'alpha',
    })
  await channel('create')
  await add('coordinator', 'alpha', { channels: ['api'] })
  swarm.onTurnStart('alpha')
  swarm.onTurnStart('coordinator')
  const post = (text: string) =>
    swarm.executeTool('coordinator', 'post_message', { to: ['@#api'], text, channel: 'api' })
  await post('@#api use two retries')
  await channel('unsubscribe')
  await post('@#api this is for current subscribers')
  await swarm.executeTool('coordinator', 'post_message', { to: [], text: 'progress' })

  const main = await swarm.executeTool('alpha', 'read_board', { channel: 'main' })
  expect(main).toMatchObject({ messages: [{ seq: 7 }], tail_from_seq: 7 })
  expect(swarm.checkStop('alpha')).toMatchObject({ allow: false, unread: [{ seq: 4 }] })

  await channel('subscribe')
  const page = await swarm.executeTool('alpha', 'read_board', { since: 3 })
  expect(page).toMatchObject({ messages: [{ seq: 4 }, { seq: 7 }], note: null })
  expect(swarm.checkStop('alpha')).toEqual({ allow: true })
})

it('does not address a kill confirmation to a numbered worker with the same base name', async () => {
  const { swarm, add } = setup()
  expect(await add('coordinator', 'team-1')).toMatchObject({ ok: true })
  swarm.onTurnStart('team-1')
  expect(await add('team-1', 'team')).toMatchObject({ ok: true })
  swarm.acceptUserInput('user-kill', 'confirm kill @team')
  expect(
    await swarm.executeTool('team-1', 'swarm', { action: 'kill', name: 'team' }),
  ).toMatchObject({
    ok: true,
    killed: ['team'],
  })
  expect(swarm.checkStop('team-1')).toEqual({ allow: true })
})

it('expands kill targets strictly for positive-integer group suffixes [1-9]\\d* and excludes -0 and -01', async () => {
  const { swarm, add } = setup(6)
  expect(await add('coordinator', 'fix-0')).toMatchObject({ ok: true })
  expect(await add('coordinator', 'fix-01')).toMatchObject({ ok: true })
  expect(await add('coordinator', 'fix', { n: 2 })).toMatchObject({ ok: true })
  expect(await add('coordinator', 'zero-0')).toMatchObject({ ok: true })

  await expect(
    swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: 'zero' }),
  ).rejects.toThrow('no swarm member named "zero"')
  expect(swarm.board.member('zero-0')?.killed).toBe(false)

  swarm.acceptUserInput('user-kill', 'confirm kill @fix-1 @fix-2')
  expect(
    await swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: 'fix' }),
  ).toMatchObject({
    ok: true,
    killed: ['fix-1', 'fix-2'],
  })
  expect(swarm.board.member('fix-0')?.killed).toBe(false)
  expect(swarm.board.member('fix-01')?.killed).toBe(false)
  expect(swarm.board.member('fix-1')?.killed).toBe(true)
  expect(swarm.board.member('fix-2')?.killed).toBe(true)

  swarm.acceptUserInput('user-kill', 'confirm kill @fix-0')
  expect(
    await swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: 'fix-0' }),
  ).toMatchObject({
    ok: true,
    killed: ['fix-0'],
  })
  expect(swarm.board.member('fix-0')?.killed).toBe(true)
})

it('flags skipped unread mentions on empty polling and filtered read_board calls', async () => {
  const { swarm, add } = setup()
  await add('coordinator', 'alpha')
  swarm.onTurnStart('alpha')
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'post_message', {
    to: ['@alpha'],
    text: '@alpha use two retries',
  })

  const expectedMissed =
    'Unread #2 calls on you and is not on this page; more after it may too. Read on from it with since=1 until you reach the head before you swarm_wait.'

  const skippedExactBoundary = await swarm.executeTool('alpha', 'read_board', { since: 2 })
  expect(skippedExactBoundary).toMatchObject({
    messages: [],
    tail_from_seq: 2,
    missed_note: expectedMissed,
    note: expectedMissed,
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)

  const emptyChannel = await swarm.executeTool('alpha', 'read_board', {
    channel: 'other',
    since: 1,
  })
  expect(emptyChannel).toMatchObject({
    messages: [],
    missed_note: expectedMissed,
    note: expectedMissed,
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)

  const emptySeqs = await swarm.executeTool('alpha', 'read_board', { seqs: [99] })
  expect(emptySeqs).toMatchObject({
    messages: [],
    missed_note: expectedMissed,
    note: expectedMissed,
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)

  await swarm.executeTool('alpha', 'post_message', { to: [], text: '[checkpoint] editing retries' })
  const skippedSelfHead = await swarm.executeTool('alpha', 'read_board', { since: 3 })
  expect(skippedSelfHead).toMatchObject({
    messages: [],
    tail_from_seq: 3,
    missed_note: expectedMissed,
    note: expectedMissed,
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)

  await swarm.executeTool('alpha', 'read_board', { since: 1 })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(3)
  expect(await swarm.executeTool('alpha', 'read_board', { since: 3 })).toMatchObject({
    messages: [],
    tail_from_seq: 3,
    note: null,
  })

  await swarm.executeTool('coordinator', 'post_message', { to: [], text: 'ordinary status update' })
  expect(await swarm.executeTool('alpha', 'read_board', { since: 4 })).toMatchObject({
    messages: [],
    tail_from_seq: 4,
    note: null,
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(3)
})

it('warns on post_message when earlier mentions are still unread', async () => {
  const { swarm, add } = setup()
  await add('coordinator', 'alpha')
  swarm.onTurnStart('alpha')
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'post_message', {
    to: ['@alpha'],
    text: '@alpha use two retries',
  })

  const skippedPost = await swarm.executeTool('alpha', 'post_message', {
    to: [],
    text: '[checkpoint] editing retries',
  })
  expect(skippedPost).toMatchObject({
    ok: true,
    seq: 3,
    warnings: ['Unread #2 calls on you. Call read_board with since=1 and no filters to catch up.'],
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)

  await swarm.executeTool('alpha', 'read_board', { since: 1 })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(3)

  const caughtUpPost = await swarm.executeTool('alpha', 'post_message', {
    to: [],
    text: '[checkpoint] caught up',
  })
  expect(caughtUpPost).toMatchObject({ ok: true, warnings: [] })

  await swarm.executeTool('coordinator', 'post_message', { to: [], text: 'ordinary status update' })
  const pastOrdinaryPost = await swarm.executeTool('alpha', 'post_message', {
    to: [],
    text: '[checkpoint] past ordinary post',
  })
  expect(pastOrdinaryPost).toMatchObject({ ok: true, warnings: [] })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(6)
})

it('serializes overlapping name reservations and quota across async listModels barriers and releases failed slots', async () => {
  const { swarm, add } = setup(3, 'base', { provider: 'mock', model: 'mock-fast', effort: '' })
  const gate = Promise.withResolvers<void>()
  let listCalls = 0
  const catalog = swarm.adapter.listModels()
  vi.spyOn(swarm.adapter, 'listModels').mockImplementation(async () => {
    listCalls += 1
    await gate.promise
    return catalog
  })

  const first = add('coordinator', 'team', { n: 2 })
  const second = add('coordinator', 'team-2')
  await vi.waitFor(() => expect(listCalls).toBe(2))
  gate.resolve()

  const [res1, res2] = await Promise.all([first, second])
  expect([res1['ok'], res2['ok']].filter(Boolean)).toHaveLength(1)
  const failed = res1['ok'] ? res2 : res1
  expect(failed).toMatchObject({ ok: false, code: 'invalid_request' })

  if (res1['ok']) {
    expect(await add('coordinator', 'team-3')).toMatchObject({ ok: true })
    expect(await add('coordinator', 'team-4')).toMatchObject({
      ok: false,
      code: 'quota_exceeded',
    })
  } else {
    expect(await add('coordinator', 'team-1')).toMatchObject({ ok: true })
    expect(await add('coordinator', 'team-3')).toMatchObject({ ok: true })
  }
  expect(swarm.board.liveWorkerCount()).toBe(3)
})

it('relaxes the task-assignment close guard only for variant sizing while keeping base and coordination guarded', async () => {
  for (const variant of ['base', 'coordination'] as const) {
    const { swarm } = setup(4, variant)
    await swarm.settleAfterTurn('coordinator')
    swarm.onTurnEnd('coordinator')
    await expect(
      swarm.executeTool('coordinator', 'post_message', { to: [], text: '[done] Completed solo' }),
    ).rejects.toThrow(/task worker/)
    expect(swarm.board.finished).toBe(false)
  }

  const { swarm, add } = setup(4, 'sizing')
  await swarm.settleAfterTurn('coordinator')
  swarm.onTurnEnd('coordinator')
  await swarm.executeTool('coordinator', 'post_message', {
    to: ['@all'],
    text: '[done] @all keep open when mentioning',
  })
  expect(swarm.board.finished).toBe(false)

  await expect(
    swarm.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] Fixed small issue directly',
    }),
  ).resolves.toMatchObject({ ok: true })
  expect(swarm.board.finished).toBe(true)

  await swarm.reopen()
  await add('coordinator', 'monitor')
  swarm.onTurnStart('coordinator')
  await expect(
    swarm.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] Reopened solo close',
    }),
  ).resolves.toMatchObject({ ok: true })
  expect(swarm.board.finished).toBe(true)
  expect(swarm.board.member('monitor')?.status).toBe('stopped')
})
