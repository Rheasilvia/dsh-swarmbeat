import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as PlatformModule from '@host/platform'

let failCommitTarget: number | null = null
let trippedCount = 0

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
  trippedCount = 0
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Committed seq-floor I/O failure recovery (C09, C10)', () => {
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
          text: '@alpha once only',
          request_id: 'req-c09',
        }),
      ).rejects.toThrow(/EIO/i)
      expect(trippedCount).toBe(1)

      failCommitTarget = null
      const retry = (await swarm.executeTool('coordinator', 'post_message', {
        text: '@alpha once only',
        request_id: 'req-c09',
      })) as { seq: number; duplicate?: boolean }
      expect(retry.seq).toBe(targetSeq)
      expect(retry.duplicate).toBe(true)

      const secondRetry = (await swarm.executeTool('coordinator', 'post_message', {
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
        reopened.append({ agent: 'coordinator', channel: 'backend', text: '@alpha blocked' }),
      ).rejects.toThrow(/archived|channel/i)
    } finally {
      reopened.close()
    }
  })
})
