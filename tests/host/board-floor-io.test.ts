import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as PlatformModule from '@host/platform'

let failCommitTarget: number | null = null
let failTasksOnce = false
let failFinishedRuntimeOnce = false
let trippedCount = 0
let tasksTrippedCount = 0
let runtimeTrippedCount = 0

vi.mock('@host/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof PlatformModule>()
  return {
    ...actual,
    writeJsonAtomic: (path: string, data: unknown) => {
      if (
        failCommitTarget !== null &&
        path.endsWith('seq-floor.json') &&
        typeof data === 'object' &&
        data !== null &&
        (data as { committed?: number }).committed === failCommitTarget
      ) {
        trippedCount += 1
        const err = new Error('injected EIO on seq-floor committed write') as NodeJS.ErrnoException
        err.code = 'EIO'
        throw err
      }
      if (failTasksOnce && path.endsWith('tasks.json')) {
        failTasksOnce = false
        tasksTrippedCount += 1
        const err = new Error('injected EIO on tasks.json write') as NodeJS.ErrnoException
        err.code = 'EIO'
        throw err
      }
      if (
        failFinishedRuntimeOnce &&
        path.endsWith('runtime.json') &&
        typeof data === 'object' &&
        data !== null &&
        (data as { finished?: boolean }).finished === true
      ) {
        failFinishedRuntimeOnce = false
        runtimeTrippedCount += 1
        const err = new Error('injected EIO on runtime.json write') as NodeJS.ErrnoException
        err.code = 'EIO'
        throw err
      }
      actual.writeJsonAtomic(path, data)
    },
  }
})

import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

