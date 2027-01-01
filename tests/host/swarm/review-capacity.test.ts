import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SwarmOrchestrator, type SwarmActionToolOutcome } from '@host/swarm'
import { ScriptedSwarmAdapter } from './scripted/adapter.ts'

async function setup(maxLiveWorkers = 2) {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'swarm-review-capacity-'))
  const dir = join(workspaceRoot, 'board')
  const adapter = new ScriptedSwarmAdapter({ swarmDir: dir, workspaceRoot })
  const swarm = new SwarmOrchestrator({
    adapter,
    dir,
    workspaceRoot,
    swarmId: 'review-capacity',
    maxLiveWorkers,
    getExecutorModelConfig: () => ({ provider: 'mock', model: 'mock-fast', effort: '' }),
  })
  onTestFinished(() => {
    swarm.close()
    rmSync(workspaceRoot, { recursive: true, force: true })
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'swarm_thread', {
    action: 'create',
    id: 'core',
    title: 'Core work',
  })
  const createTask = (task_id: string, review_policy: 'ordinary' | 'independent') =>
    swarm.executeTool('coordinator', 'swarm_task', {
      action: 'create',
      thread_id: 'core',
      task_id,
      title: task_id,
      review_policy,
    })
  const add = (name: string, role: 'worker' | 'verifier', n?: number) =>
    swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name,
      role,
      n,
      brief: role === 'worker' ? 'Implement changes' : 'Review evidence',
      workspace: 'inherit',
    })
  return { swarm, adapter, createTask, add }
}

function expectMissingRole(
  result: SwarmActionToolOutcome | undefined,
  role: 'worker' | 'verifier',
) {
  expect(result).toMatchObject({ ok: false, code: 'quota_exceeded' })
  if (!result || !('reason' in result)) throw new Error('Expected a quota denial with a reason')
  expect(result.reason).toMatch(role === 'worker' ? /\bworker\b/i : /\bverifier\b/i)
  return result.reason
}

it('allows two Workers to occupy both seats for ordinary tasks', async () => {
  const { swarm, createTask, add } = await setup()
  await createTask('feature', 'ordinary')
  expect(await add('builders', 'worker', 2)).toMatchObject({ ok: true })
  expect(swarm.board.liveWorkerCount()).toBe(2)
})

it.each([
  ['worker', 'verifier'],
  ['verifier', 'worker'],
] as const)('after adding a %s, preserves the last seat for a %s', async (first, missing) => {
  const { swarm, createTask, add } = await setup()
  await createTask('feature', 'independent')
  expect(await add('alpha', first)).toMatchObject({ ok: true })
  const head = swarm.board.head
  expectMissingRole(await add('beta', first), missing)
  expect(swarm.board.member('beta')).toBeNull()
  expect(swarm.board.head).toBe(head)
  expect(await add('beta', missing)).toMatchObject({ ok: true })
})

it('rejects a batch that would consume the Verifier seat before spawning either Worker', async () => {
  const { swarm, adapter, createTask, add } = await setup()
  await createTask('feature', 'independent')
  const create = vi.spyOn(adapter, 'createMember')
  expectMissingRole(await add('builders', 'worker', 2), 'verifier')
  expect(create).not.toHaveBeenCalled()
  expect(swarm.board.memberNames()).toEqual(['coordinator'])
})

it('lets one Worker and one Verifier cover multiple independent tasks', async () => {
  const { swarm, createTask, add } = await setup()
  const tasks = ['feature', 'tests']
  for (const id of tasks) await createTask(id, 'independent')
  expect(await add('builder', 'worker')).toMatchObject({ ok: true })
  expect(await add('checker', 'verifier')).toMatchObject({ ok: true })
  for (const task_id of tasks) {
    await swarm.executeTool('coordinator', 'swarm_task', {
      action: 'assign',
      task_id,
      owner: 'builder',
    })
    await swarm.executeTool('coordinator', 'swarm_task', {
      action: 'assign_reviewer',
      task_id,
      reviewer_id: 'checker',
    })
    expect(swarm.board.tasks.getTask(task_id)).toMatchObject({
      owner: 'builder',
      reviewer_id: 'checker',
      review_policy: 'independent',
    })
  }
})

it('keeps late independent review mandatory and suggests a handoff when both seats are full', async () => {
  const { swarm, createTask, add } = await setup()
  expect(await add('builders', 'worker', 2)).toMatchObject({ ok: true })
  await createTask('feature', 'independent')
  const denied = await add('checker', 'verifier')
  expect(swarm.board.tasks.getTask('feature')).toMatchObject({ review_policy: 'independent' })
  expect(swarm.board.liveWorkerCount()).toBe(2)
  const reason = expectMissingRole(denied, 'verifier')
  expect(reason).toMatch(/hand[ -]?off/i)
  expect(reason).toMatch(/retire/i)
})

