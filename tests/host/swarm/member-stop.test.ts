import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './scripted/adapter.ts'

const instruction = '@doc-worker 停止并唤醒 @verifier 进入等待状态'
const name = 'doc-worker'
const stop = { action: 'stop', name, instruction }

function setup() {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'swarm-stop-'))
  const dir = join(workspaceRoot, 'board')
  const delivered: string[] = []
  const adapter = Object.assign(
    new ScriptedSwarmAdapter({
      workspaceRoot,
      swarmDir: dir,
      onDeliverTurn: (worker) => {
        delivered.push(worker.name)
      },
    }),
    {
      memberTurn: vi.fn((): number | null => 6),
      interruptMember: vi.fn(async () => true),
      isMemberStopped: vi.fn(() => true),
    },
  )
  const release = vi.spyOn(adapter, 'stopMember')
  const open = () => new SwarmOrchestrator({ dir, workspaceRoot, swarmId: 'test-stop', adapter })
  const swarm = open()
  onTestFinished(() => {
    swarm.close()
    rmSync(workspaceRoot, { recursive: true, force: true })
  })
  const board = swarm.board
  for (const member of ['coordinator', name, 'verifier', 'doc-1', 'doc-2']) {
    board.addMember({
      name: member,
      role: member === 'coordinator' ? 'coordinator' : 'worker',
      ...(member === 'verifier' ? { duty: 'verifier' } : {}),
      status: member === 'verifier' ? 'stopped' : 'waiting',
      wake_mode: 'mentions',
      boardToolsUnlocked: true,
      dsh_session_id: member + '-session',
    })
  }
  swarm.onTurnStart('coordinator')
  const accept = (text: string) => swarm.acceptUserInput('user-action', text)
  const run = (args: Record<string, unknown>, who = 'coordinator') =>
    swarm.executeTool(who, 'swarm', args)
  const worker = board.member(name)!
  return { open, swarm, adapter, board, release, delivered, accept, run, worker }
}

it.each(['kill', 'retire'])(
  'rejects a model-selected %s before any permanent effect',
  async (action) => {
    const { board, worker, accept, run, release } = setup()
    const attempt = () =>
      run({
        action,
        name,
        reason: '用户明确要求停止',
      })
    await board.append({ agent: 'verifier', to: [], text: `confirm ${action} @doc-worker` })
    const head = board.head
    for (const text of [
      undefined,
      instruction,
      '请不要 confirm kill @doc-worker',
      '确认永久终止 @verifier',
      'yes',
      'confirm ' + action + ' @doc-worker and wait',
    ]) {
      if (text) accept(text)
      await expect(attempt()).rejects.toThrow(/confirm.*doc-worker/i)
    }
    expect(board.head).toBe(head)
    expect(worker.killed).toBe(false)
    expect(worker.retired).not.toBe(true)
    expect(release).not.toHaveBeenCalled()
  },
)

it.each([
  { action: 'stop', name },
  { action: 'stop', name, instruction, brief: 'restart' },
  { action: 'stop', name, instruction, reason: 'kill' },
  { action: 'interrupt', name, instruction, confirmed: true },
  { action: 'interrupt', instruction },
  { action: 'resume', name, instruction },
  { action: 'kill', name, instruction: 'confirm kill @doc-worker' },
  { action: 'kill', name, confirmed: true },
  { action: 'retire', name, brief: 'stop' },
  { action: 'retire', name, confirmation: 'yes' },
])('rejects a mismatched parameter set for $action before tool effects', async (args) => {
  const { accept, run, release, adapter, worker } = setup()
  accept(
    ['kill', 'retire'].includes(args.action)
      ? 'confirm ' + args.action + ' @doc-worker'
      : instruction,
  )
  await expect(run(args)).rejects.toThrow(/instruction|name|unrecognized|brief/i)
  expect(worker.killed).toBe(false)
  expect(worker.retired).not.toBe(true)
  expect(adapter.interruptMember).not.toHaveBeenCalled()
  expect(release).not.toHaveBeenCalled()
})

it.each(['kill', 'retire'])(
  'binds %s to the latest user, operation, member, session and turn',
  async (action) => {
    const { swarm, board, accept, run, adapter, release } = setup()
    const phrase = 'confirm ' + action + ' @doc-worker'
    const attempt = () => run({ action, name })
    accept(phrase)
    await expect(run({ action: action === 'kill' ? 'retire' : 'kill', name })).rejects.toThrow(
      /confirm/i,
    )
    accept(instruction)
    await expect(attempt()).rejects.toThrow(/confirm/i)
    accept(phrase)
    swarm.onTurnEnd('coordinator')
    swarm.onTurnStart('coordinator')
    await expect(attempt()).rejects.toThrow(/confirm/i)
    accept(phrase)
    adapter.memberTurn.mockReturnValue(7)
    await expect(attempt()).rejects.toThrow(/confirm|changed/i)
    accept(phrase)
    board.updateMemberMetadata(name, { dsh_session_id: 'replacement' })
    await expect(attempt()).rejects.toThrow(/confirm|changed/i)
    expect(release).not.toHaveBeenCalled()
    accept(action === 'kill' ? '确认永久终止 @doc-worker' : '确认永久退场 @doc-worker')
    await expect(attempt()).resolves.toMatchObject(
      action === 'kill' ? { killed: [name] } : { retired: true },
    )
    expect(release).toHaveBeenCalledTimes(1)
  },
)

