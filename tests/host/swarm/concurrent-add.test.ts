import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './scripted/adapter.ts'

function setup(maxLiveWorkers = 4) {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'swarm-concurrent-add-'))
  const dir = join(workspaceRoot, 'board')
  const adapter = new ScriptedSwarmAdapter({ swarmDir: dir, workspaceRoot, models: ['mock-fast'] })
  const swarm = new SwarmOrchestrator({
    adapter,
    dir,
    maxLiveWorkers,
    swarmId: 'concurrent-add',
    workspaceRoot,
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
  expect(results).toContainEqual(expect.objectContaining({ ok: false, code: 'quota_exceeded' }))
  expect(swarm.board.liveWorkerCount()).toBe(2)
  expect(swarm.board.head).toBe(2)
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
  expect(prompt).toBe('@alpha check retries')
  expect(swarm.board.head).toBe(1)
})

it('does not acknowledge a pending mention when the worker posts a progress update', async () => {
  const { swarm, add } = setup()
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  swarm.onTurnStart('alpha')
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'post_message', { text: '@alpha use two retries' })
  await swarm.executeTool('alpha', 'post_message', { text: '[checkpoint] editing the retry loop' })

  expect(swarm.checkStop('alpha')).toMatchObject({
    allow: false,
    unread: [{ seq: 2, text: '@alpha use two retries' }],
  })
  expect(swarm.board.member('alpha')?.last_read_seq).toBe(1)
  expect(await swarm.executeTool('alpha', 'swarm_wait', { since: 3 })).toMatchObject({
    parked: false,
    blocked: true,
  })
  await swarm.executeTool('alpha', 'read_board', { since: 1 })
  expect(swarm.checkStop('alpha')).toEqual({ allow: true })
})

it('delivers corrections received while starting a fork once with its initial assignment', async () => {
  const { swarm, adapter, add } = setup()
  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  swarm.onTurnStart('alpha')
  adapter.recordCompletedTurn('alpha', [{ role: 'assistant', content: 'original limit is five' }])
  const create = adapter.createMember.bind(adapter)
  vi.spyOn(swarm.adapter, 'createMember').mockImplementationOnce(async (spec) => {
    const binding = create(spec)
    await swarm.executeTool('alpha', 'post_message', { text: '@helper use two retries' })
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
