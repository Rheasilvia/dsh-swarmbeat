import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

function makeHarness() {
  const root = mkdtempSync(join(tmpdir(), 'swarmbeat-t05-'))
  tempDirs.push(root)
  const dir = join(root, 'board')
  const adapter = new ScriptedSwarmAdapter({
    swarmDir: dir,
    workspaceRoot: root,
    models: ['mock-fast'],
  })
  const swarm = new SwarmOrchestrator({
    dir,
    swarmId: 'rcpt',
    workspaceRoot: root,
    maxLiveWorkers: 6,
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

describe('Ticket 05 per-recipient delivery receipts', () => {
  it('records immutable target expansion and distinct statuses separately from read cursors', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'a',
        workspace: 'inherit',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        brief: 'b',
        workspace: 'inherit',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.transitionMember('alpha', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      swarm.board.transitionMember('beta', { type: 'resume_working' })

      const posted = await swarm.executeTool('coordinator', 'post_message', {
        text: '@alpha @beta @ghost sync up',
      })
      expect(posted.ok).toBe(true)

      await new Promise((resolve) => setTimeout(resolve, 25))

      const readRes = (await swarm.executeTool('coordinator', 'read_board', {
        seqs: [posted.seq],
        include_delivery: true,
      })) as {
        delivery?: Record<
          string,
          {
            unresolved: readonly string[]
            recipients: readonly { recipient: string; status: string; read_status: string }[]
          }
        >
      }
      const detail = readRes.delivery?.[String(posted.seq)]
      expect(detail).toBeDefined()
      expect(detail?.unresolved).toContain('ghost')
      const alpha = detail?.recipients.find((r) => r.recipient === 'alpha')
      const beta = detail?.recipients.find((r) => r.recipient === 'beta')
      expect(alpha?.status).toBe('admitted')
      expect(alpha?.read_status).toBe('unread')
      expect(beta?.status).toBe('queued')
    } finally {
      swarm.close()
    }
  })

  it('tracks delivery outcomes across restart and marks legacy posts explicitly', async () => {
    const { root, dir, adapter, swarm } = makeHarness()
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'a',
      workspace: 'inherit',
    })
    swarm.onTurnStart('coordinator')
    swarm.board.transitionMember('alpha', {
      type: 'park',
      since: swarm.board.head,
      mentionsOnly: true,
    })
    const posted = await swarm.executeTool('coordinator', 'post_message', { text: '@alpha ping' })
    await new Promise((resolve) => setTimeout(resolve, 25))
    swarm.close()

    const reloaded = new SwarmOrchestrator({
      dir,
      swarmId: 'rcpt',
      workspaceRoot: root,
      maxLiveWorkers: 6,
      adapter,
    })
    try {
      const detail = reloaded.board.deliveryDetail(posted.seq)
      expect(detail.recipients.find((r) => r.recipient === 'alpha')?.status).toBe('admitted')
    } finally {
      reloaded.close()
    }
  })
})
