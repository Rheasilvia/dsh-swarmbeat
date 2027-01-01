import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { RateLimiter } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './scripted/adapter.ts'

const wake = { source: { kind: 'agy-swarm/board-wake', form: 'notice' } }
const user = { source: { kind: 'user' } }

function setup(mounts = 1, status: 'waiting' | 'interrupted' | 'paused' = 'waiting') {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'verifier-revival-'))
  const dir = join(workspaceRoot, 'board')
  const turns: string[] = []
  const adapter = new ScriptedSwarmAdapter({
    workspaceRoot,
    swarmDir: dir,
    onDeliverTurn(member) {
      turns.push(member.name)
    },
  })
  const open = () => new SwarmOrchestrator({ dir, workspaceRoot, swarmId: 'revival', adapter })
  let swarm = open()
  onTestFinished(() => {
    swarm.close()
    rmSync(workspaceRoot, { recursive: true, force: true })
  })
  for (const name of ['coordinator', 'doc-worker', 'qa']) {
    swarm.board.addMember({
      name,
      role: name === 'coordinator' ? 'coordinator' : 'worker',
      ...(name === 'qa' ? { duty: 'verifier' } : {}),
      status: 'waiting',
      wake_mode: 'mentions',
      boardToolsUnlocked: true,
      dsh_session_id: name + '-session',
    })
  }
  if (status === 'interrupted') swarm.onTurnStart('qa')
  if (status === 'paused') swarm.board.transitionMember('qa', { type: 'pause_quota', waitSince: 0 })
  const remount = () => {
    swarm.close()
    swarm = open()
    return swarm
  }
  for (let i = 0; i < mounts; i++) remount()
  const board = swarm.board
  swarm.queueHostRestartRecoveryNotice()
  swarm.onTurnStart('coordinator')
  const notice = swarm.onPreStep('coordinator', {
    step: 1,
    messages: [{ source: { kind: 'hooks-claude-code' } }, wake],
  })
  const post = (extra: Record<string, unknown> = {}) =>
    swarm.executeTool('coordinator', 'post_message', {
      to: ['@qa'],
      kind: 'update',
      text: 'Stand by',
      ...extra,
    })
  return { swarm, board, turns, post, remount, notice: notice?.recoveryNoticeText }
}

async function assignReview(swarm: SwarmOrchestrator, task_id = 'docs') {
  const thread_id = 'thread-' + task_id
  swarm.board.tasks.createThread('coordinator', { id: thread_id, title: thread_id })
  await swarm.executeTool('coordinator', 'swarm_task', {
    action: 'create',
    task_id,
    thread_id,
    title: task_id,
    review_policy: 'independent',
    reviewer_id: 'qa',
  })
  await swarm.executeTool('coordinator', 'swarm_task', {
    action: 'assign',
    task_id,
    owner: 'doc-worker',
  })
  swarm.onTurnStart('doc-worker')
  const proof = await swarm.executeTool('doc-worker', 'post_message', {
    to: [],
    text: 'Updated ' + task_id,
  })
  return () =>
    swarm.executeTool('doc-worker', 'swarm_task', {
      action: 'submit',
      task_id,
      evidence: [{ seq: proof.seq }],
    })
}

async function statusText(instance: SwarmOrchestrator): Promise<string> {
  const result = await instance.executeTool('coordinator', 'swarm', { action: 'status' })
  if (!('text' in result)) throw new Error('Missing coordinator status')
  return result.text
}

it('uses current review eligibility in both the restart notice and status for a board wake', async () => {
  const { swarm, notice, remount } = setup()
  const expectRestricted = (text: string | undefined, pending: string) => {
    expect(text).toMatch(/board wake.*never repeat past standby requests/i)
    expect(text).toContain('Pending now: ' + pending + '.')
    expect(text).not.toMatch(/wake via post_message|directly via post_message to revive/i)
  }
  expect(notice).toContain('Previously waiting (now stopped): @doc-worker, @qa.')
  expectRestricted(notice, 'none')
  expectRestricted(await statusText(swarm), 'none')
  const submit = await assignReview(swarm)
  expectRestricted(await statusText(swarm), 'none')
  await submit()
  expectRestricted(await statusText(swarm), '@qa (1)')
  const reopened = remount()
  reopened.queueHostRestartRecoveryNotice()
  reopened.onTurnStart('coordinator')
  const first = reopened.onPreStep('coordinator', { step: 1, messages: [user, wake] })
  expectRestricted(first?.recoveryNoticeText, '@qa (1)')
  expectRestricted(await statusText(reopened), '@qa (1)')
  expect(
    reopened.onPreStep('coordinator', { step: 2, messages: [] })?.recoveryNoticeText,
  ).toBeUndefined()
  reopened.onTurnEnd('coordinator')
  reopened.onTurnStart('coordinator', { boardWake: true })
  reopened.queueHostRestartRecoveryNotice()
  const direct = reopened.onPreStep('coordinator', { step: 1, messages: [user] })
  expect(direct?.recoveryNoticeText).toContain('directly via post_message to revive')
  expect(await statusText(reopened)).toContain('wake via post_message')
})