afterEach(() => {
  failCommitTarget = null
  failTasksOnce = false
  failFinishedRuntimeOnce = false
  trippedCount = 0
  tasksTrippedCount = 0
  runtimeTrippedCount = 0
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Committed seq-floor I/O failure recovery (C09, C10)', () => {
  it('repairs the committed sequence on keyed retry and only notifies once across remounts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-floor-'))
    tempDirs.push(dir)
    const notified: number[] = []
    const mount = () => {
      const board = new Board({ dir, swarmId: 'floor', workspaceRoot: dir })
      board.onPost(({ seq }) => notified.push(seq))
      return board
    }
    const request = { agent: 'alpha', text: 'once', to: [], request_id: 'first' }
    const floor = (): unknown => JSON.parse(readFileSync(join(dir, 'seq-floor.json'), 'utf8'))
    let board = mount()
    try {
      board.addMember({ name: 'alpha', role: 'worker' })
      failCommitTarget = 1
      await expect(board.append(request)).rejects.toMatchObject({ code: 'EIO' })
      expect(notified).toEqual([])
      failCommitTarget = null
      await expect(board.append(request)).resolves.toMatchObject({ seq: 1, duplicate: true })
      expect(floor()).toMatchObject({ committed: 1 })
      expect(notified).toEqual([1])
      board.close()
      board = mount()
      await expect(board.append(request)).resolves.toMatchObject({ seq: 1, duplicate: true })
      expect(board.posts()).toHaveLength(1)
      expect(floor()).toMatchObject({ committed: 1 })
      expect(notified).toEqual([1])
    } finally {
      board.close()
    }
  })

  it('keeps request_id retries idempotent and fires onPost once when seq-floor commit fails after durable append (C09)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-c09-'))
    tempDirs.push(root)
    const dir = join(root, 'board')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 'c09-test',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    const receivedSeqs: number[] = []
    swarm.board.onPost((record) => {
      receivedSeqs.push(record.seq)
    })

    try {
      swarm.ensureCoordinator({ model: 'mock-fast' })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        role: 'worker',
        brief: 'Worker alpha',
      })
      swarm.onTurnStart('coordinator')
      const targetSeq = swarm.board.head + 1
      failCommitTarget = targetSeq

      await expect(
        swarm.executeTool('coordinator', 'post_message', {
          to: ['@alpha'],
          text: '@alpha once only',
          request_id: 'req-c09',
        }),
      ).rejects.toThrow(/EIO/i)
      expect(trippedCount).toBe(1)

      failCommitTarget = null
      const retry = (await swarm.executeTool('coordinator', 'post_message', {
        to: ['@alpha'],
        text: '@alpha once only',
        request_id: 'req-c09',
      })) as { seq: number; duplicate?: boolean }
      expect(retry.seq).toBe(targetSeq)
      expect(retry.duplicate).toBe(true)

      const secondRetry = (await swarm.executeTool('coordinator', 'post_message', {
        to: ['@alpha'],
        text: '@alpha once only',
        request_id: 'req-c09',
      })) as { seq: number; duplicate?: boolean }
      expect(secondRetry.seq).toBe(targetSeq)
      expect(secondRetry.duplicate).toBe(true)
      expect(receivedSeqs.filter((seq) => seq === targetSeq)).toHaveLength(1)

      const floorAfterHeal = JSON.parse(readFileSync(join(dir, 'seq-floor.json'), 'utf8')) as {
        committed?: number
      }
      expect(floorAfterHeal.committed).toBe(targetSeq)
      expect(swarm.board.posts().filter((p) => p.text === '@alpha once only')).toHaveLength(1)
    } finally {
      swarm.close()
    }

    const reopened = new SwarmOrchestrator({
      dir,
      swarmId: 'c09-test',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter: new ScriptedSwarmAdapter({
        swarmDir: dir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    try {
      const afterRestart = (await reopened.executeTool('coordinator', 'post_message', {
        to: ['@alpha'],
        text: '@alpha once only',
        request_id: 'req-c09',
      })) as { seq: number; duplicate?: boolean }
      expect(afterRestart.duplicate).toBe(true)
      expect(reopened.board.posts().filter((p) => p.text === '@alpha once only')).toHaveLength(1)
    } finally {
      reopened.close()
    }
  })

  it('preserves durable archive control records when seq-floor commit fails (C10)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-c10-'))
    tempDirs.push(dir)
    const board = new Board({ dir, swarmId: 'c10-test', workspaceRoot: dir })
    try {
      board.addMember({
        name: 'coordinator',
        role: 'coordinator',
        conversation_id: 'c0',
        status: 'waiting',
      })
      board.addMember({
        name: 'alpha',
        role: 'worker',
        conversation_id: 'c1',
        status: 'waiting',
      })
      await board.createChannel({ name: 'backend', by: 'coordinator', topic: 'API' })
      await board.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' })
      failCommitTarget = board.head + 1
      await expect(board.archiveChannel({ name: 'backend', by: 'coordinator' })).rejects.toThrow(
        /EIO/i,
      )
      expect(trippedCount).toBe(1)
      failCommitTarget = null
    } finally {
      board.close()
    }

    const reopened = new Board({ dir, swarmId: 'c10-test', workspaceRoot: dir })
    try {
      await expect(
        reopened.append({
          agent: 'coordinator',
          channel: 'backend',
          to: ['@alpha'],
          text: '@alpha blocked',
        }),
      ).rejects.toThrow(/archived|channel/i)
    } finally {
      reopened.close()
    }
  })

  it('completes [done] exactly once on same-round retry after seq-floor EIO without re-closing reopened rounds (D06/D15)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-d06-'))
    tempDirs.push(root)
    const dir = join(root, 'board')
    const makeSwarm = () =>
      new SwarmOrchestrator({
        dir,
        swarmId: 'd06-test',
        workspaceRoot: root,
        maxLiveWorkers: 4,
        adapter: new ScriptedSwarmAdapter({
          swarmDir: dir,
          workspaceRoot: root,
          models: ['mock-fast'],
        }),
      })
    const swarm = makeSwarm()
    try {
      swarm.ensureCoordinator({ model: 'mock-fast' })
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
        text: '@coordinator done',
      })

      failCommitTarget = swarm.board.head + 1
      await expect(
        swarm.executeTool('coordinator', 'post_message', {
          to: [],
          text: '[done] round 1 complete',
          request_id: 'done-d06',
        }),
      ).rejects.toThrow(/EIO/i)
      expect(trippedCount).toBe(1)
      expect(swarm.board.finished).toBe(false)

      failCommitTarget = null
      const retry = (await swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] round 1 complete',
        request_id: 'done-d06',
      })) as { ok: true; duplicate?: boolean; seq: number }
      expect(retry.ok).toBe(true)
      expect(retry.duplicate).toBe(true)
      expect(swarm.board.finished).toBe(true)
      expect(swarm.board.posts().filter((p) => p.text === '[done] round 1 complete')).toHaveLength(
        1,
      )
      expect(swarm.board.events.all().filter((e) => e.type === 'swarm_finished')).toHaveLength(1)

      await swarm.reopen()
      expect(swarm.board.finished).toBe(false)
      const oldRetry = (await swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] round 1 complete',
        request_id: 'done-d06',
      })) as { ok: true; duplicate?: boolean }
      expect(oldRetry.duplicate).toBe(true)
      expect(swarm.board.finished).toBe(false)
    } finally {
      swarm.close()
    }
  })

  it('recovers assign after tasks.json EIO across same-instance retry, restart retry, and subsequent writes (D07)', async () => {
    const runScenario = async (restartBeforeRetry: boolean) => {
      const root = mkdtempSync(join(tmpdir(), 'swarmbeat-d07-'))
      tempDirs.push(root)
      const dir = join(root, 'board')
      const makeSwarm = () =>
        new SwarmOrchestrator({
          dir,
          swarmId: 'd07-test',
          workspaceRoot: root,
          maxLiveWorkers: 4,
          adapter: new ScriptedSwarmAdapter({
            swarmDir: dir,
            workspaceRoot: root,
            models: ['mock-fast'],
          }),
        })
      const observedOwners: Array<string | null> = []
      const swarm = makeSwarm()
      swarm.board.onPost((msg) => {
        if (msg.kind === 'brief') {
          observedOwners.push(swarm.board.tasks.getTask('t1')?.owner ?? null)
        }
      })
      try {
        swarm.ensureCoordinator({ model: 'mock-fast' })
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'author',
          role: 'worker',
          brief: 'Author',
        })
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'beta',
          role: 'worker',
          brief: 'Beta',
        })
        swarm.onTurnStart('coordinator')
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'create_thread',
          payload: JSON.stringify({ id: 'th', title: 'Core' }),
        })
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'create',
          payload: JSON.stringify({
            id: 't1',
            thread_id: 'th',
            title: 'Task',
            owner: 'author',
          }),
        })

        const revBefore = swarm.board.tasks.getTask('t1')!.revision
        failTasksOnce = true
        await expect(
          swarm.executeTool('coordinator', 'swarm', {
            action: 'task',
            task_op: 'assign',
            payload: JSON.stringify({
              task_id: 't1',
              owner: 'beta',
              brief: 'take over',
              request_id: 'assign-d07',
              expected_revision: revBefore,
            }),
          }),
        ).rejects.toThrow(/EIO/i)
        expect(tasksTrippedCount).toBe(1)
        expect(swarm.board.tasks.getTask('t1')?.owner).toBe('author')
        expect(observedOwners).toEqual([])

        let active = swarm
        if (restartBeforeRetry) {
          swarm.close()
          active = makeSwarm()
          active.board.onPost((msg) => {
            if (msg.kind === 'brief') {
              observedOwners.push(active.board.tasks.getTask('t1')?.owner ?? null)
            }
          })
        }
        try {
          const retry = (await active.executeTool('coordinator', 'swarm', {
            action: 'task',
            task_op: 'assign',
            payload: JSON.stringify({
              task_id: 't1',
              owner: 'beta',
              brief: 'take over',
              request_id: 'assign-d07',
              expected_revision: revBefore,
            }),
          })) as { ok: true; task: { owner: string }; brief_seq: number }
          expect(retry.ok).toBe(true)
          expect(retry.task.owner).toBe('beta')
          expect(retry.brief_seq).toBeGreaterThan(0)
          expect(active.board.posts().filter((p) => p.kind === 'brief')).toHaveLength(1)
          expect(observedOwners).toEqual(['beta'])

          const dupRetry = (await active.executeTool('coordinator', 'swarm', {
            action: 'task',
            task_op: 'assign',
            payload: JSON.stringify({
              task_id: 't1',
              owner: 'beta',
              brief: 'take over',
              request_id: 'assign-d07',
              expected_revision: revBefore,
            }),
          })) as { ok: true; duplicate?: boolean }
          expect(dupRetry.duplicate).toBe(true)
          expect(observedOwners).toEqual(['beta'])

          await active.executeTool('beta', 'swarm', {
            action: 'task',
            task_op: 'update',
            payload: JSON.stringify({ task_id: 't1', title: 'Updated by beta' }),
          })
          expect(active.board.tasks.getTask('t1')?.title).toBe('Updated by beta')
        } finally {
          active.close()
        }

        const remount = new Board({ dir, swarmId: 'd07-test', workspaceRoot: root, readOnly: true })
        try {
          expect(remount.tasks.getTask('t1')?.owner).toBe('beta')
          expect(remount.tasks.getTask('t1')?.title).toBe('Updated by beta')
        } finally {
          remount.close()
        }
      } finally {
        swarm.close()
      }
      tasksTrippedCount = 0
    }

    await runScenario(false)
    await runScenario(true)
  })

  it('defers assign Brief notification until new owner commits after seq-floor EIO and suppresses stale Round-1 retry broadcasts after reopen (D08/D13)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-d08-d13-'))
    tempDirs.push(root)
    const dir = join(root, 'board')
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 'd08-d13',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter: new ScriptedSwarmAdapter({
        swarmDir: dir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    const briefOwners: Array<string | null> = []
    const postedSeqs: number[] = []
    swarm.board.onPost((msg) => {
      postedSeqs.push(msg.seq)
      if (msg.kind === 'brief') briefOwners.push(swarm.board.tasks.getTask('t1')?.owner ?? null)
    })
    try {
      swarm.ensureCoordinator({ model: 'mock-fast' })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        role: 'worker',
        brief: 'Beta',
      })
      swarm.onTurnStart('coordinator')
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create_thread',
        payload: JSON.stringify({ id: 'th', title: 'Core' }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create',
        payload: JSON.stringify({ id: 't1', thread_id: 'th', title: 'Task', owner: 'author' }),
      })

      failCommitTarget = swarm.board.head + 1
      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'assign',
          payload: JSON.stringify({
            task_id: 't1',
            owner: 'beta',
            brief: 'handoff',
            request_id: 'assign-d08',
          }),
        }),
      ).rejects.toThrow(/EIO/i)
      expect(trippedCount).toBe(1)
      expect(briefOwners).toEqual([])

      failCommitTarget = null
      const retryAssign = (await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign',
        payload: JSON.stringify({
          task_id: 't1',
          owner: 'beta',
          brief: 'handoff',
          request_id: 'assign-d08',
        }),
      })) as { ok: true; task: { owner: string } }
      expect(retryAssign.task.owner).toBe('beta')
      expect(briefOwners).toEqual(['beta'])

      trippedCount = 0
      const staleSeq = swarm.board.head + 1
      failCommitTarget = staleSeq
      await expect(
        swarm.executeTool('coordinator', 'post_message', {
          to: ['@author'],
          text: 'Round 1 delayed note about @alpha',
          request_id: 'r1-d13',
        }),
      ).rejects.toThrow(/EIO/i)
      expect(trippedCount).toBe(1)
      expect(postedSeqs.filter((s) => s === staleSeq)).toHaveLength(0)

      failCommitTarget = null
      await swarm.executeTool('author', 'read_board', { since: 0 })
      await swarm.executeTool('author', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator ready',
      })
      await swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] round 1 closed',
      })
      await swarm.reopen()

      const lateRetry = (await swarm.executeTool('coordinator', 'post_message', {
        to: ['@author'],
        text: 'Round 1 delayed note about @alpha',
        request_id: 'r1-d13',
      })) as { ok: true; duplicate?: boolean; seq: number }
      expect(lateRetry.duplicate).toBe(true)
      expect(lateRetry.seq).toBe(staleSeq)
      expect(postedSeqs.filter((s) => s === staleSeq)).toHaveLength(0)
    } finally {
      swarm.close()
    }
  })

  it('delivers persisted pending broadcasts exactly once after restart for assign and ordinary post floor EIO (E02, E03, E20)', async () => {
    const flushMicrotasks = async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    }
    const runRestartDelivery = async (mode: 'assign-floor' | 'post-floor') => {
      const root = mkdtempSync(join(tmpdir(), `swarmbeat-${mode}-`))
      tempDirs.push(root)
      const dir = join(root, 'board')
      const makeSwarm = () => {
        const deliveries: number[][] = []
        const adapter = new ScriptedSwarmAdapter({
          swarmDir: dir,
          workspaceRoot: root,
          models: ['mock-fast'],
        })
        const origDeliver = adapter.deliverTurn.bind(adapter)
        adapter.deliverTurn = async (member, delivery) => {
          if (member.name === 'beta') deliveries.push([...delivery.seqs])
          return origDeliver(member, delivery)
        }
        const swarm = new SwarmOrchestrator({
          dir,
          swarmId: `id-${mode}`,
          workspaceRoot: root,
          maxLiveWorkers: 4,
          adapter,
        })
        return { swarm, deliveries }
      }

      const first = makeSwarm()
      try {
        first.swarm.ensureCoordinator({ model: 'mock-fast' })
        await first.swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'author',
          role: 'worker',
          brief: 'Author',
        })
        await first.swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'beta',
          role: 'worker',
          brief: 'Beta',
        })
        first.swarm.onTurnStart('coordinator')
        first.swarm.board.transitionMember('beta', {
          type: 'park',
          since: first.swarm.board.head,
          mentionsOnly: true,
        })
        await first.swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'create_thread',
          payload: JSON.stringify({ id: 'th', title: 'Core' }),
        })
        await first.swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'create',
          payload: JSON.stringify({ id: 't1', thread_id: 'th', title: 'Task', owner: 'author' }),
        })
        const targetSeq = first.swarm.board.head + 1
        failCommitTarget = targetSeq
        if (mode === 'assign-floor') {
          await expect(
            first.swarm.executeTool('coordinator', 'swarm', {
              action: 'task',
              task_op: 'assign',
              payload: JSON.stringify({
                task_id: 't1',
                owner: 'beta',
                brief: 'take over',
                request_id: 'req-e03',
              }),
            }),
          ).rejects.toThrow(/EIO/i)
        } else {
          await expect(
            first.swarm.executeTool('coordinator', 'post_message', {
              to: ['@beta'],
              text: '@beta check this',
              request_id: 'req-e20',
            }),
          ).rejects.toThrow(/EIO/i)
        }
        expect(trippedCount).toBe(1)
        failCommitTarget = null
        first.swarm.close()

        const second = makeSwarm()
        const seenPosts: number[] = []
        second.swarm.board.onPost((msg) => {
          seenPosts.push(msg.seq)
        })
        try {
          const callOnce = () =>
            mode === 'assign-floor'
              ? second.swarm.executeTool('coordinator', 'swarm', {
                  action: 'task',
                  task_op: 'assign',
                  payload: JSON.stringify({
                    task_id: 't1',
                    owner: 'beta',
                    brief: 'take over',
                    request_id: 'req-e03',
                  }),
                })
              : second.swarm.executeTool('coordinator', 'post_message', {
                  to: ['@beta'],
                  text: '@beta check this',
                  request_id: 'req-e20',
                })
          await callOnce()
          await flushMicrotasks()
          await callOnce()
          await flushMicrotasks()
          expect(seenPosts).toEqual([targetSeq])
          expect(second.deliveries).toHaveLength(1)
          expect(second.deliveries[0]).toContain(targetSeq)
          const detail = second.swarm.board.deliveryDetail(targetSeq)
          expect(detail.recipients.find((r) => r.recipient === 'beta')?.status).toBe('admitted')
          if (mode === 'assign-floor') {
            expect(second.swarm.board.tasks.getTask('t1')?.owner).toBe('beta')
          }
        } finally {
          second.swarm.close()
        }
      } finally {
        first.swarm.close()
      }
      trippedCount = 0
    }

    await runRestartDelivery('assign-floor')
    await runRestartDelivery('post-floor')
  })

  it('hides uncommitted assign Brief from read_board and unrelated wake deliveries, and rejects premature post_message retries (E08, E09, E14)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-e08-e09-e14-'))
    tempDirs.push(root)
    const dir = join(root, 'board')
    const betaDeliveries: number[][] = []
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const origDeliver = adapter.deliverTurn.bind(adapter)
    adapter.deliverTurn = async (member, delivery) => {
      if (member.name === 'beta') betaDeliveries.push([...delivery.seqs])
      return origDeliver(member, delivery)
    }
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 'e08-e09-e14',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    const briefOwners: Array<string | null> = []
    swarm.board.onPost((msg) => {
      if (msg.kind === 'brief') briefOwners.push(swarm.board.tasks.getTask('t1')?.owner ?? null)
    })
    try {
      swarm.ensureCoordinator({ model: 'mock-fast' })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        role: 'worker',
        brief: 'Beta',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.transitionMember('beta', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create_thread',
        payload: JSON.stringify({ id: 'th', title: 'Core' }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create',
        payload: JSON.stringify({ id: 't1', thread_id: 'th', title: 'Task', owner: 'author' }),
      })
      const rev1 = swarm.board.tasks.getTask('t1')!.revision
      const briefSeq = swarm.board.head + 1
      failTasksOnce = true
      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'assign',
          payload: JSON.stringify({
            task_id: 't1',
            owner: 'beta',
            brief: 'take over',
            request_id: 'req-uncommitted',
            expected_revision: rev1,
          }),
        }),
      ).rejects.toThrow(/EIO/i)
      expect(tasksTrippedCount).toBe(1)

      await expect(
        swarm.executeTool('coordinator', 'post_message', {
          to: ['@beta'],
          text: '@beta take over',
          kind: 'brief',
          task_id: 't1',
          thread_id: 'th',
          request_id: 'req-uncommitted',
        }),
      ).rejects.toMatchObject({ diagnostic: { code: 'request_conflict', file: 'board' } })
      expect(briefOwners).toEqual([])

      const readRes = (await swarm.executeTool('beta', 'read_board', { since: 0 })) as {
        readonly messages: ReadonlyArray<{ readonly seq: number }>
      }
      expect(readRes.messages.some((m) => m.seq === briefSeq)).toBe(false)

      betaDeliveries.length = 0
      const ping = (await swarm.executeTool('coordinator', 'post_message', {
        to: ['@beta'],
        text: '@beta unrelated ping',
      })) as { seq: number }
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
      expect(betaDeliveries).toHaveLength(1)
      expect(betaDeliveries[0]).toContain(ping.seq)
      expect(betaDeliveries[0]).not.toContain(briefSeq)
      expect(
        swarm.board.deliveryDetail(briefSeq).recipients.find((r) => r.recipient === 'beta')?.status,
      ).toBeUndefined()

      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign',
        payload: JSON.stringify({
          task_id: 't1',
          owner: 'beta',
          brief: 'take over',
          request_id: 'req-uncommitted',
          expected_revision: rev1,
        }),
      })
      expect(briefOwners).toEqual(['beta'])
      expect(swarm.board.tasks.getTask('t1')?.owner).toBe('beta')
    } finally {
      swarm.close()
    }
  })

  it('rejects stale uncommitted assign retries across reopen and after brief-less reassignment (E05, E06)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-e05-e06-'))
    tempDirs.push(root)
    const dir = join(root, 'board')
    const swarm = new SwarmOrchestrator({
      dir,
      swarmId: 'e05-e06',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter: new ScriptedSwarmAdapter({
        swarmDir: dir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    try {
      swarm.ensureCoordinator({ model: 'mock-fast' })
      for (const name of ['author', 'beta', 'gamma']) {
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name,
          role: 'worker',
          brief: `Worker ${name}`,
        })
      }
      swarm.onTurnStart('coordinator')
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create_thread',
        payload: JSON.stringify({ id: 'th', title: 'Core' }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create',
        payload: JSON.stringify({ id: 't1', thread_id: 'th', title: 'T1', owner: 'author' }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create',
        payload: JSON.stringify({ id: 't2', thread_id: 'th', title: 'T2', owner: 'author' }),
      })

      failCommitTarget = swarm.board.head + 1
      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'assign',
          payload: JSON.stringify({
            task_id: 't1',
            owner: 'beta',
            brief: 'round 1 handoff',
            request_id: 'req-e05',
          }),
        }),
      ).rejects.toThrow(/EIO/i)
      failCommitTarget = null

      await swarm.executeTool('author', 'read_board', { since: 0 })
      await swarm.executeTool('author', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator done',
      })
      await swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] close round 1',
      })
      await swarm.reopen()

      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'assign',
          payload: JSON.stringify({
            task_id: 't1',
            owner: 'beta',
            brief: 'round 1 handoff',
            request_id: 'req-e05',
          }),
        }),
      ).rejects.toThrow(/stale assign request_id/i)
      expect(swarm.board.tasks.getTask('t1')?.owner).toBe('author')

      failCommitTarget = swarm.board.head + 1
      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'assign',
          payload: JSON.stringify({
            task_id: 't2',
            owner: 'beta',
            brief: 'no expected_revision',
            request_id: 'req-e06',
          }),
        }),
      ).rejects.toThrow(/EIO/i)
      failCommitTarget = null

      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign',
        payload: JSON.stringify({ task_id: 't2', owner: 'gamma' }),
      })
      expect(swarm.board.tasks.getTask('t2')?.owner).toBe('gamma')

      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'assign',
          payload: JSON.stringify({
            task_id: 't2',
            owner: 'beta',
            brief: 'no expected_revision',
            request_id: 'req-e06',
          }),
        }),
      ).rejects.toThrow(/stale assign request_id/i)
      expect(swarm.board.tasks.getTask('t2')?.owner).toBe('gamma')
    } finally {
      swarm.close()
    }
  })

  it('rolls back finished flag when runtime.json write fails on [done] and recovers cleanly on same-instance and restart retries (E10)', async () => {
    const runE10 = async (restartBeforeRetry: boolean) => {
      const root = mkdtempSync(join(tmpdir(), 'swarmbeat-e10-'))
      tempDirs.push(root)
      const dir = join(root, 'board')
      const makeSwarm = () =>
        new SwarmOrchestrator({
          dir,
          swarmId: 'e10-test',
          workspaceRoot: root,
          maxLiveWorkers: 4,
          adapter: new ScriptedSwarmAdapter({
            swarmDir: dir,
            workspaceRoot: root,
            models: ['mock-fast'],
          }),
        })
      const swarm = makeSwarm()
      try {
        swarm.ensureCoordinator({ model: 'mock-fast' })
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
          text: '@coordinator done',
        })

        failFinishedRuntimeOnce = true
        await expect(
          swarm.executeTool('coordinator', 'post_message', {
            to: [],
            text: '[done] complete',
            request_id: 'done-e10',
          }),
        ).rejects.toThrow(/EIO/i)
        expect(runtimeTrippedCount).toBe(1)
        expect(swarm.board.finished).toBe(false)
        const rtBefore = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as {
          finished: boolean
        }
        expect(rtBefore.finished).toBe(false)
        expect(swarm.board.events.all().filter((e) => e.type === 'swarm_finished')).toHaveLength(0)

        let active = swarm
        if (restartBeforeRetry) {
          swarm.close()
          active = makeSwarm()
        }
        try {
          const retry = (await active.executeTool('coordinator', 'post_message', {
            to: [],
            text: '[done] complete',
            request_id: 'done-e10',
          })) as { ok: true; duplicate?: boolean }
          expect(retry.ok).toBe(true)
          expect(retry.duplicate).toBe(true)
          expect(active.board.finished).toBe(true)
          const rtAfter = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as {
            finished: boolean
          }
          expect(rtAfter.finished).toBe(true)
          expect(active.board.events.all().filter((e) => e.type === 'swarm_finished')).toHaveLength(
            1,
          )
          expect(active.board.posts().filter((p) => p.text === '[done] complete')).toHaveLength(1)
        } finally {
          active.close()
        }
      } finally {
        swarm.close()
      }
      runtimeTrippedCount = 0
    }

    await runE10(false)
    await runE10(true)
  })
})
