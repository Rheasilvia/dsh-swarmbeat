import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Board } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

function makeHarness(prefix = 'swarmbeat-t04-') {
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
    swarmId: 'idem',
    workspaceRoot: root,
    maxLiveWorkers: 4,
    adapter,
  })
  swarm.ensureCoordinator({ model: 'mock-fast' })
  return { root, dir, adapter, swarm }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 04 post_message idempotency', () => {
  it('deduplicates 8 concurrent identical keyed posts without repeating wakeups or charging extra tokens', async () => {
    const { swarm, adapter } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'work',
        workspace: 'inherit',
      })
      swarm.onTurnStart('coordinator')
      const beforePosts = swarm.board.posts().length
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          swarm.executeTool('coordinator', 'post_message', {
            to: ['@alpha'],
            text: '@alpha check',
            request_id: 'same-key',
          }),
        ),
      )
      expect(results.filter((r) => r.ok)).toHaveLength(8)
      expect(swarm.board.posts().length - beforePosts).toBe(1)
      const seqs = new Set(results.map((r) => r.seq))
      expect(seqs.size).toBe(1)
      const duplicates = results.filter((r) => (r as { duplicate?: boolean }).duplicate === true)
      expect(duplicates).toHaveLength(7)
      const turns = adapter.getConversationsSnapshot()['alpha']!.messages
      const wakes = turns.filter((m) => m.meta?.['kind'] === 'wake')
      expect(wakes).toHaveLength(1)
      expect(wakes[0]?.content).toContain('@alpha check')
    } finally {
      swarm.close()
    }
  })

  it('returns request_conflict on intent mismatch and scopes keys by actor and board', async () => {
    const { swarm, dir } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'work',
        workspace: 'inherit',
      })
      swarm.onTurnStart('coordinator')
      const first = await swarm.executeTool('coordinator', 'post_message', {
        to: ['@alpha'],
        text: '@alpha v1',
        request_id: 'shared-k',
      })
      expect(first.ok).toBe(true)

      await expect(
        swarm.executeTool('coordinator', 'post_message', {
          to: ['@alpha'],
          text: '@alpha v2',
          request_id: 'shared-k',
        }),
      ).rejects.toThrow(/conflict|request_id/i)

      await expect(
        swarm.executeTool('coordinator', 'post_message', {
          to: ['@alpha'],
          text: '@alpha v1',
          channel: 'main',
          request_id: 'shared-k',
        }),
      ).rejects.toThrow(/conflict|request_id/i)

      const fromAlpha = await swarm.executeTool('alpha', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator independent',
        request_id: 'shared-k',
      })
      expect(fromAlpha.ok).toBe(true)
      expect(fromAlpha.seq).not.toBe(first.seq)

      const repeatNoKey1 = await swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: 'repeat',
      })
      const repeatNoKey2 = await swarm.executeTool('coordinator', 'post_message', {
        to: [],
        text: 'repeat',
      })
      expect(repeatNoKey2.seq).toBeGreaterThan(repeatNoKey1.seq)
    } finally {
      swarm.close()
    }

    const reloaded = new Board({ dir, swarmId: 'idem', readOnly: true })
    expect(reloaded.posts().some((p) => p.request_id === 'shared-k')).toBe(true)
    reloaded.close()
  })

  it('recovers idempotency across restart and never closes a reopened round with a stale keyed [done]', async () => {
    const { root, dir, adapter, swarm } = makeHarness()
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'work',
      workspace: 'inherit',
    })
    swarm.onTurnStart('coordinator')
    await swarm.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha finish slice',
    })
    swarm.board.markRead('alpha', swarm.board.head)
    const done1 = await swarm.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] round 1 complete',
      request_id: 'close-r1',
    })
    expect(done1.ok).toBe(true)
    expect(swarm.board.finished).toBe(true)
    swarm.close()

    const restarted = new SwarmOrchestrator({
      dir,
      swarmId: 'idem',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    try {
      await restarted.reopen({ model: 'mock-fast' })
      expect(restarted.board.finished).toBe(false)
      const replayed = await restarted.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] round 1 complete',
        request_id: 'close-r1',
      })
      expect(replayed.ok).toBe(true)
      expect(replayed.seq).toBe(done1.seq)
      expect((replayed as { duplicate?: boolean }).duplicate).toBe(true)
      expect(restarted.board.finished).toBe(false)
    } finally {
      restarted.close()
    }
  })

  it('preserves full first-attempt warnings on keyed retry of a directed [done] post without side effects', async () => {
    const { swarm } = makeHarness('swarmbeat-a13-')
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        brief: 'work',
        workspace: 'inherit',
      })
      swarm.onTurnStart('coordinator')
      const input = { to: ['@author'], request_id: 'warn-done', text: '[done] @author confirm' }
      const first = await swarm.executeTool('coordinator', 'post_message', input)
      const retry = await swarm.executeTool('coordinator', 'post_message', input)
      expect(first.warnings?.length).toBeGreaterThan(0)
      expect(retry.duplicate).toBe(true)
      expect(retry.seq).toBe(first.seq)
      expect(retry.warnings).toEqual(first.warnings)
      expect(swarm.board.finished).toBe(false)
    } finally {
      swarm.close()
    }
  })
})
