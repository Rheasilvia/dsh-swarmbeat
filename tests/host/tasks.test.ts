import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Board } from '@host/board'
import { NATIVE_MEMBER_KEYS, SwarmMemberViewSchema } from '@shared'
import { SwarmOrchestrator, type SwarmAgentAdapter } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

function makeHarness(prefix = 'swarmbeat-t07-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(root)
  const dir = join(root, 'board')
  const adapter = new ScriptedSwarmAdapter({
    swarmDir: dir,
    workspaceRoot: root,
    models: ['mock-fast'],
  })
  const swarm = new SwarmOrchestrator({
    dir,
    swarmId: 'tasks-test',
    workspaceRoot: root,
    maxLiveWorkers: 8,
    adapter,
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  return { root, dir, adapter, swarm }
}

async function callTask(
  swarm: SwarmOrchestrator,
  actor: string,
  op: string,
  payload: Record<string, unknown> = {},
) {
  return swarm.executeTool(actor, 'swarm', {
    action: 'task',
    task_op: op,
    payload: JSON.stringify(payload),
  } as Record<string, unknown>)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 07 structured tasks, events log, and reviewer assignment', () => {
  it('keeps add references across status, projection and restart without delegating ownership or review', async () => {
    const { swarm, dir } = makeHarness()
    const refs = { thread_id: 'report', task_id: 'page' }
    try {
      await callTask(swarm, 'coordinator', 'create_thread', { id: refs.thread_id, title: 'Market' })
      await callTask(swarm, 'coordinator', 'create', {
        id: refs.task_id,
        thread_id: refs.thread_id,
        title: 'Report',
        review_policy: 'independent',
      })
      const original = swarm.board.tasksSnapshot()
      for (const role of ['worker', 'verifier']) {
        const name = `market-${role}`
        await expect(
          swarm.executeTool('coordinator', 'swarm', {
            action: 'add',
            name,
            role,
            brief: 'Inspect the report',
            ...refs,
          }),
        ).resolves.toMatchObject({ ok: true, members: [{ name, ...refs }] })
        const view = swarm.board.status().members.find((member) => member.name === name)
        expect(SwarmMemberViewSchema.parse(view)).toMatchObject(refs)
        expect(swarm.board.member(name)).toMatchObject(refs)
      }
      expect(swarm.board.tasksSnapshot()).toEqual({
        ...original,
        eventHead: original.eventHead + 2,
      })
      await expect(callTask(swarm, 'market-worker', 'submit', { task_id: 'page' })).rejects.toThrow(
        /only task owner/,
      )
      await expect(
        callTask(swarm, 'market-verifier', 'verdict', {
          task_id: 'page',
          submission_id: 'sub-1',
          decision: 'accepted',
          expected_revision: 1,
          assignment_version: 1,
          reason: 'check',
        }),
      ).rejects.toThrow(/not assigned verifier/)
      const native = JSON.parse(readFileSync(join(dir, 'members.json'), 'utf8')) as {
        members: Record<string, unknown>
      }
      expect(Object.keys(native.members['market-worker'] as object).sort()).toEqual(
        [...NATIVE_MEMBER_KEYS].sort(),
      )
      expect(swarm.board.head).toBe(2)
      const status = await swarm.executeTool('coordinator', 'swarm', { action: 'status' })
      expect(status).toHaveProperty('text', expect.stringMatching(/market-worker.*report.*page/))
      expect(swarm.board.member('coordinator')).not.toHaveProperty('task_id')
    } finally {
      swarm.close()
    }
    const restored = new Board({ dir, swarmId: 'tasks-test', readOnly: true })
    try {
      expect(restored.status().members.find((m) => m.name === 'market-worker')).toMatchObject(refs)
      expect(restored.member('market-verifier')).toMatchObject(refs)
      expect(restored.tasks.getTask('page')).toMatchObject({
        owner: null,
        reviewer_id: null,
        brief_seq: null,
      })
    } finally {
      restored.close()
    }
  })

  it('keeps optional references distinct from slice targets, task state and helper authority', async () => {
    const { swarm } = makeHarness()
    try {
      const add = (name: string, options: Record<string, unknown>, caller = 'coordinator') =>
        swarm.executeTool(caller, 'swarm', {
          action: 'add',
          name,
          brief: 'Examine sources',
          ...options,
        })
      await expect(add('plain', {})).resolves.toMatchObject({ ok: true })
      expect(swarm.board.member('plain')).not.toHaveProperty('task_id')
      await expect(
        add('read', { thread_id: 'ideas', tasks: ['one', 'two'] }),
      ).resolves.toMatchObject({
        ok: true,
        members: [
          { name: 'read-1', thread_id: 'ideas' },
          { name: 'read-2', thread_id: 'ideas' },
        ],
      })
      expect(swarm.board.posts().map((p) => p.text)).toEqual([
        '@plain Examine sources',
        '@read-1 Examine sources\n\nAssigned slice: one',
        '@read-2 Examine sources\n\nAssigned slice: two',
      ])
      await expect(add('helper', { task_id: 'unresolved' }, 'plain')).resolves.toMatchObject({
        ok: true,
        members: [{ name: 'helper', task_id: 'unresolved' }],
      })
      expect(swarm.board.member('helper')).not.toHaveProperty('thread_id')
      expect(swarm.board.tasksSnapshot()).toMatchObject({ threads: [], tasks: [] })
      await expect(
        callTask(swarm, 'helper', 'create_thread', { title: 'Unauthorized' }),
      ).rejects.toThrow(/coordinator/)
      for (const invalid of [
        { task_id: 123 },
        { thread_id: 'x'.repeat(129) },
        { task_id: 'x'.repeat(129) },
      ]) {
        await expect(add('invalid', invalid)).resolves.toMatchObject({
          ok: false,
          code: 'invalid_request',
        })
      }
      expect(swarm.board.member('invalid')).toBeNull()
      expect(swarm.board.head).toBe(4)
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'ideas', title: 'Ideas' })
      await callTask(swarm, 'coordinator', 'create', {
        thread_id: 'ideas',
        id: 'unresolved',
        title: 'Revisit',
        owner: 'plain',
      })
      expect(swarm.board.member('helper')?.task_id).toBe('unresolved')
      await expect(
        callTask(swarm, 'helper', 'update', { task_id: 'unresolved', state: 'done' }),
      ).rejects.toThrow(/only owner @plain/)
      expect(swarm.board.tasks.getTask('unresolved')?.owner).toBe('plain')
    } finally {
      swarm.close()
    }
  })

  it('plans and delegates to two authors and a verifier before the board unlocks, without repeating briefs', async () => {
    const { swarm } = makeHarness()
    try {
      const plan = (op: string, payload: Record<string, unknown>) =>
        callTask(swarm, 'coordinator', op, payload)
      await plan('set_goal', {
        title: 'Market report',
        line: 'Reconcile and verify the mobile layout',
      })
      await plan('create_thread', { id: 'report', title: 'Market report' })
      for (const id of ['totals', 'page']) {
        await plan('create', {
          id,
          thread_id: 'report',
          title: id,
          review_policy: id === 'page' ? 'independent' : 'ordinary',
        })
      }
      for (const [name, id] of [
        ['ledger', 'totals'],
        ['author', 'page'],
        ['review', 'page'],
      ] as const) {
        const reviewer = name === 'review'
        const result = await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name,
          brief: `${name} on ${id}`,
          role: reviewer ? 'verifier' : 'worker',
        })
        expect(result).toHaveProperty('ok', true)
        expect(result).toHaveProperty('note', expect.stringContaining('planned'))
        if (reviewer) await plan('assign_reviewer', { task_id: id, reviewer_id: name })
        else await plan('assign', { task_id: id, owner: name })
      }
      expect(swarm.board.posts().map((p) => p.text)).toEqual([
        '@ledger ledger on totals',
        '@author author on page',
        '@review review on page',
      ])
      expect(swarm.board.tasks.getTask('totals')).toMatchObject({
        owner: 'ledger',
        brief_seq: null,
      })
      expect(swarm.board.tasks.getTask('page')).toMatchObject({
        owner: 'author',
        reviewer_id: 'review',
        brief_seq: null,
      })
      for (const tool of ['post_message', 'read_board', 'swarm_wait', 'stage_artifact'] as const) {
        await expect(swarm.executeTool('coordinator', tool, {})).rejects.toThrow(/next turn/)
      }
      swarm.onTurnStart('coordinator')
      await expect(
        swarm.executeTool('coordinator', 'read_board', { since: 0 }),
      ).resolves.toHaveProperty('messages.length', 3)
    } finally {
      swarm.close()
    }
  })

  it('supports goal/thread/task CRUD, multi-task owner, optimistic revision conflict, and cross-thread move', async () => {
    const { swarm, dir } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-owner',
        role: 'worker',
        brief: 'Own API tasks',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-reviewer',
        role: 'verifier',
        brief: 'Review API tasks',
      })
      swarm.onTurnStart('coordinator')

      const goalRes = await callTask(swarm, 'coordinator', 'set_goal', {
        title: 'Ship Plan C parser',
        line: 'All contracts verified',
      })
      expect(goalRes.ok).toBe(true)

      const t1 = await callTask(swarm, 'coordinator', 'create_thread', {
        id: 'th-core',
        title: 'Core',
        goal: 'Build core',
      })
      const t2 = await callTask(swarm, 'coordinator', 'create_thread', {
        id: 'th-docs',
        title: 'Docs',
        goal: 'Document API',
      })
      expect(t1.ok && t2.ok).toBe(true)

      const taskARes = (await callTask(swarm, 'coordinator', 'create', {
        id: 'task-a',
        thread_id: 'th-core',
        title: 'Parser lexer',
        acceptance: 'Tokenizes edge cases',
        review_policy: 'ordinary',
      })) as { ok: true; task: { id: string; revision: number; state: string } }
      const taskBRes = (await callTask(swarm, 'coordinator', 'create', {
        id: 'task-b',
        thread_id: 'th-core',
        title: 'Parser AST',
        acceptance: 'Independent review required',
        review_policy: 'independent',
      })) as { ok: true; task: { id: string; revision: number; state: string } }
      expect(taskARes.ok && taskBRes.ok).toBe(true)

      const headBeforeAssign = swarm.board.head
      const assignA1 = await callTask(swarm, 'coordinator', 'assign', {
        task_id: 'task-a',
        owner: 'api-owner',
        request_id: 'assign-a-1',
        brief: 'Implement lexer',
      })
      const assignA2 = await callTask(swarm, 'coordinator', 'assign', {
        task_id: 'task-a',
        owner: 'api-owner',
        request_id: 'assign-a-1',
        brief: 'Implement lexer',
      })
      expect(assignA1.ok && assignA2.ok).toBe(true)
      expect(swarm.board.head).toBe(headBeforeAssign + 1)

      const assignB = await callTask(swarm, 'coordinator', 'assign', {
        task_id: 'task-b',
        owner: 'api-owner',
        request_id: 'assign-b-1',
        brief: 'Implement AST',
      })
      expect(assignB.ok).toBe(true)

      const taskAList = swarm.board.tasksSnapshot()
      expect(taskAList.tasks.filter((t) => t.owner === 'api-owner')).toHaveLength(2)

      const byTask = swarm.board.read('coordinator', { task_id: 'task-a', advance: false })
      expect(byTask.messages.some((m) => m.task_id === 'task-a')).toBe(true)

      const revA = taskAList.tasks.find((t) => t.id === 'task-a')!.revision
      const headBeforeNoPost = swarm.board.head
      const verBeforeNoPost = swarm.board.projectionSummary().task_version ?? 0
      const workerUpd = await callTask(swarm, 'api-owner', 'update', {
        task_id: 'task-a',
        expected_revision: revA,
        state: 'waiting',
        waiting: {
          reason: 'Need fixture input',
          provider_type: 'user',
          missing_input: 'sample JSON',
        },
      })
      expect(workerUpd.ok).toBe(true)
      expect(swarm.board.head).toBe(headBeforeNoPost)
      expect((swarm.board.projectionSummary().task_version ?? 0) > verBeforeNoPost).toBe(true)

      await expect(
        callTask(swarm, 'api-owner', 'update', {
          task_id: 'task-a',
          expected_revision: revA,
          state: 'in_progress',
        }),
      ).rejects.toThrow(/revision|conflict/i)

      const moveRes = await callTask(swarm, 'coordinator', 'move', {
        task_id: 'task-a',
        thread_id: 'th-docs',
        expected_revision: revA + 1,
      })
      expect(moveRes.ok).toBe(true)
      expect(swarm.board.tasksSnapshot().tasks.find((t) => t.id === 'task-a')?.thread_id).toBe(
        'th-docs',
      )

      const revB = swarm.board.tasksSnapshot().tasks.find((t) => t.id === 'task-b')!.revision
      await expect(
        callTask(swarm, 'coordinator', 'assign_reviewer', {
          task_id: 'task-b',
          reviewer_id: 'api-owner',
          expected_revision: revB,
        }),
      ).rejects.toThrow(/verifier|self|separate/i)

      const reviewerRes = await callTask(swarm, 'coordinator', 'assign_reviewer', {
        task_id: 'task-b',
        reviewer_id: 'api-reviewer',
        expected_revision: revB,
      })
      expect(reviewerRes.ok).toBe(true)

      const taskBAfterRev = swarm.board.tasksSnapshot().tasks.find((t) => t.id === 'task-b')!
      expect(taskBAfterRev.reviewer_id).toBe('api-reviewer')
      expect(taskBAfterRev.assignment_version).toBeGreaterThanOrEqual(2)

      await expect(
        callTask(swarm, 'coordinator', 'update', {
          task_id: 'task-b',
          expected_revision: taskBAfterRev.revision,
          state: 'done',
        }),
      ).rejects.toThrow(/independent|verdict|review/i)

      await expect(
        callTask(swarm, 'api-reviewer', 'update', {
          task_id: 'task-a',
          expected_revision: revA + 2,
          state: 'done',
        }),
      ).rejects.toThrow(/verifier|cannot|owner|coordinator/i)

      await expect(
        callTask(swarm, 'api-owner', 'update', {
          task_id: 'task-a',
          expected_revision: revA + 2,
          owner: 'api-reviewer',
        }),
      ).rejects.toThrow(/only coordinator.*get.*retry/i)

      await expect(
        callTask(swarm, 'api-owner', 'update', {
          task_id: 'task-a',
          expected_revision: revA + 2,
          owner: 'api-reviewer',
        }),
      ).rejects.not.toThrow(/use assign/i)

      await expect(
        callTask(swarm, 'coordinator', 'update', {
          task_id: 'task-a',
          expected_revision: revA + 2,
          owner: 'api-owner',
        }),
      ).rejects.toThrow(/use assign/i)

      swarm.close()
      const eventsLines = readFileSync(join(dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
      expect(eventsLines.length).toBeGreaterThanOrEqual(8)

      const reloaded = new Board({ dir, swarmId: 'tasks-test', readOnly: true })
      try {
        expect(reloaded.tasksSnapshot().tasks).toHaveLength(2)
        expect(reloaded.tasksSnapshot().goal?.title).toBe('Ship Plan C parser')
      } finally {
        reloaded.close()
      }
    } finally {
      swarm.close()
    }
  })

  it('rejects stale assign without side effects, blocks old request_id hijack after reassignment, and rejects unknown task_id/thread_id posts', async () => {
    const { swarm } = makeHarness('swarmbeat-a04-a12-a17-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        role: 'worker',
        brief: 'Worker A',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        role: 'worker',
        brief: 'Worker B',
      })
      swarm.onTurnStart('coordinator')
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', { id: 't1', thread_id: 'th', title: 'Work' })

      const rev1 = swarm.board.tasks.getTask('t1')!.revision
      await callTask(swarm, 'coordinator', 'update', {
        task_id: 't1',
        title: 'Updated',
        expected_revision: rev1,
      })
      const headBeforeStale = swarm.board.head
      await expect(
        callTask(swarm, 'coordinator', 'assign', {
          task_id: 't1',
          owner: 'beta',
          brief: 'stale brief must not post',
          request_id: 'stale-1',
          expected_revision: rev1,
        }),
      ).rejects.toThrow(/revision conflict/i)
      expect(swarm.board.head).toBe(headBeforeStale)
      expect(swarm.board.tasks.getTask('t1')?.owner).toBeNull()

      const firstAssign = {
        task_id: 't1',
        owner: 'alpha',
        brief: 'initial assign',
        request_id: 'assign-key-1',
      }
      await callTask(swarm, 'coordinator', 'assign', firstAssign)
      await callTask(swarm, 'coordinator', 'assign', {
        task_id: 't1',
        owner: 'beta',
        brief: 'reassigned',
        request_id: 'assign-key-2',
      })
      const headBeforeReplay = swarm.board.head
      await expect(callTask(swarm, 'coordinator', 'assign', firstAssign)).rejects.toThrow(
        /stale assign request_id/i,
      )
      expect(swarm.board.tasks.getTask('t1')?.owner).toBe('beta')
      expect(swarm.board.head).toBe(headBeforeReplay)

      await expect(
        swarm.executeTool('coordinator', 'post_message', {
          to: ['@alpha'],
          text: '@alpha bad refs',
          task_id: 'missing-task',
          thread_id: 'missing-thread',
        }),
      ).rejects.toThrow(/unknown task_id/i)
      expect(swarm.board.head).toBe(headBeforeReplay)

      const unlinked = await swarm.executeTool('coordinator', 'post_message', {
        to: ['@alpha'],
        text: '@alpha unlinked ordinary note',
      })
      expect(unlinked.ok).toBe(true)
    } finally {
      swarm.close()
    }
  })

  it('rejects whitespace titles, normalizes @mention identities, serializes concurrent assign/update, and reopens done tasks on substantive changes (B01/B03/B04/B05/B11/B18)', async () => {
    const { swarm, dir } = makeHarness('swarmbeat-r2-tasks-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author work',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        role: 'worker',
        brief: 'Beta work',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-reviewer',
        role: 'verifier',
        brief: 'Verify work',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.updateMemberMetadata('api-reviewer', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })

      await expect(
        callTask(swarm, 'coordinator', 'create', { id: 'blank', thread_id: 'th', title: '   ' }),
      ).rejects.toThrow(/empty|too small|>=1|min/i)

      const created = (await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Task',
        owner: '@author',
        reviewer_id: '@api-reviewer',
        review_policy: 'independent',
        acceptance: 'r1',
      })) as { ok: true; task: { owner: string; reviewer_id: string; revision: number } }
      expect(created.task.owner).toBe('author')
      expect(created.task.reviewer_id).toBe('api-reviewer')

      await expect(
        callTask(swarm, 'coordinator', 'update', {
          task_id: 't1',
          expected_revision: created.task.revision,
          title: '   ',
        }),
      ).rejects.toThrow(/empty|too small|>=1|min/i)
      expect(swarm.board.tasks.getTask('t1')?.title).toBe('Task')
      expect(swarm.board.tasks.getTask('t1')?.revision).toBe(created.task.revision)

      const rev = swarm.board.tasks.getTask('t1')!.revision
      const headBefore = swarm.board.head
      const [assignRes, updateRes] = await Promise.allSettled([
        callTask(swarm, 'coordinator', 'assign', {
          task_id: 't1',
          owner: 'beta',
          brief: 'concurrent brief',
          expected_revision: rev,
          request_id: 'r2-par',
        }),
        callTask(swarm, 'coordinator', 'update', {
          task_id: 't1',
          title: 'Changed',
          expected_revision: rev,
        }),
      ])
      if (assignRes.status === 'rejected') {
        expect(updateRes.status).toBe('fulfilled')
        expect(swarm.board.head).toBe(headBefore)
        expect(swarm.board.tasks.getTask('t1')?.owner).toBe('author')
      } else {
        expect(updateRes.status).toBe('rejected')
        expect(swarm.board.head).toBe(headBefore + 1)
        expect(swarm.board.tasks.getTask('t1')?.owner).toBe('beta')
      }

      const activeOwner = swarm.board.tasks.getTask('t1')!.owner!
      const nextOwner = activeOwner === 'author' ? 'beta' : 'author'
      const sub = (await callTask(swarm, activeOwner, 'submit', {
        task_id: 't1',
        expected_revision: swarm.board.tasks.getTask('t1')!.revision,
        evidence: [{ seq: 1 }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'api-reviewer', 'verdict', {
        task_id: 't1',
        submission_id: sub.submission.id,
        expected_revision: sub.task.revision,
        assignment_version: sub.task.assignment_version,
        decision: 'accepted',
        reason: 'looks good',
      })
      expect(swarm.board.tasks.getTask('t1')?.state).toBe('done')

      await callTask(swarm, 'coordinator', 'update', {
        task_id: 't1',
        expected_revision: swarm.board.tasks.getTask('t1')!.revision,
        acceptance: 'r2 criteria',
      })
      const reopenedAfterCriteria = swarm.board.tasks.getTask('t1')!
      expect(reopenedAfterCriteria.state).toBe('in_progress')
      expect(reopenedAfterCriteria.accepted_submission_id).toBeNull()
      expect(swarm.board.tasksSnapshot().verdicts).toHaveLength(1)

      const sub2 = (await callTask(swarm, activeOwner, 'submit', {
        task_id: 't1',
        expected_revision: reopenedAfterCriteria.revision,
        evidence: [{ seq: 1 }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'api-reviewer', 'verdict', {
        task_id: 't1',
        submission_id: sub2.submission.id,
        expected_revision: sub2.task.revision,
        assignment_version: sub2.task.assignment_version,
        decision: 'accepted',
        reason: 'r2 verified',
      })

      await callTask(swarm, 'coordinator', 'assign', {
        task_id: 't1',
        owner: nextOwner,
        brief: 'next iteration',
        expected_revision: swarm.board.tasks.getTask('t1')!.revision,
      })
      const reassigned = swarm.board.tasks.getTask('t1')!
      expect(reassigned.owner).toBe(nextOwner)
      expect(reassigned.state).toBe('in_progress')
      expect(reassigned.accepted_submission_id).toBeNull()
      expect(swarm.board.tasks.hasOpenObligationsForMember(nextOwner).ownedTasks).toContain('t1')

      await callTask(swarm, 'coordinator', 'create', {
        id: 'ord',
        thread_id: 'th',
        title: 'Ordinary',
        owner: 'author',
        reviewer_id: 'api-reviewer',
      })
      await callTask(swarm, 'author', 'update', { task_id: 'ord', state: 'in_progress' })
      await callTask(swarm, 'author', 'update', { task_id: 'ord', state: 'done' })
      await callTask(swarm, 'coordinator', 'update', {
        task_id: 'ord',
        review_policy: 'independent',
      })
      const upgraded = swarm.board.tasks.getTask('ord')!
      expect(upgraded.review_policy).toBe('independent')
      expect(upgraded.state).toBe('in_progress')
      expect(upgraded.accepted_submission_id).toBeNull()

      swarm.close()
      const reloaded = new Board({ dir, swarmId: 'tasks-test', readOnly: true })
      try {
        expect(reloaded.tasksSnapshot().tasks.find((t) => t.id === 't1')?.owner).toBe(nextOwner)
      } finally {
        reopenedCheck(reloaded)
      }
    } finally {
      swarm.close()
    }
  })

  it('prevents queued writes from a closed instance from overwriting a new owner or duplicating event_seq (C16)', async () => {
    const { root, dir, swarm } = makeHarness('swarmbeat-c16-')
    let nextOwner: SwarmOrchestrator | undefined
    try {
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Initial',
      })

      const queuedWrite = callTask(swarm, 'coordinator', 'update', {
        task_id: 't1',
        title: 'stale queued write',
      })
      swarm.close()

      nextOwner = new SwarmOrchestrator({
        dir,
        swarmId: 'tasks-test',
        workspaceRoot: root,
        maxLiveWorkers: 8,
        adapter: new ScriptedSwarmAdapter({
          swarmDir: dir,
          workspaceRoot: root,
          models: ['mock-fast'],
        }),
      })
      await callTask(nextOwner, 'coordinator', 'update', {
        task_id: 't1',
        title: 'new owner write',
      })

      await expect(queuedWrite).rejects.toThrow(/closed|lock|stale|writable/i)
      expect(nextOwner.board.tasks.getTask('t1')?.title).toBe('new owner write')
      const diskTasks = JSON.parse(readFileSync(join(dir, 'tasks.json'), 'utf8')) as {
        tasks: Array<{ id: string; title: string }>
      }
      expect(diskTasks.tasks.find((t) => t.id === 't1')?.title).toBe('new owner write')

      const eventSeqs = readFileSync(join(dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => (JSON.parse(line) as { event_seq: number }).event_seq)
      expect(new Set(eventSeqs).size).toBe(eventSeqs.length)
      nextOwner.close()
      nextOwner = undefined

      const reloaded = new Board({ dir, swarmId: 'tasks-test', readOnly: true })
      try {
        expect(reloaded.tasks.getTask('t1')?.title).toBe('new owner write')
      } finally {
        reloaded.close()
      }
    } finally {
      nextOwner?.close()
      swarm.close()
    }
  })

  it('aborts queued task mutations once finished and invalidates stale-round callbacks after reopen (C13)', async () => {
    const { swarm } = makeHarness('swarmbeat-c13-')
    try {
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Before finish',
      })

      const queuedBeforeFinish = callTask(swarm, 'coordinator', 'update', {
        task_id: 't1',
        title: 'Should fail after finish',
      })
      swarm.board.setFinished(true)
      await expect(queuedBeforeFinish).rejects.toThrow(/finished|reopen|closed/i)
      expect(swarm.board.tasks.getTask('t1')?.revision).toBe(1)

      swarm.board.setFinished(false)
      const first = callTask(swarm, 'coordinator', 'update', {
        task_id: 't1',
        title: 'Round 2 legitimate write',
      })
      const staleAcrossReopen = callTask(swarm, 'coordinator', 'update', {
        task_id: 't1',
        title: 'Stale across reopen',
      })
      swarm.board.setFinished(true)
      swarm.board.setFinished(false)
      await Promise.allSettled([first, staleAcrossReopen])
      await expect(staleAcrossReopen).rejects.toThrow(/finished|reopen|stale|round|closed/i)

      const freshRound = (await callTask(swarm, 'coordinator', 'update', {
        task_id: 't1',
        title: 'Fresh round 3 write',
      })) as { task: { title: string } }
      expect(freshRound.task.title).toBe('Fresh round 3 write')
    } finally {
      swarm.close()
    }
  })

  it('produces zero late task_updated events after real coordinator [done] finish (C17)', async () => {
    const { dir, swarm } = makeHarness('swarmbeat-c17-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author worker',
      })
      swarm.onTurnStart('coordinator')
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Initial',
      })

      const updates = Array.from({ length: 8 }, (_, idx) =>
        callTask(swarm, 'coordinator', 'update', {
          task_id: 't1',
          title: `Update ${idx + 1}`,
        }),
      )
      const finish = swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] All work wrapped up',
      })

      const settled = await Promise.allSettled([...updates, finish])
      expect(settled[settled.length - 1]?.status).toBe('fulfilled')
      expect(swarm.board.finished).toBe(true)

      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { type: string; event_seq: number })
      const finishedIndex = events.findIndex((event) => event.type === 'swarm_finished')
      expect(finishedIndex).toBeGreaterThanOrEqual(0)
      const lateTaskUpdates = events
        .slice(finishedIndex + 1)
        .filter((event) => event.type === 'task_updated')
      expect(lateTaskUpdates).toEqual([])
    } finally {
      swarm.close()
    }
  })

  it('prevents leaked Brief posts when Stage republication races task assign (C04)', async () => {
    const { root, swarm } = makeHarness('swarmbeat-c04-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author worker',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        role: 'worker',
        brief: 'Beta worker',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev',
        role: 'verifier',
        brief: 'Verifier',
      })
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Parser',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })
      const filePath = join(root, 'artifact.md')
      writeFileSync(filePath, 'v1', 'utf8')
      const art1 = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:c04',
        target: 'artifact.md',
        kind: 'markdown',
      }).artifact
      const sub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        evidence: [
          { artifact_id: art1.id, generation_id: art1.generationId, revision: art1.revision },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub.submission.id,
        expected_revision: sub.task.revision,
        assignment_version: sub.task.assignment_version,
        decision: 'accepted',
        reason: 'verified v1',
      })
      const doneRevision = swarm.board.tasks.getTask('t1')!.revision

      writeFileSync(filePath, 'v2', 'utf8')
      const [stageRes, assignRes] = await Promise.allSettled([
        swarm.executeTool('author', 'stage_artifact', { path: 'artifact.md', title: 'Art v2' }),
        callTask(swarm, 'coordinator', 'assign', {
          task_id: 't1',
          owner: 'beta',
          brief: 'Race brief to beta',
          expected_revision: doneRevision,
        }),
      ])
      expect(stageRes.status).toBe('fulfilled')
      const betaBriefs = swarm.board
        .posts()
        .filter((post) => post.text.includes('Race brief to beta'))
      if (assignRes.status === 'rejected') {
        expect(betaBriefs).toHaveLength(0)
        expect(swarm.board.tasks.getTask('t1')?.owner).toBe('author')
      } else {
        expect(betaBriefs).toHaveLength(1)
        expect(swarm.board.tasks.getTask('t1')?.owner).toBe('beta')
      }

      const cleanAssign = (await callTask(swarm, 'coordinator', 'assign', {
        task_id: 't1',
        owner: 'beta',
        brief: 'Clean assign brief',
        expected_revision: swarm.board.tasks.getTask('t1')!.revision,
      })) as { task: { owner: string }; brief_seq: number }
      expect(cleanAssign.task.owner).toBe('beta')
      expect(cleanAssign.brief_seq).toBeGreaterThan(0)
    } finally {
      swarm.close()
    }
  })

  it('blocks direct worker resubmit on already-done tasks until coordinator reopens them (C05)', async () => {
    const { swarm } = makeHarness('swarmbeat-c05-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author worker',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev',
        role: 'verifier',
        brief: 'Verifier',
      })
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Parser',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })
      const post = await swarm.board.append({ agent: 'author', to: [], text: 'evidence post' })
      const sub1 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        evidence: [{ seq: post.seq }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub1.submission.id,
        expected_revision: sub1.task.revision,
        assignment_version: sub1.task.assignment_version,
        decision: 'accepted',
        reason: 'verified',
      })

      await expect(
        callTask(swarm, 'author', 'submit', {
          task_id: 't1',
          evidence: [{ seq: post.seq }],
        }),
      ).rejects.toThrow(/done|reopen/i)
      const stillDone = swarm.board.tasks.getTask('t1')!
      expect(stillDone.state).toBe('done')
      expect(stillDone.accepted_submission_id).toBe(sub1.submission.id)

      await callTask(swarm, 'coordinator', 'update', {
        task_id: 't1',
        expected_revision: stillDone.revision,
        state: 'in_progress',
      })
      const reopenedTask = swarm.board.tasks.getTask('t1')!
      expect(reopenedTask.state).toBe('in_progress')
      expect(reopenedTask.accepted_submission_id).toBeNull()

      const sub2 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        expected_revision: reopenedTask.revision,
        evidence: [{ seq: post.seq }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub2.submission.id,
        expected_revision: sub2.task.revision,
        assignment_version: sub2.task.assignment_version,
        decision: 'accepted',
        reason: 're-verified after reopen',
      })
      expect(swarm.board.tasks.getTask('t1')?.accepted_submission_id).toBe(sub2.submission.id)
    } finally {
      swarm.close()
    }
  })

  it('blocks worker update reopening of done tasks while preserving coordinator reopen (D01)', async () => {
    const { swarm } = makeHarness('swarmbeat-d01-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author worker',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev',
        role: 'verifier',
        brief: 'Verifier',
      })
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th',
        title: 'Parser',
        owner: 'author',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })
      const post = await swarm.board.append({ agent: 'author', to: [], text: 'proof' })
      const sub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        evidence: [{ seq: post.seq }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub.submission.id,
        expected_revision: sub.task.revision,
        assignment_version: sub.task.assignment_version,
        decision: 'accepted',
        reason: 'verified',
      })

      for (const nextState of ['in_progress', 'todo'] as const) {
        await expect(
          callTask(swarm, 'author', 'update', { task_id: 't1', state: nextState }),
        ).rejects.toThrow(/only coordinator can reopen/i)
      }
      const stillDone = swarm.board.tasks.getTask('t1')!
      expect(stillDone.state).toBe('done')
      expect(stillDone.accepted_submission_id).toBe(sub.submission.id)

      await callTask(swarm, 'coordinator', 'reopen', {
        task_id: 't1',
        expected_revision: stillDone.revision,
      })
      expect(swarm.board.tasks.getTask('t1')?.state).toBe('in_progress')
      expect(swarm.board.tasks.getTask('t1')?.accepted_submission_id).toBeNull()
    } finally {
      swarm.close()
    }
  })

  it('rejects queued worker update after kill and queued verifier verdict after manual pause (D09/D11)', async () => {
    const { swarm } = makeHarness('swarmbeat-d09-d11-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author worker',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        role: 'worker',
        brief: 'Beta worker',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev',
        role: 'verifier',
        brief: 'Verifier',
      })
      swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't-kill',
        thread_id: 'th',
        title: 'Kill race',
        owner: 'author',
        review_policy: 'ordinary',
      })

      const origAppend = swarm.board.append.bind(swarm.board)
      let releaseFirst!: () => void
      const firstGate = new Promise<void>((r) => {
        releaseFirst = r
      })
      let entered = false
      swarm.board.append = (async (input) => {
        if (!entered) {
          entered = true
          await firstGate
        }
        return origAppend(input)
      }) as typeof swarm.board.append

      const firstAssign = callTask(swarm, 'coordinator', 'assign', {
        task_id: 't-kill',
        owner: 'beta',
        brief: 'hold queue',
      })
      await new Promise((r) => setTimeout(r, 15))
      const queuedUpdate = callTask(swarm, 'author', 'update', {
        task_id: 't-kill',
        title: 'should not commit after kill',
      })
      const queuedExpect = expect(queuedUpdate).rejects.toThrow(/not active/i)
      swarm.board.transitionMember('author', { type: 'kill' })
      releaseFirst()
      await firstAssign
      await queuedExpect
      expect(swarm.board.tasks.getTask('t-kill')?.title).toBe('Kill race')

      await callTask(swarm, 'coordinator', 'create', {
        id: 't-pause',
        thread_id: 'th',
        title: 'Pause race',
        owner: 'beta',
        reviewer_id: 'rev',
        review_policy: 'independent',
      })
      const post = await origAppend({ to: [], agent: 'beta', text: 'evidence' })
      const sub = (await callTask(swarm, 'beta', 'submit', {
        task_id: 't-pause',
        evidence: [{ seq: post.seq }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }

      let releasePauseGate!: () => void
      const pauseGate = new Promise<void>((r) => {
        releasePauseGate = r
      })
      let enteredPause = false
      swarm.board.append = (async (input) => {
        if (!enteredPause) {
          enteredPause = true
          await pauseGate
        }
        return origAppend(input)
      }) as typeof swarm.board.append
      const holdAssign = callTask(swarm, 'coordinator', 'assign', {
        task_id: 't-pause',
        owner: 'beta',
        brief: 'block verdict queue',
      })
      await new Promise((r) => setTimeout(r, 15))
      const queuedVerdict = callTask(swarm, 'rev', 'verdict', {
        task_id: 't-pause',
        submission_id: sub.submission.id,
        expected_revision: sub.task.revision,
        assignment_version: sub.task.assignment_version,
        decision: 'accepted',
        reason: 'must fail while paused',
      })
      const verdictExpect = expect(queuedVerdict).rejects.toThrow(/manually paused/i)
      swarm.board.transitionMember('rev', {
        type: 'hold',
        pause: {
          id: 'hold-1',
          session: 's-rev',
          turn: 1,
          state: 'paused',
          brief: 'manual stop',
        },
      })
      releasePauseGate()
      swarm.board.append = origAppend
      await holdAssign
      await verdictExpect
      expect(swarm.board.tasks.getTask('t-pause')).toMatchObject({
        state: 'in_progress',
        active_submission_id: null,
        assignment_version: sub.task.assignment_version + 1,
      })
      expect(swarm.board.tasksSnapshot().verdicts).toHaveLength(0)

      swarm.board.transitionMember('rev', { type: 'release_hold' })
      const post2 = await origAppend({ to: [], agent: 'beta', text: 'evidence 2' })
      const sub2 = (await callTask(swarm, 'beta', 'submit', {
        task_id: 't-pause',
        evidence: [{ seq: post2.seq }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      await callTask(swarm, 'rev', 'verdict', {
        task_id: 't-pause',
        submission_id: sub2.submission.id,
        expected_revision: sub2.task.revision,
        assignment_version: sub2.task.assignment_version,
        decision: 'accepted',
        reason: 'verified after release_hold',
      })
      expect(swarm.board.tasks.getTask('t-pause')?.state).toBe('done')
    } finally {
      swarm.close()
    }
  })

  it('prevents closed old orchestrator from overwriting new owner runtime.json during finish handoff (D12)', async () => {
    const { swarm, dir, root } = makeHarness('swarmbeat-d12-')
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      role: 'worker',
      brief: 'Do work',
    })
    swarm.onTurnStart('coordinator')
    await swarm.executeTool('alpha', 'read_board', { since: 0 })
    await swarm.executeTool('alpha', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator ready',
    })

    const origAppend = swarm.board.append.bind(swarm.board)
    let releaseDone!: () => void
    const doneGate = new Promise<void>((r) => {
      releaseDone = r
    })
    let appendedDone!: () => void
    const waitAppended = new Promise<void>((r) => {
      appendedDone = r
    })
    swarm.board.append = (async (input) => {
      const res = await origAppend(input)
      appendedDone()
      await doneGate
      return res
    }) as typeof swarm.board.append

    const oldFinish = swarm.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] finishing old owner',
    })
    await waitAppended
    swarm.close()

    const newSwarm = new SwarmOrchestrator({
      dir,
      swarmId: 'tasks-test',
      workspaceRoot: root,
      maxLiveWorkers: 8,
      adapter: new ScriptedSwarmAdapter({
        swarmDir: dir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    try {
      newSwarm.board.setMonitorConfig('off')
      releaseDone()
      await expect(oldFinish).rejects.toThrow(/closed|writer lease/i)

      const runtimeDisk = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as {
        finished: boolean
        monitor_mode?: string
      }
      expect(runtimeDisk.finished).toBe(false)
      expect(runtimeDisk.monitor_mode).toBe('off')
      expect(newSwarm.board.events.all().filter((e) => e.type === 'swarm_finished')).toHaveLength(0)
    } finally {
      newSwarm.close()
    }

    const remount = new Board({ dir, swarmId: 'tasks-test', workspaceRoot: root, readOnly: true })
    try {
      expect(remount.finished).toBe(false)
      expect(remount.monitorMode).toBe('off')
    } finally {
      remount.close()
    }
  })

  it('reconciles tasks.json crash gap before events.jsonl append on read-only vs writable mount and rejects unmatched gaps (E01)', async () => {
    const { swarm, dir, root } = makeHarness('swarmbeat-e01-')
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'author',
      role: 'worker',
      brief: 'Author',
    })
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'rev',
      role: 'verifier',
      brief: 'Verifier',
    })
    swarm.board.updateMemberMetadata('rev', { confinement: 'verified' })
    swarm.onTurnStart('coordinator')
    await callTask(swarm, 'coordinator', 'create_thread', { id: 'th', title: 'Core' })
    await callTask(swarm, 'coordinator', 'create', {
      id: 't1',
      thread_id: 'th',
      title: 'Feature',
      owner: 'author',
      reviewer_id: 'rev',
      review_policy: 'independent',
    })
    const post = await swarm.board.append({ agent: 'author', to: [], text: 'evidence' })
    const sub = (await callTask(swarm, 'author', 'submit', {
      task_id: 't1',
      evidence: [{ seq: post.seq }],
    })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }

    const eventsBefore = readFileSync(join(dir, 'events.jsonl'), 'utf8')
    const headBefore = swarm.board.events.eventHead
    await callTask(swarm, 'rev', 'verdict', {
      task_id: 't1',
      submission_id: sub.submission.id,
      expected_revision: sub.task.revision,
      assignment_version: sub.task.assignment_version,
      decision: 'accepted',
      reason: 'verified',
      request_id: 'v-e01',
    })
    const tasksAfter = readFileSync(join(dir, 'tasks.json'), 'utf8')
    swarm.close()

    writeFileSync(join(dir, 'events.jsonl'), eventsBefore, 'utf8')

    const ro = new Board({ dir, swarmId: 'tasks-test', workspaceRoot: root, readOnly: true })
    try {
      expect(ro.tasks.getTask('t1')?.state).toBe('review')
      expect(ro.tasksSnapshot().verdicts).toHaveLength(0)
      expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).toBe(eventsBefore)
    } finally {
      ro.close()
    }

    const recovered = new SwarmOrchestrator({
      dir,
      swarmId: 'tasks-test',
      workspaceRoot: root,
      maxLiveWorkers: 8,
      adapter: new ScriptedSwarmAdapter({
        swarmDir: dir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    try {
      expect(recovered.board.tasks.getTask('t1')?.state).toBe('done')
      expect(recovered.board.events.eventHead).toBe(headBefore + 1)
      expect(recovered.board.events.all().filter((e) => e.type === 'task_verdict')).toHaveLength(1)
      const retry = (await callTask(recovered, 'rev', 'verdict', {
        task_id: 't1',
        submission_id: sub.submission.id,
        expected_revision: sub.task.revision,
        assignment_version: sub.task.assignment_version,
        decision: 'accepted',
        reason: 'verified',
        request_id: 'v-e01',
      })) as { duplicate?: boolean }
      expect(retry.duplicate).toBe(true)
      await callTask(recovered, 'coordinator', 'update', { task_id: 't1', title: 'Next' })
      expect(recovered.board.events.eventHead).toBe(headBefore + 2)
    } finally {
      recovered.close()
    }

    const badTasks = JSON.parse(tasksAfter) as Record<string, unknown>
    delete badTasks['pending_event']
    badTasks['eventHead'] = headBefore + 5
    writeFileSync(join(dir, 'tasks.json'), JSON.stringify(badTasks), 'utf8')
    expect(() => new Board({ dir, swarmId: 'tasks-test', workspaceRoot: root })).toThrow(
      /eventHead/i,
    )
  })

  it('prevents historical completed [done] key from closing a reopened round even when [reopened] board marker is missing (E04)', async () => {
    const { swarm, dir, root } = makeHarness('swarmbeat-e04-')
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      role: 'worker',
      brief: 'Work',
    })
    swarm.onTurnStart('coordinator')
    await swarm.executeTool('alpha', 'read_board', { since: 0 })
    await swarm.executeTool('alpha', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator r1 done',
    })
    await swarm.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] round 1',
      request_id: 'done-r1',
    })
    await swarm.reopen()
    await swarm.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha round 2 work',
    })
    swarm.close()

    const boardPath = join(dir, 'board.jsonl')
    const filtered = readFileSync(boardPath, 'utf8')
      .split('\n')
      .filter((line) => !line.includes('[reopened]'))
      .join('\n')
    writeFileSync(boardPath, filtered, 'utf8')

    const remount = new SwarmOrchestrator({
      dir,
      swarmId: 'tasks-test',
      workspaceRoot: root,
      maxLiveWorkers: 8,
      adapter: new ScriptedSwarmAdapter({
        swarmDir: dir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    try {
      expect(remount.board.finished).toBe(false)
      const dup = (await remount.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] round 1',
        request_id: 'done-r1',
      })) as { ok: true; duplicate?: boolean }
      expect(dup.duplicate).toBe(true)
      expect(remount.board.finished).toBe(false)
      expect(remount.board.events.all().filter((e) => e.type === 'swarm_finished')).toHaveLength(1)
    } finally {
      remount.close()
    }
  })

  it('stops late finish callbacks from publishing finished state or stopping further members after close on both resolve and reject (E11, E13)', async () => {
    for (const mode of ['resolve', 'reject'] as const) {
      const root = mkdtempSync(join(tmpdir(), `swarmbeat-e11-${mode}-`))
      tempDirs.push(root)
      const dir = join(root, 'board')
      const stopped: string[] = []
      let lateStateChanges = 0
      let lateFinishHooks = 0
      let trackingLate = false
      let releaseStop!: () => void
      let rejectStop!: (err: Error) => void
      const stopGate = new Promise<void>((res, rej) => {
        releaseStop = res
        rejectStop = rej
      })
      let stopStarted!: () => void
      const waitStopStarted = new Promise<void>((r) => {
        stopStarted = r
      })

      const adapter = new ScriptedSwarmAdapter({
        swarmDir: dir,
        workspaceRoot: root,
        models: ['mock-fast'],
      })
      const origStop = adapter.stopMember.bind(adapter)
      adapter.stopMember = async (member) => {
        stopped.push(member.name)
        if (member.name === 'author') {
          stopStarted()
          await stopGate
        }
        return origStop(member)
      }
      const hookedAdapter: SwarmAgentAdapter = Object.assign(adapter, {
        onStateChanged: () => {
          if (trackingLate) lateStateChanges += 1
        },
        onSwarmFinished: () => {
          if (trackingLate) lateFinishHooks += 1
        },
      })

      const oldSwarm = new SwarmOrchestrator({
        dir,
        swarmId: `e11-${mode}`,
        workspaceRoot: root,
        maxLiveWorkers: 8,
        adapter: hookedAdapter,
      })
      oldSwarm.ensureCoordinator({ model: 'mock-fast' })
      await oldSwarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author',
      })
      await oldSwarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        role: 'worker',
        brief: 'Beta',
      })
      oldSwarm.onTurnStart('coordinator')
      await oldSwarm.executeTool('author', 'read_board', { since: 0 })
      await oldSwarm.executeTool('author', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator done',
      })

      const finishPromise = oldSwarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] closing',
      })
      await waitStopStarted
      oldSwarm.close()
      trackingLate = true

      const newSwarm = new SwarmOrchestrator({
        dir,
        swarmId: `e11-${mode}`,
        workspaceRoot: root,
        maxLiveWorkers: 8,
        adapter: new ScriptedSwarmAdapter({
          swarmDir: dir,
          workspaceRoot: root,
          models: ['mock-fast'],
        }),
      })
      try {
        await newSwarm.reopen()
        newSwarm.board.setMonitorConfig('off')
        const beforeDisk = ['runtime.json', 'members.json', 'events.jsonl']
          .map((f) => readFileSync(join(dir, f), 'utf8'))
          .join('|')
        if (mode === 'resolve') releaseStop()
        else rejectStop(new Error('stopMember interrupted'))

        await finishPromise
        const afterDisk = ['runtime.json', 'members.json', 'events.jsonl']
          .map((f) => readFileSync(join(dir, f), 'utf8'))
          .join('|')
        expect(afterDisk).toBe(beforeDisk)
        expect(stopped).toEqual(['author'])
        expect(lateStateChanges).toBe(0)
        expect(lateFinishHooks).toBe(0)
        expect(newSwarm.board.finished).toBe(false)
        expect(newSwarm.board.monitorMode).toBe('off')
      } finally {
        newSwarm.close()
      }
    }
  })
})

function reopenedCheck(board: Board): void {
  board.close()
}