it('rejects a standby revival of a stopped verifier in a mixed board turn after restart', async () => {
  const { board, turns, post } = setup()
  expect(board.mountRecovery.waiting).toContain('qa')
  expect(board.member('qa')?.status).toBe('stopped')
  const allow = vi.spyOn(RateLimiter.prototype, 'allow')
  onTestFinished(() => allow.mockRestore())
  await expect(post()).rejects.toThrow(/No matching pending review/)
  await expect(post({ to: ['@doc-worker', '@qa'], kind: 'review' })).rejects.toThrow(/@qa/)
  await expect(post({ text: '[user] @qa task approved', kind: 'brief' })).rejects.toThrow(/@qa/)
  expect(allow).not.toHaveBeenCalled()
  expect(board.head).toBe(0)
  expect(board.reservedFloor).toBe(0)
  expect(board.deliveryDetail(1).recipients).toEqual([])
  expect(turns).toEqual([])
})

it.each(['interrupted', 'paused'] as const)(
  'guards a formerly %s verifier now stopped',
  async (status) => {
    const { board, post } = setup(1, status)
    expect(board.mountRecovery[status]).toContain('qa')
    await expect(post()).rejects.toThrow(/No matching pending review/)
  },
)

it('keeps guarding later mixed turns after a second mount but clears the source for direct user turns', async () => {
  const { swarm, board, post, turns } = setup(2)
  expect(board.mountRecovery.waiting).toEqual([])
  for (const messages of [[wake], [user, wake]]) {
    swarm.onTurnEnd('coordinator')
    swarm.onTurnStart('coordinator')
    const notice = swarm.onPreStep('coordinator', { step: 1, messages })
    expect(notice?.recoveryNoticeText).toBeUndefined()
    swarm.onPreStep('coordinator', { step: 2, messages: [] })
    await expect(post()).rejects.toThrow(/No matching pending review/)
  }
  swarm.onTurnEnd('coordinator')
  swarm.onTurnStart('coordinator')
  swarm.onPreStep('coordinator', {
    step: 1,
    messages: [user, { source: { ...wake.source, form: 'snapshot' } }],
  })
  await expect(post()).resolves.toMatchObject({ ok: true })
  await vi.waitFor(() => expect(turns).toEqual(['qa']))
})

it('allows one retry after submission and deduplicates even after the verdict', async () => {
  const { swarm, board, turns, post } = setup(2)
  const submit = await assignReview(swarm)
  const request = { request_id: 'review', text: 'Check the update' }
  await expect(post(request)).rejects.toThrow(/No matching pending review/)
  const { task, submission } = await submit()
  expect(turns).toEqual([])
  const [first, retry] = await Promise.all([post(request), post(request)])
  expect(retry).toMatchObject({ duplicate: true, seq: first.seq })
  await vi.waitFor(() => expect(turns).toEqual(['qa']))
  await swarm.executeTool('qa', 'swarm_task', {
    action: 'verdict',
    task_id: 'docs',
    submission_id: submission!.id,
    expected_revision: task!.revision,
    assignment_version: task!.assignment_version,
    decision: 'returned',
    reason: 'Needs a changelog',
  })
  board.transitionMember('qa', { type: 'stop', waitSince: board.head })
  await expect(post(request)).resolves.toMatchObject({ duplicate: true, seq: first.seq })
  await expect(post()).rejects.toThrow(/No matching pending review/)
  expect(board.head).toBe(first.seq)
  expect(turns).toEqual(['qa'])
})

