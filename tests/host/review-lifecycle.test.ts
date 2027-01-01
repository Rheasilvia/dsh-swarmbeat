import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

async function setup(reviewer: string | null = 'inspector') {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'swarmbeat-review-'))
  const dir = join(workspaceRoot, 'board')
  const adapter = new ScriptedSwarmAdapter({ swarmDir: dir, workspaceRoot })
  const swarm = new SwarmOrchestrator({ dir, workspaceRoot, adapter, swarmId: 'review' })
  onTestFinished(() => {
    swarm.close()
    rmSync(workspaceRoot, { recursive: true, force: true })
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  const { board } = swarm
  const add = async (name: string, role: 'worker' | 'verifier') => {
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name,
      role,
      workspace: 'inherit',
      brief: 'Check report totals',
    })
    if (role === 'verifier') board.updateMemberMetadata(name, { confinement: 'verified' })
  }
  await add('author', 'worker')
  await add('inspector', 'verifier')
  swarm.onTurnStart('coordinator')
  await swarm.executeTool('coordinator', 'swarm_thread', {
    action: 'create',
    id: 'reports',
    title: 'Reports',
  })
  const task = (action: string, fields: Record<string, unknown>, actor = 'coordinator') =>
    swarm.executeTool(actor, 'swarm_task', { action, task_id: 'totals', ...fields })
  await task('create', {
    thread_id: 'reports',
    title: 'Check totals',
    review_policy: 'independent',
    acceptance: 'Daily totals match',
    reviewer_id: reviewer,
  })
  await task('assign', { owner: 'author' })
  const current = () => board.tasks.getTask('totals')!
  const proof = await swarm.executeTool('author', 'post_message', {
    to: ['@coordinator'],
    text: 'Daily and monthly totals match the source data',
    task_id: 'totals',
  })
  const evidence = [{ seq: proof.seq }]
  const submit = () => task('submit', { evidence }, current().owner!)
  const accept = (
    submission_id = current().active_submission_id,
    assignment_version = current().assignment_version,
  ) => {
    const record = current()
    return task(
      'verdict',
      {
        submission_id,
        decision: 'accepted',
        reason: 'Checked the totals',
        expected_revision: record.revision,
        assignment_version,
      },
      record.reviewer_id!,
    )
  }
  const retire = () => {
    board.transitionMember('inspector', { type: 'park', since: board.head, mentionsOnly: true })
    swarm.acceptUserInput('user-retire', 'confirm retire @inspector')
    return swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'inspector' })
  }
  return {
    adapter,
    board,
    add,
    task,
    current,
    evidence,
    submit,
    accept,
    retire,
    dir,
    workspaceRoot,
    swarm,
  }
}

it('requires an assigned Verifier before recording an independent submission', async () => {
  const { board, submit } = await setup(null)
  const before = board.tasksSnapshot()
  await expect(submit()).rejects.toThrow(/assign_reviewer|verifier|reviewer/i)
  expect(board.tasksSnapshot()).toEqual(before)
})

it('rejects update as a substitute for an independent submission even with evidence', async () => {
  const { board, task, evidence } = await setup()
  const before = board.tasksSnapshot()
  await expect(
    task('update', { state: 'review', summary: 'Ready to check', evidence }, 'author'),
  ).rejects.toThrow(/submit|submission/i)
  expect(board.tasksSnapshot()).toEqual(before)
})

it.each(['state', 'summary', 'evidence'] as const)(
  'rejects an independent update containing only the %s submission field',
  async (field) => {
    const { board, task, evidence } = await setup()
    const fields = { state: 'review', summary: 'Ready', evidence }
    const before = structuredClone(board.tasksSnapshot())
    await expect(task('update', { [field]: fields[field] }, 'author')).rejects.toThrow(
      /use submit/i,
    )
    expect(board.tasksSnapshot()).toEqual(before)
  },
)

it('rejects a stale assignment version for the active submission and accepts a corrected verdict', async () => {
  const { board, current, submit, accept } = await setup()
  const { id } = (await submit()).submission!
  const { assignment_version } = current()
  expect(assignment_version).toBeGreaterThan(1)
  const before = structuredClone(board.tasksSnapshot())
  await expect(accept(id, assignment_version - 1)).rejects.toThrow(/stale.*assignment_version/i)
  expect(board.tasksSnapshot()).toEqual(before)
  await accept()
  expect(current()).toMatchObject({ state: 'done', accepted_submission_id: id })
  expect(board.tasksSnapshot().verdicts).toMatchObject([
    { submission_id: id, assignment_version, decision: 'accepted' },
  ])
})

it('reports the next step for each pending independent task without posting completion', async () => {
  const { swarm, board, task } = await setup()
  await task('create', {
    task_id: 'orphan',
    thread_id: 'reports',
    title: 'Review sources',
    review_policy: 'independent',
  })
  const head = board.head
  await expect(
    swarm.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] Delivered',
    }),
  ).rejects.toThrow(/totals: @author must submit.*orphan: Coordinator must assign a live Worker/i)
  expect(board.head).toBe(head)
  expect(board.finished).toBe(false)
})

