import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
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
          text: '@alpha bad refs',
          task_id: 'missing-task',
          thread_id: 'missing-thread',
        }),
      ).rejects.toThrow(/unknown task_id/i)
      expect(swarm.board.head).toBe(headBeforeReplay)

      const unlinked = await swarm.executeTool('coordinator', 'post_message', {
        text: '@alpha unlinked ordinary note',
      })
      expect(unlinked.ok).toBe(true)
    } finally {
      swarm.close()
    }
  })
})
