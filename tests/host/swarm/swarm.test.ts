import { skillsForPublicRole } from '@host/agent'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Board } from '@host/board'
import {
  SWARM_SILENT_USER_WAIT_REMINDER,
  SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
  type SwarmProjectionSnapshot,
} from '@shared'
import {
  SwarmAddCodedError,
  SwarmOrchestrator,
  type SwarmAgentAdapter,
  type SwarmToolOutcome,
  type SwarmTurnDelivery,
} from '@host/swarm'
import { ScriptedSwarmAdapter } from './scripted/adapter.ts'
import { createGitRepoDir, runCleanGit } from './scripted/git.ts'

function privateRoots(swarmDir: string): string[] {
  const parent = join(swarmDir, 'workspaces')
  return existsSync(parent)
    ? readdirSync(parent)
        .map((id) => join(parent, id))
        .sort()
    : []
}

function privatePath(
  swarmDir: string,
  workspace: { readonly id?: string; readonly path: string },
): string {
  expect(workspace.id).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  const expected = join(swarmDir, 'workspaces', workspace.id!)
  expect(workspace.path).toBe(expected)
  expect(existsSync(expected)).toBe(true)
  return expected
}

function createTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-unit-'))
}

function expectAddError(
  result: SwarmToolOutcome,
  code:
    | 'invalid_request'
    | 'quota_exceeded'
    | 'source_unavailable'
    | 'no_ended_turn'
    | 'fork_boundary_unsupported',
  reasonPattern?: string | RegExp,
): void {
  expect(Object.keys(result).sort()).toEqual(['code', 'ok', 'reason'])
  expect(result.ok).toBe(false)
  if (result.ok || !('code' in result)) {
    throw new Error('expected failed add outcome')
  }
  expect(result.code).toBe(code)
  expect(typeof result.reason).toBe('string')
  if (typeof reasonPattern === 'string') {
    expect(result.reason).toBe(reasonPattern)
  } else if (reasonPattern !== undefined) {
    expect(result.reason).toMatch(reasonPattern)
  } else {
    expect(result.reason.length).toBeGreaterThan(0)
  }
}

function expectPartialFailure(
  result: SwarmToolOutcome,
  expected: {
    readonly started: readonly string[]
    readonly failed: readonly string[]
    readonly unattempted: readonly string[]
    readonly reasonPattern?: RegExp
  },
): void {
  expect(Object.keys(result).sort()).toEqual([
    'code',
    'failed',
    'ok',
    'reason',
    'started',
    'unattempted',
  ])
  expect(result.ok).toBe(false)
  if (result.ok || !('code' in result) || result.code !== 'partial_failure') {
    throw new Error('expected partial_failure outcome')
  }
  expect(typeof result.reason).toBe('string')
  if (expected.reasonPattern !== undefined) {
    expect(result.reason).toMatch(expected.reasonPattern)
  } else {
    expect(result.reason.length).toBeGreaterThan(0)
  }
  expect(result.started).toEqual(expected.started)
  expect(result.failed).toEqual(expected.failed)
  expect(result.unattempted).toEqual(expected.unattempted)
  const combined = [...expected.started, ...expected.failed, ...expected.unattempted]
  expect(new Set(combined).size).toBe(combined.length)
}