it.each([
  { change: 'owner', action: 'assign', fields: { owner: 'editor' } },
  { change: 'criteria', action: 'update', fields: { acceptance: 'Monthly totals match' } },
  { change: 'Verifier', action: 'assign_reviewer', fields: { reviewer_id: 'auditor' } },
])(
  'requires a fresh submission after changing the $change during review',
  async ({ change, action, fields }) => {
    const { board, add, task, current, submit, accept } = await setup()
    if (change === 'owner') await add('editor', 'worker')
    if (change === 'Verifier') await add('auditor', 'verifier')
    const original = (await submit()).submission!
    const version = current().assignment_version
    await task(action, fields)
    expect.soft(current()).toMatchObject({
      ...fields,
      state: 'in_progress',
      active_submission_id: null,
      accepted_submission_id: null,
    })
    expect(current().assignment_version).toBeGreaterThan(version)
    expect(board.tasks.getSubmission(original.id)).toEqual(original)
    const fresh = (await submit()).submission!
    expect(fresh.id).not.toBe(original.id)
    expect(fresh).toMatchObject({
      submitted_by: current().owner,
      assignment_version: current().assignment_version,
      acceptance: current().acceptance,
    })
    const before = board.tasksSnapshot()
    await expect(accept(original.id)).rejects.toThrow(/stale|submission|active/i)
    expect(board.tasksSnapshot()).toEqual(before)
    await accept()
    expect(current()).toMatchObject({ state: 'done', accepted_submission_id: fresh.id })
  },
)

it('clears the waiting reason when the owner submits and keeps it clear after acceptance', async () => {
  const { task, current, submit, accept } = await setup()
  await task('update', { state: 'waiting', waiting: { reason: 'Missing source data' } }, 'author')
  expect(current().waiting?.reason).toBe('Missing source data')
  await submit()
  expect.soft(current()).toMatchObject({ state: 'review', waiting: null })
  await accept()
  expect(current()).toMatchObject({ state: 'done', waiting: null })
})

it.each(['waiting', 'blocked'])(
  'prevents a %s update from releasing a pending Verifier',
  async (state) => {
    const { board, task, submit, retire } = await setup()
    await submit()
    const before = board.tasksSnapshot()
    await expect
      .soft(task('update', { state, waiting: { reason: 'More data' } }, 'author'))
      .rejects.toThrow(/review|verdict|submission/i)
    expect.soft(board.tasksSnapshot()).toEqual(before)
    await expect(retire()).rejects.toThrow(/review|pending|obligation/i)
    expect(board.member('inspector')?.retired).not.toBe(true)
  },
)

it.each(['assign_reviewer', 'create', 'submit'])(
  'rejects a retiring Verifier during %s',
  async (action) => {
    const { adapter, board, task, retire, submit, swarm } = await setup(
      action === 'submit' ? 'inspector' : null,
    )
    const checking = Promise.withResolvers<void>()
    const stopped = Promise.withResolvers<boolean>()
    Object.assign(adapter, {
      isMemberStopped: () => {
        checking.resolve()
        return stopped.promise
      },
    })
    const retirement = retire()
    try {
      await Promise.race([checking.promise, retirement])
      expect(board.member('inspector')?.retired).not.toBe(true)
      const before = board.tasksSnapshot()
      const fields =
        action === 'create'
          ? {
              task_id: 'more',
              thread_id: 'reports',
              title: 'Check more',
              review_policy: 'independent',
            }
          : {}
      if (action === 'submit') {
        await expect(submit()).rejects.toThrow(/retir/)
        expect((await task('get', {})).next_action).toMatch(/retir/)
        expect(
          await swarm.executeTool('coordinator', 'swarm', {
            action: 'task',
            task_op: 'get',
            task_id: 'totals',
          }),
        ).toHaveProperty('next_action', expect.stringMatching(/retir/))
      } else {
        await expect(task(action, { ...fields, reviewer_id: 'inspector' })).rejects.toThrow(
          /retir|active|available/i,
        )
      }
      expect(board.tasksSnapshot()).toEqual(before)
    } finally {
      stopped.resolve(true)
      await retirement
    }
    expect(board.member('inspector')?.retired).toBe(true)
  },
)

it.each(['paused', 'killed', 'retired'])('prevents submission to a %s Verifier', async (mode) => {
  const { board, submit, retire } = await setup()
  if (mode === 'retired') await retire()
  else if (mode === 'paused')
    board.transitionMember('inspector', {
      type: 'hold',
      pause: { id: 'p', session: 's', turn: 1, state: 'paused', brief: '' },
    })
  else board.transitionMember('inspector', { type: 'kill' })
  const before = board.tasksSnapshot()
  await expect(submit()).rejects.toThrow(/assign_reviewer|verifier|reviewer|paused/i)
  expect(board.tasksSnapshot()).toEqual(before)
  if (mode === 'paused') expect(board.member('inspector')?.manual_pause?.state).toBe('paused')
})

