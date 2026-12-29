import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SwarmOrchestrator } from '@host/swarm'
import type { SwarmProjectionSnapshot } from '@shared'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

function makeHarness(
  options: {
    readonly dir?: string
    readonly root?: string
    readonly maxLiveWorkers?: number
    readonly monitorIntervalMs?: number
    readonly onStateChanged?: (snapshot: SwarmProjectionSnapshot) => void
  } = {},
) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'swarmbeat-t12-'))
  if (options.root === undefined) tempDirs.push(root)
  const dir = options.dir ?? join(root, 'board')
  const snapshots: SwarmProjectionSnapshot[] = []
  const deliveries: Array<{ readonly member: string; readonly kind: string }> = []
  const baseAdapter = new ScriptedSwarmAdapter({
    swarmDir: dir,
    workspaceRoot: root,
    models: ['mock-fast'],
    onDeliverTurn: (member, delivery) => {
      deliveries.push({ member: member.name, kind: delivery.kind })
    },
  })
  const adapter = Object.assign(baseAdapter, {
    onStateChanged: (snap: SwarmProjectionSnapshot) => {
      snapshots.push(snap)
      options.onStateChanged?.(snap)
    },
  })
  const swarm = new SwarmOrchestrator({
    dir,
    swarmId: 'monitor-modes-test',
    workspaceRoot: root,
    maxLiveWorkers: options.maxLiveWorkers ?? 8,
    monitorIntervalMs: options.monitorIntervalMs ?? 30_000,
    adapter,
  })
  adapter.attachOrchestrator(swarm)
  swarm.ensureCoordinator({ model: 'mock-fast' })
  return { root, dir, adapter, swarm, snapshots, deliveries }
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 12 monitor modes (off / passive / active) and stall alerting', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T12:00:00.000Z'))
  })

  it('reports the same default passive threshold in the tool and board projection', async () => {
    const { swarm } = makeHarness()
    try {
      const result = await swarm.executeTool('coordinator', 'swarm', {
        action: 'monitor',
        mode: 'passive',
      })
      expect(result).toMatchObject({ mode: 'passive', threshold_ms: 1_200_000 })
      expect(swarm.board.projectionSummary().monitor_threshold_ms).toBe(1_200_000)
    } finally {
      swarm.close()
    }
  })

  it('defaults to passive at 20 minutes without spawning virtual members, emits once per incident, and resets after progress', async () => {
    const { swarm, deliveries, snapshots, dir, root } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-a',
        role: 'worker',
        brief: 'Implement module A',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.transitionMember('worker-a', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      swarm.board.transitionMember('coordinator', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })

      const initProj = swarm.board.projectionSummary()
      expect(initProj.monitor_mode).toBe('passive')
      expect(initProj.monitor_threshold_ms).toBe(1_200_000)
      expect(swarm.board.allMembers().some((m) => m.name === 'monitor')).toBe(false)

      const headBefore = swarm.board.head
      const turnsBefore = deliveries.length
      snapshots.length = 0

      await vi.advanceTimersByTimeAsync(1_140_000)
      expect(swarm.board.projectionSummary().stall_alert ?? null).toBeNull()

      await vi.advanceTimersByTimeAsync(120_000)
      const firstAlert = swarm.board.projectionSummary().stall_alert
      expect(firstAlert).not.toBeNull()
      expect(firstAlert?.board_seq).toBe(headBefore)
      expect(firstAlert?.idle_ms).toBe(1_200_000)
      expect(swarm.board.head).toBe(headBefore)
      expect(deliveries.length).toBe(turnsBefore)
      expect(snapshots.some((s) => s.stall_alert?.incident_key === firstAlert?.incident_key)).toBe(
        true,
      )

      const alertSnapshotsBefore = snapshots.filter((s) => s.stall_alert != null).length
      await vi.advanceTimersByTimeAsync(600_000)
      expect(swarm.board.projectionSummary().stall_alert?.incident_key).toBe(
        firstAlert?.incident_key,
      )
      expect(snapshots.filter((s) => s.stall_alert != null).length).toBe(alertSnapshotsBefore)

      swarm.close()
      const reloaded = makeHarness({ dir, root })
      try {
        expect(reloaded.swarm.board.projectionSummary().monitor_mode).toBe('passive')
        expect(reloaded.swarm.board.projectionSummary().stall_alert?.incident_key).toBe(
          firstAlert?.incident_key,
        )
        const reloadedSnapshotsBefore = reloaded.snapshots.filter(
          (s) => s.stall_alert != null,
        ).length
        await vi.advanceTimersByTimeAsync(1_500_000)
        expect(reloaded.snapshots.filter((s) => s.stall_alert != null).length).toBe(
          reloadedSnapshotsBefore,
        )

        await reloaded.swarm.executeTool('coordinator', 'post_message', {
          to: ['@worker-a'],
          text: '@worker-a progress checkpoint',
        })
        expect(reloaded.swarm.board.projectionSummary().stall_alert ?? null).toBeNull()
        reloaded.swarm.board.transitionMember('worker-a', {
          type: 'park',
          since: reloaded.swarm.board.head,
          mentionsOnly: true,
        })
        reloaded.swarm.board.transitionMember('coordinator', {
          type: 'park',
          since: reloaded.swarm.board.head,
          mentionsOnly: true,
        })
        await vi.advanceTimersByTimeAsync(1_260_000)
        const secondAlert = reloaded.swarm.board.projectionSummary().stall_alert
        expect(secondAlert).not.toBeNull()
        expect(secondAlert?.incident_key).not.toBe(firstAlert?.incident_key)
      } finally {
        reloaded.swarm.close()
      }
    } finally {
      swarm.close()
    }
  })

  it('suppresses passive alerts when waiting on user, all manually paused, working, finished, or no unfinished work', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-a',
        role: 'worker',
        brief: 'Task work',
      })
      swarm.onTurnStart('coordinator')
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create_thread',
        payload: JSON.stringify({ id: 'th-1', title: 'Main' }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create',
        payload: JSON.stringify({ id: 't1', thread_id: 'th-1', title: 'Wait user' }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'update',
        payload: JSON.stringify({
          task_id: 't1',
          state: 'waiting',
          waiting: { reason: 'Need credentials', provider_type: 'user' },
        }),
      })
      swarm.board.transitionMember('worker-a', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      swarm.board.transitionMember('coordinator', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      await vi.advanceTimersByTimeAsync(1_500_000)
      expect(swarm.board.projectionSummary().stall_alert ?? null).toBeNull()

      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'update',
        payload: JSON.stringify({ task_id: 't1', state: 'in_progress', waiting: null }),
      })
      swarm.board.transitionMember('worker-a', {
        type: 'hold',
        pause: { id: 'p1', session: 's1', turn: 1, state: 'paused', brief: '' },
      })
      await vi.advanceTimersByTimeAsync(1_500_000)
      expect(swarm.board.projectionSummary().stall_alert ?? null).toBeNull()

      swarm.board.transitionMember('worker-a', { type: 'release_hold' })
      swarm.board.transitionMember('worker-a', { type: 'start_turn' })
      await vi.advanceTimersByTimeAsync(1_500_000)
      expect(swarm.board.projectionSummary().stall_alert ?? null).toBeNull()
    } finally {
      swarm.close()
    }
  })

  it('supports off -> passive -> active -> off transitions, preserves Monitor member, uses team-watch, and invalidates stale callbacks', async () => {
    const { swarm, deliveries, dir, root } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'team-watch',
        role: 'monitor',
        brief: 'Watch stalls on host ticks',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-a',
        role: 'worker',
        brief: 'Build feature',
      })
      swarm.onTurnStart('coordinator')
      expect(swarm.board.projectionSummary().monitor_mode).toBe('active')

      const offRes = await swarm.executeTool('coordinator', 'swarm', {
        action: 'monitor',
        mode: 'off',
      })
      expect(offRes.ok).toBe(true)
      expect(swarm.board.member('team-watch')?.killed).toBe(false)
      expect(swarm.board.projectionSummary().monitor_mode).toBe('off')

      swarm.board.transitionMember('worker-a', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      swarm.board.transitionMember('coordinator', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      const ticksBeforeOff = deliveries.filter((d) => d.kind === 'monitor_tick').length
      await vi.advanceTimersByTimeAsync(1_500_000)
      expect(deliveries.filter((d) => d.kind === 'monitor_tick').length).toBe(ticksBeforeOff)
      expect(swarm.board.projectionSummary().stall_alert ?? null).toBeNull()

      swarm.close()
      const reloadedOff = makeHarness({ dir, root })
      try {
        expect(reloadedOff.swarm.board.projectionSummary().monitor_mode).toBe('off')
        const runtimeJson = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as {
          format_version?: number
          monitor_mode?: string
        }
        expect(runtimeJson.format_version).toBe(3)
        expect(runtimeJson.monitor_mode).toBe('off')

        await expect(
          reloadedOff.swarm.executeTool('worker-a', 'swarm', { action: 'monitor', mode: 'active' }),
        ).rejects.toThrow(/coordinator/i)

        await reloadedOff.swarm.executeTool('coordinator', 'swarm', {
          action: 'monitor',
          mode: 'passive',
          threshold_ms: 60_000,
        })
        await vi.advanceTimersByTimeAsync(90_000)
        expect(reloadedOff.swarm.board.projectionSummary().stall_alert).not.toBeNull()

        await reloadedOff.swarm.executeTool('coordinator', 'swarm', {
          action: 'monitor',
          mode: 'active',
        })
        expect(reloadedOff.swarm.board.projectionSummary().stall_alert ?? null).toBeNull()
        const ticksBeforeActive = reloadedOff.deliveries.filter(
          (d) => d.kind === 'monitor_tick',
        ).length
        await vi.advanceTimersByTimeAsync(60_000)
        const activeTicks = reloadedOff.deliveries.filter((d) => d.kind === 'monitor_tick')
        expect(activeTicks.length).toBeGreaterThan(ticksBeforeActive)
        expect(activeTicks[activeTicks.length - 1]?.member).toBe('team-watch')

        await reloadedOff.swarm.executeTool('coordinator', 'swarm', {
          action: 'monitor',
          mode: 'off',
        })
        const head = reloadedOff.swarm.board.head
        await expect(
          reloadedOff.swarm.executeTool('team-watch', 'post_message', {
            to: ['@coordinator'],
            text: '[stall] #2 stale alert after mode off',
          }),
        ).rejects.toThrow(/monitor mode is "off"/i)
        expect(reloadedOff.swarm.board.head).toBe(head)
      } finally {
        reloadedOff.swarm.close()
      }
    } finally {
      swarm.close()
    }
  })

  it('reports explicit reason when active mode has no live Monitor without implicitly spawning one', async () => {
    const { swarm } = makeHarness({ maxLiveWorkers: 1 })
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-a',
        role: 'worker',
        brief: 'Occupy the only slot',
      })
      swarm.onTurnStart('coordinator')
      const res = (await swarm.executeTool('coordinator', 'swarm', {
        action: 'monitor',
        mode: 'active',
      })) as { ok: true; mode: string; note: string; active_monitor?: string | null }
      expect(res.ok).toBe(true)
      expect(res.active_monitor ?? null).toBeNull()
      expect(res.note).toMatch(/no live monitor|quota|capacity/i)
      expect(swarm.board.allMembers().filter((m) => m.name !== 'coordinator')).toHaveLength(1)
    } finally {
      swarm.close()
    }
  })

  it('blocks untagged off/passive Monitor posts and @all/multi-target/narrator active Monitor posts', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'team-watch',
        role: 'monitor',
        brief: 'Watch stalls',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        role: 'worker',
        brief: 'Work',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'reporter',
        role: 'narrator',
        brief: 'Summarize',
      })
      swarm.onTurnStart('coordinator')
      await swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode: 'active' })
      await expect(
        swarm.executeTool('team-watch', 'post_message', {
          to: ['@all'],
          text: '[stall] @all check board',
        }),
      ).rejects.toThrow(/@all/i)
      await expect(
        swarm.executeTool('team-watch', 'post_message', {
          to: ['@alpha', '@coordinator'],
          text: '[stall] @alpha @coordinator check',
        }),
      ).rejects.toThrow(/exactly one/i)
      await expect(
        swarm.executeTool('team-watch', 'post_message', {
          to: ['@reporter'],
          text: '[stall] @reporter check',
        }),
      ).rejects.toThrow(/non-auxiliary/i)
      await swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode: 'off' })
      await expect(
        swarm.executeTool('team-watch', 'post_message', {
          to: ['@all'],
          text: '@all untagged ping',
        }),
      ).rejects.toThrow(/off/i)
      await swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode: 'passive' })
      await expect(
        swarm.executeTool('team-watch', 'post_message', {
          to: ['@alpha'],
          text: '@alpha untagged ping',
        }),
      ).rejects.toThrow(/passive/i)

      await swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode: 'active' })
      await expect(
        swarm.executeTool('team-watch', 'post_message', {
          to: ['@alpha'],
          text: '[stall] @alpha check impossible #12345',
        }),
      ).rejects.toThrow(/12345|non-existent/i)
      await expect(
        swarm.executeTool('team-watch', 'post_message', {
          to: ['@alpha'],
          text: '[stall] @alpha missing citation',
        }),
      ).rejects.toThrow(/cite at least one/i)
      for (const name of ['coordinator', 'team-watch', 'alpha']) {
        swarm.board.transitionMember(name, {
          type: 'park',
          since: swarm.board.head,
          mentionsOnly: true,
        })
      }
      await vi.advanceTimersByTimeAsync(30_000)
      swarm.onTurnStart('team-watch')
      const validPost = await swarm.executeTool('team-watch', 'post_message', {
        to: ['@alpha'],
        text: '[stall] @alpha check brief #2',
      })
      expect(validPost.ok).toBe(true)
    } finally {
      swarm.close()
    }
  })
})
