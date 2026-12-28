import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SwarmOrchestrator, type SwarmAgentAdapter, type SwarmTurnDelivery } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

it.each(['generation', 'progress', 'pause', 'unchanged'])(
  'rechecks monitor eligibility after asynchronous attachment with %s',
  async (change) => {
    vi.useFakeTimers()
    const dir = mkdtempSync(join(tmpdir(), 'monitor-attach-'))
    const adapter: SwarmAgentAdapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: dir,
      models: ['mock-fast'],
    })
    const swarm = new SwarmOrchestrator({
      dir,
      workspaceRoot: dir,
      swarmId: 'monitor-attach',
      adapter,
      monitorIntervalMs: 1000,
    })
    onTestFinished(() => {
      swarm.close()
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true })
    })
    swarm.ensureCoordinator({ model: 'mock-fast' })
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker',
      brief: 'Unfinished work',
    })
    swarm.board.transitionMember('worker', {
      type: 'park',
      since: swarm.board.head,
      mentionsOnly: true,
    })
    swarm.board.addMember({ name: 'monitor', role: 'monitor' })
    swarm.board.transitionMember('monitor', { type: 'park', since: 0, mentionsOnly: false })
    expect(swarm.board.member('monitor')?.wake_mode).toBe('mentions')
    const activate = () =>
      swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode: 'active' })
    await activate()
    const attach = Promise.withResolvers<void>()
    const followups: SwarmTurnDelivery[] = []
    const dispatch = vi
      .spyOn(adapter, 'deliverTurn')
      .mockImplementation(async (_member, delivery, refresh) => {
        await attach.promise
        const current = refresh ? refresh() : delivery
        if (current) followups.push(current)
      })
    await vi.advanceTimersByTimeAsync(1000)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(swarm.board.member('monitor')?.status).toBe('working')
    if (change === 'generation') await activate()
    if (change === 'progress') swarm.onTurnStart('coordinator')
    if (change === 'pause')
      swarm.board.transitionMember('monitor', { type: 'pause_quota', waitSince: 0 })
    attach.resolve()
    await vi.advanceTimersByTimeAsync(0)
    if (change === 'unchanged') {
      expect(followups).toMatchObject([{ reason: 'monitor_tick', seqs: [], triggerSeq: null }])
    } else {
      expect(followups).toHaveLength(0)
      expect(swarm.board.member('monitor')).toMatchObject({
        status: 'waiting',
        paused: change === 'pause',
      })
    }
  },
)