it('allows only explicit reopening to withdraw review without changing the assignment', async () => {
  const { task, submit, current, accept } = await setup()
  const id = (await submit()).submission!.id
  await expect(task('update', { state: 'in_progress' }, 'author')).rejects.toThrow(/review|reopen/i)
  await task('reopen', {})
  expect(current()).toMatchObject({ state: 'in_progress', active_submission_id: null })
  await expect(accept(id)).rejects.toThrow()
})

it('rejects an independent update containing submission fields without mutating the task', async () => {
  const { board, task, evidence } = await setup()
  const before = board.tasksSnapshot()
  await expect(task('update', { summary: 'Ready', evidence }, 'author')).rejects.toThrow(/submit/i)
  expect(board.tasksSnapshot()).toEqual(before)
})

it.each(['empty', 'outdated', 'waiting', 'accepted', 'stale verdict'] as const)(
  'projects a legacy %s review without rewriting its history',
  async (mode) => {
    const { board, dir, workspaceRoot, swarm, submit, accept } = await setup()
    const id = (await submit()).submission!.id
    if (mode === 'accepted' || mode === 'stale verdict') await accept()
    const snapshot = board.tasksSnapshot()
    const old = snapshot.tasks[0]!
    const amended = {
      ...old,
      waiting: { reason: 'obsolete', provider_type: 'unknown' },
      ...(mode === 'outdated' ? { assignment_version: old.assignment_version + 1 } : {}),
      ...(mode === 'empty' ? { active_submission_id: null } : {}),
      ...(mode === 'waiting' ? { state: 'waiting' } : {}),
    }
    const path = board.tasks.filePath
    const eventPath = join(dir, 'events.jsonl')
    const verdicts =
      mode === 'stale verdict'
        ? snapshot.verdicts.map((verdict) => ({
            ...verdict,
            assignment_version: old.assignment_version - 1,
          }))
        : snapshot.verdicts
    const bytes = JSON.stringify({ ...snapshot, tasks: [amended], verdicts })
    swarm.close()
    writeFileSync(path, bytes)
    const events = readFileSync(eventPath)
    const options = { dir, workspaceRoot, swarmId: 'review' }
    for (const readOnly of [true, false]) {
      const loaded = new Board({ ...options, readOnly })
      try {
        const status = mode === 'waiting' ? 'review' : mode === 'accepted' ? 'done' : 'in_progress'
        expect(loaded.tasks.getTask(old.id)).toMatchObject({
          state: status,
          waiting: null,
          active_submission_id: status === 'in_progress' ? null : id,
          accepted_submission_id: status === 'done' ? id : null,
        })
        expect(loaded.tasksSnapshot().tasks[0]).toEqual(loaded.tasks.getTask(old.id))
        expect(loaded.tasks.hasOpenObligationsForMember('inspector').pendingReviews).toEqual(
          mode === 'waiting' ? [old.id] : [],
        )
        expect(loaded.tasksSnapshot().submissions).toEqual(snapshot.submissions)
        expect(readFileSync(path, 'utf8')).toBe(bytes)
        expect(readFileSync(eventPath)).toEqual(events)
        if (!readOnly && mode === 'waiting')
          expect(() =>
            loaded.tasks.updateTask('author', { task_id: old.id, state: 'blocked' }),
          ).toThrow(/review/i)
      } finally {
        loaded.close()
      }
    }
  },
)

it('directs a premature completion to reviewer assignment before submission', async () => {
  const { task, board } = await setup(null)
  const before = board.tasksSnapshot()
  await expect(task('update', { state: 'done' })).rejects.toThrow(/assign_reviewer.*submit/i)
  expect(board.tasksSnapshot()).toEqual(before)
})

it('expires pending review delivery across a reviewer round trip even for a parked recipient', async () => {
  const { board, task, add, swarm, submit } = await setup()
  await add('alternate', 'verifier')
  await submit()
  const request = await swarm.executeTool('author', 'post_message', {
    task_id: 'totals',
    to: ['@inspector'],
    text: 'Review the submitted totals',
  })
  const message = board.posts().find((p) => p.seq === request.seq)
  expect(message?.route?.targets[0]?.authority).toBe('review')
  board.transitionMember('inspector', { type: 'park', since: request.seq - 1, mentionsOnly: true })
  const eligible = () => board.concerns(board.member('inspector'), message)
  expect(eligible()).toBe(true)
  await task('assign_reviewer', { reviewer_id: 'alternate' })
  await task('assign_reviewer', { reviewer_id: 'inspector' })
  expect(eligible()).toBe(false)
  expect(board.posts().filter((p) => p.seq === request.seq)).toHaveLength(1)
})