it('counts a concurrent Worker reservation before the first member has finished starting', async () => {
  const { swarm, adapter, createTask, add } = await setup()
  await createTask('feature', 'independent')
  const gate = Promise.withResolvers<void>()
  const catalog = adapter.listModels()
  const lookup = vi.spyOn(swarm.adapter, 'listModels').mockImplementation(async () => {
    await gate.promise
    return catalog
  })
  const pending = Promise.all([add('left', 'worker'), add('right', 'worker')])
  try {
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2))
  } finally {
    gate.resolve()
  }
  const results = await pending
  expect(results.filter((result) => result['ok'])).toHaveLength(1)
  expectMissingRole(
    results.find((result) => !result['ok']),
    'verifier',
  )
  expect(await add('checker', 'verifier')).toMatchObject({ ok: true })
})

it('reports an infeasible one-seat review without discarding the declaration', async () => {
  const { swarm, createTask, add } = await setup(1)
  await createTask('one', 'independent')
  const reason = expectMissingRole(await add('author', 'worker'), 'verifier')
  expect(reason).toMatch(/two|2/i)
  expect(swarm.board.tasks.getTask('one')?.review_policy).toBe('independent')
  expect(swarm.board.liveWorkerCount()).toBe(0)
})

it('rechecks independent demand after asynchronous add planning', async () => {
  const { swarm, adapter, add, createTask } = await setup()
  await createTask('report', 'ordinary')
  await add('author', 'worker')
  const lookup = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const catalog = adapter.listModels()
  vi.spyOn(swarm.adapter, 'listModels').mockImplementationOnce(async () => {
    lookup.resolve()
    await release.promise
    return catalog
  })
  const addSecond = add('extra', 'worker')
  await lookup.promise
  try {
    await swarm.executeTool('coordinator', 'swarm_task', {
      action: 'update',
      task_id: 'report',
      review_policy: 'independent',
    })
  } finally {
    release.resolve()
  }
  expectMissingRole(await addSecond, 'verifier')
  expect(await add('inspector', 'verifier')).toMatchObject({ ok: true })
})

it('does not count a published reservation twice and releases it on start failure', async () => {
  const { swarm, add, createTask } = await setup()
  await createTask('report', 'independent')
  const creating = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.spyOn(swarm.adapter, 'createMember').mockImplementationOnce(async () => {
    creating.resolve()
    await release.promise
    throw new Error('host refused start')
  })
  const author = add('author', 'worker')
  await creating.promise
  try {
    expect(swarm.board.member('author')?.status).toBe('starting')
    expectMissingRole(await add('second', 'worker'), 'verifier')
    expect(await add('checker', 'verifier')).toMatchObject({ ok: true })
  } finally {
    release.resolve()
    await author
  }
  expect(swarm.board.liveWorkerCount()).toBe(1)
  expect(await add('replacement', 'worker')).toMatchObject({ ok: true })
})

it('recovers a full roster by one-way handoff, releases demand on acceptance and restores it on reopen', async () => {
  const { swarm, add, createTask } = await setup()
  const { board } = swarm
  const task = (
    task_id: string,
    action: string,
    props: Record<string, unknown>,
    actor = 'coordinator',
  ) => swarm.executeTool(actor, 'swarm_task', { action, task_id, ...props })
  const retire = (name: string) => {
    board.transitionMember(name, { type: 'park', since: board.head, mentionsOnly: true })
    swarm.acceptUserInput('user-retire', 'confirm retire @' + name)
    return swarm.executeTool('coordinator', 'swarm', { action: 'retire', name })
  }
  await add('alice', 'worker')
  await add('bob', 'worker')
  for (const [id, owner] of [
    ['report', 'alice'],
    ['checks', 'bob'],
  ] as const) {
    await createTask(id, 'independent')
    await task(id, 'assign', { owner })
  }
  const reason = expectMissingRole(await add('inspector', 'verifier'), 'verifier')
  expect(reason).toMatch(/alice.*report|report.*alice/)
  await expect(retire('alice')).rejects.toThrow(/report/)
  await task('report', 'assign', { owner: 'bob' })
  await retire('alice')
  expect(await add('inspector', 'verifier')).toMatchObject({ ok: true })
  board.updateMemberMetadata('inspector', { confinement: 'verified' })
  for (const id of ['report', 'checks']) {
    await task(id, 'assign_reviewer', { reviewer_id: 'inspector' })
    const proof = await swarm.executeTool('bob', 'post_message', {
      to: [],
      text: 'Rechecked ' + id,
    })
    const { submission, task: current } = await task(
      id,
      'submit',
      { evidence: [{ seq: proof.seq }] },
      'bob',
    )
    const args = {
      submission_id: submission!.id,
      decision: 'accepted',
      reason: 'verified',
      assignment_version: current!.assignment_version,
      expected_revision: current!.revision,
      request_id: 'accept-' + id,
    }
    await task(id, 'verdict', args, 'inspector')
    expect(await task(id, 'verdict', args, 'inspector')).toMatchObject({ duplicate: true })
  }
  expect(board.tasksSnapshot().verdicts).toHaveLength(2)
  await retire('inspector')
  expect(await add('extra', 'worker')).toMatchObject({ ok: true })
  await retire('extra')
  await task('report', 'reopen', {})
  expectMissingRole(await add('fourth', 'worker'), 'verifier')
  expect(board.memberNames().some((n) => board.member(n)?.killed)).toBe(false)
})