it('authorizes a numbered group only as one complete list of concrete names', async () => {
  const { accept, run, release } = setup()
  const group = () => run({ action: 'kill', name: 'doc' })
  for (const text of ['confirm kill @doc', 'confirm kill @doc-1']) {
    accept(text)
    await expect(group()).rejects.toThrow(/confirm kill @doc-1 @doc-2/i)
  }
  expect(release).not.toHaveBeenCalled()
  accept('confirm kill @doc-1 @doc-2')
  await expect(group()).resolves.toMatchObject({ killed: ['doc-1', 'doc-2'] })
})

it.each(['waiting', 'working'])(
  'takes an explicitly named %s member offline without losing the session or waking others',
  async (status) => {
    const { swarm, worker, accept, run, board, adapter, release, delivered, open } = setup()
    if (status === 'working') swarm.onTurnStart(name)
    accept(instruction)
    const result = await run(stop)
    expect(result).toMatchObject({ ok: true, state: 'stopped', name })
    expect('note' in result && result.note).toContain('post_message to:["@doc-worker"]')
    expect(adapter.interruptMember).toHaveBeenCalledWith(
      worker,
      expect.objectContaining({ session: name + '-session', turn: 6, state: 'stopping' }),
    )
    expect(release).toHaveBeenCalledTimes(1)
    expect(worker).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
      paused: false,
      manual_pause: null,
      killed: false,
      dsh_session_id: name + '-session',
    })
    expect(board.head).toBe(0)
    expect(delivered).toEqual([])
    await expect(run(stop)).resolves.toMatchObject({ state: 'stopped' })
    expect(release).toHaveBeenCalledTimes(1)
    await swarm.executeTool('coordinator', 'post_message', { to: ['@verifier'], text: '只读待命' })
    await vi.waitFor(() => expect(delivered).toEqual(['verifier']))
    expect(worker.status).toBe('stopped')
    swarm.close()
    const reopened = open()
    try {
      expect(reopened.board.member(name)).toMatchObject({
        status: 'stopped',
        killed: false,
        dsh_session_id: name + '-session',
      })
      await reopened.executeTool('coordinator', 'post_message', {
        to: ['@doc-worker'],
        text: '[user] @doc-worker 继续',
      })
      await vi.waitFor(() => expect(delivered).toEqual(['verifier', name]))
    } finally {
      reopened.close()
    }
  },
)

it('rejects board text, a copied user order on another turn, replacement work and a later member turn', async () => {
  const { swarm, run, adapter, accept, release } = setup()
  await expect(run(stop)).rejects.toThrow(/latest user/i)
  accept(instruction)
  await expect(run(stop, 'verifier')).rejects.toThrow(/coordinator/i)
  await expect(run({ ...stop, instruction: '停止' })).rejects.toThrow(/latest user/i)
  await expect(run({ ...stop, brief: 'redo' })).rejects.toThrow()
  await expect(run({ ...stop, name: 'doc-1' })).rejects.toThrow(/named|target|mention/i)
  adapter.memberTurn.mockReturnValue(7)
  await expect(run(stop)).rejects.toThrow(/later task/i)
  swarm.onTurnEnd('coordinator')
  await expect(run(stop)).rejects.toThrow(/latest user/i)
  expect(adapter.interruptMember).not.toHaveBeenCalled()
  expect(release).not.toHaveBeenCalled()
})

it('does not convert manual pause to wakeable stop or allow automatic revival', async () => {
  const { run, accept, release, worker } = setup()
  accept(instruction)
  const result = await run({ ...stop, action: 'interrupt' })
  expect(result).toMatchObject({ ok: true, state: 'paused' })
  expect('note' in result && result.note).toMatch(/paused.*resume/i)
  accept(instruction)
  await expect(run(stop)).rejects.toThrow(/manual|resume/i)
  expect(worker.manual_pause?.state).toBe('paused')
  expect(release).not.toHaveBeenCalled()
})

it.each(['jobs', 'release', 'still-live'])(
  'leaves a protected unconfirmed stop on failed %s verification',
  async (reason) => {
    const { accept, run, adapter, release, worker, swarm, delivered } = setup()
    if (reason === 'jobs') adapter.interruptMember.mockResolvedValue(false)
    if (reason === 'release')
      release.mockImplementationOnce(() => {
        throw new Error('offline failed')
      })
    if (reason === 'still-live') adapter.isMemberStopped.mockReturnValue(false)
    accept(instruction)
    const result = await run(stop)
    expect(result).toMatchObject({
      ok: false,
      state: 'unconfirmed',
      code: 'stop_unconfirmed',
    })
    expect('reason' in result && result.reason).toMatch(/do not start another writer/i)
    expect(worker.manual_pause?.state).toBe('unconfirmed')
    expect(worker.killed).toBe(false)
    if (reason === 'jobs') expect(release).not.toHaveBeenCalled()
    await swarm.executeTool('coordinator', 'post_message', {
      to: ['@doc-worker'],
      text: 'do not wake',
    })
    expect(delivered).toEqual([])
  },
)

it('preserves the stop barrier while cancelling, and never detaches a later task', async () => {
  const { adapter, run, accept, worker, release } = setup()
  const pending = Promise.withResolvers<boolean>()
  adapter.interruptMember.mockReturnValueOnce(pending.promise)
  accept(instruction)
  const result = run(stop)
  expect(worker.manual_pause?.state).toBe('stopping')
  await expect(run({ action: 'resume', name })).rejects.toThrow(/pending/i)
  adapter.memberTurn.mockReturnValue(7)
  pending.resolve(true)
  await expect(result).resolves.toMatchObject({ state: 'unconfirmed' })
  expect(release).not.toHaveBeenCalled()
})
