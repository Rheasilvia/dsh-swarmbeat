import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createSwarmRuntimeScaffold,
  ScriptedSwarmAdapter,
  SwarmOrchestrator,
  type SwarmAgentAdapter,
} from '#swarm'

function createTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-agy-swarm-unit-'))
}

describe('swarm package', () => {
  const dirs: string[] = []
  const swarms: SwarmOrchestrator[] = []

  afterEach(() => {
    for (const swarm of swarms.splice(0)) {
      swarm.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('composes protocol, board, wake, and workspace descriptors', () => {
    const scaffold = createSwarmRuntimeScaffold()
    expect(scaffold.protocol.version).toBe('tier2-v1')
    expect(scaffold.board.logFileName).toBe('board.jsonl')
    expect(scaffold.wake.parkGuardEnabled).toBe(true)
    expect(scaffold.workspaceModes).toEqual(['inherit', 'share', 'branch'])
  })

  it('enforces coordinator 1-turn unlock gate and supports all 7 swarm actions', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-meta')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-gate',
      workspaceRoot: root,
      maxLiveWorkers: 3,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })

    await expect(
      orchestrator.executeTool('coordinator', 'read_board', { since: 0 }),
    ).rejects.toThrow(/next turn/)
    await expect(
      orchestrator.executeTool('coordinator', 'post_message', { text: 'too early' }),
    ).rejects.toThrow(/next turn/)
    await expect(
      orchestrator.executeTool('coordinator', 'swarm_wait', { since: 0 }),
    ).rejects.toThrow(/next turn/)

    const titleRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'title',
      title: 'Gate Check',
    })
    expect(titleRes).toMatchObject({ ok: true, title: 'Gate Check' })

    const modelsRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'models',
    })
    expect(modelsRes).toMatchObject({
      ok: true,
      models: [
        { id: 'mock-fast', display_name: 'mock-fast' },
        { id: 'mock-backup', display_name: 'mock-backup' },
      ],
    })

    const addRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build alpha module',
      workspace: 'share',
    })
    expect(addRes).toMatchObject({ ok: true })
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)

    await expect(
      orchestrator.executeTool('coordinator', 'post_message', { text: 'still locked same turn' }),
    ).rejects.toThrow(/next turn/)

    orchestrator.onTurnStart('coordinator')
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(true)

    const chCreate = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'review',
      topic: 'Code review',
    })
    expect(chCreate).toMatchObject({ ok: true })

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'subscribe',
      name: 'alpha',
      channel: 'review',
    })
    expect(orchestrator.board.member('alpha')?.channels).toContain('review')

    const chList = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'list',
    })
    expect(chList).toMatchObject({ ok: true })

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'unsubscribe',
      name: 'alpha',
      channel: 'review',
    })
    expect(orchestrator.board.member('alpha')?.channels).not.toContain('review')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'archive',
      channel: 'review',
    })

    const statusRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'status',
    })
    expect(statusRes).toMatchObject({ ok: true, head: orchestrator.board.head })

    const postRes = await orchestrator.executeTool('coordinator', 'post_message', {
      text: '[done] Completed without waking anyone.',
    })
    expect(postRes).toMatchObject({ ok: true })
    expect(orchestrator.board.finished).toBe(true)
  })

  it('blocks narrator post_message at the tool layer and enforces added_by ACLs and limits', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-acl')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-acl',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Keep view.json updated.',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker',
      n: 2,
      brief: 'Sharded slice',
      workspace: 'share',
    })

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'bad',
        n: 2,
        tasks: ['a', 'b'],
        brief: 'conflict',
      }),
    ).rejects.toThrow(/tasks or n/i)

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'bad--name',
        brief: 'double dash',
      }),
    ).rejects.toThrow()

    await expect(
      orchestrator.executeTool('narrator', 'post_message', { text: 'should never post' }),
    ).rejects.toThrow(/narrator/i)

    await expect(
      orchestrator.executeTool('narrator', 'read_board', { since: 0 }),
    ).resolves.toMatchObject({ ok: true })

    await expect(
      orchestrator.executeTool('worker-1', 'swarm', {
        action: 'kill',
        name: 'worker-2',
      }),
    ).rejects.toThrow(/added/)

    await expect(
      orchestrator.executeTool('worker-1', 'swarm', {
        action: 'model',
        name: 'worker-2',
        model: 'mock-backup',
      }),
    ).rejects.toThrow(/own model/)

    await expect(
      orchestrator.executeTool('worker-1', 'swarm', {
        action: 'model',
      }),
    ).rejects.toThrow(/model is required/)

    await orchestrator.executeTool('worker-1', 'swarm', {
      action: 'add',
      name: 'helper',
      brief: 'assist worker-1',
    })

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'overflow',
        brief: 'exceeds maxLiveWorkers',
      }),
    ).rejects.toThrow(/limit|max/i)

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'kill',
        name: 'coordinator',
      }),
    ).rejects.toThrow(/coordinator/i)

    const worker1Ws = orchestrator.board.member('worker-1')?.workspace?.path
    expect(worker1Ws).toBeTruthy()
    expect(existsSync(worker1Ws!)).toBe(true)

    const killGroup = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'kill',
      name: 'worker',
    })
    expect(killGroup).toMatchObject({
      ok: true,
      killed: ['worker-1', 'worker-2'],
    })
    expect(existsSync(worker1Ws!)).toBe(false)

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-1',
        brief: 'reuse killed name',
      }),
    ).rejects.toThrow(/killed|cannot be reused/i)

    await orchestrator.executeTool('helper', 'swarm_wait', { since: 0 }).catch(() => undefined)
  })

  it('switches models preserving conversation_id and revives stopped members on wake', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-switch')
    const wakes: Array<{ member: string; reason: string; seqs: readonly number[] }> = []
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
      onDeliverTurn: async (member, delivery) => {
        wakes.push({
          member: member.name,
          reason: delivery.reason,
          seqs: delivery.seqs,
        })
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-switch',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'work on alpha',
    })

    orchestrator.onTurnStart('coordinator')
    const initialConvId = orchestrator.board.member('alpha')?.conversation_id
    expect(initialConvId).toBeTruthy()

    orchestrator.onTurnStart('alpha')
    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'model',
        name: 'alpha',
        model: 'mock-backup',
      }),
    ).rejects.toThrow(/working/i)

    await orchestrator.executeTool('alpha', 'swarm_wait', { since: orchestrator.board.head })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      name: 'alpha',
      model: 'mock-backup',
    })

    const switched = orchestrator.board.member('alpha')
    expect(switched?.model).toBe('mock-backup')
    expect(switched?.conversation_id).toBe(initialConvId)
    expect(wakes.some((w) => w.member === 'alpha')).toBe(true)

    orchestrator.board.markRead('alpha', orchestrator.board.head)
    orchestrator.board.transitionMember('alpha', {
      type: 'stop',
      waitSince: orchestrator.board.head,
    })

    await orchestrator.executeTool('coordinator', 'post_message', {
      text: '@alpha [revive] please check latest update',
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(orchestrator.board.member('alpha')?.status).toBe('working')
    expect(wakes.some((w) => w.member === 'alpha' && w.reason === 'revive')).toBe(true)
  })

  it('allows coordinator Turn-1 stop before unlock and handles self vs coordinator model switches', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-model-actors')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-actors',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)
    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).toBe(false)
    expect(orchestrator.checkStop('coordinator')).toEqual({ allow: true })

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker-a',
      brief: 'test self model switch',
    })
    orchestrator.onTurnStart('coordinator')
    orchestrator.onTurnStart('worker-a')

    await orchestrator.executeTool('worker-a', 'swarm', {
      action: 'model',
      model: 'mock-backup',
    })
    const workerAfterSelfSwitch = orchestrator.board.member('worker-a')
    expect(workerAfterSelfSwitch?.wake_mode).toBe('working')
    expect(workerAfterSelfSwitch?.model).toBe('mock-backup')

    await orchestrator.executeTool('worker-a', 'swarm_wait', { since: orchestrator.board.head })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      name: 'worker-a',
      model: 'mock-fast',
    })

    const notices = adapter
      .getConversationsSnapshot()
      ['worker-a']?.messages.filter((m) => m.meta?.['kind'] === 'model_switch')
      .map((m) => m.content)
    expect(notices).toHaveLength(2)
    expect(notices?.[0]).toContain('You switched to the model mock-backup')
    expect(notices?.[1]).toContain('coordinator switched you to the model mock-fast')
  })

  it('rolls back pending member and share workspace on failed spawn and re-attaches coordinator on reload', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-rollback-reload')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    let failSpawn = true
    let createCoordinatorCount = 0
    const adapter: SwarmAgentAdapter = {
      createCoordinator: (spec) => {
        createCoordinatorCount += 1
        return base.createCoordinator(spec)
      },
      createMember: (spec) => {
        if (failSpawn) {
          throw new Error('spawn failed intentionally')
        }
        return base.createMember(spec)
      },
      deliverTurn: (member, delivery) => base.deliverTurn(member, delivery),
      switchModel: (member, model, notice) => base.switchModel(member, model, notice),
      stopMember: (member) => base.stopMember(member),
      listModels: () => base.listModels(),
      startMonitorTimer: (name, intervalMs, onTick) =>
        base.startMonitorTimer(name, intervalMs, onTick),
      stopMonitorTimer: (name) => base.stopMonitorTimer(name),
    }

    const first = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-reload',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(first)

    first.ensureCoordinator({ model: 'mock-fast' })
    first.onTurnStart('coordinator')

    await expect(
      first.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'ephemeral',
        brief: 'should roll back cleanly',
        workspace: 'share',
      }),
    ).rejects.toThrow(/spawn failed intentionally/)

    expect(first.board.member('ephemeral')).toBeNull()
    expect(existsSync(join(swarmDir, 'workspaces', 'ephemeral'))).toBe(false)

    failSpawn = false
    await first.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'ephemeral',
      brief: 'now succeeds cleanly',
      workspace: 'share',
    })
    first.onTurnStart('coordinator')
    expect(first.board.member('ephemeral')?.role).toBe('worker')
    expect(first.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    first.close()

    const reloaded = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-reload',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(reloaded)

    const coord = reloaded.ensureCoordinator({ model: 'mock-fast' })
    expect(createCoordinatorCount).toBe(2)
    expect(coord.boardToolsUnlocked).toBe(true)
    expect(reloaded.board.member('ephemeral')).not.toBeNull()
  })

  it('stops remaining non-narrator workers on [done], resets wake_mode, and reopens continuously', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-finish-reopen')
    const stoppedCalls: string[] = []
    const deliveredAfterDone: string[] = []
    let trackDeliveriesAfterDone = false
    let finishedHookCount = 0
    let reopenedHookCount = 0
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const adapter: SwarmAgentAdapter = {
      createCoordinator: (spec) => base.createCoordinator(spec),
      createMember: (spec) => base.createMember(spec),
      deliverTurn: (member, delivery) => {
        if (trackDeliveriesAfterDone) {
          deliveredAfterDone.push(member.name)
        }
        return base.deliverTurn(member, delivery)
      },
      switchModel: (member, model, notice) => base.switchModel(member, model, notice),
      stopMember: (member) => {
        stoppedCalls.push(member.name)
        base.stopMember(member)
      },
      listModels: () => base.listModels(),
      startMonitorTimer: (name, intervalMs, onTick) =>
        base.startMonitorTimer(name, intervalMs, onTick),
      stopMonitorTimer: (name) => base.stopMonitorTimer(name),
      onSwarmFinished: () => {
        finishedHookCount += 1
      },
      onSwarmReopened: () => {
        reopenedHookCount += 1
      },
    }

    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-finish',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'core',
      brief: 'build core module',
      workspace: 'share',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'maintain view.json',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'helper',
      brief: 'killed early',
    })
    await orchestrator.executeTool('coordinator', 'swarm', { action: 'kill', name: 'helper' })
    orchestrator.onTurnStart('narrator')
    await orchestrator.executeTool('narrator', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: false,
    })
    orchestrator.onTurnStart('coordinator')

    const coreWorkspace = orchestrator.board.member('core')?.workspace?.path
    expect(coreWorkspace).toBeTruthy()
    expect(existsSync(coreWorkspace!)).toBe(true)

    trackDeliveriesAfterDone = true
    await orchestrator.executeTool('coordinator', 'post_message', {
      text: '[done] delivery complete',
    })
    const coreAfterDone = orchestrator.board.member('core')!
    expect(coreAfterDone.status).toBe('stopped')
    expect(coreAfterDone.killed).toBe(false)
    expect(stoppedCalls).toContain('core')
    expect(existsSync(coreWorkspace!)).toBe(true)

    await orchestrator.executeTool('coordinator', 'swarm', { action: 'kill', name: 'core' })
    await new Promise((resolve) => setTimeout(resolve, 25))

    expect(orchestrator.board.finished).toBe(true)
    expect(finishedHookCount).toBe(1)
    expect(deliveredAfterDone).not.toContain('coordinator')
    expect(deliveredAfterDone).toContain('narrator')

    const coordDone = orchestrator.board.member('coordinator')!
    expect(coordDone.finished).toBe(true)
    expect(coordDone.phase).toBe('done')
    expect(coordDone.status).toBe('waiting')
    expect(coordDone.wake_mode).toBe('mentions')

    const narratorAfterDone = orchestrator.board.member('narrator')!
    expect(narratorAfterDone.killed).toBe(false)
    expect(stoppedCalls).not.toContain('narrator')

    const { readFileSync } = await import('node:fs')
    const membersDisk = JSON.parse(readFileSync(join(swarmDir, 'members.json'), 'utf8')) as {
      readonly members: Readonly<
        Record<string, { readonly wake_mode: string; readonly phase: string }>
      >
    }
    const runtimeDisk = JSON.parse(readFileSync(join(swarmDir, 'runtime.json'), 'utf8')) as {
      readonly finished: boolean
      readonly members: Readonly<
        Record<string, { readonly status: string; readonly finished: boolean }>
      >
    }
    expect(membersDisk.members['coordinator']?.wake_mode).toBe('mentions')
    expect(membersDisk.members['coordinator']?.phase).toBe('done')
    expect(runtimeDisk.finished).toBe(true)
    expect(runtimeDisk.members['coordinator']?.status).toBe('waiting')
    expect(runtimeDisk.members['coordinator']?.finished).toBe(true)

    await orchestrator.reopen({ model: 'mock-fast' })
    expect(orchestrator.board.finished).toBe(false)
    expect(reopenedHookCount).toBe(1)
    const coordReopened = orchestrator.board.member('coordinator')!
    expect(coordReopened.finished).toBe(false)
    expect(coordReopened.status).toBe('working')
    expect(coordReopened.phase).toBe('running')
    expect(orchestrator.board.posts().some((post) => post.text.includes('[reopened]'))).toBe(true)

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'helper',
        brief: 'should still forbid killed name',
      }),
    ).rejects.toThrow(/killed|cannot be reused/i)
  })

  it('validates command payloads via Zod schemas and enforces channel ACLs uniformly', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-cmd-zod')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      workspaceRoot: root,
      swarmId: 'cmd-zod',
      adapter,
    })
    adapter.attachOrchestrator(orchestrator)
    orchestrator.ensureCoordinator({ model: 'mock-fast' })

    await expect(orchestrator.executeTool('coordinator', 'unknown_tool', {})).rejects.toThrow(
      /unknown tool/,
    )

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', { action: 'bogus' }),
    ).rejects.toThrow(/unknown swarm action/)

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'bad-ws',
        brief: 'invalid workspace',
        workspace: 'invalid-mode',
      }),
    ).rejects.toThrow(/workspace/)

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'alpha work',
    })
    orchestrator.onTurnStart('coordinator')

    await expect(orchestrator.executeTool('alpha', 'swarm_wait', { since: -1 })).rejects.toThrow(
      /swarm_wait requires since/,
    )

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      brief: 'beta work',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'api',
      topic: 'API work',
    })
    await expect(
      orchestrator.executeTool('alpha', 'swarm', {
        action: 'channel',
        op: 'subscribe',
        channel: 'api',
        name: 'beta',
      }),
    ).rejects.toThrow(/own helpers/)
  })
})
