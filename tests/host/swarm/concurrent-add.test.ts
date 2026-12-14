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
  vi.spyOn(swarm.adapter, 'createMember').mockImplementationOnce(async (spec) => {
    await spec.beforeActivate?.()
    atActivation.push(...swarm.board.posts().map((post) => post.text))
    return create(spec)
  })

  expect(await add('coordinator', 'alpha')).toMatchObject({ ok: true })
  expect(atActivation).toEqual(['@alpha check retries'])
  expect(swarm.board.head).toBe(1)
})