function wrapScriptedAdapter(
  base: ScriptedSwarmAdapter,
  overrides: Partial<SwarmAgentAdapter> = {},
): SwarmAgentAdapter {
  return {
    createCoordinator: (spec) => base.createCoordinator(spec),
    createMember: (spec) => base.createMember(spec),
    captureForkCursor: (source) => base.captureForkCursor(source),
    prepareForkSnapshot: (cursor) => base.prepareForkSnapshot(cursor),
    deliverTurn: (member, delivery) => base.deliverTurn(member, delivery),
    injectNotice: (member, notice, options) => base.injectNotice(member, notice, options),
    prepareModelSwitch: (member, model, notice, options) =>
      base.prepareModelSwitch(member, model, notice, options),
    stopMember: (member) => base.stopMember(member),
    cleanupFailedMember: (memberName) => base.cleanupFailedMember(memberName),
    currentModel: (member) => base.currentModel(member),
    listModels: () => base.listModels(),
    ...overrides,
  }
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

  it.each(['root', 'Executor'])(
    'pins the %s model for an entire batch during async validation',
    async (source) => {
      const workspaceRoot = createTempDir()
      dirs.push(workspaceRoot)
      const dir = join(workspaceRoot, 'board')
      const base = new ScriptedSwarmAdapter({ swarmDir: dir, workspaceRoot })
      const create = vi.spyOn(base, 'createMember')
      const root = { provider: 'mock', model: source === 'root' ? 'mock-fast' : 'mock-backup' }
      const executor = { provider: 'mock', model: 'mock-fast', effort: '' }
      const swarm = new SwarmOrchestrator({
        dir,
        workspaceRoot,
        swarmId: 'batch-selection',
        maxLiveWorkers: 3,
        getExecutorModelConfig: () =>
          source === 'root' ? { provider: '', model: '', effort: '' } : executor,
        adapter: wrapScriptedAdapter(base, {
          currentModel: () => root,
          validateModel: async () => {
            await Promise.resolve()
            const selected = source === 'root' ? root : executor
            selected.model = 'mock-backup'
          },
        }),
      })
      swarms.push(swarm)
      swarm.ensureCoordinator({ model: root.model })
      const add = (name: string, n: number) =>
        swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name,
          n,
          brief: 'Check model selection',
        })
      expect(await add('batch', 2)).toMatchObject({ ok: true })
      expect(await add('later', 1)).toMatchObject({ ok: true })
      expect(create.mock.calls.map(([spec]) => spec.selection)).toStrictEqual([
        { provider: 'mock', model: 'mock-fast' },
        { provider: 'mock', model: 'mock-fast' },
        { provider: 'mock', model: 'mock-backup' },
      ])
    },
  )

  it('enforces coordinator 1-turn unlock gate and supports collaborative swarm actions', async () => {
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
      orchestrator.executeTool('coordinator', 'post_message', { to: [], text: 'too early' }),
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
    expect('note' in modelsRes && modelsRes.note).toMatch(/self.*requires model.*waiting.*inherit/i)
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
      paths: ['.'],
      workspace: 'share',
    })
    expect(addRes).toMatchObject({ ok: true })
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)

    await expect(
      orchestrator.executeTool('coordinator', 'post_message', {
        to: [],
        text: 'still locked same turn',
      }),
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
      to: [],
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
      paths: ['.'],
      workspace: 'share',
    })

    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'bad',
        n: 3,
        tasks: ['a', 'b'],
        brief: 'mismatch',
      }),
      'invalid_request',
      'n (3) must match len(tasks) (2), or omit n',
    )

    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: '--bad-name',
        brief: 'leading double dash',
      }),
      'invalid_request',
      /invalid worker name/i,
    )

    await expect(
      orchestrator.executeTool('narrator', 'post_message', { to: [], text: 'should never post' }),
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
    ).rejects.toThrow('you cannot switch @worker-2; you may switch only the workers you added')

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

    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'overflow',
        brief: 'exceeds maxLiveWorkers',
      }),
      'quota_exceeded',
      /limit|max/i,
    )

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'kill',
        name: 'coordinator',
      }),
    ).rejects.toThrow(/coordinator/i)

    const worker1Ws = orchestrator.board.member('worker-1')?.workspace?.path
    expect(worker1Ws).toBeTruthy()
    expect(existsSync(worker1Ws!)).toBe(true)

    orchestrator.acceptUserInput('user-kill', 'confirm kill @worker-1 @worker-2')
    const killGroup = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'kill',
      name: 'worker',
    })
    expect(killGroup).toMatchObject({
      ok: true,
      killed: ['worker-1', 'worker-2'],
      retained: ['worker-1', 'worker-2'].map((member) => ({
        member,
        path: orchestrator.board.member(member)!.workspace!.path,
        reason: 'Cannot confirm writer stopped',
      })),
    })
    expect(existsSync(worker1Ws!)).toBe(true)

    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-1',
        brief: 'reuse killed name',
      }),
      'invalid_request',
      /killed|cannot be reused/i,
    )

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
    ).rejects.toThrow('worker "alpha" is mid-turn; switch its model once status shows it waiting')

    await orchestrator.executeTool('alpha', 'swarm_wait', { since: orchestrator.board.head })
    const switchResult = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      name: 'alpha',
      model: 'mock-backup',
    })
    expect(switchResult).toMatchObject({
      ok: true,
      name: 'alpha',
      model: 'mock-backup',
      targets: ['alpha'],
      results: [{ name: 'alpha', model: 'mock-backup', conversation_id: initialConvId }],
      conversation_id: initialConvId,
    })

    const switched = orchestrator.board.member('alpha')
    expect(switched?.model).toBe('mock-backup')
    expect(switched?.conversation_id).toBe(initialConvId)
    expect(switched?.status).toBe('waiting')
    expect(switched?.wake_mode).toBe('mentions')
    expect(switched?.wait_since).toBe(orchestrator.board.head)
    expect(orchestrator.board.posts().some((p) => p.text.includes('Model switched:'))).toBe(false)
    expect(
      adapter
        .getConversationsSnapshot()
        ['alpha']?.messages.some(
          (m) =>
            m.meta?.['kind'] === 'model_switch' &&
            m.content ===
              'coordinator switched you to the model mock-backup. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
        ),
    ).toBe(true)

    orchestrator.board.markRead('alpha', orchestrator.board.head)
    orchestrator.board.transitionMember('alpha', {
      type: 'stop',
      waitSince: orchestrator.board.head,
    })

    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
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

    await orchestrator.executeTool('worker-a', 'read_board', {
      since: workerAfterSelfSwitch?.last_read_seq ?? 0,
    })
    const waitRes = await orchestrator.executeTool('worker-a', 'swarm_wait', {
      since: orchestrator.board.head,
    })
    expect(waitRes).toMatchObject({ ok: true, parked: true })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      name: 'worker-a',
      model: 'mock-fast',
    })

    const notices = adapter
      .getConversationsSnapshot()
      ['worker-a']?.messages.filter((m) => m.meta?.['kind'] === 'model_switch')
      .map((m) => m.content)
    expect(notices).toEqual([
      'You switched to the model mock-backup. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
      'coordinator switched you to the model mock-fast. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    ])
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
    const adapter = wrapScriptedAdapter(base, {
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
    })

    const first = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-reload',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(first)

    first.ensureCoordinator({ model: 'mock-fast' })
    first.onTurnStart('coordinator')

    const failAddRes = await first.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'ephemeral',
      brief: 'should roll back cleanly',
      paths: ['.'],
      workspace: 'share',
    })
    expectPartialFailure(failAddRes, {
      started: [],
      failed: ['ephemeral'],
      unattempted: [],
      reasonPattern: /spawn failed intentionally/,
    })

    expect(first.board.member('ephemeral')).toBeNull()
    expect(privateRoots(swarmDir)).toEqual([])

    failSpawn = false
    await first.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'ephemeral',
      brief: 'now succeeds cleanly',
      paths: ['.'],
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
    const adapter = wrapScriptedAdapter(base, {
      deliverTurn: (member, delivery) => {
        if (trackDeliveriesAfterDone) {
          deliveredAfterDone.push(member.name)
        }
        return base.deliverTurn(member, delivery)
      },
      stopMember: (member) => {
        stoppedCalls.push(member.name)
        base.stopMember(member)
      },
      onSwarmFinished: () => {
        finishedHookCount += 1
      },
      onSwarmReopened: () => {
        reopenedHookCount += 1
      },
    })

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
      paths: ['.'],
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
    orchestrator.acceptUserInput('user-kill', 'confirm kill @helper')
    await orchestrator.executeTool('coordinator', 'swarm', { action: 'kill', name: 'helper' })
    const parkCore = async () => {
      orchestrator.onTurnStart('core')
      orchestrator.board.markRead('core', orchestrator.board.head)
      await orchestrator.executeTool('core', 'swarm_wait', {
        since: orchestrator.board.head,
        mentions_only: false,
      })
      orchestrator.onTurnEnd('core')
      expect(orchestrator.board.member('core')?.wake_mode).toBe('anything')
    }
    await parkCore()
    orchestrator.onTurnStart('coordinator')
    trackDeliveriesAfterDone = true
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@core'],
      text: '[done] @core confirm the delivery',
    })
    await vi.waitFor(() => expect(deliveredAfterDone).toContain('core'))
    expect(orchestrator.board.finished).toBe(false)
    trackDeliveriesAfterDone = false
    deliveredAfterDone.length = 0
    await parkCore()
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
      to: [],
      text: '[done] delivery complete',
    })
    const coreAfterDone = orchestrator.board.member('core')!
    expect(coreAfterDone.status).toBe('stopped')
    expect(coreAfterDone.killed).toBe(false)
    expect(stoppedCalls).toContain('core')
    expect(existsSync(coreWorkspace!)).toBe(true)

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', { action: 'kill', name: 'core' }),
    ).rejects.toThrow(/finished.*\/swarmit/i)
    await new Promise((resolve) => setTimeout(resolve, 25))

    expect(orchestrator.board.finished).toBe(true)
    expect(finishedHookCount).toBe(1)
    expect(deliveredAfterDone).not.toContain('coordinator')
    expect(deliveredAfterDone).not.toContain('core')
    expect(deliveredAfterDone).toContain('narrator')

    const coordDone = orchestrator.board.member('coordinator')!
    expect(coordDone.finished).toBe(true)
    expect(coordDone.phase).toBe('done')
    expect(coordDone.status).toBe('waiting')
    expect(coordDone.wake_mode).toBe('mentions')

    const narratorAfterDone = orchestrator.board.member('narrator')!
    expect(narratorAfterDone.killed).toBe(false)
    expect(stoppedCalls).not.toContain('narrator')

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

    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'helper',
        brief: 'should still forbid killed name',
      }),
      'invalid_request',
      /killed|cannot be reused/i,
    )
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

    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'bad-ws',
        brief: 'invalid workspace',
        workspace: 'invalid-mode',
      }),
      'invalid_request',
      /workspace/,
    )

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
        name: 'ghost',
      }),
    ).rejects.toThrow('invalid argument: not a member of this swarm: "ghost"')
    await expect(
      orchestrator.executeTool('alpha', 'swarm', {
        action: 'channel',
        op: 'unsubscribe',
        channel: 'api',
        name: 'ghost',
      }),
    ).rejects.toThrow('invalid argument: not a member of this swarm: "ghost"')
    await expect(
      orchestrator.executeTool('alpha', 'swarm', {
        action: 'channel',
        op: 'subscribe',
        channel: 'api',
        name: 'beta',
      }),
    ).rejects.toThrow(/own helpers/)
  })

  it('auto-starts monitor timer with stall pre-check, re-entrancy guard, and reload/reopen restoration', async ({
    onTestFinished,
  }) => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-monitor-wiring')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const intervals = vi.spyOn(globalThis, 'setInterval')
    const clears = vi.spyOn(globalThis, 'clearInterval')
    const clocks = () =>
      intervals.mock.results.filter(
        (result, i) =>
          intervals.mock.calls[i]?.[1] === 20 &&
          !clears.mock.calls.some(([timer]) => timer === result.value),
      )
    const monitorDeliveries: SwarmTurnDelivery[] = []
    onTestFinished(() => {
      intervals.mockRestore()
      clears.mockRestore()
      vi.useRealTimers()
    })
    let releaseSlowTick: () => void = () => {}
    let hasSlowGate = false

    const createTrackedAdapter = (targetDir: string) => {
      const base = new ScriptedSwarmAdapter({
        swarmDir: targetDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      })
      return wrapScriptedAdapter(base, {
        deliverTurn: async (member, delivery) => {
          if (delivery.kind === 'monitor_tick') {
            monitorDeliveries.push(delivery)
            if (!hasSlowGate && monitorDeliveries.length === 1) {
              hasSlowGate = true
              await new Promise<void>((resolve) => {
                releaseSlowTick = resolve
              })
            }
          }
          return base.deliverTurn(member, delivery)
        },
      })
    }

    const first = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'monitor-wiring',
      workspaceRoot: root,
      monitorIntervalMs: 20,
      adapter: createTrackedAdapter(swarmDir),
    })
    swarms.push(first)

    first.ensureCoordinator({ model: 'mock-fast' })
    first.onTurnStart('coordinator')
    await first.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker',
      brief: 'build feature',
    })
    await first.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor',
      brief: 'watch stalls',
    })

    expect(clocks()).toHaveLength(1)

    await first.settleAfterTurn('coordinator')
    first.onTurnStart('monitor')
    await first.executeTool('monitor', 'read_board', { since: 0 })
    await first.executeTool('monitor', 'swarm_wait', {
      since: first.board.head,
      mentions_only: true,
    })
    await first.settleAfterTurn('monitor')
    await vi.advanceTimersByTimeAsync(60)
    expect(monitorDeliveries).toHaveLength(0)

    first.onTurnStart('worker')
    await vi.advanceTimersByTimeAsync(60)
    expect(monitorDeliveries).toHaveLength(0)

    await first.executeTool('worker', 'post_message', {
      to: [],
      text: '[done] finished without mentioning coordinator',
    })
    await first.settleAfterTurn('worker')

    await vi.advanceTimersByTimeAsync(75)
    expect(monitorDeliveries).toHaveLength(1)

    releaseSlowTick()
    await vi.advanceTimersByTimeAsync(10)
    first.onTurnStart('monitor')
    const countWhileWorking = monitorDeliveries.length
    await vi.advanceTimersByTimeAsync(60)
    expect(monitorDeliveries).toHaveLength(countWhileWorking)

    first.board.transitionMember('monitor', {
      type: 'pause_quota',
      waitSince: first.board.head,
    })
    await vi.advanceTimersByTimeAsync(60)
    expect(monitorDeliveries).toHaveLength(countWhileWorking)
    first.board.transitionMember('monitor', { type: 'set_paused', paused: false })

    first.close()

    const reloaded = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'monitor-wiring',
      workspaceRoot: root,
      monitorIntervalMs: 20,
      adapter: createTrackedAdapter(swarmDir),
    })
    swarms.push(reloaded)
    reloaded.ensureCoordinator({ model: 'mock-fast' })
    expect(clocks()).toHaveLength(1)

    reloaded.onTurnStart('coordinator')
    await reloaded.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] completed after restart',
    })
    expect(clocks()).toHaveLength(0)

    await reloaded.reopen({ model: 'mock-fast' })
    expect(clocks()).toHaveLength(1)

    reloaded.acceptUserInput('user-kill', 'confirm kill @monitor')
    await reloaded.executeTool('coordinator', 'swarm', {
      action: 'kill',
      name: 'monitor',
    })
    expect(clocks()).toHaveLength(0)

    await reloaded.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor-2',
      brief: 'watch self-stop',
    })
    expect(clocks()).toHaveLength(1)
    reloaded.board.transitionMember('monitor-2', { type: 'kill' })
    await vi.advanceTimersByTimeAsync(50)
    expect(clocks()).toHaveLength(0)
    reloaded.close()

    const afterKilledReload = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'monitor-wiring',
      workspaceRoot: root,
      monitorIntervalMs: 20,
      adapter: createTrackedAdapter(swarmDir),
    })
    swarms.push(afterKilledReload)
    afterKilledReload.ensureCoordinator({ model: 'mock-fast' })
    expect(clocks()).toHaveLength(0)
  })

  it('persists board_tools_unlock_pending across restart and unlocks legacy coordinators with workers', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-unlock-persist')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })

    const first = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'unlock-persist',
      workspaceRoot: root,
      adapter: base,
    })
    swarms.push(first)

    first.ensureCoordinator({ model: 'mock-fast' })
    first.onTurnStart('coordinator')
    await first.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build alpha',
    })
    expect(first.board.member('coordinator')?.boardToolsUnlocked).toBe(false)
    expect(first.board.member('coordinator')?.board_tools_unlock_pending).toBe(true)
    await first.settleAfterTurn('coordinator')
    first.close()

    const membersDisk = JSON.parse(readFileSync(join(swarmDir, 'members.json'), 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    expect(membersDisk.members['coordinator']).toBeDefined()
    expect('board_tools_unlock_pending' in (membersDisk.members['coordinator'] ?? {})).toBe(false)

    const runtimeFile = join(swarmDir, 'runtime.json')
    const persistedRuntime = JSON.parse(readFileSync(runtimeFile, 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    expect(persistedRuntime.members['coordinator']?.['board_tools_unlock_pending']).toBe(true)

    const reloaded = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'unlock-persist',
      workspaceRoot: root,
      adapter: new ScriptedSwarmAdapter({
        swarmDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    swarms.push(reloaded)
    reloaded.ensureCoordinator({ model: 'mock-fast' })
    reloaded.onTurnStart('coordinator')
    expect(reloaded.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    expect(reloaded.board.member('coordinator')?.board_tools_unlock_pending).toBe(false)
    reloaded.close()

    const rawRuntime = JSON.parse(readFileSync(runtimeFile, 'utf8')) as {
      swarm_id: string
      created_at: string
      finished: boolean
      members: Record<string, Record<string, unknown>>
    }
    rawRuntime.members['coordinator'] = {
      ...rawRuntime.members['coordinator'],
      boardToolsUnlocked: false,
    }
    delete rawRuntime.members['coordinator']['board_tools_unlock_pending']
    writeFileSync(runtimeFile, JSON.stringify(rawRuntime, null, 2), 'utf8')

    const legacyReloaded = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'unlock-persist',
      workspaceRoot: root,
      adapter: new ScriptedSwarmAdapter({
        swarmDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    swarms.push(legacyReloaded)
    legacyReloaded.ensureCoordinator({ model: 'mock-fast' })
    legacyReloaded.onTurnStart('coordinator')
    expect(legacyReloaded.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
  })

  it('warns on unaddressed worker [done]/[stall] posts while keeping checkpoints silent and add notes explicit', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-post-warnings')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'post-warnings',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    const addResult = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build alpha',
    })
    if (!addResult.ok || !('note' in addResult) || typeof addResult.note !== 'string') {
      throw new Error('expected add result note')
    }
    expect(addResult.note).toMatch(/@coordinator/i)
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'peer',
      brief: 'review alpha',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'dead',
      brief: 'killed early',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor',
      brief: 'watch stalls',
    })
    orchestrator.acceptUserInput('user-kill', 'confirm kill @dead')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'kill',
      name: 'dead',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'live',
      topic: 'Live channel',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'old',
      topic: 'Old channel',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'archive',
      channel: 'old',
    })
    orchestrator.board.read('coordinator', { since: 0 })
    await orchestrator.settleAfterTurn('coordinator')

    orchestrator.onTurnStart('alpha')
    const checkpointResult = await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: '[checkpoint] slice compiled',
    })
    expect(checkpointResult['warnings']).toEqual([])

    const unaddressedDone = await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: '[done] all work finished',
    })
    expect(Array.isArray(unaddressedDone['warnings'])).toBe(true)
    expect((unaddressedDone['warnings'] as readonly string[]).length).toBeGreaterThan(0)
    expect((unaddressedDone['warnings'] as readonly string[])[0]).toMatch(/@coordinator/)
    expect((unaddressedDone['warnings'] as readonly string[])[0]).toContain('to: ["@coordinator"]')

    const unaddressedStall = await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: '[stall] blocked on missing interface',
    })
    expect((unaddressedStall['warnings'] as readonly string[]).length).toBeGreaterThan(0)

    const unaddressedQuota = await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: '[quota] rate limited',
    })
    expect((unaddressedQuota['warnings'] as readonly string[]).length).toBeGreaterThan(0)

    const selfMentionDone = await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@alpha'],
      text: '[done] @alpha self ping',
    })
    expect((selfMentionDone['warnings'] as readonly string[]).length).toBeGreaterThan(0)

    const killedMentionDone = await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@dead'],
      text: '[done] @dead cannot wake',
    })
    expect(killedMentionDone.suppressed).toEqual(['dead'])
    expect(orchestrator.board.deliveryDetail(killedMentionDone.seq).recipients).toMatchObject([
      { recipient: 'dead', status: 'suppressed', reason: 'killed' },
    ])
    const headBeforeInvalid = orchestrator.board.head
    await expect(
      orchestrator.executeTool('alpha', 'post_message', {
        to: ['@#old'],
        text: '[done] @#old archived channel',
      }),
    ).rejects.toThrow(/archived channel.*@#old/)
    await expect(
      orchestrator.executeTool('alpha', 'post_message', { to: ['@#main'], text: 'ping @#main' }),
    ).rejects.toThrow(/@all.*@#main/)
    expect(orchestrator.board.head).toBe(headBeforeInvalid)

    const peerMentionDone = await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@peer'],
      text: '@peer [done] ready for peer review',
    })
    expect(peerMentionDone['warnings']).toEqual([])

    const activeChannelDone = await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@#live'],
      text: '@#live [done] posted to active channel',
    })
    expect(activeChannelDone['warnings']).toEqual([])

    const addressedDone = await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator [done] all work finished',
    })
    expect(addressedDone['warnings']).toEqual([])

    orchestrator.onTurnStart('monitor')
    await expect(
      orchestrator.executeTool('monitor', 'post_message', {
        to: [],
        text: '[stall] auxiliary alert without mention',
      }),
    ).rejects.toThrow(/address exactly one actionable member/i)
    await expect(
      orchestrator.executeTool('monitor', 'post_message', {
        to: ['@coordinator'],
        text: `[stall] auxiliary alert directed to coordinator #${String(addressedDone.seq)}`,
      }),
    ).rejects.toThrow(/tick/i)

    orchestrator.onTurnStart('coordinator')
    const coordDone = await orchestrator.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] summary complete',
    })
    expect(coordDone['warnings']).toEqual([])
    expect(orchestrator.board.finished).toBe(true)
  })

  it('guards coordinator leading [done] against mentions and channel mentions while allowing quoted or non-mention suffixes', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-done-guard')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'done-guard',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'run work',
    })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'live',
      topic: 'Live',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'old',
      topic: 'Old',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'archive',
      channel: 'old',
    })

    for (const selector of ['@all', '@alpha', '@#live']) {
      const text = `[done] ${selector} review`
      const head = orchestrator.board.head
      await expect(
        orchestrator.executeTool('coordinator', 'post_message', { to: [], text }),
      ).rejects.toThrow(/Conflicting .*done.*empty to.*keep \[done\].*remove @mentions/i)
      expect(orchestrator.board.head).toBe(head)
      const res = await orchestrator.executeTool('coordinator', 'post_message', {
        to: [selector],
        text,
      })
      expect(orchestrator.board.finished).toBe(false)
      expect(res.warnings).toEqual([expect.stringContaining('to: []')])
      expect(orchestrator.board.posts().at(-1)?.route?.selectors).toEqual([selector])
    }

    for (const [selector, error] of [
      ['@nobody', /unknown recipient.*@nobody/i],
      ['@lead', /unknown recipient.*@lead.*\["@coordinator"\]/i],
      ['coordinator', /unknown recipient.*\["@coordinator"\]/i],
      ['@#old', /archived channel.*@#old/i],
      ['@#main', /@all.*@#main/],
      ['@<name>', /invalid|unknown/i],
    ] as const) {
      const head = orchestrator.board.head
      await expect(
        orchestrator.executeTool('coordinator', 'post_message', {
          to: [selector],
          text: `  [done] ${selector} check`,
        }),
      ).rejects.toThrow(error)
      expect(orchestrator.board.head).toBe(head)
      expect(orchestrator.board.finished).toBe(false)
    }

    orchestrator.board.read('coordinator', { since: 0 })
    const cleanRes = await orchestrator.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] quoted `@alpha` `@name` pkg@1.0/index @alpha() verified',
    })
    expect(cleanRes['warnings']).toEqual([])
    expect(orchestrator.board.finished).toBe(true)
  })

  it('validates single and batch swarm add preflight atomically with structured errors', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-preflight-atomic')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
    })
    let createMemberCalls = 0
    let listModelsCalls = 0
    let stateChanges = 0
    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        createMemberCalls += 1
        return base.createMember(spec)
      },
      listModels: () => {
        listModelsCalls += 1
        return base.listModels()
      },
      onStateChanged: () => {
        stateChanges += 1
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-preflight',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    stateChanges = 0

    const assertAtomicFailure = (
      result: SwarmToolOutcome,
      code: 'invalid_request' | 'quota_exceeded' | 'source_unavailable',
      expected: {
        readonly createCalls: number
        readonly head: number
        readonly stateChanges: number
        readonly liveWorkers: number
      },
    ): void => {
      expectAddError(result, code)
      expect(createMemberCalls).toBe(expected.createCalls)
      expect(orchestrator.board.head).toBe(expected.head)
      expect(stateChanges).toBe(expected.stateChanges)
      expect(orchestrator.board.liveWorkerCount()).toBe(expected.liveWorkers)
    }

    const initialState = { createCalls: 0, head: 0, stateChanges: 0, liveWorkers: 0 }
    const invalidNamePayloads = [
      { action: 'add', name: '', brief: 'empty name' },
      { action: 'add', name: '--bad', brief: 'leading double dash' },
      { action: 'add', name: '_bad', brief: 'leading underscore' },
      { action: 'add', name: 'all', brief: 'reserved name' },
      { action: 'add', name: 'All', brief: 'mixed-case reserved name' },
      { action: 'add', name: 'coordinator', brief: 'reserved coordinator' },
      { action: 'add', name: 'coordinator-1', brief: 'reserved prefix' },
      { action: 'add', name: 'coordinator--1', brief: 'reserved coordinator hyphen prefix' },
      { action: 'add', name: 'coordinator', n: 2, brief: 'reserved group' },
      { action: 'add', name: 'a'.repeat(25), brief: 'exceeds 24 chars' },
      { action: 'add', name: 'a'.repeat(22), n: 10, brief: 'batch suffix exceeds 24 chars' },
    ]
    for (const payload of invalidNamePayloads) {
      assertAtomicFailure(
        await orchestrator.executeTool('coordinator', 'swarm', payload),
        'invalid_request',
        initialState,
      )
    }
    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).toBe(false)

    const emptyBriefRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: '   ',
    })
    assertAtomicFailure(emptyBriefRes, 'invalid_request', initialState)

    const oversizedSingle = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'x'.repeat(65536),
    })
    assertAtomicFailure(oversizedSingle, 'invalid_request', initialState)

    const oversizedBatch = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      tasks: ['ok', 'y'.repeat(65530)],
      brief: 'batch overflow',
    })
    assertAtomicFailure(oversizedBatch, 'invalid_request', initialState)
    expect(orchestrator.board.member('alpha-1')).toBeNull()

    for (const paths of [[], ['']]) {
      const invalidScope = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'invalid scope',
        workspace: 'share',
        paths,
      })
      assertAtomicFailure(invalidScope, 'invalid_request', initialState)
    }
    const missingChannel = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'run in missing channel',
      channels: ['missing'],
    })
    assertAtomicFailure(missingChannel, 'invalid_request', initialState)
    expect(listModelsCalls).toBe(0)

    const unknownModel = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'run on unknown model',
      model: 'nonexistent-model',
    })
    assertAtomicFailure(unknownModel, 'invalid_request', initialState)

    const emptyModel = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'run on empty model',
      model: '',
    })
    assertAtomicFailure(emptyModel, 'invalid_request', initialState)

    const blankModel = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'run on blank model',
      model: '   ',
    })
    assertAtomicFailure(blankModel, 'invalid_request', initialState)

    const forkEmptyString = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      fork: '',
      brief: 'fork empty string',
    })
    assertAtomicFailure(forkEmptyString, 'invalid_request', initialState)

    const forkUnknownSource = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      fork: 'ghost',
      brief: 'fork missing member',
    })
    assertAtomicFailure(forkUnknownSource, 'source_unavailable', initialState)

    const forkBlankSource = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      fork: '@',
      brief: 'fork blank name',
    })
    assertAtomicFailure(forkBlankSource, 'invalid_request', initialState)

    const forkBadName = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: '--bad-fork',
      fork: 'coordinator',
      brief: 'fork with bad name',
    })
    assertAtomicFailure(forkBadName, 'invalid_request', initialState)

    const listCallsBeforeQuota = listModelsCalls
    const forkQuotaOverflow = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'forkbatch',
      n: 5,
      fork: 'coordinator',
      brief: 'exceeds maxLiveWorkers',
    })
    assertAtomicFailure(forkQuotaOverflow, 'quota_exceeded', initialState)
    expect(listModelsCalls).toBe(listCallsBeforeQuota)

    const addGroupWorker = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker',
      n: 2,
      brief: 'Handle @worker group assignment, @mention, @<name>, and @#main note',
      tasks: ['first slice', 'second slice with @name and @worker-1'],
      paths: ['.'],
      workspace: 'share',
    })
    expect(addGroupWorker).toMatchObject({ ok: true })
    expect(createMemberCalls).toBe(2)
    for (const seq of [1, 2]) {
      expect(
        orchestrator.board.deliveryDetail(seq).recipients.map((item) => item.recipient),
      ).toEqual([`worker-${String(seq)}`])
    }
    const initialRoots = privateRoots(swarmDir)
    expect(initialRoots).toHaveLength(2)

    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'closed-ch',
      topic: 'Archived channel',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'archive',
      channel: 'closed-ch',
    })

    const lateState = {
      createCalls: 2,
      head: orchestrator.board.head,
      stateChanges,
      liveWorkers: 2,
    }

    const archivedChannel = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'gamma',
      brief: 'archived target',
      channels: ['closed-ch'],
    })
    assertAtomicFailure(archivedChannel, 'invalid_request', lateState)

    const listCallsBeforeBatchQuota = listModelsCalls
    const batchQuotaN = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'extra',
      n: 3,
      brief: '3 more exceeds cap 4',
      paths: ['.'],
      workspace: 'share',
    })
    assertAtomicFailure(batchQuotaN, 'quota_exceeded', lateState)
    expect(privateRoots(swarmDir)).toEqual(initialRoots)
    expect(listModelsCalls).toBe(listCallsBeforeBatchQuota)

    const batchQuotaTasks = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'taskbatch',
      tasks: ['s1', 's2', 's3'],
      brief: '3 tasks exceeds cap 4',
      paths: ['.'],
      workspace: 'share',
    })
    assertAtomicFailure(batchQuotaTasks, 'quota_exceeded', lateState)
    expect(privateRoots(swarmDir)).toEqual(initialRoots)
    expect(listModelsCalls).toBe(listCallsBeforeBatchQuota)

    orchestrator.acceptUserInput('user-kill', 'confirm kill @worker-1')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'kill',
      name: 'worker-1',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'dup-2',
      brief: 'occupy second slot before batch',
    })
    orchestrator.onTurnStart('worker-2')
    const dupState = {
      createCalls: 3,
      head: orchestrator.board.head,
      stateChanges,
      liveWorkers: 2,
    }

    const beforeDuplicate = privateRoots(swarmDir)
    const midBatchDuplicate = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'dup',
      n: 2,
      brief: 'hits existing dup-2 on second item',
      paths: ['.'],
      workspace: 'share',
    })
    assertAtomicFailure(midBatchDuplicate, 'invalid_request', dupState)
    expect(orchestrator.board.member('dup-1')).toBeNull()
    expect(privateRoots(swarmDir)).toEqual(beforeDuplicate)

    const killedMidBatch = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker',
      n: 2,
      brief: 'hits killed worker-1 and existing worker-2',
    })
    assertAtomicFailure(killedMidBatch, 'invalid_request', dupState)

    const forkWithBadModel = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'forked',
      fork: 'worker-2',
      brief: 'invalid model on fork',
      model: 'missing-model',
    })
    assertAtomicFailure(forkWithBadModel, 'invalid_request', dupState)
  })

  it('rejects starting and uninitialized fork sources synchronously with source_unavailable before listModels', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-fork-source-unavailable')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    let listModelsCalls = 0
    let createMemberCalls = 0
    let stateChanges = 0
    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        createMemberCalls += 1
        return base.createMember(spec)
      },
      listModels: () => {
        listModelsCalls += 1
        return base.listModels()
      },
      onStateChanged: () => {
        stateChanges += 1
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-fork-unavail',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'starting-worker',
      brief: 'still starting',
    })

    const callsBeforeStartingFork = listModelsCalls
    const createsBeforeStartingFork = createMemberCalls
    const headBeforeStartingFork = orchestrator.board.head
    const stateChangesBeforeStartingFork = stateChanges

    const startingForkRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'child-from-starting',
      fork: 'starting-worker',
      brief: 'fork while starting',
    })
    expectAddError(startingForkRes, 'source_unavailable')
    expect(listModelsCalls).toBe(callsBeforeStartingFork)
    expect(createMemberCalls).toBe(createsBeforeStartingFork)
    expect(orchestrator.board.head).toBe(headBeforeStartingFork)
    expect(stateChanges).toBe(stateChangesBeforeStartingFork)
    expect(orchestrator.board.member('child-from-starting')).toBeNull()

    orchestrator.board.addMember({
      name: 'no-session-worker',
      role: 'worker',
      conversation_id: null,
      model: 'mock-fast',
      status: 'waiting',
      phase: 'waiting',
      added_by: 'coordinator',
    })
    const callsBeforeNoSession = listModelsCalls
    const stateChangesBeforeNoSession = stateChanges

    const noSessionForkRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'child-from-null-session',
      fork: 'no-session-worker',
      brief: 'fork without session id',
    })
    expectAddError(noSessionForkRes, 'source_unavailable')
    expect(listModelsCalls).toBe(callsBeforeNoSession)
    expect(createMemberCalls).toBe(createsBeforeStartingFork)
    expect(orchestrator.board.head).toBe(headBeforeStartingFork)
    expect(stateChanges).toBe(stateChangesBeforeNoSession)
    expect(orchestrator.board.member('child-from-null-session')).toBeNull()
  })

  it('captures fork cursor synchronously before listModels and rejects empty, metadata-only, and open-first-turn sources with no_ended_turn', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-fork-no-ended-turn')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const callOrder: string[] = []
    let completeTurnDuringListModels = false
    const adapter = wrapScriptedAdapter(base, {
      captureForkCursor: (source) => {
        callOrder.push('captureForkCursor')
        return base.captureForkCursor(source)
      },
      prepareForkSnapshot: (cursor) => {
        callOrder.push('prepareForkSnapshot')
        return base.prepareForkSnapshot(cursor)
      },
      listModels: async () => {
        callOrder.push('listModels')
        await Promise.resolve()
        if (completeTurnDuringListModels) {
          base.recordCompletedTurn('alpha', [
            { role: 'assistant', content: 'COMPLETED_DURING_LIST_MODELS' },
          ])
        }
        return base.listModels()
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-no-ended-turn',
      workspaceRoot: root,
      maxLiveWorkers: 6,
      getExecutorModelConfig: () => ({ provider: 'mock', model: 'mock-fast', effort: '' }),
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'worker without ended turn',
    })
    orchestrator.onTurnStart('alpha')

    const headBefore = orchestrator.board.head

    const emptyCoordRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'child-empty-coord',
      fork: 'coordinator',
      brief: 'fork empty coordinator',
    })
    expectAddError(emptyCoordRes, 'no_ended_turn', /cold start|fresh/i)
    expectAddError(emptyCoordRes, 'no_ended_turn', /brief/i)
    expect(orchestrator.board.member('child-empty-coord')).toBeNull()
    expect(orchestrator.board.head).toBe(headBefore)

    const emptyWorkerRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'child-empty-worker',
      fork: 'alpha',
      brief: 'fork empty worker',
    })
    expectAddError(emptyWorkerRes, 'no_ended_turn', /cold start|fresh/i)
    expect(orchestrator.board.member('child-empty-worker')).toBeNull()
    expect(orchestrator.board.head).toBe(headBefore)

    base.appendMetadata('alpha', {
      role: 'system',
      content: 'request-header-metadata',
      meta: { kind: 'metadata' },
    })
    const metadataOnlyRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'child-meta-only',
      fork: 'alpha',
      brief: 'fork metadata-only prefix',
    })
    expectAddError(metadataOnlyRes, 'no_ended_turn', /cold start|fresh/i)
    expect(orchestrator.board.member('child-meta-only')).toBeNull()
    expect(orchestrator.board.head).toBe(headBefore)

    base.beginOpenTurn('alpha', { role: 'user', content: 'open first turn prompt' })
    base.appendMetadata('alpha', { role: 'assistant', content: 'in-progress turn 1 output' })
    callOrder.length = 0
    completeTurnDuringListModels = true
    const openFirstTurnRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'child-open-first-turn',
      fork: 'alpha',
      brief: 'fork while first turn is open',
    })
    expectAddError(openFirstTurnRes, 'no_ended_turn', /cold start|fresh/i)
    expect(orchestrator.board.member('child-open-first-turn')).toBeNull()
    expect(orchestrator.board.head).toBe(headBefore)
    expect(callOrder).toEqual(['captureForkCursor', 'listModels', 'prepareForkSnapshot'])
  })

  it('shares one immutable Fork Point across a batch even when the source completes turns during listModels and between child creations', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-fork-batch-immutable')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    let mutateDuringListModels = false
    let mutateBetweenCreates = false
    let batchCreateCount = 0
    let turnTag = 'N'
    const adapter = wrapScriptedAdapter(base, {
      listModels: async () => {
        await Promise.resolve()
        if (mutateDuringListModels) {
          mutateDuringListModels = false
          base.recordCompletedTurn('alpha', [
            { role: 'assistant', content: `FACT_DURING_LIST_MODELS_${turnTag}` },
          ])
        }
        return base.listModels()
      },
      createMember: (spec) => {
        const binding = base.createMember(spec)
        if (mutateBetweenCreates && spec.forkFrom !== null) {
          batchCreateCount += 1
          if (batchCreateCount === 1) {
            base.recordCompletedTurn('alpha', [
              { role: 'user', content: 'turn between creates' },
              { role: 'assistant', content: `FACT_BETWEEN_CREATIONS_${turnTag}` },
            ])
          }
        }
        return binding
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-batch-fork-point',
      workspaceRoot: root,
      maxLiveWorkers: 8,
      getExecutorModelConfig: () => ({ provider: 'mock', model: 'mock-fast', effort: '' }),
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build source history',
    })
    orchestrator.onTurnStart('alpha')

    base.recordCompletedTurn('alpha', [
      { role: 'user', content: 'investigate auth' },
      { role: 'assistant', content: 'FACT_TURN_1' },
    ])
    const expectedPrefixLength = base.getConversationsSnapshot()['alpha']!.messages.length

    base.appendMetadata('alpha', {
      role: 'system',
      content: 'BETWEEN_TURN_META',
      meta: { kind: 'metadata' },
    })
    base.beginOpenTurn('alpha', { role: 'user', content: 'FACT_OPEN_TURN_2' })

    mutateDuringListModels = true
    mutateBetweenCreates = true

    const batchNRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'batch',
      n: 2,
      fork: 'alpha',
      brief: 'continue from turn 1',
    })
    expect(batchNRes).toMatchObject({ ok: true })

    const snapshotsAfterN = base.getConversationsSnapshot()
    const b1 = snapshotsAfterN['batch-1']!
    const b2 = snapshotsAfterN['batch-2']!
    expect(b1.fork?.atMessage).toBe(expectedPrefixLength)
    expect(b2.fork?.atMessage).toBe(expectedPrefixLength)

    const b1Text = b1.messages.map((m) => m.content).join('\n')
    const b2Text = b2.messages.map((m) => m.content).join('\n')
    expect(b1Text).toContain('FACT_TURN_1')
    expect(b2Text).toContain('FACT_TURN_1')
    for (const forbidden of [
      'BETWEEN_TURN_META',
      'FACT_OPEN_TURN_2',
      'FACT_DURING_LIST_MODELS_N',
      'FACT_BETWEEN_CREATIONS_N',
    ]) {
      expect(b1Text).not.toContain(forbidden)
      expect(b2Text).not.toContain(forbidden)
    }

    const expectedTaskPrefixLength = snapshotsAfterN['alpha']!.messages.length
    turnTag = 'TASKS'
    batchCreateCount = 0
    mutateDuringListModels = true
    mutateBetweenCreates = true
    const batchTasksRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'taskfork',
      tasks: ['part a', 'part b'],
      fork: 'alpha',
      brief: 'parallel task fork',
    })
    expect(batchTasksRes).toMatchObject({ ok: true })

    const snapshotsAfterTasks = base.getConversationsSnapshot()
    const t1 = snapshotsAfterTasks['taskfork-1']!
    const t2 = snapshotsAfterTasks['taskfork-2']!
    expect(t1.fork?.atMessage).toBe(expectedTaskPrefixLength)
    expect(t2.fork?.atMessage).toBe(expectedTaskPrefixLength)
    const t1Text = t1.messages.map((m) => m.content).join('\n')
    const t2Text = t2.messages.map((m) => m.content).join('\n')
    expect(t1Text).toContain('FACT_BETWEEN_CREATIONS_N')
    expect(t2Text).toContain('FACT_BETWEEN_CREATIONS_N')
    for (const forbidden of ['FACT_DURING_LIST_MODELS_TASKS', 'FACT_BETWEEN_CREATIONS_TASKS']) {
      expect(t1Text).not.toContain(forbidden)
      expect(t2Text).not.toContain(forbidden)
    }
  })

  it('returns structured fork_boundary_unsupported without orphan workers or board posts on coded creation failure', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-fork-boundary-unsupported')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    let stateChanges = 0
    let deliverTurnCalls = 0
    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        if (spec.forkFrom !== null) {
          throw new SwarmAddCodedError(
            'fork_boundary_unsupported',
            'delegated permission preset could not be verified on child',
          )
        }
        return base.createMember(spec)
      },
      deliverTurn: (member, delivery) => {
        deliverTurnCalls += 1
        return base.deliverTurn(member, delivery)
      },
      onStateChanged: () => {
        stateChanges += 1
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-boundary-unsupported',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build source history',
    })
    orchestrator.onTurnStart('alpha')
    base.recordCompletedTurn('alpha', [
      { role: 'user', content: 'investigate' },
      { role: 'assistant', content: 'PRIVATE_CLOSED_FACT' },
    ])

    const headBefore = orchestrator.board.head
    const stateChangesBefore = stateChanges
    const deliveriesBefore = deliverTurnCalls
    const liveWorkersBefore = orchestrator.board.liveWorkerCount()

    const failedRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      fork: 'alpha',
      brief: 'continue from alpha',
      paths: ['.'],
      workspace: 'share',
    })
    expectAddError(failedRes, 'fork_boundary_unsupported', /delegated permission preset/i)
    expect(orchestrator.board.member('beta')).toBeNull()
    expect(orchestrator.board.head).toBe(headBefore)
    expect(orchestrator.board.liveWorkerCount()).toBe(liveWorkersBefore)
    expect(stateChanges).toBe(stateChangesBefore)
    expect(deliverTurnCalls).toBe(deliveriesBefore)
    expect(privateRoots(swarmDir)).toEqual([])
    expect(base.getConversationsSnapshot()['beta']).toBeUndefined()
  })

  it('appends brief before dispatching initial turn and cleans up created child, member, and workspace if board.append fails', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-brief-before-dispatch')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const events: string[] = []
    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        if (spec.name === 'beta') events.push('createMember')
        return base.createMember(spec)
      },
      deliverTurn: (member, delivery) => {
        if (member.name === 'beta') events.push('deliverTurn')
        return base.deliverTurn(member, delivery)
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-brief-order',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build source history',
    })
    orchestrator.onTurnStart('alpha')
    base.recordCompletedTurn('alpha', [
      { role: 'user', content: 'investigate' },
      { role: 'assistant', content: 'PRIVATE_FACT_1' },
    ])

    const originalAppend = orchestrator.board.append.bind(orchestrator.board)
    let failNextAppend = true
    vi.spyOn(orchestrator.board, 'append').mockImplementation(async (input) => {
      if (failNextAppend) {
        failNextAppend = false
        throw new Error('ENOSPC: board write failed')
      }
      if (input.text.includes('@beta')) events.push('board.append')
      return originalAppend(input)
    })

    const headBefore = orchestrator.board.head
    const failAppendRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      fork: 'alpha',
      brief: 'retryable brief',
      paths: ['.'],
      workspace: 'share',
    })
    expectPartialFailure(failAppendRes, {
      started: [],
      failed: ['beta'],
      unattempted: [],
      reasonPattern: /ENOSPC: board write failed/,
    })

    expect(events).toEqual(['createMember'])
    expect(orchestrator.board.member('beta')).toBeNull()
    expect(orchestrator.board.head).toBe(headBefore)
    expect(orchestrator.board.liveWorkerCount()).toBe(1)
    expect(privateRoots(swarmDir)).toEqual([])
    expect(base.getConversationsSnapshot()['beta']).toBeUndefined()

    events.length = 0
    const retryRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      fork: 'alpha',
      brief: 'retryable brief',
      paths: ['.'],
      workspace: 'share',
    })
    expect(retryRes).toMatchObject({ ok: true })
    await Promise.resolve()
    expect(events).toEqual(['createMember', 'board.append', 'deliverTurn'])
  })

  it('delivers one combined initial message (<fork_notice>, Fork Preamble, @name brief) after board.append with zero duplicate assignments', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-combined-initial-msg')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    let preDeliveryMessages: readonly { readonly role: string; readonly content: string }[] = []
    const forkDeliveries: SwarmTurnDelivery[] = []
    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        const binding = base.createMember(spec)
        if (spec.name === 'forkling') {
          preDeliveryMessages = base.getConversationsSnapshot()['forkling']?.messages ?? []
        }
        return binding
      },
      deliverTurn: (member, delivery) => {
        if (member.name === 'forkling') {
          forkDeliveries.push(delivery)
        }
        return base.deliverTurn(member, delivery)
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-combined-msg',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'investigate auth',
    })
    orchestrator.onTurnStart('alpha')
    base.recordCompletedTurn('alpha', [
      { role: 'user', content: 'check auth settings' },
      { role: 'assistant', content: 'PRIVATE_CLOSED_FACT' },
    ])
    const expectedClosedLen = base.getConversationsSnapshot()['alpha']!.messages.length
    base.beginOpenTurn('alpha', { role: 'user', content: 'open turn 2 input' })
    base.appendMetadata('alpha', { role: 'assistant', content: 'PRIVATE_OPEN_FACT' })

    const addRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'forkling',
      fork: 'alpha',
      brief: 'verify new retry limit 2',
    })
    expect(addRes).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(preDeliveryMessages.some((m) => m.content.includes('<fork_notice>'))).toBe(false)
    expect(preDeliveryMessages.some((m) => m.content.includes("@alpha's memory"))).toBe(false)
    expect(
      preDeliveryMessages.some((m) => m.content.includes('@forkling verify new retry limit 2')),
    ).toBe(false)

    expect(forkDeliveries).toHaveLength(1)
    const deliveryText = forkDeliveries[0]!.text
    const idxOpen = deliveryText.indexOf('<fork_notice>')
    const idxClose = deliveryText.indexOf('</fork_notice>')
    const idxPreamble = deliveryText.indexOf(
      "You are @forkling. Everything before this turn is @alpha's memory",
    )
    const idxBrief = deliveryText.indexOf('@forkling verify new retry limit 2')
    expect(idxOpen).toBeGreaterThanOrEqual(0)
    expect(idxClose).toBeGreaterThan(idxOpen)
    expect(idxPreamble).toBeGreaterThan(idxClose)
    expect(idxBrief).toBeGreaterThan(idxPreamble)

    const forkConv = base.getConversationsSnapshot()['forkling']!
    expect(forkConv.fork?.atMessage).toBe(expectedClosedLen)
    const tailAfterFork = forkConv.messages.slice(expectedClosedLen)
    const tailUserMessages = tailAfterFork.filter((m) => m.role === 'user')
    expect(tailUserMessages).toHaveLength(1)
    expect(tailUserMessages[0]!.content).toBe(deliveryText)

    const allText = forkConv.messages.map((m) => m.content).join('\n')
    expect(allText).toContain('PRIVATE_CLOSED_FACT')
    expect(allText).not.toContain('PRIVATE_OPEN_FACT')
  })

  it('halts batch immediately on mid-batch runtime failure, rolls back failed member, preserves started members, and supports clean retry', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-partial-failure-batch')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const createdAttempts: string[] = []
    const cleanedUp: string[] = []
    const deliveredTo = new Map<string, number>()
    let failTarget: { readonly name: string; readonly error: Error } | null = {
      name: 'batch-2',
      error: new Error('runtime create failure on batch-2'),
    }

    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        createdAttempts.push(spec.name)
        if (failTarget !== null && spec.name === failTarget.name) {
          throw failTarget.error
        }
        return base.createMember(spec)
      },
      cleanupFailedMember: (memberName) => {
        cleanedUp.push(memberName)
        base.cleanupFailedMember(memberName)
      },
      deliverTurn: (member, delivery) => {
        deliveredTo.set(member.name, (deliveredTo.get(member.name) ?? 0) + 1)
        return base.deliverTurn(member, delivery)
      },
    })

    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-partial-batch',
      workspaceRoot: root,
      maxLiveWorkers: 16,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    const partialNRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'batch',
      n: 3,
      brief: 'execute parallel slice',
      paths: ['.'],
      workspace: 'share',
    })
    expectPartialFailure(partialNRes, {
      started: ['batch-1'],
      failed: ['batch-2'],
      unattempted: ['batch-3'],
      reasonPattern: /runtime create failure on batch-2/,
    })
    expect(createdAttempts).toEqual(['batch-1', 'batch-2'])
    expect(cleanedUp).toEqual(['batch-2'])
    expect(orchestrator.board.member('batch-1')).not.toBeNull()
    expect(orchestrator.board.member('batch-2')).toBeNull()
    expect(orchestrator.board.member('batch-3')).toBeNull()
    expect(privateRoots(swarmDir)).toEqual([
      privatePath(swarmDir, orchestrator.board.member('batch-1')!.workspace!),
    ])
    expect(base.getConversationsSnapshot()['batch-1']).toBeDefined()
    expect(base.getConversationsSnapshot()['batch-2']).toBeUndefined()
    expect(base.getConversationsSnapshot()['batch-3']).toBeUndefined()

    await Promise.resolve()
    expect(deliveredTo.get('batch-1')).toBe(1)

    const membersDisk = JSON.parse(readFileSync(join(swarmDir, 'members.json'), 'utf8')) as {
      readonly members: Readonly<Record<string, unknown>>
    }
    expect(Object.keys(membersDisk.members).sort()).toEqual(['batch-1', 'coordinator'])
    const batch1BriefPosts = orchestrator.board
      .posts()
      .filter((p) => p.text.includes('@batch-1 execute parallel slice'))
    expect(batch1BriefPosts).toHaveLength(1)
    expect(orchestrator.board.posts().some((p) => p.text.includes('@batch-2'))).toBe(false)
    expect(orchestrator.board.posts().some((p) => p.text.includes('@batch-3'))).toBe(false)

    failTarget = null
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'batch-2',
        brief: 'execute parallel slice',
        paths: ['.'],
        workspace: 'share',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'batch-3',
        brief: 'execute parallel slice',
        paths: ['.'],
        workspace: 'share',
      }),
    ).toMatchObject({ ok: true })
    await Promise.resolve()
    expect(deliveredTo.get('batch-1')).toBe(1)
    expect(deliveredTo.get('batch-2')).toBe(1)
    expect(deliveredTo.get('batch-3')).toBe(1)

    orchestrator.onTurnStart('batch-1')
    base.recordCompletedTurn('batch-1', [
      { role: 'user', content: 'analyze slice' },
      { role: 'assistant', content: 'BATCH_1_CLOSED_FACT' },
    ])

    createdAttempts.length = 0
    cleanedUp.length = 0
    const origAppend = orchestrator.board.append.bind(orchestrator.board)
    let failAppendOnName: string | null = 'forktask-2'
    vi.spyOn(orchestrator.board, 'append').mockImplementation(async (input) => {
      if (failAppendOnName !== null && input.text.includes(`@${failAppendOnName}`)) {
        failAppendOnName = null
        throw new Error('ENOSPC: board append failed on forktask-2')
      }
      return origAppend(input)
    })

    const rootsBeforeTasks = privateRoots(swarmDir)
    const partialTasksRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'forktask',
      tasks: ['part a', 'part b', 'part c'],
      fork: 'batch-1',
      brief: 'continue investigation',
      paths: ['.'],
      workspace: 'share',
    })
    expectPartialFailure(partialTasksRes, {
      started: ['forktask-1'],
      failed: ['forktask-2'],
      unattempted: ['forktask-3'],
      reasonPattern: /ENOSPC: board append failed on forktask-2/,
    })
    expect(createdAttempts).toEqual(['forktask-1', 'forktask-2'])
    expect(cleanedUp).toEqual(['forktask-2'])
    expect(orchestrator.board.member('forktask-1')).not.toBeNull()
    expect(orchestrator.board.member('forktask-2')).toBeNull()
    expect(orchestrator.board.member('forktask-3')).toBeNull()
    expect(privateRoots(swarmDir)).toEqual(
      [
        ...rootsBeforeTasks,
        privatePath(swarmDir, orchestrator.board.member('forktask-1')!.workspace!),
      ].sort(),
    )
    expect(base.getConversationsSnapshot()['forktask-2']).toBeUndefined()

    await Promise.resolve()
    expect(deliveredTo.get('forktask-1')).toBe(1)

    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'forktask-2',
        fork: 'batch-1',
        brief: 'continue investigation\n\nAssigned slice: part b',
        paths: ['.'],
        workspace: 'share',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'forktask-3',
        fork: 'batch-1',
        brief: 'continue investigation\n\nAssigned slice: part c',
        paths: ['.'],
        workspace: 'share',
      }),
    ).toMatchObject({ ok: true })
    await Promise.resolve()
    expect(deliveredTo.get('forktask-1')).toBe(1)
    expect(deliveredTo.get('forktask-2')).toBe(1)
    expect(deliveredTo.get('forktask-3')).toBe(1)

    createdAttempts.length = 0
    failTarget = {
      name: 'coded-1',
      error: new SwarmAddCodedError('fork_boundary_unsupported', 'coded failure on #1'),
    }
    const codedFirstRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'coded',
      n: 3,
      fork: 'batch-1',
      brief: 'coded #1 check',
    })
    expectAddError(codedFirstRes, 'fork_boundary_unsupported', /coded failure on #1/)
    expect(createdAttempts).toEqual(['coded-1'])
    expect(orchestrator.board.member('coded-1')).toBeNull()

    createdAttempts.length = 0
    failTarget = {
      name: 'coded-2',
      error: new SwarmAddCodedError('fork_boundary_unsupported', 'coded failure on #2'),
    }
    const codedSecondRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'coded',
      n: 3,
      fork: 'batch-1',
      brief: 'coded #2 check',
    })
    expectPartialFailure(codedSecondRes, {
      started: ['coded-1'],
      failed: ['coded-2'],
      unattempted: ['coded-3'],
      reasonPattern: /coded failure on #2/,
    })
    expect(createdAttempts).toEqual(['coded-1', 'coded-2'])

    const origWorkspaceCreate = orchestrator.workspaces.create.bind(orchestrator.workspaces)
    let failWorkspaceOn = 'wsfail-2'
    vi.spyOn(orchestrator.workspaces, 'create').mockImplementation(async (opts) => {
      if (opts.memberName === failWorkspaceOn) {
        failWorkspaceOn = ''
        throw new Error('EACCES: workspace create failed')
      }
      return origWorkspaceCreate(opts)
    })
    const wsFailRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'wsfail',
      n: 3,
      brief: 'workspace failure mid-batch',
      paths: ['.'],
      workspace: 'share',
    })
    expectPartialFailure(wsFailRes, {
      started: ['wsfail-1'],
      failed: ['wsfail-2'],
      unattempted: ['wsfail-3'],
      reasonPattern: /EACCES: workspace create failed/,
    })
    expect(orchestrator.board.member('wsfail-1')).not.toBeNull()
    expect(orchestrator.board.member('wsfail-2')).toBeNull()
    expect(orchestrator.board.member('wsfail-3')).toBeNull()
  })

  it('publishes state projection and unlocks coordinator board tools on next turn when partial_failure occurs on Turn 1 with started.length > 0', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-partial-unlock')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const snapshots: Array<Readonly<Record<string, unknown>>> = []
    const unlockedMembers: string[] = []
    let failName: string | null = 'alpha-1'

    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        if (failName !== null && spec.name === failName) {
          throw new Error(`boom on ${spec.name}`)
        }
        return base.createMember(spec)
      },
      onStateChanged: (snapshot) => {
        snapshots.push(snapshot as unknown as Readonly<Record<string, unknown>>)
      },
      onBoardToolsUnlocked: (member) => {
        unlockedMembers.push(member.name)
      },
    })

    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-partial-unlock',
      workspaceRoot: root,
      maxLiveWorkers: 6,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    const snapshotsBeforeFail0 = snapshots.length

    const zeroStartedRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      n: 3,
      brief: 'fail on #1',
    })
    expectPartialFailure(zeroStartedRes, {
      started: [],
      failed: ['alpha-1'],
      unattempted: ['alpha-2', 'alpha-3'],
      reasonPattern: /boom on alpha-1/,
    })
    expect(snapshots).toHaveLength(snapshotsBeforeFail0)
    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).not.toBe(true)

    orchestrator.onTurnStart('coordinator')
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)

    failName = 'beta-2'
    const snapshotsBeforePartial = snapshots.length
    const partialStartedRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      n: 3,
      brief: 'fail on #2',
    })
    expectPartialFailure(partialStartedRes, {
      started: ['beta-1'],
      failed: ['beta-2'],
      unattempted: ['beta-3'],
      reasonPattern: /boom on beta-2/,
    })

    expect(snapshots).toHaveLength(snapshotsBeforePartial + 1)
    const latestProjection = snapshots[snapshots.length - 1] as {
      readonly members: ReadonlyArray<{ readonly name: string }>
    }
    expect(latestProjection.members.map((m) => m.name).sort()).toEqual(['beta-1', 'coordinator'])
    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).toBe(true)
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)

    expect(orchestrator.checkStop('coordinator')).toEqual({ allow: true })
    await orchestrator.settleAfterTurn('coordinator')

    orchestrator.onTurnStart('coordinator')
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).toBe(false)
    expect(unlockedMembers).toEqual(['coordinator'])

    const readRes = await orchestrator.executeTool('coordinator', 'read_board', { since: 0 })
    expect(readRes).toMatchObject({ ok: true })
  })

  it('unlocks coordinator board tools after Turn 1 on zero-slice and failed-add turns', async () => {
    const root = createTempDir()
    dirs.push(root)

    const zeroSliceDir = join(root, 'swarm-zero-slice-unlock')
    const zeroUnlocked: string[] = []
    const zeroAdapter = wrapScriptedAdapter(
      new ScriptedSwarmAdapter({
        swarmDir: zeroSliceDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
      {
        onBoardToolsUnlocked: (member) => {
          zeroUnlocked.push(member.name)
        },
      },
    )
    const zeroOrch = new SwarmOrchestrator({
      dir: zeroSliceDir,
      swarmId: 'zero-slice',
      workspaceRoot: root,
      adapter: zeroAdapter,
    })
    swarms.push(zeroOrch)

    zeroOrch.ensureCoordinator({ model: 'mock-fast' })
    zeroOrch.onTurnStart('coordinator')
    expect(zeroOrch.board.member('coordinator')?.boardToolsUnlocked).toBe(false)
    await zeroOrch.executeTool('coordinator', 'swarm', { action: 'status' })
    await zeroOrch.settleAfterTurn('coordinator')
    zeroOrch.onTurnStart('coordinator')
    expect(zeroOrch.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    expect(zeroOrch.board.member('coordinator')?.board_tools_unlock_pending).toBe(false)
    expect(zeroUnlocked).toEqual(['coordinator'])
    await expect(
      zeroOrch.executeTool('coordinator', 'read_board', { since: 0 }),
    ).resolves.toMatchObject({
      ok: true,
    })

    const failedAddDir = join(root, 'swarm-failed-add-unlock')
    const failedUnlocked: string[] = []
    const failedBase = new ScriptedSwarmAdapter({
      swarmDir: failedAddDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const failedAdapter = wrapScriptedAdapter(failedBase, {
      createMember: () => {
        throw new Error('spawn failed on worker-1')
      },
      onBoardToolsUnlocked: (member) => {
        failedUnlocked.push(member.name)
      },
    })
    const failedOrch = new SwarmOrchestrator({
      dir: failedAddDir,
      swarmId: 'failed-add',
      workspaceRoot: root,
      adapter: failedAdapter,
    })
    swarms.push(failedOrch)

    failedOrch.ensureCoordinator({ model: 'mock-fast' })
    failedOrch.onTurnStart('coordinator')
    const failedRes = await failedOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      n: 2,
      brief: 'fail on first',
    })
    expectPartialFailure(failedRes, {
      started: [],
      failed: ['alpha-1'],
      unattempted: ['alpha-2'],
      reasonPattern: /spawn failed on worker-1/,
    })
    expect(failedOrch.board.member('coordinator')?.boardToolsUnlocked).toBe(false)
    expect(failedOrch.board.member('coordinator')?.board_tools_unlock_pending).not.toBe(true)
    await failedOrch.settleAfterTurn('coordinator')
    failedOrch.onTurnStart('coordinator')
    expect(failedOrch.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    expect(failedOrch.board.member('coordinator')?.board_tools_unlock_pending).toBe(false)
    expect(failedUnlocked).toEqual(['coordinator'])
    await expect(
      failedOrch.executeTool('coordinator', 'post_message', {
        to: [],
        text: 'unlocked after failed add',
      }),
    ).resolves.toMatchObject({ ok: true })

    const abortedDir = join(root, 'swarm-aborted-turn1-unlock')
    const abortedOrch = new SwarmOrchestrator({
      dir: abortedDir,
      swarmId: 'aborted-turn1',
      workspaceRoot: root,
      adapter: new ScriptedSwarmAdapter({
        swarmDir: abortedDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    swarms.push(abortedOrch)

    abortedOrch.ensureCoordinator({ model: 'mock-fast' })
    abortedOrch.onTurnStart('coordinator')
    abortedOrch.handleTurnAborted('coordinator')
    expect(abortedOrch.board.member('coordinator')?.board_tools_unlock_pending).toBe(true)
    abortedOrch.onTurnStart('coordinator')
    expect(abortedOrch.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
  })

  it('forks killed and stopped sources with inactive-source Fork Preamble while preserving killed state and name reservation', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-inactive-forks')
    const deliveries = new Map<string, SwarmTurnDelivery[]>()
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
      onDeliverTurn: (member, delivery) => {
        const list = deliveries.get(member.name) ?? []
        list.push(delivery)
        deliveries.set(member.name, list)
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-inactive-forks',
      workspaceRoot: root,
      maxLiveWorkers: 6,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'investigate before kill',
    })
    orchestrator.onTurnStart('coordinator')
    orchestrator.onTurnStart('alpha')
    adapter.recordCompletedTurn('alpha', [
      { role: 'user', content: 'check module A' },
      { role: 'assistant', content: 'KILLED_CLOSED_FACT' },
    ])
    adapter.beginOpenTurn('alpha', { role: 'user', content: 'open turn input' })
    adapter.appendMetadata('alpha', { role: 'assistant', content: 'KILLED_OPEN_FACT' })

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      brief: 'investigate before stop',
    })
    orchestrator.onTurnStart('beta')
    adapter.recordCompletedTurn('beta', [
      { role: 'user', content: 'check module B' },
      { role: 'assistant', content: 'STOPPED_CLOSED_FACT' },
    ])

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'unended',
      brief: 'never finished turn',
    })
    orchestrator.onTurnStart('unended')
    adapter.beginOpenTurn('unended', { role: 'user', content: 'open first turn only' })

    orchestrator.acceptUserInput('user-kill', 'confirm kill @alpha')
    await orchestrator.executeTool('coordinator', 'swarm', { action: 'kill', name: 'alpha' })
    orchestrator.acceptUserInput('user-kill', 'confirm kill @unended')
    await orchestrator.executeTool('coordinator', 'swarm', { action: 'kill', name: 'unended' })

    await orchestrator.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] pausing round',
    })
    expect(orchestrator.board.member('beta')?.status).toBe('stopped')
    await orchestrator.reopen({ model: 'mock-fast' })
    expect(orchestrator.board.member('beta')?.status).toBe('stopped')

    const killedNoTurnRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'from-unended',
      fork: 'unended',
      brief: 'should fail with no_ended_turn',
    })
    expectAddError(killedNoTurnRes, 'no_ended_turn', /cold start|fresh/i)
    expect(orchestrator.board.member('from-unended')).toBeNull()

    orchestrator.board.addMember({
      name: 'lost-stopped',
      role: 'worker',
      conversation_id: 'conv-missing-stopped',
      model: 'mock-fast',
      status: 'stopped',
      phase: 'stopped',
      added_by: 'coordinator',
    })
    const missingHistoryRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'from-lost',
      fork: 'lost-stopped',
      brief: 'should fail with source_unavailable',
    })
    expectAddError(missingHistoryRes, 'source_unavailable')
    expect(orchestrator.board.member('from-lost')).toBeNull()

    const killedForkRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha-next',
      fork: 'alpha',
      brief: 'take over from killed alpha',
    })
    expect(killedForkRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const alphaAfterFork = orchestrator.board.member('alpha')!
    expect(alphaAfterFork.killed).toBe(true)
    expect(alphaAfterFork.status).toBe('stopped')
    expect(alphaAfterFork.phase).toBe('killed')

    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'cannot reuse killed name after fork',
      }),
      'invalid_request',
      /killed|cannot be reused/i,
    )

    const alphaNextDelivery = deliveries.get('alpha-next')?.[0]?.text ?? ''
    expect(alphaNextDelivery).toContain('<fork_notice>')
    expect(alphaNextDelivery).toContain('@alpha has been terminated and will not continue')
    expect(alphaNextDelivery).not.toContain('still working')
    expect(alphaNextDelivery).toContain('@alpha-next take over from killed alpha')

    const alphaNextConv = adapter
      .getConversationsSnapshot()
      ['alpha-next']!.messages.map((m) => m.content)
      .join('\n')
    expect(alphaNextConv).toContain('KILLED_CLOSED_FACT')
    expect(alphaNextConv).not.toContain('KILLED_OPEN_FACT')

    const stoppedForkRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta-next',
      fork: 'beta',
      brief: 'take over from stopped beta',
    })
    expect(stoppedForkRes).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(orchestrator.board.member('beta')?.status).toBe('stopped')
    expect(orchestrator.board.member('beta')?.killed).toBe(false)

    const betaNextDelivery = deliveries.get('beta-next')?.[0]?.text ?? ''
    expect(betaNextDelivery).toContain('<fork_notice>')
    expect(betaNextDelivery).toContain('@beta has stopped and will not continue')
    expect(betaNextDelivery).not.toContain('still working')
    expect(betaNextDelivery).toContain('@beta-next take over from stopped beta')

    const betaNextConv = adapter
      .getConversationsSnapshot()
      ['beta-next']!.messages.map((m) => m.content)
      .join('\n')
    expect(betaNextConv).toContain('STOPPED_CLOSED_FACT')
  })

  it('runs generic board-field fork availability check only when captureForkCursor is omitted', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-generic-fork-fallback')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const adapter: SwarmAgentAdapter = {
      createCoordinator: (spec) => base.createCoordinator(spec),
      createMember: (spec) => base.createMember(spec),
      deliverTurn: (member, delivery) => base.deliverTurn(member, delivery),
      injectNotice: (member, notice, options) => base.injectNotice(member, notice, options),
      prepareModelSwitch: (member, model, notice, options) =>
        base.prepareModelSwitch(member, model, notice, options),
      stopMember: (member) => base.stopMember(member),
      cleanupFailedMember: (memberName) => base.cleanupFailedMember(memberName),
      currentModel: (member) => base.currentModel(member),
      listModels: () => base.listModels(),
    }
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-generic-fork-fallback',
      workspaceRoot: root,
      maxLiveWorkers: 5,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'starting-worker',
      brief: 'still starting',
    })
    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'child-starting',
        fork: 'starting-worker',
        brief: 'should fail while starting',
      }),
      'source_unavailable',
    )

    orchestrator.board.addMember({
      name: 'no-session',
      role: 'worker',
      conversation_id: null,
      model: 'mock-fast',
      status: 'waiting',
      phase: 'waiting',
      added_by: 'coordinator',
    })
    expectAddError(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'child-no-session',
        fork: 'no-session',
        brief: 'should fail without session id',
      }),
      'source_unavailable',
    )

    orchestrator.onTurnStart('starting-worker')
    base.recordCompletedTurn('starting-worker', [{ role: 'assistant', content: 'GENERIC_OK' }])
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'child-ok',
        fork: 'starting-worker',
        brief: 'should succeed with board conversation_id',
      }),
    ).toMatchObject({ ok: true })
  })

  it('skips deliverTurn when createMember returns initialTurnDelivered: true after running beforeActivate', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-single-initial-delivery')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const deliverTurnSpy = vi.fn((member, delivery) => base.deliverTurn(member, delivery))
    const promptsAtActivation: Array<string | undefined> = []
    const adapter = wrapScriptedAdapter(base, {
      createMember: async (spec) => {
        promptsAtActivation.push(await spec.beforeActivate?.())
        const binding = base.createMember(spec)
        return { ...binding, initialTurnDelivered: true }
      },
      deliverTurn: deliverTurnSpy,
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-single-initial-delivery',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    const res = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'single initial delivery',
    })
    expect(res).toMatchObject({ ok: true })
    expect(promptsAtActivation).toEqual([
      '[board] From @coordinator. Reply address for this assignment: post_message.to=["@coordinator"].\n\n@alpha single initial delivery',
    ])
    expect(deliverTurnSpy).not.toHaveBeenCalled()
    expect(orchestrator.board.head).toBe(1)
    expect(orchestrator.board.member('alpha')?.last_read_seq).toBe(1)
    expect(orchestrator.board.member('alpha')?.wait_since).toBe(1)
  })

  it('emits state changes for mutating channel actions only and not for list or invalid actions', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-channel-state-changes')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    let stateChanges = 0
    const adapter = wrapScriptedAdapter(base, {
      onStateChanged: () => {
        stateChanges += 1
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-channel-state',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'channel subscriber',
    })

    stateChanges = 0
    await orchestrator.executeTool('coordinator', 'swarm', { action: 'channel', op: 'list' })
    expect(stateChanges).toBe(0)

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'channel',
        op: 'create',
        channel: 'Invalid_Name',
      }),
    ).rejects.toThrow()
    expect(stateChanges).toBe(0)

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'api',
      topic: 'API work',
    })
    expect(stateChanges).toBe(1)

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'subscribe',
      channel: 'api',
      name: 'alpha',
    })
    expect(stateChanges).toBe(2)

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'unsubscribe',
      channel: 'api',
      name: 'alpha',
    })
    expect(stateChanges).toBe(3)

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'archive',
      channel: 'api',
    })
    expect(stateChanges).toBe(4)

    await orchestrator.executeTool('coordinator', 'swarm', { action: 'channel', op: 'list' })
    expect(stateChanges).toBe(4)
  })

  it('appends subscribe control records on add with initial non-main channels so reload and history replay match live subscriptions', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-init-channels')
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-init-channels',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter: new ScriptedSwarmAdapter({
        swarmDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'api',
      topic: 'API work',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'web',
      topic: 'Web work',
    })
    await orchestrator.board.append({
      agent: 'coordinator',
      to: [],
      text: 'pre-add api post',
      channel: 'api',
    })

    const addRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build api and web',
      channels: ['main', 'api', 'web'],
    })
    expect(addRes).toMatchObject({ ok: true })
    orchestrator.onTurnStart('coordinator')
    expect(orchestrator.board.member('alpha')?.channels).toEqual(['api', 'web'])

    const subscribeRecords = orchestrator.board.messages.filter(
      (record) => 'control' in record && record.control.op === 'subscribe',
    )
    expect(subscribeRecords.map((record) => ('control' in record ? record.control : null))).toEqual(
      [
        {
          op: 'subscribe',
          channel: 'api',
          members: ['alpha'],
          prev: { alpha: [] },
          next: { alpha: ['api'] },
        },
        {
          op: 'subscribe',
          channel: 'web',
          members: ['alpha'],
          prev: { alpha: ['api'] },
          next: { alpha: ['api', 'web'] },
        },
      ],
    )

    await orchestrator.executeTool('coordinator', 'post_message', {
      to: [],
      text: 'post-add api post',
      channel: 'api',
    })
    expect(orchestrator.board.visibleTo('alpha').map((msg) => msg.text)).toEqual([
      '@alpha build api and web',
      'post-add api post',
    ])

    const reloaded = new Board({
      dir: swarmDir,
      swarmId: 's-init-channels',
      workspaceRoot: root,
      readOnly: true,
    })
    expect(reloaded.member('alpha')?.channels).toEqual(['api', 'web'])
    expect(reloaded.visibleTo('alpha').map((msg) => msg.text)).toEqual([
      '@alpha build api and web',
      'post-add api post',
    ])
    reloaded.close()

    orchestrator.onTurnStart('alpha')
    const helperRes = await orchestrator.executeTool('alpha', 'swarm', {
      action: 'add',
      name: 'helper',
      brief: 'inherited channels',
    })
    expect(helperRes).toMatchObject({ ok: true })
    expect(orchestrator.board.member('helper')?.channels).toEqual(['api', 'web'])
    const helperSubscribes = orchestrator.board.messages.filter(
      (record) =>
        'control' in record &&
        record.control.op === 'subscribe' &&
        record.control.members.includes('helper'),
    )
    expect(helperSubscribes).toHaveLength(2)

    const batchRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'pool',
      n: 2,
      brief: 'pool work',
      channels: ['api'],
    })
    expect(batchRes).toMatchObject({ ok: true })
    const reloadedAfterBatch = new Board({
      dir: swarmDir,
      swarmId: 's-init-channels',
      workspaceRoot: root,
      readOnly: true,
    })
    expect(reloadedAfterBatch.member('helper')?.channels).toEqual(['api', 'web'])
    expect(reloadedAfterBatch.member('pool-1')?.channels).toEqual(['api'])
    expect(reloadedAfterBatch.member('pool-2')?.channels).toEqual(['api'])
    reloadedAfterBatch.close()

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'channel',
        op: 'subscribe',
        name: 'alpha',
        channel: '*',
      }),
    ).resolves.toMatchObject({ ok: true, name: 'alpha', channels: ['api', 'web', '*'] })
    expect(orchestrator.board.homeChannelOf('alpha')).toBe('api')

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'channel',
        op: 'unsubscribe',
        name: 'alpha',
        channel: 'api',
      }),
    ).rejects.toThrow(
      'invalid argument: "alpha" is subscribed to every channel (*); unsubscribe it from * first',
    )
    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'channel',
        op: 'unsubscribe',
        name: 'alpha',
        channel: 'main',
      }),
    ).rejects.toThrow(
      'invalid argument: every member is always in #main: it cannot be unsubscribed from',
    )
  })

  it('applies defaultWorkspaceMode when workspace is omitted or empty for workers and verifiers while explicit workspace overrides', async () => {
    const root = createGitRepoDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-default-ws-share')
    const createdWorkspaces = new Map<string, { kind: string; path: string; owned: boolean }>()
    const createdPrompts = new Map<string, string>()
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        createdWorkspaces.set(spec.name, spec.workspace)
        createdPrompts.set(spec.name, spec.systemPrompt)
        return base.createMember(spec)
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-default-ws-share',
      workspaceRoot: root,
      defaultWorkspaceMode: 'share',
      maxLiveWorkers: 8,
      adapter,
    })
    swarms.push(orchestrator)

    expect(orchestrator.defaultWorkspaceMode).toBe('share')
    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    const alphaRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'omitted workspace',
      paths: ['.'],
    })
    const betaRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      brief: 'null workspace',
      paths: ['.'],
      workspace: null,
    })
    const gammaRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'gamma',
      brief: 'empty workspace',
      paths: ['.'],
      workspace: '',
    })
    const verifierRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'verifier',
      brief: 'verify deliverables',
    })
    const batchRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'slice',
      n: 2,
      brief: 'sharded slice',
      paths: ['.'],
    })
    const explicitInheritRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'override-inherit',
      brief: 'explicit inherit',
      workspace: 'inherit',
    })
    const explicitBranchRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'override-branch',
      brief: 'explicit branch',
      workspace: 'branch',
    })

    for (const [name, res] of [
      ['alpha', alphaRes],
      ['beta', betaRes],
      ['gamma', gammaRes],
    ] as const) {
      const ws = orchestrator.board.member(name)?.workspace
      expect(ws?.kind).toBe('share')
      expect(ws?.owned).toBe(true)
      privatePath(swarmDir, ws!)
      expect(createdWorkspaces.get(name)).toEqual(ws)
      expect(createdPrompts.get(name)).toContain('only in your `share` directory')
      expect(createdPrompts.get(name)).toContain(ws!.path)
      expect(res).toMatchObject({
        ok: true,
        members: [{ name, workspace: ws }],
      })
    }
    expect(orchestrator.board.member('verifier')?.workspace).toEqual({
      kind: 'inherit',
      path: orchestrator.workspaceRoot,
      owned: false,
    })
    expect(verifierRes).toMatchObject({
      ok: true,
      members: [{ name: 'verifier', workspace: orchestrator.board.member('verifier')?.workspace }],
    })

    expect(batchRes).toMatchObject({
      ok: true,
      members: [
        { name: 'slice-1', workspace: { kind: 'share', owned: true } },
        { name: 'slice-2', workspace: { kind: 'share', owned: true } },
      ],
    })

    const inheritWs = orchestrator.board.member('override-inherit')?.workspace
    expect(inheritWs).toEqual({ kind: 'inherit', path: root, owned: false })
    expect(createdWorkspaces.get('override-inherit')).toEqual(inheritWs)
    expect(createdPrompts.get('override-inherit')).not.toContain('## Assigned Workspace')
    expect(explicitInheritRes).toMatchObject({
      ok: true,
      members: [{ name: 'override-inherit', workspace: inheritWs }],
    })

    const branchWs = orchestrator.board.member('override-branch')?.workspace
    expect(branchWs?.kind).toBe('branch')
    expect(branchWs?.worktree).toBe(true)
    expect(branchWs?.owned).toBe(true)
    expect(createdWorkspaces.get('override-branch')).toEqual(branchWs)
    expect(createdPrompts.get('override-branch')).toContain('only in your `branch` directory')
    expect(createdPrompts.get('override-branch')).toContain(branchWs!.path)
    expect(explicitBranchRes).toMatchObject({
      ok: true,
      members: [{ name: 'override-branch', workspace: branchWs }],
    })
  })

  it('keeps monitor and narrator on inherit when workspace is omitted under share and branch defaults, and uses real git worktrees for branch default', async () => {
    const shareRoot = createTempDir()
    dirs.push(shareRoot)
    const shareSwarmDir = join(shareRoot, 'swarm-aux-share')
    const sharePrompts = new Map<string, string>()
    const shareBase = new ScriptedSwarmAdapter({
      swarmDir: shareSwarmDir,
      workspaceRoot: shareRoot,
      models: ['mock-fast'],
    })
    const shareAdapter = wrapScriptedAdapter(shareBase, {
      createMember: (spec) => {
        sharePrompts.set(spec.name, spec.systemPrompt)
        return shareBase.createMember(spec)
      },
    })
    const shareOrch = new SwarmOrchestrator({
      dir: shareSwarmDir,
      swarmId: 's-aux-share',
      workspaceRoot: shareRoot,
      defaultWorkspaceMode: 'share',
      maxLiveWorkers: 8,
      adapter: shareAdapter,
    })
    swarms.push(shareOrch)

    shareOrch.ensureCoordinator({ model: 'mock-fast' })
    shareOrch.onTurnStart('coordinator')

    await shareOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor',
      brief: 'watch for stalls',
    })
    await shareOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'maintain overview',
    })
    await shareOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor',
      n: 2,
      brief: 'numbered monitors',
    })
    await shareOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator-2',
      brief: 'explicit narrator override',
      paths: ['.'],
      workspace: 'share',
    })

    for (const auxName of ['monitor', 'narrator', 'monitor-1', 'monitor-2']) {
      expect(shareOrch.board.member(auxName)?.workspace).toEqual({
        kind: 'inherit',
        path: shareRoot,
        owned: false,
      })
      expect(sharePrompts.get(auxName)).not.toContain('## Assigned Workspace')
    }
    expect(shareOrch.board.member('narrator-2')?.workspace).toMatchObject({
      kind: 'share',
      owned: true,
    })

    const gitRoot = createGitRepoDir()
    dirs.push(gitRoot)
    const branchDataRoot = createTempDir()
    dirs.push(branchDataRoot)
    const branchSwarmDir = join(branchDataRoot, 'swarm-aux-branch')
    const branchBase = new ScriptedSwarmAdapter({
      swarmDir: branchSwarmDir,
      workspaceRoot: gitRoot,
      models: ['mock-fast'],
    })
    const branchOrch = new SwarmOrchestrator({
      dir: branchSwarmDir,
      swarmId: 's-aux-branch',
      workspaceRoot: gitRoot,
      defaultWorkspaceMode: 'branch',
      maxLiveWorkers: 8,
      adapter: branchBase,
    })
    swarms.push(branchOrch)

    expect(branchOrch.defaultWorkspaceMode).toBe('branch')
    branchOrch.ensureCoordinator({ model: 'mock-fast' })
    branchOrch.onTurnStart('coordinator')

    await branchOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'worker in branch default',
    })
    await branchOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'verifier',
      brief: 'verifier in branch default',
    })
    await branchOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor',
      brief: 'monitor in branch default',
    })
    await branchOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'narrator in branch default',
    })
    await branchOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'explicit-inherit',
      brief: 'explicit inherit under branch default',
      workspace: 'inherit',
    })
    await branchOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'explicit-share',
      brief: 'explicit share under branch default',
      paths: ['.'],
      workspace: 'share',
    })

    for (const workerName of ['alpha']) {
      const ws = branchOrch.board.member(workerName)?.workspace
      expect(ws?.kind).toBe('branch')
      expect(ws?.owned).toBe(true)
      expect(ws?.worktree).toBe(true)
      expect(existsSync(join(ws!.path, 'tracked.txt'))).toBe(true)
    }
    for (const auxName of ['monitor', 'narrator', 'verifier']) {
      expect(branchOrch.board.member(auxName)?.workspace).toEqual({
        kind: 'inherit',
        path: gitRoot,
        owned: false,
      })
    }
    expect(branchOrch.board.member('explicit-inherit')?.workspace).toEqual({
      kind: 'inherit',
      path: gitRoot,
      owned: false,
    })
    expect(branchOrch.board.member('explicit-share')?.workspace).toMatchObject({
      kind: 'share',
      owned: true,
      worktree: false,
    })

    const inheritRoot = createTempDir()
    dirs.push(inheritRoot)
    const inheritSwarmDir = join(inheritRoot, 'swarm-default-inherit')
    const inheritOrch = new SwarmOrchestrator({
      dir: inheritSwarmDir,
      swarmId: 's-default-inherit',
      workspaceRoot: inheritRoot,
      adapter: new ScriptedSwarmAdapter({
        swarmDir: inheritSwarmDir,
        workspaceRoot: inheritRoot,
        models: ['mock-fast'],
      }),
    })
    swarms.push(inheritOrch)

    expect(inheritOrch.defaultWorkspaceMode).toBe('inherit')
    inheritOrch.ensureCoordinator({ model: 'mock-fast' })
    inheritOrch.onTurnStart('coordinator')
    await inheritOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'default inherit worker',
    })
    await inheritOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'verifier',
      brief: 'default inherit verifier',
    })
    await inheritOrch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'isolated',
      brief: 'explicit share under inherit default',
      paths: ['.'],
      workspace: 'share',
    })
    expect(inheritOrch.board.member('alpha')?.workspace).toEqual({
      kind: 'inherit',
      path: inheritRoot,
      owned: false,
    })
    expect(inheritOrch.board.member('verifier')?.workspace).toEqual({
      kind: 'inherit',
      path: inheritRoot,
      owned: false,
    })
    expect(inheritOrch.board.member('isolated')?.workspace).toMatchObject({
      kind: 'share',
      owned: true,
    })
  })

  it('returns typed swarm_wait outcomes with boolean parked without untyped property probing', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-typed-wait')
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'typed-wait',
      workspaceRoot: root,
      adapter: new ScriptedSwarmAdapter({
        swarmDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    swarms.push(orchestrator)
    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'check typed wait outcome',
    })
    orchestrator.onTurnStart('coordinator')
    orchestrator.onTurnStart('alpha')
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha unread mention before wait',
    })

    const blockedWait = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: 1,
      mentions_only: true,
    })
    const blockedParked: boolean = blockedWait.parked
    expect(blockedParked).toBe(false)

    await orchestrator.executeTool('alpha', 'read_board', { since: 1 })
    const parkedWait = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    const parkedFlag: boolean = parkedWait.parked
    expect(parkedFlag).toBe(true)

    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha second mention for block_park check',
    })
    await vi.waitFor(() => {
      expect(orchestrator.board.member('alpha')?.status).toBe('working')
    })
    orchestrator.onTurnStart('alpha')
    const parkBlocked = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(parkBlocked).toMatchObject({ ok: true, parked: false, blocked: true })
    expect(orchestrator.board.member('alpha')).toMatchObject({
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
      last_park_blocked_seq: orchestrator.board.head,
    })

    await orchestrator.executeTool('alpha', 'read_board', {
      since: orchestrator.board.member('alpha')!.last_read_seq,
    })
    const readHead = orchestrator.board.head
    const clampedStaleWait = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: 0,
      mentions_only: false,
    })
    expect(clampedStaleWait).toMatchObject({ ok: true, parked: true, since: readHead })
    expect(orchestrator.board.member('alpha')?.wait_since).toBe(readHead)
  })

  it('assembles member prompts from one authority on SwarmOrchestrator across roles, capabilities, and narrator viewFile', () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-prompt-authority')
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'prompt-authority',
      workspaceRoot: root,
      openBoardCommand: '',
      promptCapabilities: { channels: false, narrator: true },
      adapter: new ScriptedSwarmAdapter({
        swarmDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    swarms.push(orchestrator)

    const coordPrompt = orchestrator.assembleMemberPrompt({
      name: 'coordinator',
      role: 'coordinator',
      workspace: { kind: 'inherit', path: root, owned: false },
    })
    expect(coordPrompt.overviewFile).toBeUndefined()
    expect(coordPrompt.sections.map((s) => s.name)).toEqual(['agy-swarm:protocol'])
    expect(coordPrompt.fullText).toMatch(/observers, load skill `swarm-ops`/)
    expect(skillsForPublicRole('coordinator', { narrator: true })[0]?.content).toContain(
      'role:"narrator"',
    )
    expect(coordPrompt.fullText).not.toContain('openBoard')

    const workerWsPath = join(swarmDir, 'workspaces', 'alpha')
    const workerPrompt = orchestrator.assembleMemberPrompt({
      name: 'alpha',
      role: 'worker',
      workspace: { kind: 'share', path: workerWsPath, owned: true },
    })
    expect(workerPrompt.overviewFile).toBeUndefined()
    expect(workerPrompt.sections.map((s) => s.name)).toEqual([
      'agy-swarm:protocol',
      'agy-swarm:runtime',
    ])
    expect(workerPrompt.fullText).toContain('@alpha')
    expect(workerPrompt.fullText).toContain(workerWsPath)

    const narratorPrompt = orchestrator.assembleMemberPrompt({
      name: 'narrator',
      role: 'narrator',
      workspace: { kind: 'inherit', path: root, owned: false },
    })
    expect(narratorPrompt.overviewFile).toBe(orchestrator.board.viewFile)
    expect(narratorPrompt.fullText).toContain(orchestrator.board.viewFile)

    const monitorPrompt = orchestrator.assembleMemberPrompt({
      name: 'monitor',
      role: 'monitor',
      workspace: { kind: 'inherit', path: root, owned: false },
    })
    expect(monitorPrompt.overviewFile).toBeUndefined()
    expect(monitorPrompt.fullText).not.toContain(orchestrator.board.viewFile)
  })

  it('clones source share and branch workspaces with edits by default on fork, honors workspace inherit, and emits DSH fork_notice', async () => {
    const root = createGitRepoDir()
    dirs.push(root)
    const swarmDir = join(root, '.swarm-fork-ws')
    const deliveries = new Map<string, SwarmTurnDelivery[]>()
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
      onDeliverTurn: (member, delivery) => {
        const list = deliveries.get(member.name) ?? []
        list.push(delivery)
        deliveries.set(member.name, list)
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-fork-ws',
      workspaceRoot: root,
      defaultWorkspaceMode: 'inherit',
      maxLiveWorkers: 12,
      adapter: base,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'share-src',
      brief: 'edit share workspace',
      paths: ['.'],
      workspace: 'share',
    })
    orchestrator.onTurnStart('share-src')
    base.recordCompletedTurn('share-src', [{ role: 'assistant', content: 'SHARE_FACT' }])
    const shareSrcPath = orchestrator.board.member('share-src')!.workspace!.path
    writeFileSync(join(shareSrcPath, 'tracked.txt'), 'share-edited\n', 'utf8')
    writeFileSync(join(shareSrcPath, 'share-new.txt'), 'new-file\n', 'utf8')

    const shareChildRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'share-child',
      fork: 'share-src',
      brief: 'continue share edits',
    })
    expect(shareChildRes).toMatchObject({ ok: true })
    const shareChild = orchestrator.board.member('share-child')!
    expect(shareChild.workspace).toMatchObject({
      kind: 'share',
      path: privatePath(swarmDir, shareChild.workspace!),
      owned: true,
      worktree: false,
      forked_from: shareSrcPath,
    })
    expect(readFileSync(join(shareChild.workspace!.path, 'tracked.txt'), 'utf8')).toBe(
      'share-edited\n',
    )
    expect(readFileSync(join(shareChild.workspace!.path, 'share-new.txt'), 'utf8')).toBe(
      'new-file\n',
    )

    const shareDeliveryText = deliveries.get('share-child')![0]!.text
    expect(shareDeliveryText).toContain(orchestrator.board.member('share-src')!.conversation_id!)
    expect(shareDeliveryText).toContain('ctx.subagents')
    expect(shareDeliveryText).toContain('ctx.jobs')
    expect(shareDeliveryText).toContain(shareChild.workspace!.path)
    expect(shareDeliveryText.toLowerCase()).not.toContain('artifact')
    const idxOpen = shareDeliveryText.indexOf('<fork_notice>')
    const idxClose = shareDeliveryText.indexOf('</fork_notice>')
    const idxPreamble = shareDeliveryText.indexOf(
      "You are @share-child. Everything before this turn is @share-src's memory",
    )
    const idxBrief = shareDeliveryText.indexOf('@share-child continue share edits')
    expect(idxOpen).toBeGreaterThanOrEqual(0)
    expect(idxClose).toBeGreaterThan(idxOpen)
    expect(idxPreamble).toBeGreaterThan(idxClose)
    expect(idxBrief).toBeGreaterThan(idxPreamble)

    const inheritFallbackRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'share-inherit',
      fork: 'share-src',
      brief: 'inspect root instead',
      workspace: 'inherit',
    })
    expect(inheritFallbackRes).toMatchObject({ ok: true })
    const inheritChild = orchestrator.board.member('share-inherit')!
    expect(inheritChild.workspace).toEqual({ kind: 'inherit', path: root, owned: false })
    expect(privateRoots(swarmDir)).toEqual([shareSrcPath, shareChild.workspace!.path].sort())
    const inheritDeliveryText = deliveries.get('share-inherit')![0]!.text
    expect(inheritDeliveryText).toContain(root)
    expect(inheritDeliveryText.toLowerCase()).not.toContain('artifact')
    orchestrator.onTurnStart('share-inherit')
    base.recordCompletedTurn('share-inherit', [{ role: 'assistant', content: 'INHERIT_FACT' }])

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'branch-src',
      brief: 'edit branch worktree',
      workspace: 'branch',
    })
    orchestrator.onTurnStart('branch-src')
    base.recordCompletedTurn('branch-src', [{ role: 'assistant', content: 'BRANCH_FACT' }])
    const branchSrcPath = orchestrator.board.member('branch-src')!.workspace!.path
    writeFileSync(join(branchSrcPath, 'staged.txt'), 'staged-content\n', 'utf8')
    runCleanGit(['add', 'staged.txt'], branchSrcPath)
    writeFileSync(join(branchSrcPath, 'tracked.txt'), 'branch-unstaged\n', 'utf8')

    const branchChildRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'branch-child',
      fork: 'branch-src',
      brief: 'continue branch edits',
    })
    expect(branchChildRes).toMatchObject({ ok: true })
    const branchChild = orchestrator.board.member('branch-child')!
    expect(branchChild.workspace).toMatchObject({
      kind: 'branch',
      path: privatePath(swarmDir, branchChild.workspace!),
      owned: true,
      worktree: true,
      forked_from: branchSrcPath,
    })
    const cachedDiff = runCleanGit(['diff', '--cached', '--name-only'], branchChild.workspace!.path)
    expect(cachedDiff.trim()).toBe('staged.txt')
    expect(readFileSync(join(branchChild.workspace!.path, 'tracked.txt'), 'utf8')).toBe(
      'branch-unstaged\n',
    )

    const inheritSrcChildRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'from-inherit',
      fork: 'share-inherit',
      brief: 'allocate requested mode when source is inherit',
      paths: ['.'],
      workspace: 'share',
    })
    expect(inheritSrcChildRes).toMatchObject({ ok: true })
    expect(orchestrator.board.member('from-inherit')!.workspace).toMatchObject({
      kind: 'share',
      path: privatePath(swarmDir, orchestrator.board.member('from-inherit')!.workspace!),
      owned: true,
    })

    const shareToBranchRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'share-to-branch',
      fork: 'share-src',
      brief: 'explicit branch mode should not clone share source workspace',
      workspace: 'branch',
    })
    expect(shareToBranchRes).toMatchObject({ ok: true })
    const shareToBranchWs = orchestrator.board.member('share-to-branch')!.workspace!
    expect(shareToBranchWs).toMatchObject({
      kind: 'branch',
      path: privatePath(swarmDir, shareToBranchWs),
      owned: true,
      worktree: true,
    })
    expect(shareToBranchWs.forked_from).toBeUndefined()
    expect(existsSync(join(shareToBranchWs.path, 'share-new.txt'))).toBe(false)

    const branchToShareRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'branch-to-share',
      fork: 'branch-src',
      brief: 'explicit share mode should not clone branch source workspace',
      paths: ['.'],
      workspace: 'share',
    })
    expect(branchToShareRes).toMatchObject({ ok: true })
    const branchToShareWs = orchestrator.board.member('branch-to-share')!.workspace!
    expect(branchToShareWs).toMatchObject({
      kind: 'share',
      path: privatePath(swarmDir, branchToShareWs),
      owned: true,
      worktree: false,
    })
    expect(branchToShareWs.forked_from).toBeUndefined()
    expect(existsSync(join(branchToShareWs.path, 'staged.txt'))).toBe(false)

    const shareFreshRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'share-fresh',
      fork: 'share-src',
      brief: 'explicit share mode on share source bypasses cloning',
      paths: ['.'],
      workspace: 'share',
    })
    expect(shareFreshRes).toMatchObject({ ok: true })
    const shareFreshWs = orchestrator.board.member('share-fresh')!.workspace!
    expect(shareFreshWs).toMatchObject({
      kind: 'share',
      path: privatePath(swarmDir, shareFreshWs),
      owned: true,
      worktree: false,
    })
    expect(shareFreshWs.forked_from).toBeUndefined()
    expect(existsSync(join(shareFreshWs.path, 'share-new.txt'))).toBe(false)
  })

  it('clones each source into an independent private root, rolls back partial forks, and retains dirty roots on kill', async () => {
    const root = createGitRepoDir()
    dirs.push(root)
    const swarmDir = join(root, '.swarm-multi-fork')
    let lockWs2OnChild = ''
    let lockedWs2File = ''
    const deliveries = new Map<string, SwarmTurnDelivery[]>()
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
      onDeliverTurn: (member, delivery) => {
        const list = deliveries.get(member.name) ?? []
        list.push(delivery)
        deliveries.set(member.name, list)
        if (lockWs2OnChild.length > 0 && member.name === lockWs2OnChild) {
          lockWs2OnChild = ''
          chmodSync(lockedWs2File, 0o000)
        }
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-multi-fork',
      workspaceRoot: root,
      defaultWorkspaceMode: 'inherit',
      maxLiveWorkers: 10,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'multi-src',
      brief: 'own multiple workspaces',
      workspace: 'branch',
    })
    orchestrator.onTurnStart('multi-src')
    adapter.recordCompletedTurn('multi-src', [{ role: 'assistant', content: 'MULTI_FACT' }])

    const primaryWs = orchestrator.board.member('multi-src')!.workspace!
    const extraWs = await orchestrator.workspaces.create({
      memberName: 'multi-src-extra',
      paths: ['.'],
      kind: 'share',
    })
    orchestrator.board.updateMemberMetadata('multi-src', {
      workspaces: [primaryWs, extraWs],
    })
    writeFileSync(join(primaryWs.path, 'staged-primary.txt'), 'primary-staged\n', 'utf8')
    runCleanGit(['add', 'staged-primary.txt'], primaryWs.path)
    writeFileSync(join(extraWs.path, 'extra-file.txt'), 'extra-content\n', 'utf8')
    lockedWs2File = join(extraWs.path, 'guard.txt')
    writeFileSync(lockedWs2File, 'ok\n', 'utf8')

    const heirRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'heir',
      fork: 'multi-src',
      brief: 'inherit both workspaces',
    })
    expect(heirRes).toMatchObject({ ok: true })
    const heir = orchestrator.board.member('heir')!
    expect(heir.workspaces).toHaveLength(2)
    expect(heir.workspaces![0]).toMatchObject({
      kind: 'branch',
      path: privatePath(swarmDir, heir.workspaces![0]!),
      owned: true,
      worktree: true,
      forked_from: primaryWs.path,
      source_id: primaryWs.id,
    })
    expect(heir.workspaces![1]).toMatchObject({
      kind: 'share',
      path: privatePath(swarmDir, heir.workspaces![1]!),
      owned: true,
      worktree: false,
      forked_from: extraWs.path,
      source_id: extraWs.id,
    })
    expect(readFileSync(join(heir.workspaces![1]!.path, 'extra-file.txt'), 'utf8')).toBe(
      'extra-content\n',
    )
    const heirDelivery = deliveries.get('heir')![0]!.text
    const [primary, extra] = heir.workspaces!
    const originalRoots = [primaryWs.path, extraWs.path, primary!.path, extra!.path].sort()
    expect(new Set(originalRoots).size).toBe(4)
    expect(heirDelivery).toContain(primary!.path)
    expect(heirDelivery).toContain(extra!.path)
    orchestrator.acceptUserInput('user-kill', 'confirm kill @heir')
    const killed = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'kill',
      name: 'heir',
    })
    expect(killed).toMatchObject({
      ok: true,
      killed: ['heir'],
      retained: [
        { member: 'heir', path: primary!.path, reason: 'Cannot confirm writer stopped' },
        { member: 'heir', path: extra!.path, reason: 'Cannot confirm writer stopped' },
      ],
    })
    expect(privateRoots(swarmDir)).toEqual(originalRoots)
    expect(readFileSync(join(primary!.path, 'staged-primary.txt'), 'utf8')).toBe('primary-staged\n')
    expect(readFileSync(join(extra!.path, 'extra-file.txt'), 'utf8')).toBe('extra-content\n')

    const readWorktreeList = () => runCleanGit(['worktree', 'list', '--porcelain'], root)
    const beforeFailures = readWorktreeList()
    expect(beforeFailures).toContain(primary!.path)

    chmodSync(lockedWs2File, 0o000)
    try {
      const singleFailRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'failed-child',
        fork: 'multi-src',
        brief: 'fails on second workspace',
      })
      expectPartialFailure(singleFailRes, {
        reasonPattern: /^failed to fork every workspace for "multi-src": .*guard\.txt/,
        started: [],
        failed: ['failed-child'],
        unattempted: [],
      })
      expect(orchestrator.board.member('failed-child')).toBeNull()
      expect(privateRoots(swarmDir)).toEqual(originalRoots)
      expect(readWorktreeList()).toEqual(beforeFailures)
      expect(orchestrator.board.posts().some((p) => p.text.includes('@failed-child'))).toBe(false)
    } finally {
      chmodSync(lockedWs2File, 0o644)
    }

    lockWs2OnChild = 'batch-1'
    try {
      const batchFailRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'batch',
        n: 3,
        fork: 'multi-src',
        brief: 'batch partial workspace rollback',
      })
      expectPartialFailure(batchFailRes, {
        reasonPattern: /^failed to fork every workspace for "multi-src": .*guard\.txt/,
        started: ['batch-1'],
        failed: ['batch-2'],
        unattempted: ['batch-3'],
      })
    } finally {
      chmodSync(lockedWs2File, 0o644)
    }
    expect(orchestrator.board.member('batch-1')).not.toBeNull()
    expect(orchestrator.board.member('batch-2')).toBeNull()
    expect(orchestrator.board.member('batch-3')).toBeNull()
    const successfulRoots = orchestrator.board.member('batch-1')!.workspaces!
    expect(successfulRoots).toHaveLength(2)
    expect(privateRoots(swarmDir)).toEqual(
      [...originalRoots, ...successfulRoots.map((ws) => privatePath(swarmDir, ws))].sort(),
    )
    const afterFailure = readWorktreeList()
    expect(afterFailure).toContain(successfulRoots[0]!.path)
    expect(afterFailure.split('worktree ').length).toBe(
      beforeFailures.split('worktree ').length + 1,
    )

    const fallbackRetryRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'batch-2',
      fork: 'multi-src',
      brief: 'fallback to inherit',
      workspace: 'inherit',
    })
    expect(fallbackRetryRes).toMatchObject({ ok: true })
    expect(orchestrator.board.member('batch-2')!.workspace).toEqual({
      kind: 'inherit',
      path: root,
      owned: false,
    })
  })

  it('rejects channel actions and channel tool arguments at execution time when channels is false', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-channels-disabled')
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'channels-disabled',
      workspaceRoot: root,
      channels: false,
      adapter: new ScriptedSwarmAdapter({
        swarmDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'channel',
        op: 'create',
        channel: 'api',
      }),
    ).rejects.toThrow(/channel/i)

    const addWithChannels = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build',
      channels: ['api'],
    })
    expect(addWithChannels).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(orchestrator.board.member('alpha')).toBeNull()

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'build',
      }),
    ).resolves.toMatchObject({ ok: true })
    orchestrator.onTurnStart('coordinator')

    await expect(
      orchestrator.executeTool('coordinator', 'post_message', {
        to: [],
        text: 'hello',
        channel: 'main',
      }),
    ).rejects.toThrow(/channel/i)

    await expect(
      orchestrator.executeTool('coordinator', 'read_board', {
        channel: 'main',
      }),
    ).rejects.toThrow(/channel/i)

    await expect(
      orchestrator.executeTool('coordinator', 'post_message', {
        to: [],
        text: 'plain post',
      }),
    ).resolves.toMatchObject({ ok: true })

    const noChannelsStatus = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'status',
    })
    expect(noChannelsStatus).toMatchObject({
      ok: true,
      head: orchestrator.board.head,
      open_board: orchestrator.openBoard(),
    })
    if ('text' in noChannelsStatus) {
      expect(noChannelsStatus.text).not.toContain('channels:')
      expect(noChannelsStatus.text).toContain('board: local (channels-disabled)')
    } else {
      throw new Error('expected text on swarm status outcome')
    }
  })

  it('preserves structured status fields on executeTool while adding text, unread, and last_park_blocked_seq', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-dual-face')
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'dual-face',
      workspaceRoot: root,
      adapter: new ScriptedSwarmAdapter({
        swarmDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      }),
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'title',
      title: 'Dual Face',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'review',
      topic: 'Review lane',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'Handle slice',
      channels: ['review'],
    })
    await orchestrator.settleAfterTurn('coordinator')
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha please inspect review lane',
      channel: 'review',
    })
    await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })

    const swarmStatus = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'status',
    })
    expect(swarmStatus).toMatchObject({
      ok: true,
      title: 'Dual Face',
      head: orchestrator.board.head,
      tail_from_seq: orchestrator.board.head,
      finished: false,
      killedCount: 0,
      open_board: orchestrator.openBoard(),
      counts: {
        members: 2,
        live: 2,
        waiting: 0,
        working: 2,
        killed: 0,
      },
      text: orchestrator.board.statusMarkdown(),
    })
    if (!('members' in swarmStatus)) {
      throw new Error('expected members on swarm status outcome')
    }
    const alphaFromSwarm = swarmStatus.members.find((m) => m.name === 'alpha')
    expect(alphaFromSwarm).toMatchObject({
      name: 'alpha',
      unread: 1,
      last_park_blocked_seq: orchestrator.board.head,
    })

    const boardStatus = await orchestrator.executeTool('coordinator', 'read_board', {
      status: true,
    })
    expect(boardStatus).toMatchObject({
      ok: true,
      open_board: orchestrator.openBoard(),
      status: {
        title: 'Dual Face',
        head: orchestrator.board.head,
        tail_from_seq: orchestrator.board.head,
      },
      text: orchestrator.board.formatMonitorStatus(),
    })
    if (!('status' in boardStatus)) {
      throw new Error('expected status on read_board status outcome')
    }
    const alphaFromBoard = boardStatus.status.members.find((m) => m.name === 'alpha')
    expect(alphaFromBoard).toMatchObject({
      name: 'alpha',
      unread: 1,
      last_park_blocked_seq: orchestrator.board.head,
    })
  })

  it('enforces built-in 600/min post rate limit across post_message while exempting channel control actions', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-rate-limit')
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
    vi.resetModules()
    try {
      const { SwarmOrchestrator: IsolatedOrchestrator } = await import('@host/swarm')
      const adapter = new ScriptedSwarmAdapter({
        swarmDir,
        workspaceRoot: root,
        models: ['mock-fast'],
      })
      const orchestrator = new IsolatedOrchestrator({
        dir: swarmDir,
        swarmId: 'orch-rate-limit',
        workspaceRoot: root,
        adapter,
      })
      try {
        orchestrator.ensureCoordinator({ model: 'mock-fast' })
        orchestrator.onTurnStart('coordinator')
        const added = await orchestrator.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'alpha',
          brief: 'slice one',
        })
        expect(added.ok).toBe(true)
        await orchestrator.settleAfterTurn('coordinator')
        orchestrator.onTurnStart('coordinator')

        for (let i = 2; i <= 600; i += 1) {
          const res = await orchestrator.executeTool('coordinator', 'post_message', {
            to: [],
            text: `msg-${String(i)}`,
          })
          expect(res.ok).toBe(true)
        }
        expect(orchestrator.board.head).toBe(600)

        await expect(
          orchestrator.executeTool('coordinator', 'post_message', { to: [], text: 'overflow' }),
        ).rejects.toThrow('posting too fast; slow down and retry (limit 600 posts a minute)')
        expect(orchestrator.board.head).toBe(600)

        const created = await orchestrator.executeTool('coordinator', 'swarm', {
          action: 'channel',
          op: 'create',
          channel: 'ops',
          topic: 'control exempt',
        })
        expect(created.ok).toBe(true)
        const subscribed = await orchestrator.executeTool('coordinator', 'swarm', {
          action: 'channel',
          op: 'subscribe',
          name: 'alpha',
          channel: 'ops',
        })
        expect(subscribed.ok).toBe(true)
        const archived = await orchestrator.executeTool('coordinator', 'swarm', {
          action: 'channel',
          op: 'archive',
          channel: 'ops',
        })
        expect(archived.ok).toBe(true)
        expect(orchestrator.board.head).toBe(603)

        vi.advanceTimersByTime(100)
        const recovered = await orchestrator.executeTool('coordinator', 'post_message', {
          to: [],
          text: 'recovered',
        })
        expect(recovered.ok).toBe(true)
        expect(recovered.seq).toBe(604)
      } finally {
        orchestrator.close()
      }
    } finally {
      vi.useRealTimers()
      vi.resetModules()
    }
  }, 15_000)

  it('accepts consecutive hyphens in member names and matching n with tasks while rejecting mismatches atomically', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-naming-and-n-tasks')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    let createCalls = 0
    let listModelsCalls = 0
    let stateChanges = 0
    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        createCalls += 1
        return base.createMember(spec)
      },
      listModels: () => {
        listModelsCalls += 1
        return base.listModels()
      },
      onStateChanged: () => {
        stateChanges += 1
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-naming-batch',
      workspaceRoot: root,
      maxLiveWorkers: 8,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    stateChanges = 0

    const mismatchRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'batch',
      n: 3,
      tasks: ['slice one', 'slice two'],
      brief: 'mismatch check',
    })
    expectAddError(mismatchRes, 'invalid_request', 'n (3) must match len(tasks) (2), or omit n')
    expect(createCalls).toBe(0)
    expect(listModelsCalls).toBe(0)
    expect(stateChanges).toBe(0)
    expect(orchestrator.board.head).toBe(0)
    expect(orchestrator.board.liveWorkerCount()).toBe(0)

    const emptyTasksWithNRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'batch',
      n: 2,
      tasks: [],
      brief: 'empty tasks mismatch',
    })
    expectAddError(
      emptyTasksWithNRes,
      'invalid_request',
      'n (2) must match len(tasks) (0), or omit n',
    )
    expect(createCalls).toBe(0)
    expect(listModelsCalls).toBe(0)
    expect(stateChanges).toBe(0)
    expect(orchestrator.board.head).toBe(0)

    const hyphenRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'Api--V2',
      brief: 'Handle api--v2 routes',
    })
    expect(hyphenRes).toMatchObject({
      ok: true,
      members: [{ name: 'api--v2' }],
    })
    expect(orchestrator.board.member('api--v2')).not.toBeNull()

    const dupHyphenRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'api--v2',
      brief: 'duplicate',
    })
    expectAddError(dupHyphenRes, 'invalid_request', /already has a member/)

    orchestrator.acceptUserInput('user-kill', 'confirm kill @api--v2')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'kill',
      name: 'api--v2',
    })
    const reuseKilledRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'api--v2',
      brief: 'reuse killed',
    })
    expectAddError(reuseKilledRes, 'invalid_request', /killed names cannot be reused/)

    const matchingRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'slice--w',
      n: 2,
      tasks: ['part a', 'part b'],
      brief: 'Run assigned slices',
    })
    expect(matchingRes).toMatchObject({
      ok: true,
      members: [{ name: 'slice--w-1' }, { name: 'slice--w-2' }],
    })

    const posts = orchestrator.board.posts()
    expect(posts.find((p) => p.text.startsWith('@slice--w-1 '))?.text).toBe(
      '@slice--w-1 Run assigned slices\n\nAssigned slice: part a',
    )
    expect(posts.find((p) => p.text.startsWith('@slice--w-2 '))?.text).toBe(
      '@slice--w-2 Run assigned slices\n\nAssigned slice: part b',
    )

    const createsBeforeEmptyTask = createCalls
    const listModelsBeforeEmptyTask = listModelsCalls
    const stateChangesBeforeEmptyTask = stateChanges
    const headBeforeEmptyTask = orchestrator.board.head
    const liveBeforeEmptyTask = orchestrator.board.liveWorkerCount()

    for (const badPayload of [
      {
        action: 'add',
        name: 'empty-0',
        tasks: [''],
        brief: 'empty first task',
      },
      {
        action: 'add',
        name: 'empty-1',
        tasks: ['valid slice', '   \t\n  '],
        brief: 'whitespace second task',
      },
      {
        action: 'add',
        name: 'empty-with-n',
        n: 2,
        tasks: ['valid slice', '   '],
        brief: 'whitespace task with matching n',
      },
      {
        action: 'add',
        name: 'null-task',
        n: 2,
        tasks: ['valid slice', null],
        brief: 'null task entry',
      },
    ]) {
      const expectedIndex = badPayload.tasks.length - 1
      const emptyTaskRes = await orchestrator.executeTool('coordinator', 'swarm', badPayload)
      expectAddError(
        emptyTaskRes,
        'invalid_request',
        `tasks[${String(expectedIndex)}] is empty: every worker needs an assignment`,
      )
      expect(createCalls).toBe(createsBeforeEmptyTask)
      expect(listModelsCalls).toBe(listModelsBeforeEmptyTask)
      expect(stateChanges).toBe(stateChangesBeforeEmptyTask)
      expect(orchestrator.board.head).toBe(headBeforeEmptyTask)
      expect(orchestrator.board.liveWorkerCount()).toBe(liveBeforeEmptyTask)
    }
  })

  it('appends modulo-sharding guidance only for pure homogeneous pools (n > 1 without tasks)', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-homogeneous-sharding')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const createdBriefs = new Map<string, string>()
    const deliveredAssignments = new Map<string, string>()
    const adapter = wrapScriptedAdapter(base, {
      createMember: (spec) => {
        createdBriefs.set(spec.name, spec.brief)
        return base.createMember(spec)
      },
      deliverTurn: (member, delivery) => {
        if (delivery.kind === 'assignment') {
          deliveredAssignments.set(member.name, delivery.text)
        }
        return base.deliverTurn(member, delivery)
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-sharding',
      workspaceRoot: root,
      maxLiveWorkers: 8,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    const poolRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'Pool--A',
      n: 3,
      brief: 'Process queued files',
    })
    expect(poolRes).toMatchObject({
      ok: true,
      members: [{ name: 'pool--a-1' }, { name: 'pool--a-2' }, { name: 'pool--a-3' }],
    })

    await Promise.resolve()
    const posts = orchestrator.board.posts()
    for (const index of [1, 2, 3]) {
      const memberName = `pool--a-${String(index)}`
      const expectedBrief = `Process queued files\n\ncopy ${String(index)} of 3 in the @pool--a group; when sharding a directory, list, or stream of @pool--a posts without per-worker assignments, take items where 0-based index mod 3 == ${String(index - 1)} unless directed otherwise`
      expect(createdBriefs.get(memberName)).toBe(expectedBrief)
      expect(deliveredAssignments.get(memberName)).toBe(expectedBrief)
      expect(posts.find((p) => p.text.startsWith(`@${memberName} `))?.text).toBe(
        `@${memberName} ${expectedBrief}`,
      )
    }

    const soloRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'solo',
      n: 1,
      brief: 'Single copy task',
    })
    expect(soloRes).toMatchObject({
      ok: true,
      members: [{ name: 'solo-1' }],
    })
    expect(createdBriefs.get('solo-1')).toBe('Single copy task')
    expect(orchestrator.board.posts().find((p) => p.text.startsWith('@solo-1 '))?.text).toBe(
      '@solo-1 Single copy task',
    )

    const emptyTasksRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'empty-tasks-solo',
      tasks: [],
      brief: 'Standalone task',
    })
    expect(emptyTasksRes).toMatchObject({
      ok: true,
      members: [{ name: 'empty-tasks-solo' }],
    })
    expect(createdBriefs.get('empty-tasks-solo')).toBe('Standalone task')
  })

  it('calibrates read_board modes, cut_note/missed_note, wildcard channel exclusion, and MarkSeen via SwarmOrchestrator', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-read-board-calibration')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const snapshots: Array<{ readonly read?: number; readonly name: string }[]> = []
    const adapter = wrapScriptedAdapter(base, {
      onStateChanged: (snapshot) => {
        snapshots.push(snapshot.members.map((member) => ({ name: member.name, read: member.read })))
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'orch-read-calibration',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'parser',
      topic: 'Parser updates',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'initial brief',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'subscribe',
      channel: 'parser',
      name: 'alpha',
    })
    await orchestrator.settleAfterTurn('coordinator')
    orchestrator.onTurnStart('coordinator')
    orchestrator.onTurnStart('alpha')
    const initialRead = orchestrator.board.member('alpha')!.last_read_seq
    const initialNudged = orchestrator.board.member('alpha')!.last_nudged_seq

    const mentionPost = await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha inspect parser channel',
      channel: 'main',
    })
    const parserPost = await orchestrator.executeTool('coordinator', 'post_message', {
      to: [],
      text: 'parser work item',
      channel: 'parser',
    })

    const blockedBeforeReading = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(blockedBeforeReading).toMatchObject({ ok: true, parked: false, blocked: true })

    const wildcardPage = await orchestrator.executeTool('alpha', 'read_board', {
      since: initialRead,
      channel: '*',
    })
    expect(wildcardPage).toMatchObject({
      ok: true,
      cut_note: null,
      missed_note: null,
      note: null,
    })
    if ('status' in wildcardPage) throw new Error('expected messages page')
    expect(wildcardPage.messages.map((m) => m.seq)).toEqual([mentionPost.seq, parserPost.seq])
    expect(orchestrator.board.member('alpha')?.last_read_seq).toBe(initialRead)
    expect(orchestrator.board.member('alpha')?.last_nudged_seq).toBe(initialNudged)

    expect(orchestrator.checkStop('alpha').allow).toBe(true)

    const seqsPage = await orchestrator.executeTool('alpha', 'read_board', {
      seqs: [mentionPost.seq, parserPost.seq],
      since: 99,
      limit: 1,
      channel: 'parser',
    })
    if ('status' in seqsPage) throw new Error('expected messages page')
    expect(seqsPage.messages.map((m) => m.seq)).toEqual([mentionPost.seq, parserPost.seq])
    expect(orchestrator.board.member('alpha')?.last_read_seq).toBe(initialRead)

    const nullableArgsPage = await orchestrator.executeTool('alpha', 'read_board', {
      since: null,
      limit: null,
      seqs: null,
      channel: null,
    })
    if ('status' in nullableArgsPage) throw new Error('expected messages page')
    expect(nullableArgsPage.messages.map((m) => m.seq)).toContain(mentionPost.seq)
    expect(orchestrator.board.member('alpha')?.last_read_seq).toBe(initialRead)

    const snapshotsBeforeCatchUp = snapshots.length
    const catchUp = await orchestrator.executeTool('alpha', 'read_board', {
      since: initialRead,
      limit: 10,
    })
    expect(catchUp).toMatchObject({
      ok: true,
      trimmed: false,
      cut_note: null,
      missed_note: null,
      note: null,
    })
    expect(orchestrator.board.member('alpha')?.last_read_seq).toBe(parserPost.seq)
    expect(orchestrator.board.member('alpha')?.last_nudged_seq).toBe(parserPost.seq)
    expect(snapshots.length).toBeGreaterThan(snapshotsBeforeCatchUp)
    expect(snapshots[snapshots.length - 1]?.find((member) => member.name === 'alpha')?.read).toBe(
      parserPost.seq,
    )

    const parkedWait = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(parkedWait).toMatchObject({ ok: true, parked: true })

    const bulk1 = await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: `@alpha bulk-1 ${'a'.repeat(20_000)}`,
      channel: 'parser',
    })
    await vi.waitFor(() => {
      expect(orchestrator.board.member('alpha')?.status).toBe('working')
    })
    orchestrator.onTurnStart('alpha')
    const bulk2 = await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: `@alpha bulk-2 ${'b'.repeat(20_000)}`,
      channel: 'parser',
    })

    const channelTrimmed = await orchestrator.executeTool('alpha', 'read_board', {
      since: parserPost.seq,
      channel: 'parser',
      limit: 2,
    })
    const expectedChannelCut = `Only the oldest 1 of 2 messages fit in the output; read on with since=${String(bulk1.seq)}. Pass channel "parser" again.`
    expect(
      orchestrator.wake.unreadMentions(orchestrator.board.member('alpha')!).map((m) => m.seq),
    ).toEqual([bulk2.seq])
    const expectedMissedBulk2 = `Unread #${String(bulk2.seq)} calls on you and is not on this page; more after it may too. Read on from it with since=${String(bulk2.seq - 1)} until you reach the head before you swarm_wait.`
    expect(channelTrimmed).toMatchObject({
      ok: true,
      trimmed: true,
      tail_from_seq: bulk1.seq,
      cut_note: expectedChannelCut,
      missed_note: expectedMissedBulk2,
      note: `${expectedChannelCut}\n${expectedMissedBulk2}`,
    })
    expect(orchestrator.board.member('alpha')?.last_read_seq).toBe(parserPost.seq)

    const newestTrimmed = await orchestrator.executeTool('alpha', 'read_board', {
      limit: 2,
    })
    if ('status' in newestTrimmed) throw new Error('expected messages page')
    expect(newestTrimmed.messages.map((m) => m.seq)).toEqual([bulk2.seq])
    const expectedNewestCut =
      'Only the newest 1 of 2 messages fit in the output; read older ones with since.'
    expect(newestTrimmed).toMatchObject({
      ok: true,
      trimmed: true,
      tail_from_seq: bulk2.seq,
      cut_note: expectedNewestCut,
      missed_note: null,
      note: expectedNewestCut,
    })
    expect(orchestrator.board.member('alpha')?.last_read_seq).toBe(parserPost.seq)
  })

  it('resolves group/all/@name targets for swarm model, validates all before mutating, permits monitor/narrator self-switches, and writes zero board posts', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-model-matrix')
    const switchCalls: Array<{
      readonly name: string
      readonly model: string
      readonly notice: string
      readonly isSelf: boolean | undefined
    }> = []
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
    })
    const adapter = wrapScriptedAdapter(base, {
      prepareModelSwitch: (member, model, notice, options) => {
        switchCalls.push({ name: member.name, model: model.model, notice, isSelf: options?.isSelf })
        return base.prepareModelSwitch(member, model, notice, options)
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-model-matrix',
      workspaceRoot: root,
      maxLiveWorkers: 12,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    const emptyAllCoord = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      name: 'all',
      model: 'mock-backup',
    })
    expect(emptyAllCoord).toMatchObject({
      ok: true,
      name: 'all',
      model: 'mock-backup',
      targets: [],
      results: [],
      conversation_id: null,
    })
    expect(switchCalls).toHaveLength(0)

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', { action: 'model', name: '   ' }),
    ).rejects.toThrow('model is required when switching your own model')

    const coordSelf = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      name: '',
      model: 'mock-backup',
    })
    expect(coordSelf).toMatchObject({
      ok: true,
      name: 'coordinator',
      model: 'mock-backup',
      targets: ['coordinator'],
    })
    expect(switchCalls.at(-1)).toMatchObject({
      name: 'coordinator',
      model: 'mock-backup',
      isSelf: true,
      notice:
        'You switched to the model mock-backup. Continue coordinating the swarm from where you left off.',
    })

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'pool',
      n: 2,
      brief: 'pool work',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'pool-01',
      brief: 'zero padded sibling outside numbered group',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'stopped-w',
      brief: 'stopped worker',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'dead-w',
      brief: 'killed worker',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor',
      brief: 'monitor stalls',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'write overview',
    })

    orchestrator.onTurnStart('pool-1')
    await orchestrator.executeTool('pool-1', 'swarm', {
      action: 'add',
      name: 'helper',
      brief: 'owned helper',
    })
    await orchestrator.executeTool('pool-1', 'swarm_wait', { since: 0 })
    orchestrator.onTurnStart('helper')
    await orchestrator.executeTool('helper', 'swarm_wait', { since: 0 })

    orchestrator.onTurnStart('pool-2')
    orchestrator.onTurnStart('pool-01')
    await orchestrator.executeTool('pool-01', 'swarm_wait', { since: 0 })
    orchestrator.onTurnStart('stopped-w')
    orchestrator.board.transitionMember('stopped-w', { type: 'stop', waitSince: 0 })
    orchestrator.acceptUserInput('user-kill', 'confirm kill @dead-w')
    await orchestrator.executeTool('coordinator', 'swarm', { action: 'kill', name: 'dead-w' })

    orchestrator.onTurnStart('monitor')
    orchestrator.onTurnStart('narrator')
    await orchestrator.handleTurnError(
      'monitor',
      Object.assign(new Error('RESOURCE_EXHAUSTED'), { code: 'quota' }),
    )
    await orchestrator.handleTurnError(
      'narrator',
      Object.assign(new Error('RESOURCE_EXHAUSTED'), { code: 'quota' }),
    )

    expect(orchestrator.board.member('monitor')?.paused).toBe(true)
    expect(orchestrator.board.member('narrator')?.paused).toBe(true)

    const switchCountBeforeFailure = switchCalls.length
    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'model',
        name: 'pool',
        model: 'mock-fast',
      }),
    ).rejects.toThrow('worker "pool-2" is mid-turn; switch its model once status shows it waiting')
    expect(switchCalls).toHaveLength(switchCountBeforeFailure)
    expect(orchestrator.board.member('pool-1')?.model).toBe('mock-backup')

    await orchestrator.executeTool('pool-2', 'swarm_wait', { since: 0 })

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'model',
        name: 'stopped-w',
        model: 'mock-fast',
      }),
    ).rejects.toThrow(
      '@stopped-w is stopped. Wake via post_message to:["@stopped-w"]. Switch the model when waiting.',
    )
    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'model',
        name: '@dead-w',
        model: 'mock-fast',
      }),
    ).rejects.toThrow('"dead-w" was killed and cannot be revived; add a new worker instead')
    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'model',
        name: '@missing',
        model: 'mock-fast',
      }),
    ).rejects.toThrow('no swarm member named "missing"')
    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'model',
        name: 'unmatched',
        model: 'mock-fast',
      }),
    ).rejects.toThrow('no swarm member named "unmatched"')

    await expect(
      orchestrator.executeTool('monitor', 'swarm', {
        action: 'model',
        name: 'pool-1',
        model: 'mock-fast',
      }),
    ).rejects.toThrow('you cannot switch @pool-1; you may switch only the workers you added')
    await expect(
      orchestrator.executeTool('narrator', 'swarm', {
        action: 'model',
        name: 'pool-1',
        model: 'mock-fast',
      }),
    ).rejects.toThrow('you cannot switch @pool-1; you may switch only the workers you added')

    const monitorEmptyAll = await orchestrator.executeTool('monitor', 'swarm', {
      action: 'model',
      name: 'all',
      model: 'mock-fast',
    })
    expect(monitorEmptyAll).toMatchObject({ ok: true, targets: [], results: [] })

    const monitorSelf = await orchestrator.executeTool('monitor', 'swarm', {
      action: 'model',
      model: 'mock-fast',
    })
    expect(monitorSelf).toMatchObject({ ok: true, name: 'monitor', targets: ['monitor'] })
    expect(orchestrator.board.member('monitor')?.paused).toBe(false)
    expect(orchestrator.board.member('monitor')?.phase).toBe('running')
    expect(switchCalls.at(-1)).toMatchObject({
      name: 'monitor',
      isSelf: true,
      notice:
        'You switched to the model mock-fast. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    })

    const narratorSelf = await orchestrator.executeTool('narrator', 'swarm', {
      action: 'model',
      name: '@narrator',
      model: 'mock-fast',
    })
    expect(narratorSelf).toMatchObject({ ok: true, name: 'narrator', targets: ['narrator'] })
    expect(orchestrator.board.member('narrator')?.paused).toBe(false)
    expect(orchestrator.board.member('narrator')?.phase).toBe('running')

    const poolSwitch = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      name: '@pool',
      model: 'mock-fast',
    })
    expect(poolSwitch).toMatchObject({
      ok: true,
      name: '@pool',
      model: 'mock-fast',
      targets: ['pool-1', 'pool-2'],
    })
    if (!('targets' in poolSwitch)) {
      throw new Error('expected model switch targets')
    }
    expect(poolSwitch.targets).not.toContain('pool-01')

    await expect(
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'model',
        name: 'all',
        model: 'mock-fast',
      }),
    ).rejects.toThrow(
      '@stopped-w is stopped. Wake via post_message to:["@stopped-w"]. Switch the model when waiting.',
    )

    await orchestrator.settleAfterTurn('coordinator')
    orchestrator.onTurnEnd('coordinator')
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@stopped-w'],
      text: '@stopped-w revive before model switch',
    })
    await vi.waitFor(() => {
      expect(orchestrator.board.member('stopped-w')?.status).toBe('working')
    })
    orchestrator.onTurnStart('stopped-w')
    await orchestrator.executeTool('stopped-w', 'read_board', { since: 0 })
    await orchestrator.executeTool('stopped-w', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    orchestrator.onTurnStart('pool-2')
    await orchestrator.handleTurnError(
      'pool-2',
      Object.assign(new Error('RESOURCE_EXHAUSTED'), { code: 'quota' }),
    )

    const workerAll = await orchestrator.executeTool('pool-1', 'swarm', {
      action: 'model',
      name: 'all',
    })
    expect(workerAll).toMatchObject({
      ok: true,
      name: 'helper',
      model: 'mock-fast',
      targets: ['helper'],
    })
    expect(switchCalls.at(-1)).toMatchObject({
      name: 'helper',
      isSelf: false,
      notice:
        '@pool-1 switched you to the model mock-fast. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
    })

    const coordAll = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      name: 'all',
    })
    expect(coordAll).toMatchObject({
      ok: true,
      name: 'all',
      model: 'mock-backup',
      targets: ['pool-1', 'pool-2', 'pool-01', 'stopped-w', 'monitor', 'narrator', 'helper'],
    })
    expect(orchestrator.board.member('pool-2')?.paused).toBe(false)
    expect(orchestrator.board.member('pool-2')?.phase).toBe('running')
    expect(orchestrator.board.member('pool-2')?.status).toBe('waiting')
    expect(orchestrator.board.member('pool-2')?.wake_mode).toBe('mentions')
    expect(orchestrator.board.member('pool-2')?.wait_since).toBe(orchestrator.board.head)

    expect(
      orchestrator.board
        .posts()
        .filter(
          (p) =>
            p.agent === 'system' && (/\[quota\]/.test(p.text) || /Model switched:/.test(p.text)),
        ),
    ).toHaveLength(0)
  })

  async function startCoordinatorTurnWithWorker() {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-defer-park')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-defer',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator', { userInitiated: true })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'work slice',
    })
    await orchestrator.settleAfterTurn('coordinator')
    orchestrator.onTurnEnd('coordinator')

    orchestrator.onTurnStart('coordinator', { userInitiated: true })
    return orchestrator
  }

  it.each([
    ['coordinator', 'Status update [done] for one task'],
    ['alpha', '[done] Finished one task'],
  ])('keeps the board open for a non-closing completion marker from %s', async (author, text) => {
    const swarm = await startCoordinatorTurnWithWorker()
    const result = await swarm.executeTool(author, 'post_message', { to: [], text })
    expect(result.ok).toBe(true)
    expect(swarm.board.posts().at(-1)).toMatchObject({ agent: author, text })
    expect(swarm.board.finished).toBe(false)
  })

  it('publishes a deferred suggestion with its original sequence only after parking', async () => {
    const swarm = await startCoordinatorTurnWithWorker()
    const seq = swarm.board.head
    const text = 'Check the current build'
    expect(
      await swarm.executeTool('coordinator', 'swarm_wait', {
        since: seq,
        suggest_prompt: text,
      }),
    ).toMatchObject({ ok: true, parked: false, deferred: true })
    expect(swarm.board.projectionSummary().prompt_suggestion).toBeUndefined()
    swarm.onAssistantText('coordinator', true)
    expect(await swarm.settleAfterTurn('coordinator')).toEqual({ action: 'parked' })
    expect(swarm.board.projectionSummary().prompt_suggestion).toMatchObject({ seq, text })
  })

  it('discards a deferred suggestion when a newer post blocks parking', async () => {
    const swarm = await startCoordinatorTurnWithWorker()
    const since = swarm.board.head
    expect(
      await swarm.executeTool('coordinator', 'swarm_wait', {
        since,
        suggest_prompt: 'Check the current build',
      }),
    ).toMatchObject({ ok: true, parked: false, deferred: true })
    const post = await swarm.board.append({
      agent: 'alpha',
      to: ['@coordinator'],
      text: '@coordinator Build failed',
    })
    swarm.onAssistantText('coordinator', true)
    expect(swarm.checkStop('coordinator')).toMatchObject({
      allow: false,
      unread: [{ seq: post.seq }],
    })
    expect(swarm.board.projectionSummary().prompt_suggestion).toBeUndefined()
    await swarm.executeTool('coordinator', 'read_board', { since })
    expect(await swarm.executeTool('coordinator', 'swarm_wait', { since: post.seq })).toMatchObject(
      {
        ok: true,
        parked: true,
        since: post.seq,
      },
    )
    expect(swarm.board.projectionSummary().prompt_suggestion).toBeUndefined()
  })

  it('defers coordinator silent swarm_wait on user-initiated turns and parks normally on visible reply, board-wake turns, or non-coordinators', async () => {
    const orchestrator = await startCoordinatorTurnWithWorker()
    const deferred = await orchestrator.executeTool('coordinator', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(deferred).toEqual({
      ok: true,
      parked: false,
      deferred: true,
      reminder: SWARM_SILENT_USER_WAIT_REMINDER,
      text: SWARM_SILENT_USER_WAIT_REMINDER,
      marker: SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
      note: SWARM_SILENT_USER_WAIT_REMINDER,
      open_board: orchestrator.openBoard(),
    })
    expect(orchestrator.board.member('coordinator')?.status).toBe('working')

    orchestrator.onAssistantText('coordinator', false)
    const stillDeferred = await orchestrator.executeTool('coordinator', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(stillDeferred).toMatchObject({ ok: true, parked: false, deferred: true })

    orchestrator.onAssistantText('coordinator', true)
    expect(orchestrator.checkStop('coordinator')).toEqual({ allow: true })
    const settled = await orchestrator.settleAfterTurn('coordinator')
    expect(settled).toEqual({ action: 'parked' })
    expect(orchestrator.board.member('coordinator')?.status).toBe('waiting')
    expect(orchestrator.board.member('coordinator')?.wake_mode).toBe('mentions')
    orchestrator.onTurnEnd('coordinator')

    orchestrator.onTurnStart('coordinator', { userInitiated: true })
    orchestrator.onAssistantText('coordinator', true)
    const immediateAfterReply = await orchestrator.executeTool('coordinator', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(immediateAfterReply).toMatchObject({ ok: true, parked: true })
    expect(immediateAfterReply).not.toHaveProperty('deferred')
    orchestrator.onTurnEnd('coordinator')

    orchestrator.onTurnStart('coordinator', { boardWake: true })
    const wakeWait = await orchestrator.executeTool('coordinator', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(wakeWait).toMatchObject({ ok: true, parked: true })
    expect(wakeWait).not.toHaveProperty('deferred')
    orchestrator.onTurnEnd('coordinator')

    orchestrator.onTurnStart('alpha', { userInitiated: true })
    await orchestrator.executeTool('alpha', 'read_board', { since: 0 })
    const workerWait = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(workerWait).toMatchObject({ ok: true, parked: true })
  })

  it('bypasses wait_check and park guard for the remainder of a turn after a successful self model switch only', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-self-switch-bypass')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-bypass',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'worker slice',
    })
    orchestrator.onTurnEnd('coordinator')
    orchestrator.onTurnStart('coordinator', { userInitiated: true })
    orchestrator.onTurnStart('alpha')

    await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator unread mention 1',
    })
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha unread worker mention 1',
    })

    await expect(
      orchestrator.executeTool('alpha', 'swarm', { action: 'model', model: 'no-such-model' }),
    ).rejects.toThrow()
    const failedSwitchStillBlocked = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(failedSwitchStillBlocked).toMatchObject({ ok: true, parked: false, blocked: true })

    await orchestrator.executeTool('alpha', 'swarm', {
      action: 'model',
      model: 'mock-backup',
    })
    expect(orchestrator.checkStop('alpha')).toEqual({ allow: true })
    const bypassedWait = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: 0,
      mentions_only: true,
    })
    expect(bypassedWait).toMatchObject({ ok: true, parked: true })
    const settledAlpha = await orchestrator.settleAfterTurn('alpha')
    expect(settledAlpha).toEqual({ action: 'parked', bypassed: true })
    orchestrator.onTurnEnd('alpha')

    orchestrator.onTurnStart('alpha')
    const nextTurnBlocked = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(nextTurnBlocked).toMatchObject({ ok: true, parked: false, blocked: true })
    expect(orchestrator.checkStop('alpha').allow).toBe(false)

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'model',
      model: 'mock-backup',
    })
    expect(orchestrator.checkStop('coordinator')).toEqual({ allow: true })
    const coordWaitAfterSelfSwitch = await orchestrator.executeTool('coordinator', 'swarm_wait', {
      since: 0,
      mentions_only: true,
    })
    expect(coordWaitAfterSelfSwitch).toMatchObject({ ok: true, parked: true })
    expect(coordWaitAfterSelfSwitch).not.toHaveProperty('deferred')
  })

  it('runs head_hook and nudge on step 1 for non-board-wake turns while skipping board-wake turns and finished boards', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-head-hook')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-head',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    const emptyPreStep = orchestrator.onPreStep('coordinator', {
      step: 1,
      messages: [{ source: { kind: 'user' } }],
    })
    expect(emptyPreStep).toEqual({
      headHookText: '[board] nothing has been posted yet. Wait for messages rather than looping.',
    })
    expect(orchestrator.board.member('coordinator')?.last_nudged_seq).toBe(0)

    expect(
      orchestrator.onPreStep('coordinator', {
        step: 2,
        messages: [{ source: { kind: 'user' } }],
      }),
    ).toBeNull()

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'work slice',
    })
    await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator progress update',
    })
    orchestrator.onTurnEnd('coordinator')

    orchestrator.onTurnStart('coordinator')
    const boardWakeStep = orchestrator.onPreStep('coordinator', {
      step: 1,
      messages: [{ source: { kind: 'agy-swarm/board-wake' } }],
    })
    expect(boardWakeStep).toBeNull()
    expect(orchestrator.board.member('coordinator')?.last_nudged_seq).toBe(0)
    orchestrator.onTurnEnd('coordinator')

    orchestrator.onTurnStart('coordinator')
    const nonEmptyStep = orchestrator.onPreStep('coordinator', {
      step: 1,
      messages: [
        { source: { kind: 'user' } },
        { source: { kind: 'agy-swarm/board-wake', reason: 'quota_warning' } },
      ],
    })
    expect(nonEmptyStep).toEqual({
      headHookText:
        '[board] the latest message is #2 (you have read up to #1). Read anything you have missed, and wait for messages when you have nothing left to do.',
    })
    expect(orchestrator.board.member('coordinator')?.last_nudged_seq).toBe(2)
    expect(orchestrator.board.member('coordinator')?.last_read_seq).toBe(1)

    await orchestrator.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] complete',
    })
    orchestrator.onTurnEnd('coordinator')
    orchestrator.onTurnStart('coordinator')
    expect(
      orchestrator.onPreStep('coordinator', {
        step: 1,
        messages: [{ source: { kind: 'user' } }],
      }),
    ).toBeNull()
  })

  it('threads variant and injects active non-main worker channel paragraphs into runtime while keeping protocol identical', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-variant-channels')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'variant-channels',
      workspaceRoot: root,
      variant: 'coordination',
      openBoardCommand: '',
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'api',
      topic: 'backend endpoints',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'web',
      topic: 'frontend ui',
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'create',
      channel: 'docs',
      topic: 'docs only',
    })

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'build backend and ui bridge',
      channels: ['api', 'web'],
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      brief: 'write docs',
      channels: ['docs'],
    })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'gamma',
      brief: 'main only',
    })

    const snapshots = adapter.getConversationsSnapshot()
    const coordPrompt = snapshots['coordinator']!.messages[0]!.content
    const alphaPrompt = snapshots['alpha']!.messages[0]!.content
    const betaPrompt = snapshots['beta']!.messages[0]!.content
    const gammaPrompt = snapshots['gamma']!.messages[0]!.content

    expect(coordPrompt).toMatch(/breadth-first/i)
    expect(coordPrompt).toMatch(/contract/i)
    expect(alphaPrompt).toContain('#api')
    expect(alphaPrompt).toContain('#web')
    expect(alphaPrompt).toMatch(/#api[^\n]*default|default[^\n]*#api/i)
    expect(betaPrompt).toContain('#docs')
    expect(betaPrompt).toMatch(/#docs[^\n]*default|default[^\n]*#docs/i)
    expect(gammaPrompt).not.toContain('Channels:')

    const alphaSections = orchestrator.assembleMemberPrompt({
      name: 'alpha',
      role: 'worker',
      workspace: orchestrator.board.member('alpha')!.workspace,
    })
    const betaSections = orchestrator.assembleMemberPrompt({
      name: 'beta',
      role: 'worker',
      workspace: orchestrator.board.member('beta')!.workspace,
    })
    expect(alphaSections.sections[0]?.text).toBe(betaSections.sections[0]?.text)

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'subscribe',
      channel: '*',
      name: 'alpha',
    })
    const wildcardAlpha = orchestrator.assembleMemberPrompt({
      name: 'alpha',
      role: 'worker',
      workspace: orchestrator.board.member('alpha')!.workspace,
    })
    expect(wildcardAlpha.sections[1]?.text).not.toContain('Channels:')

    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'channel',
      op: 'archive',
      channel: 'docs',
    })
    const archivedBeta = orchestrator.assembleMemberPrompt({
      name: 'beta',
      role: 'worker',
      workspace: orchestrator.board.member('beta')!.workspace,
    })
    expect(archivedBeta.sections[1]?.text).not.toContain('Channels:')
  })

  it('allows intentional board-only posts at checkStop and swarm_wait while guarding unread requests', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-unaddressed-turn-guard')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast', 'mock-backup'],
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'unaddressed-guard',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator')
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'check policy',
    })
    await orchestrator.settleAfterTurn('coordinator')
    orchestrator.onTurnEnd('coordinator')

    orchestrator.onTurnStart('alpha')
    await orchestrator.executeTool('alpha', 'read_board', { since: 0 })
    const untagged = await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: 'Shared decision summary with no mention',
    })
    expect(untagged['warnings']).toEqual([])

    expect(orchestrator.board.deliveryDetail(untagged.seq).recipients).toEqual([])
    expect(orchestrator.checkStop('alpha')).toEqual({ allow: true })
    orchestrator.onTurnEnd('alpha')

    orchestrator.onTurnStart('alpha')
    await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: 'Interim passive note before wrap-up',
    })
    await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator final answer with mention',
    })
    expect(orchestrator.checkStop('alpha')).toEqual({ allow: true })
    orchestrator.onTurnEnd('alpha')
    await new Promise((resolve) => setTimeout(resolve, 20))
    await orchestrator.executeTool('coordinator', 'read_board', { since: 0 })
    await orchestrator.settleAfterTurn('coordinator')
    orchestrator.onTurnEnd('coordinator')

    orchestrator.onTurnStart('alpha')
    await orchestrator.executeTool('alpha', 'read_board', { since: 0 })
    await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: 'Reply before parking without mention',
    })
    const passiveWait = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(passiveWait).toMatchObject({ ok: true, parked: true })
    orchestrator.onTurnEnd('alpha')

    orchestrator.onTurnStart('alpha')
    await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: '[checkpoint] halfway through refactoring',
    })
    expect(orchestrator.checkStop('alpha')).toEqual({ allow: true })

    const warnedDone = await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: '[done] finished without mention',
    })
    expect(warnedDone['warnings']).toHaveLength(1)
    const passiveDoneWait = await orchestrator.executeTool('alpha', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(passiveDoneWait).toMatchObject({ ok: true, parked: true })
    expect(orchestrator.checkStop('alpha')).toEqual({ allow: true })
    orchestrator.onTurnEnd('alpha')

    orchestrator.onTurnStart('coordinator', { userInitiated: true })
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha continue final step',
    })
    const deferred = await orchestrator.executeTool('coordinator', 'swarm_wait', {
      since: orchestrator.board.head,
      mentions_only: true,
    })
    expect(deferred).toMatchObject({ ok: true, deferred: true })
    orchestrator.onTurnStart('alpha')
    const warnedDuringDeferredPark = await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: '[done] finished while coordinator is deferred-parking',
    })
    expect(warnedDuringDeferredPark['warnings']).toHaveLength(1)
    await orchestrator.settleAfterTurn('coordinator')
    orchestrator.onTurnEnd('coordinator')
    orchestrator.onTurnEnd('alpha')

    orchestrator.onTurnStart('alpha')
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@alpha'],
      text: '@alpha unread mention takes priority',
    })
    await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: 'Note posted before reading mention',
    })
    const unreadPriorityStop = orchestrator.checkStop('alpha')
    expect(unreadPriorityStop).toMatchObject({
      allow: false,
      unread: [{ text: '@alpha unread mention takes priority' }],
    })
    expect(unreadPriorityStop).not.toMatchObject({ reason: 'unaddressed_post' })
    await orchestrator.executeTool('alpha', 'read_board', { since: 0 })

    await orchestrator.executeTool('alpha', 'post_message', {
      to: [],
      text: 'Note before self model switch',
    })
    await orchestrator.executeTool('alpha', 'swarm', {
      action: 'model',
      model: 'mock-backup',
    })
    expect(orchestrator.checkStop('alpha')).toEqual({ allow: true })
  })

  it('wakes a Turn-1 coordinator without boardToolsUnlocked using turn_end instead of park_guard', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-turn1-settle')
    const wakes: Array<{ readonly member: string; readonly reason: string }> = []
    const adapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
      onDeliverTurn: async (member, delivery) => {
        wakes.push({ member: member.name, reason: delivery.reason })
      },
    })
    const orchestrator = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'turn1-settle',
      workspaceRoot: root,
      adapter,
    })
    swarms.push(orchestrator)

    orchestrator.ensureCoordinator({ model: 'mock-fast' })
    orchestrator.onTurnStart('coordinator', { userInitiated: true })
    await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'fast worker',
    })
    await orchestrator.executeTool('alpha', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator quick status before turn 1 ends',
    })
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)
    expect(orchestrator.checkStop('coordinator')).toEqual({ allow: true })

    const settled = await orchestrator.settleAfterTurn('coordinator')
    expect(settled.action).toBe('woke')
    expect(orchestrator.board.member('coordinator')?.last_park_blocked_seq).toBe(0)
    expect(wakes.filter((entry) => entry.member === 'coordinator').at(-1)?.reason).toBe('turn_end')
  })

  it('defaults static SwarmOrchestrator limits to 8/inherit and honors optional live getter callbacks', async () => {
    const root = createTempDir()
    dirs.push(root)

    const staticAdapter = new ScriptedSwarmAdapter({
      swarmDir: join(root, 'swarm-static'),
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const staticOrch = new SwarmOrchestrator({
      dir: join(root, 'swarm-static'),
      swarmId: 'static-defaults',
      workspaceRoot: root,
      adapter: staticAdapter,
    })
    swarms.push(staticOrch)
    expect(staticOrch.maxLiveWorkers).toBe(8)
    expect(staticOrch.defaultWorkspaceMode).toBe('inherit')

    let liveMax = 2
    let liveMode: 'inherit' | 'share' | 'branch' = 'inherit'
    const liveDir = join(root, 'swarm-live-getters')
    const liveAdapter = new ScriptedSwarmAdapter({
      swarmDir: liveDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const liveOrch = new SwarmOrchestrator({
      dir: liveDir,
      swarmId: 'live-getters',
      workspaceRoot: root,
      maxLiveWorkers: 99,
      defaultWorkspaceMode: 'branch',
      getMaxLiveWorkers: () => liveMax,
      getDefaultWorkspaceMode: () => liveMode,
      adapter: liveAdapter,
    })
    swarms.push(liveOrch)
    liveOrch.ensureCoordinator({ model: 'mock-fast' })
    liveOrch.onTurnStart('coordinator')

    expect(
      await liveOrch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        brief: 'inherits initial mode',
      }),
    ).toMatchObject({ ok: true })
    expect(liveOrch.board.member('alpha')?.workspace?.kind).toBe('inherit')

    liveMax = 1
    liveMode = 'share'
    expect(liveOrch.maxLiveWorkers).toBe(1)
    expect(liveOrch.defaultWorkspaceMode).toBe('share')
    expect(
      await liveOrch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        brief: 'blocked at cap 1',
      }),
    ).toMatchObject({ ok: false, code: 'quota_exceeded' })

    liveMax = 3
    expect(
      await liveOrch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'beta',
        brief: 'inherits updated share mode',
        paths: ['.'],
      }),
    ).toMatchObject({ ok: true })
    expect(liveOrch.board.member('beta')?.workspace?.kind).toBe('share')
  })

  it('routes stage_artifact with role policy, canonical dedupe, path containment, zero wakeups, and no unverified source substitution on kill', async () => {
    const root = createTempDir()
    dirs.push(root)
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    const outsideFile = join(root, 'secret.html')
    writeFileSync(outsideFile, '<html>secret</html>', 'utf8')

    const swarmDir = join(root, 'swarm-stage')
    const baseAdapter = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: ws,
      models: ['mock-fast'],
    })
    const deliveries: Array<{ readonly member: string; readonly kind: string }> = []
    const stateEvents: number[] = []
    const orch = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 'stage-orch',
      workspaceRoot: ws,
      adapter: wrapScriptedAdapter(baseAdapter, {
        deliverTurn: async (member, delivery) => {
          deliveries.push({ member: member.name, kind: delivery.kind })
          await baseAdapter.deliverTurn(member, delivery)
        },
        onStateChanged: (snap) => {
          stateEvents.push(snap.head)
        },
      }),
    })
    swarms.push(orch)

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'webgl',
      brief: 'Build WebGL canvas',
      paths: ['.'],
      workspace: 'share',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'shader',
      brief: 'Build shader preview',
      paths: ['.'],
      workspace: 'share',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'monitor',
      brief: 'Watch swarm',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Maintain overview',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm_wait', { since: orch.board.head })

    const headBeforeStage = orch.board.head
    const deliveriesBeforeStage = deliveries.length
    const stateEventsBeforeStage = stateEvents.length

    const stageEvents: Array<{ readonly revision: number; readonly id: string }> = []
    const unsubStage = orch.board.onStageChange((snap) => {
      const latest = snap.artifacts[snap.artifacts.length - 1]
      if (latest !== undefined) {
        stageEvents.push({ revision: latest.revision, id: latest.id })
      }
    })

    const webglWs = orch.board.member('webgl')!.workspace!.path
    mkdirSync(join(webglWs, 'dist'), { recursive: true })
    writeFileSync(join(webglWs, 'dist/nebula.html'), '<canvas></canvas>', 'utf8')
    writeFileSync(join(webglWs, 'dist/merged.svg'), '<svg></svg>', 'utf8')
    symlinkSync(outsideFile, join(webglWs, 'dist/escape.html'))

    const first = await orch.executeTool('webgl', 'stage_artifact', {
      path: './dist/nebula.html',
      title: 'Particle Nebula',
    })
    expect(typeof first.artifactId).toBe('string')
    expect(first).toMatchObject({
      ok: true,
      artifactId: first.artifactId,
      revision: 1,
      hotReload: true,
    })
    expect(typeof first.note).toBe('string')

    const second = await orch.executeTool('webgl', 'stage_artifact', {
      path: 'dist/nebula.html',
    })
    expect(second).toMatchObject({
      ok: true,
      unchanged: true,
      artifactId: first.artifactId,
      revision: 1,
      hotReload: true,
    })
    expect(typeof second.note).toBe('string')

    const thirdAbsolute = await orch.executeTool('webgl', 'stage_artifact', {
      path: join(webglWs, 'dist/nebula.html'),
    })
    expect(thirdAbsolute).toMatchObject({
      ok: true,
      unchanged: true,
      artifactId: first.artifactId,
      revision: 1,
      hotReload: true,
    })
    expect(typeof thirdAbsolute.note).toBe('string')

    const mergedStage = await orch.executeTool('webgl', 'stage_artifact', {
      path: 'dist/merged.svg',
      title: 'Merged Badge',
    })
    mkdirSync(join(ws, 'dist'), { recursive: true })
    writeFileSync(join(ws, 'dist/merged.svg'), '<svg></svg>', 'utf8')

    const shaderWs = orch.board.member('shader')!.workspace!.path
    mkdirSync(join(shaderWs, 'dist'), { recursive: true })
    writeFileSync(join(shaderWs, 'dist/nebula.html'), '<canvas></canvas>', 'utf8')

    const shaderSameRelPath = await orch.executeTool('shader', 'stage_artifact', {
      path: 'dist/nebula.html',
      title: 'Shader Nebula',
    })
    expect(shaderSameRelPath.artifactId).not.toBe(first.artifactId)
    expect(shaderSameRelPath.revision).toBe(1)

    const loopbackStage = await orch.executeTool('shader', 'stage_artifact', {
      url: 'http://127.0.0.1:5173',
      title: 'Vite Preview',
    })
    expect(typeof loopbackStage.artifactId).toBe('string')
    expect(loopbackStage).toMatchObject({
      ok: true,
      artifactId: loopbackStage.artifactId,
      revision: 1,
      hotReload: false,
    })
    expect(typeof loopbackStage.note).toBe('string')

    expect(orch.board.head).toBe(headBeforeStage)
    expect(deliveries).toHaveLength(deliveriesBeforeStage)
    expect(stateEvents).toHaveLength(stateEventsBeforeStage)
    expect(orch.board.coordinator()?.status).toBe('waiting')
    expect(stageEvents).toHaveLength(4)

    await expect(
      orch.executeTool('monitor', 'stage_artifact', { url: 'http://localhost:5173' }),
    ).rejects.toThrow(/cannot call stage_artifact/i)
    await expect(
      orch.executeTool('narrator', 'stage_artifact', { url: 'http://localhost:5173' }),
    ).rejects.toThrow(/cannot call stage_artifact/i)

    for (const invalidArgs of [
      {},
      { path: 'dist/nebula.html', url: 'http://localhost:5173' },
      { url: 'https://example.com' },
      { url: 'javascript:alert(1)' },
      { url: 'data:text/html,<script>1</script>' },
      { path: '../secret.html' },
      { path: '/etc/passwd' },
      { path: join(ws, 'dist/merged.svg') },
      { path: join(webglWs, 'dist/escape.html') },
      { path: 'dist/escape.html' },
      { path: 'notes/readme.txt' },
    ]) {
      await expect(orch.executeTool('webgl', 'stage_artifact', invalidArgs)).rejects.toThrow()
    }

    orch.onTurnStart('coordinator')
    const coordStage = await orch.executeTool('coordinator', 'stage_artifact', {
      url: 'http://[::1]:4173',
      title: 'Coordinator Preview',
    })
    expect(coordStage.ok).toBe(true)
    const coordAbs = await orch.executeTool('coordinator', 'stage_artifact', {
      path: join(ws, 'dist/merged.svg'),
    })
    expect(coordAbs.ok).toBe(true)

    orch.acceptUserInput('user-kill', 'confirm kill @webgl')
    await orch.executeTool('coordinator', 'swarm', { action: 'kill', name: 'webgl' })
    const afterKill = orch.board.stageSnapshot().artifacts
    const unmergedArt = afterKill.find((a) => a.id === first.artifactId)
    const mergedArt = afterKill.find((a) => a.id === mergedStage.artifactId)
    expect(unmergedArt).toBeUndefined()
    expect(mergedArt).toBeUndefined()
    expect(coordAbs.artifactId).not.toBe(mergedStage.artifactId)
    expect(afterKill).toContainEqual(
      expect.objectContaining({ id: coordAbs.artifactId, member: 'coordinator' }),
    )
    expect(readFileSync(join(webglWs, 'dist/merged.svg'), 'utf8')).toBe('<svg></svg>')

    unsubStage()
  })

  it('freezes non-narrator lifecycle hooks and tools while board.finished is true and allows only narrator read-only settle until reopen', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-post-finish-freeze')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const stateChanges: SwarmProjectionSnapshot[] = []
    const adapter = wrapScriptedAdapter(base, {
      onStateChanged: (snapshot) => {
        stateChanges.push(snapshot)
      },
    })
    const orch = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-post-finish',
      workspaceRoot: root,
      maxLiveWorkers: 6,
      adapter,
    })
    swarms.push(orch)

    orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker-a',
      brief: 'First slice',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Maintain view.json',
    })
    orch.onTurnStart('worker-a')
    await orch.executeTool('worker-a', 'read_board', { since: 0 })
    await orch.executeTool('worker-a', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator [done] slice ready',
    })
    await orch.executeTool('worker-a', 'swarm_wait', {
      since: orch.board.head,
      mentions_only: true,
    })
    orch.onTurnEnd('worker-a')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'read_board', { since: 0 })
    await orch.executeTool('coordinator', 'post_message', { to: [], text: '[done] Swarm finished' })
    expect(orch.board.finished).toBe(true)

    const headAfterDone = orch.board.head
    const changesAfterDone = stateChanges.length
    expect(orch.onTurnStart('worker-a')).toBeNull()
    expect(orch.board.member('worker-a')?.status).toBe('stopped')
    expect(stateChanges).toHaveLength(changesAfterDone)

    expect(orch.onTurnEnd('worker-a')?.status).toBe('stopped')
    await orch.handleTurnError('worker-a', new Error('boom'))
    orch.handleTurnAborted('worker-a')
    expect(orch.board.head).toBe(headAfterDone)
    expect(orch.board.member('worker-a')?.status).toBe('stopped')
    expect(stateChanges).toHaveLength(changesAfterDone)

    orch.acceptUserInput('msg-after-done', 'stop worker-a')
    orch.onAssistantText('worker-a', true)
    orch.recordAdmittedMentions('worker-a', [headAfterDone])
    expect(orch.checkStop('worker-a')).toEqual({ allow: true })
    expect(() => orch.writeView('worker-a', { sections: [] })).toThrow(/finished.*\/swarmit/i)

    for (const [actor, tool, args] of [
      ['worker-a', 'post_message', { to: ['@coordinator'], text: '@coordinator [done] ghost' }],
      ['worker-a', 'swarm_wait', { since: headAfterDone }],
      ['worker-a', 'swarm', { action: 'status' }],
      ['coordinator', 'post_message', { to: [], text: 'after done' }],
      ['coordinator', 'swarm', { action: 'add', name: 'x', brief: 'y' }],
    ] as const) {
      await expect(orch.executeTool(actor, tool, args)).rejects.toThrow(/finished.*\/swarmit/i)
    }
    expect(orch.board.head).toBe(headAfterDone)

    expect(orch.onTurnStart('narrator')?.status).toBe('working')
    const narRead = await orch.executeTool('narrator', 'read_board', { since: 0 })
    expect(narRead.ok).toBe(true)
    const narStatus = await orch.executeTool('narrator', 'swarm', { action: 'status' })
    expect(narStatus.ok).toBe(true)
    const narModels = await orch.executeTool('narrator', 'swarm', { action: 'models' })
    expect(narModels.ok).toBe(true)
    expect('note' in narModels && narModels.note).not.toMatch(/inherit/i)
    await expect(
      orch.executeTool('narrator', 'swarm', { action: 'add', name: 'late', brief: 'no' }),
    ).rejects.toThrow(/finished.*\/swarmit/i)
    await expect(
      orch.executeTool('narrator', 'swarm', { action: 'kill', name: 'worker-a' }),
    ).rejects.toThrow(/finished.*\/swarmit/i)
    await expect(
      orch.executeTool('narrator', 'swarm', { action: 'model', model: 'mock-fast' }),
    ).rejects.toThrow(/finished.*\/swarmit/i)
    const narWait = await orch.executeTool('narrator', 'swarm_wait', { since: orch.board.head })
    expect(narWait).toMatchObject({ ok: true, parked: true })
    await orch.settleAfterTurn('narrator')
    orch.onTurnEnd('narrator')

    await orch.reopen()
    expect(orch.board.finished).toBe(false)
    expect(orch.onTurnStart('coordinator')?.status).toBe('working')
    expect(orch.onTurnStart('worker-a')?.status).toBe('working')
    const reopenedPost = await orch.executeTool('worker-a', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator round 2 active',
    })
    expect(reopenedPost.ok).toBe(true)
  })

  it('tears down coordinator on stopMember error, rolls back failed reopen, emits once on clean reopen, and prioritizes finished error over manual_pause', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-finish-reopen-resilience')
    const base = new ScriptedSwarmAdapter({
      swarmDir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    let failStopMember = false
    let failReopen = false
    let finishCalls = 0
    const stateChanges: SwarmProjectionSnapshot[] = []
    const adapter = wrapScriptedAdapter(base, {
      stopMember: (member) => {
        if (failStopMember) {
          throw new Error(`stop failed for ${member.name}`)
        }
        base.stopMember(member)
      },
      onSwarmFinished: () => {
        finishCalls += 1
      },
      onSwarmReopened: () => {
        if (failReopen) {
          throw new Error('reopen surface failed')
        }
      },
      onStateChanged: (snapshot) => {
        stateChanges.push(snapshot)
      },
    })
    const orch = new SwarmOrchestrator({
      dir: swarmDir,
      swarmId: 's-finish-reopen-resilience',
      workspaceRoot: root,
      maxLiveWorkers: 4,
      adapter,
    })
    swarms.push(orch)

    orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker-a',
      brief: 'Resilience slice',
    })
    orch.onTurnStart('worker-a')
    await orch.executeTool('worker-a', 'read_board', { since: 0 })
    await orch.executeTool('worker-a', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator [done] done',
    })
    await orch.executeTool('worker-a', 'swarm_wait', {
      since: orch.board.head,
      mentions_only: true,
    })
    orch.onTurnEnd('worker-a')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'read_board', { since: 0 })

    failStopMember = true
    await expect(
      orch.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] close with stop error',
      }),
    ).rejects.toThrow('stop failed for worker-a')
    expect(orch.board.finished).toBe(true)
    expect(finishCalls).toBe(1)

    orch.board.transitionMember('worker-a', {
      type: 'hold',
      pause: {
        id: 'p-resilience',
        session: 'root',
        turn: 1,
        state: 'paused',
        brief: 'stale hold',
      },
    })
    await expect(
      orch.executeTool('worker-a', 'post_message', {
        to: [],
        text: 'should report finished first',
      }),
    ).rejects.toThrow(/finished.*\/swarmit/i)

    failReopen = true
    await expect(orch.reopen()).rejects.toThrow('reopen surface failed')
    expect(orch.board.finished).toBe(true)
    expect(finishCalls).toBe(2)

    failReopen = false
    const changesBeforeReopen = stateChanges.length
    await orch.reopen()
    expect(orch.board.finished).toBe(false)
    expect(stateChanges).toHaveLength(changesBeforeReopen + 1)
  })

  it('reconciles offline members on explicit reopen without mutating read-only history', async () => {
    const workspaceRoot = createTempDir()
    dirs.push(workspaceRoot)
    const swarmDir = join(workspaceRoot, 'reopen-recovery')
    const mount = (liveMemberStates?: ReadonlyMap<string, 'idle' | 'running'>) => {
      const deliveries: string[] = []
      const base = new ScriptedSwarmAdapter({ swarmDir, workspaceRoot, models: ['mock-fast'] })
      const orch = new SwarmOrchestrator({
        dir: swarmDir,
        swarmId: 'reopen-recovery',
        workspaceRoot,
        adapter: wrapScriptedAdapter(base, {
          deliverTurn: (member) => {
            deliveries.push(member.name)
          },
          ...(liveMemberStates !== undefined
            ? { snapshotLiveMemberStates: () => liveMemberStates }
            : {}),
        }),
      })
      swarms.push(orch)
      return { orch, deliveries }
    }

    const first = mount()
    first.orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
    await first.orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'draw',
    })
    await first.orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      role: 'narrator',
      brief: 'summarize',
    })
    await first.orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'runner',
      brief: 'live running',
    })
    await first.orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'idler',
      brief: 'live idle',
    })
    await first.orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'paused',
      brief: 'manual pause',
    })
    await first.orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'gone',
      brief: 'killed worker',
    })
    first.orch.onTurnStart('artist')
    await first.orch.executeTool('artist', 'read_board', { since: 0 })
    const savedArtistReadSeq = first.orch.board.member('artist')!.last_read_seq
    expect(savedArtistReadSeq).toBeGreaterThan(0)
    first.orch.acceptUserInput('user-kill', 'confirm kill @gone')
    await first.orch.executeTool('coordinator', 'swarm', { action: 'kill', name: 'gone' })
    first.orch.onTurnEnd('coordinator')
    first.orch.onTurnStart('coordinator')
    await first.orch.executeTool('coordinator', 'post_message', { to: [], text: '[done] close' })

    first.orch.board.transitionMember('artist', { type: 'start_turn' })
    first.orch.board.transitionMember('narrator', { type: 'start_turn' })
    first.orch.board.transitionMember('idler', { type: 'start_turn' })
    first.orch.board.transitionMember('paused', {
      type: 'hold',
      pause: {
        id: 'p-manual',
        session: 'root',
        turn: 1,
        state: 'paused',
        brief: 'keep paused',
      },
    })
    const runnerSessionId =
      first.orch.board.member('runner')!.dsh_session_id ??
      first.orch.board.member('runner')!.conversation_id!
    const idlerSessionId =
      first.orch.board.member('idler')!.dsh_session_id ??
      first.orch.board.member('idler')!.conversation_id!
    first.orch.close()

    const membersBefore = readFileSync(join(swarmDir, 'members.json'), 'utf8')
    const runtimeBefore = readFileSync(join(swarmDir, 'runtime.json'), 'utf8')
    const readonlyBoard = new Board({ dir: swarmDir, readOnly: true })
    expect(readonlyBoard.member('artist')?.status).toBe('working')
    expect(readonlyBoard.status().members.find((member) => member.name === 'artist')?.state).toBe(
      'stopped',
    )
    expect(readFileSync(join(swarmDir, 'members.json'), 'utf8')).toBe(membersBefore)
    expect(readFileSync(join(swarmDir, 'runtime.json'), 'utf8')).toBe(runtimeBefore)

    const liveStates = new Map<string, 'idle' | 'running'>([
      [runnerSessionId, 'running'],
      [idlerSessionId, 'idle'],
    ])
    const next = mount(liveStates)
    expect(next.orch.board.finished).toBe(true)
    expect(next.orch.board.member('artist')?.status).toBe('working')

    await next.orch.reopen()
    expect(next.orch.board.member('artist')).toMatchObject({
      status: 'stopped',
      wake_mode: 'mentions',
      wait_since: 0,
      last_read_seq: savedArtistReadSeq,
    })
    expect(next.orch.board.member('narrator')).toMatchObject({
      status: 'stopped',
      wake_mode: 'mentions',
      wait_since: 0,
    })
    expect(next.orch.board.member('runner')).toMatchObject({
      status: 'working',
      wake_mode: 'working',
    })
    expect(next.orch.board.member('idler')).toMatchObject({
      status: 'waiting',
      wake_mode: 'mentions',
    })
    expect(next.orch.board.member('paused')?.manual_pause).toMatchObject({ id: 'p-manual' })
    expect(next.orch.board.member('gone')?.killed).toBe(true)

    await next.orch.executeTool('coordinator', 'post_message', {
      to: [],
      text: 'unaddressed chatter',
    })
    expect(next.deliveries).toEqual([])
    await next.orch.executeTool('coordinator', 'post_message', {
      to: ['@artist'],
      text: '@artist do second job',
    })
    await vi.waitFor(() => {
      expect(next.deliveries).toEqual(['artist'])
    })
    await next.orch.executeTool('coordinator', 'post_message', {
      to: ['@artist'],
      text: '@artist duplicate ping',
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(next.deliveries).toEqual(['artist'])
  })

  it('blocks user-turn coordinator swarm_wait when zero workers are active instead of advising silent turn end', async () => {
    const dir = createTempDir()
    dirs.push(dir)
    const ws = join(dir, 'ws')
    mkdirSync(ws, { recursive: true })
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: join(dir, 'board'),
      workspaceRoot: ws,
      models: ['mock-fast'],
    })
    const orch = new SwarmOrchestrator({
      dir: join(dir, 'board'),
      swarmId: 'idle-coord-wait',
      workspaceRoot: ws,
      adapter,
      channels: true,
    })
    adapter.attachOrchestrator(orch)
    swarms.push(orch)

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator', { userInitiated: true })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'editor',
      brief: 'Review reader',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnEnd('coordinator')

    await orch.executeTool('editor', 'swarm_wait', { since: orch.board.head, mentions_only: true })
    expect(orch.board.member('editor')?.status).toBe('waiting')

    orch.onTurnStart('coordinator', { userInitiated: true })
    const blocked = await orch.executeTool('coordinator', 'swarm_wait', {
      since: orch.board.head,
      mentions_only: true,
    })
    expect(blocked).toMatchObject({
      ok: true,
      parked: false,
      blocked: true,
      reason: 'no_active_workers',
    })
    expect('note' in blocked ? blocked.note : '').toMatch(/@editor/i)

    await orch.executeTool('coordinator', 'post_message', {
      to: ['@editor'],
      text: '@editor Implement export',
    })
    const deferredAfterDispatch = await orch.executeTool('coordinator', 'swarm_wait', {
      since: orch.board.head,
      mentions_only: true,
    })
    expect(deferredAfterDispatch).toMatchObject({
      ok: true,
      parked: false,
      deferred: true,
    })
  })

  it('returns an actionable missing-evidence error instead of localhost-preview wording when accepted verdict has empty evidence', async () => {
    const dir = createTempDir()
    dirs.push(dir)
    const ws = join(dir, 'ws')
    mkdirSync(ws, { recursive: true })
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: join(dir, 'board'),
      workspaceRoot: ws,
      models: ['mock-fast'],
    })
    const orch = new SwarmOrchestrator({
      dir: join(dir, 'board'),
      swarmId: 'empty-verdict-evidence',
      workspaceRoot: ws,
      adapter,
      channels: true,
    })
    adapter.attachOrchestrator(orch)
    swarms.push(orch)

    orch.ensureCoordinator({ model: 'mock-fast' })
    await orch.executeTool('coordinator', 'swarm_thread', {
      action: 'create',
      id: 'th-1',
      title: 'Core',
    })
    await orch.executeTool('coordinator', 'swarm_task', {
      action: 'create',
      task_id: 't-1',
      thread_id: 'th-1',
      title: 'Feature',
      review_policy: 'independent',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'impl',
      brief: 'Build feature',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'check',
      role: 'verifier',
      brief: 'Verify feature',
    })
    orch.board.updateMemberMetadata('check', { confinement: 'verified' })
    await orch.executeTool('coordinator', 'swarm_task', {
      action: 'assign',
      task_id: 't-1',
      owner: 'impl',
    })
    await orch.executeTool('coordinator', 'swarm_task', {
      action: 'assign_reviewer',
      task_id: 't-1',
      reviewer_id: 'check',
    })
    const taskBeforeSubmit = orch.board.tasks.getTask('t-1')!
    const submitted = (await orch.executeTool('impl', 'swarm_task', {
      action: 'submit',
      task_id: 't-1',
      expected_revision: taskBeforeSubmit.revision,
      summary: 'Done without evidence',
    })) as unknown as { submission: { id: string }; task: { revision: number } }
    const taskAfterSubmit = orch.board.tasks.getTask('t-1')!
    await expect(
      orch.executeTool('check', 'swarm_task', {
        action: 'verdict',
        task_id: 't-1',
        submission_id: submitted.submission.id,
        decision: 'accepted',
        expected_revision: taskAfterSubmit.revision,
        assignment_version: taskAfterSubmit.assignment_version,
        reason: 'Looks good',
      }),
    ).rejects.toThrow(/pass evidence:\[\{seq\}\]/i)
  })
})