it('requires a matching task and thread, and an explicit task for multiple pending reviews', async () => {
  const { swarm, post, turns } = setup()
  const submit = await assignReview(swarm)
  const other = await assignReview(swarm, 'tests')
  await submit()
  await expect(post({ task_id: 'tests' })).rejects.toThrow(/No matching pending review/)
  await expect(post({ thread_id: 'thread-tests' })).rejects.toThrow(/No matching pending review/)
  await other()
  expect(await statusText(swarm)).toContain('Pending now: @qa (2).')
  await expect(post()).rejects.toThrow(/Multiple pending reviews.*task_id/)
  await expect(post({ thread_id: 'thread-tests' })).rejects.toThrow(/Multiple pending reviews/)
  await expect(post({ task_id: 'docs', thread_id: 'thread-tests' })).rejects.toThrow(/thread/)
  expect(turns).toEqual([])
  await expect(post({ task_id: 'docs', thread_id: 'thread-docs' })).resolves.toMatchObject({
    ok: true,
  })
  await vi.waitFor(() => expect(turns).toEqual(['qa']))
})

it('rechecks assignment eligibility inside the serialized append', async () => {
  const { swarm, board, post, turns } = setup()
  const submit = await assignReview(swarm)
  await submit()
  const pending = post({ task_id: 'docs' })
  board.tasks.updateTask('coordinator', { task_id: 'docs', reviewer_id: null })
  await expect(pending).rejects.toThrow(/No matching pending review/)
  expect(turns).toEqual([])
})

it('does not resurrect an already delivered pre-restart post on retry', async () => {
  const { board, post, remount, turns } = setup(0)
  const request = { request_id: 'old-standby' }
  const { seq } = await post(request)
  await vi.waitFor(() => expect(turns).toEqual(['qa']))
  board.markRead('qa', seq)
  const recovered = remount()
  recovered.onTurnStart('coordinator')
  recovered.onPreStep('coordinator', { step: 1, messages: [wake] })
  expect(recovered.board.member('qa')?.status).toBe('stopped')
  await expect(post(request)).resolves.toMatchObject({ seq, duplicate: true })
  await expect(post({ ...request, text: 'New request' })).rejects.toThrow(
    /different message intent/,
  )
  await expect(post()).rejects.toThrow(/No matching pending review/)
  expect(recovered.board.head).toBe(seq)
  expect(turns).toEqual(['qa'])
})

it('excludes a pending submission from an earlier swarm round', async () => {
  const { swarm, board, post, turns } = setup()
  const submit = await assignReview(swarm)
  await submit()
  board.setFinished()
  board.setFinished(false)
  expect(board.tasks.hasOpenObligationsForMember('qa').pendingReviews).toEqual(['docs'])
  await expect(post({ task_id: 'docs' })).rejects.toThrow(/No matching pending review/)
  expect(turns).toEqual([])
})

it('preserves explicit direct delivery to a stopped verifier via the /tell append path', async () => {
  const { board, turns } = setup()
  await board.append({
    agent: 'coordinator',
    to: ['@qa'],
    kind: 'update',
    text: '[user] @qa Stand by',
    skipSelfRead: true,
  })
  await vi.waitFor(() => expect(turns).toEqual(['qa']))
})

it('preserves suppression, board-only posts and direct worker delivery', async () => {
  const { board, post, turns } = setup()
  await expect(post({ to: ['@all'] })).resolves.toMatchObject({ suppressed: ['doc-worker', 'qa'] })
  await expect(post({ to: [], text: 'No work for @qa' })).resolves.toMatchObject({ ok: true })
  board.transitionMember('qa', {
    type: 'hold',
    pause: { id: 'pause', session: 'qa-session', turn: 1, state: 'paused', brief: '' },
  })
  await expect(post()).resolves.toMatchObject({ suppressed: ['qa'] })
  await expect(post({ to: ['@doc-worker'] })).resolves.toMatchObject({ ok: true })
  await vi.waitFor(() => expect(turns).toEqual(['doc-worker']))
})

it('leaves live quota recovery and fresh swarms unchanged', async () => {
  const live = setup()
  live.board.transitionMember('qa', { type: 'pause_quota', waitSince: 0 })
  await expect(live.post()).resolves.toMatchObject({ ok: true })
  await vi.waitFor(() => expect(live.turns).toEqual(['qa']))
  const fresh = setup(0)
  fresh.board.transitionMember('qa', { type: 'stop', waitSince: 0 })
  await expect(fresh.post()).resolves.toMatchObject({ ok: true })
  await vi.waitFor(() => expect(fresh.turns).toEqual(['qa']))
})
