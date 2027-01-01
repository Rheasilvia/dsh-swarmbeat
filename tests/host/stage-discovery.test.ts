import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as nodeFs from 'node:fs'
import type * as nodeFsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memberWorkspacesOf, type StageSnapshot, type SwarmProjectionSnapshot } from '@shared'
import { stageWorkspaceOrigin } from '@host/board'
import {
  SwarmOrchestrator,
  type SwarmAgentAdapter,
  type SwarmOrchestratorOptions,
  type SwarmTurnDelivery,
} from '@host/swarm'

const GIT_ENV_OVERRIDES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
] as const

function runCleanGit(args: readonly string[], cwd: string): number | null {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of GIT_ENV_OVERRIDES) {
    Reflect.deleteProperty(env, key)
  }
  return spawnSync('git', [...args], { cwd, env, encoding: 'utf8' }).status
}

function privateKey(orch: SwarmOrchestrator, name: string, target: string, rootIndex = 0): string {
  const descriptor = memberWorkspacesOf(orch.board.member(name)!)[rootIndex]!
  const id =
    descriptor.id ?? stageWorkspaceOrigin(descriptor, orch.board.workspaceRoot)!.workspaceId
  return `${id}:${target}`
}

function createMockAdapter() {
  const deliveries: Array<{ readonly member: string; readonly delivery: SwarmTurnDelivery }> = []
  const stateChanges: SwarmProjectionSnapshot[] = []
  const adapter: SwarmAgentAdapter = {
    createCoordinator: ({ workspace }) => ({
      conversationId: `conv-coordinator-${workspace.kind}`,
    }),
    createMember: ({ name }) => ({
      conversationId: `conv-${name}`,
    }),
    deliverTurn: (member, delivery) => {
      deliveries.push({ member: member.name, delivery })
    },
    prepareModelSwitch: () => ({ select: () => undefined, notify: () => undefined }),
    stopMember: () => undefined,
    currentModel: () => ({ provider: 'mock', model: 'mock-fast' }),
    listModels: () => ({ models: [] }),
    onStateChanged: (snapshot) => {
      stateChanges.push(snapshot)
    },
  }
  return { adapter, deliveries, stateChanges }
}

describe('stage discovery (watcher and reconciliation)', () => {
  const tempDirs: string[] = []
  const orchestrators: SwarmOrchestrator[] = []

  afterEach(() => {
    for (const orch of orchestrators.splice(0)) {
      orch.close()
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function setupOrch(
    options: {
      readonly workspaceRoot?: string
      readonly dir?: string
      readonly stageWatchDebounceMs?: number
      readonly initGit?: boolean
    } = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), 'dsh-stage-discovery-'))
    tempDirs.push(root)
    const ws = options.workspaceRoot ?? join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    if (options.initGit === true) {
      expect(runCleanGit(['init'], ws)).toBe(0)
      expect(runCleanGit(['config', 'user.email', 'test@example.com'], ws)).toBe(0)
      expect(runCleanGit(['config', 'user.name', 'Test User'], ws)).toBe(0)
      writeFileSync(join(ws, 'preexisting-tracked.png'), 'tracked-png-bytes', 'utf8')
      expect(runCleanGit(['add', 'preexisting-tracked.png'], ws)).toBe(0)
      expect(runCleanGit(['commit', '-m', 'init'], ws)).toBe(0)
    }
    const dir = options.dir ?? join(root, 'swarm-data')
    const { adapter, deliveries, stateChanges } = createMockAdapter()
    const orchOptions: SwarmOrchestratorOptions = {
      dir,
      swarmId: 'stage-discovery-test',
      workspaceRoot: ws,
      adapter,
      ...(options.stageWatchDebounceMs !== undefined
        ? { stageWatchDebounceMs: options.stageWatchDebounceMs }
        : {}),
    }
    const orch = new SwarmOrchestrator(orchOptions)
    orchestrators.push(orch)
    return { root, ws, dir, orch, deliveries, stateChanges }
  }

  it('watches active inherit, share, and branch workspaces with debounce coalescing, baseline filtering, ignored directories, and symlink blocking', async () => {
    const { root, ws, orch, deliveries, stateChanges } = setupOrch({
      stageWatchDebounceMs: 45,
      initGit: true,
    })

    const outsideSecret = join(root, 'outside.png')
    writeFileSync(outsideSecret, 'secret-outside-image', 'utf8')

    mkdirSync(join(ws, 'preexisting'), { recursive: true })
    writeFileSync(join(ws, 'preexisting/untouched.svg'), '<svg></svg>', 'utf8')
    writeFileSync(join(ws, 'preexisting/editable.png'), 'v1-png', 'utf8')

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')

    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'canvas',
      brief: 'Draw in inherit',
      workspace: 'inherit',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'webgl',
      brief: 'Draw in share',
      workspace: 'share',
      paths: ['.'],
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'shader',
      brief: 'Draw in branch',
      workspace: 'branch',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm_wait', { since: orch.board.head })

    await sleep(90)
    expect(orch.board.stageSnapshot().artifacts).toHaveLength(0)

    orch.onTurnStart('canvas')

    const stageEvents: StageSnapshot[] = []
    const unsubStage = orch.board.onStageChange((snap) => stageEvents.push(snap))
    const headBefore = orch.board.head
    const deliveriesBefore = deliveries.length
    const stateChangesBefore = stateChanges.length

    mkdirSync(join(ws, '.git/hooks'), { recursive: true })
    mkdirSync(join(ws, 'node_modules/pkg'), { recursive: true })
    mkdirSync(join(ws, 'dist'), { recursive: true })
    mkdirSync(join(ws, 'lib'), { recursive: true })
    mkdirSync(join(ws, 'coverage'), { recursive: true })
    mkdirSync(join(ws, '.scratch'), { recursive: true })
    mkdirSync(join(ws, 'tests/fixtures'), { recursive: true })
    mkdirSync(join(ws, '.swarm-data'), { recursive: true })
    writeFileSync(join(ws, '.git/hooks/ignored.html'), '<html></html>', 'utf8')
    writeFileSync(join(ws, 'node_modules/pkg/ignored.png'), 'png', 'utf8')
    writeFileSync(join(ws, 'dist/ignored.html'), '<html></html>', 'utf8')
    writeFileSync(join(ws, 'lib/ignored.svg'), '<svg></svg>', 'utf8')
    writeFileSync(join(ws, 'coverage/ignored.html'), '<html></html>', 'utf8')
    writeFileSync(join(ws, '.scratch/ignored.png'), 'png', 'utf8')
    writeFileSync(join(ws, 'tests/fixtures/ignored.png'), 'png', 'utf8')
    writeFileSync(join(ws, '.swarm-data/ignored.png'), 'png', 'utf8')
    writeFileSync(join(ws, 'notes.txt'), 'plain text', 'utf8')
    writeFileSync(join(ws, 'empty.png'), '', 'utf8')
    symlinkSync(outsideSecret, join(ws, 'escape.png'))

    mkdirSync(join(ws, 'renders'), { recursive: true })
    const heroHtml = join(ws, 'renders/hero.html')
    writeFileSync(heroHtml, '<canvas>chunk-1', 'utf8')
    await sleep(15)
    appendFileSync(heroHtml, 'chunk-2', 'utf8')
    await sleep(15)
    appendFileSync(heroHtml, '</canvas>', 'utf8')

    await vi.waitFor(() => {
      const hero = orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'renders/hero.html')
      expect(hero).toBeDefined()
    })

    await sleep(70)
    const afterBurst = orch.board.stageSnapshot().artifacts
    expect(afterBurst).toHaveLength(1)
    expect(afterBurst[0]).toMatchObject({
      dedupeKey: 'inherit:renders/hero.html',
      member: 'canvas',
      workspaceMode: 'inherit',
      target: 'renders/hero.html',
      kind: 'html',
      revision: 1,
    })

    writeFileSync(join(ws, 'preexisting/editable.png'), 'v2-modified-png', 'utf8')
    await vi.waitFor(() => {
      const edited = orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'preexisting/editable.png')
      expect(edited).toBeDefined()
    })
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'preexisting/untouched.svg'),
    ).toBeUndefined()

    const webglWs = orch.board.member('webgl')!.workspace!.path
    const shaderWs = orch.board.member('shader')!.workspace!.path
    mkdirSync(join(webglWs, 'shots'), { recursive: true })
    mkdirSync(join(shaderWs, 'models'), { recursive: true })
    writeFileSync(join(webglWs, 'shots/frame.png'), 'webgl-frame', 'utf8')
    writeFileSync(join(shaderWs, 'models/mesh.glb'), 'glb-bytes', 'utf8')

    await vi.waitFor(() => {
      const items = orch.board.stageSnapshot().artifacts
      expect(
        items.some((item) => item.dedupeKey === privateKey(orch, 'webgl', 'shots/frame.png')),
      ).toBe(true)
      expect(
        items.some((item) => item.dedupeKey === privateKey(orch, 'shader', 'models/mesh.glb')),
      ).toBe(true)
    })

    appendFileSync(heroHtml, '<!-- v2 -->', 'utf8')
    await vi.waitFor(() => {
      const hero = orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.dedupeKey === 'inherit:renders/hero.html')
      expect(hero?.revision).toBe(2)
    })

    expect(orch.board.head).toBe(headBefore)
    expect(existsSync(orch.board.boardFile) ? orch.board.posts().length : 0).toBe(headBefore)
    expect(deliveries).toHaveLength(deliveriesBefore)
    expect(stateChanges).toHaveLength(stateChangesBefore)
    expect(orch.board.coordinator()?.status).toBe('waiting')
    expect(stageEvents.length).toBeGreaterThanOrEqual(4)
    unsubStage()
  })

  it('attributes inherit files to single working worker or coordinator and avoids double revision after stage_artifact', async () => {
    const { ws, orch } = setupOrch({ stageWatchDebounceMs: 40 })

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'Work in inherit',
      workspace: 'inherit',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      brief: 'Also in inherit',
      workspace: 'inherit',
    })
    await orch.settleAfterTurn('coordinator')

    orch.onTurnStart('alpha')
    orch.onTurnStart('beta')
    writeFileSync(join(ws, 'shared-by-two.svg'), '<svg>two</svg>', 'utf8')
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((item) => item.target === 'shared-by-two.svg'),
      ).toBeDefined()
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'shared-by-two.svg')
        ?.member,
    ).toBe('coordinator')

    orch.onTurnStart('alpha')
    await orch.executeTool('alpha', 'swarm_wait', { since: orch.board.head })
    await orch.executeTool('beta', 'swarm_wait', { since: orch.board.head })

    writeFileSync(join(ws, 'explicit.html'), '<h1>v1</h1>', 'utf8')
    const staged = await orch.executeTool('alpha', 'stage_artifact', {
      path: 'explicit.html',
      title: 'Explicit Title',
    })
    expect(staged.revision).toBe(1)

    await sleep(90)
    const afterSettle = orch.board
      .stageSnapshot()
      .artifacts.find((item) => item.target === 'explicit.html')
    expect(afterSettle?.revision).toBe(1)
    expect(afterSettle).toMatchObject({
      title: 'Explicit Title',
      source: 'publish',
      member: 'alpha',
    })
    orch.onTurnStart('beta')

    writeFileSync(join(ws, 'explicit.html'), '<h1>v2-edited-on-disk</h1>', 'utf8')
    await vi.waitFor(() => {
      const updated = orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'explicit.html')
      expect(updated?.revision).toBe(2)
    })
    const preview = () =>
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'explicit.html')
    expect(preview()).toMatchObject({ title: 'Explicit Title', source: 'refresh', member: 'alpha' })
    await orch.executeTool('beta', 'stage_artifact', {
      path: 'explicit.html',
      title: 'Second Title',
    })
    await sleep(90)
    expect(preview()).toMatchObject({
      title: 'Second Title',
      source: 'publish',
      member: 'beta',
      revision: 3,
    })
  })

  it('disposes watchers and pending debounce timers on kill, [done], and close, and resumes on reopen', async () => {
    const { ws, orch } = setupOrch({ stageWatchDebounceMs: 45 })

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'webgl',
      brief: 'Build in share',
      workspace: 'share',
      paths: ['.'],
    })
    await orch.settleAfterTurn('coordinator')

    const webglWs = orch.board.member('webgl')!.workspace!.path
    writeFileSync(join(webglWs, 'pending-before-kill.png'), 'bytes', 'utf8')
    orch.acceptUserInput('user-kill', 'confirm kill @webgl')
    await orch.executeTool('coordinator', 'swarm', { action: 'kill', name: 'webgl' })

    await sleep(90)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'pending-before-kill.png'),
    ).toBeUndefined()

    orch.onTurnStart('coordinator')
    writeFileSync(join(ws, 'pending-before-done.png'), 'bytes', 'utf8')
    await orch.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] Round 1 complete.',
    })
    await sleep(90)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'pending-before-done.png'),
    ).toBeUndefined()

    writeFileSync(join(ws, 'written-while-finished.png'), 'bytes', 'utf8')
    await sleep(90)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'written-while-finished.png'),
    ).toBeUndefined()

    await orch.reopen()
    await sleep(90)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'written-while-finished.png'),
    ).toBeUndefined()

    writeFileSync(join(ws, 'after-reopen.png'), 'reopened-bytes', 'utf8')
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((item) => item.target === 'after-reopen.png'),
      ).toBeDefined()
    })

    writeFileSync(join(ws, 'pending-before-close.png'), 'close-bytes', 'utf8')
    orch.close()
    await sleep(90)
    const afterCloseCount = orch.board.stageSnapshot().artifacts.length
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'pending-before-close.png'),
    ).toBeUndefined()
    expect(afterCloseCount).toBe(1)
  })

  it('ends an in-flight Stage scan on close without reading the next file or publishing late', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-stage-close-'))
    tempDirs.push(root)
    const workspaceRoot = join(root, 'ws')
    const dir = join(root, 'board')
    mkdirSync(workspaceRoot)
    const inputs = ['one.png', 'two.png']
    for (const name of inputs) writeFileSync(join(workspaceRoot, name), name)
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const visited: string[] = []
    vi.resetModules()
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof nodeFsPromises>()
      return {
        ...actual,
        stat: async (...args: Parameters<typeof actual.stat>) => {
          const path = String(args[0])
          if (path.startsWith(dir) && path.endsWith('.png')) {
            visited.push(path)
            entered.resolve()
            await resume.promise
          }
          return actual.stat(...args)
        },
      }
    })
    try {
      const { SwarmOrchestrator: IsolatedOrchestrator } = await import('@host/swarm')
      const orch = new IsolatedOrchestrator({
        dir,
        swarmId: 'stage-close',
        workspaceRoot,
        adapter: createMockAdapter().adapter,
      })
      orchestrators.push(orch)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const publish = vi.spyOn(orch.board, 'upsertStageArtifact')
      orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
      const adding = orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'artist',
        workspace: 'share',
        paths: inputs,
        brief: 'Inspect the images',
      })
      await entered.promise
      const path = orch.board.member('artist')!.workspace!.path
      expect(readdirSync(path).sort()).toEqual(inputs)
      expect(inputs.map((name) => join(path, name))).toContain(visited[0])
      orch.close()
      resume.resolve()
      await expect(adding).resolves.toMatchObject({ ok: false })
      await vi.runAllTimersAsync()
      expect(visited).toHaveLength(1)
      expect(publish).not.toHaveBeenCalled()
      expect(orch.board.stageSnapshot()).toMatchObject({ stageVersion: 0, artifacts: [] })
    } finally {
      resume.resolve()
      vi.useRealTimers()
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('keeps the first live file event when the asynchronous baseline also observes the write', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-stage-first-write-'))
    tempDirs.push(root)
    const ws = join(root, 'ws')
    mkdirSync(ws)
    writeFileSync(join(ws, 'untouched.png'), 'already present')
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const subscription = Promise.withResolvers<nodeFs.FSWatcher>()
    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof nodeFs>()
      return {
        ...actual,
        watch: (...args: Parameters<typeof actual.watch>) => {
          const watcher = actual.watch(...args)
          if (String(args[0]) === ws) subscription.resolve(watcher)
          return watcher
        },
      }
    })
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const actual = await importOriginal<typeof nodeFsPromises>()
      return {
        ...actual,
        readdir: async (...args: Parameters<typeof actual.readdir>) => {
          if (String(args[0]) === ws) {
            entered.resolve()
            await resume.promise
          }
          return actual.readdir(...args)
        },
      }
    })
    try {
      const { SwarmOrchestrator: IsolatedOrchestrator } = await import('@host/swarm')
      const orch = new IsolatedOrchestrator({
        dir: join(root, 'board'),
        swarmId: 'stage-first-write',
        workspaceRoot: ws,
        adapter: createMockAdapter().adapter,
        stageWatchDebounceMs: 30,
      })
      try {
        orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
        await entered.promise
        const watcher = await subscription.promise
        writeFileSync(join(ws, 'first.png'), 'live')
        watcher.emit('change', 'rename', 'first.png')
        resume.resolve()
        await vi.waitFor(() => {
          expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
            'first.png',
          ])
        })
        expect(orch.board.stageSnapshot().stageVersion).toBe(1)
        watcher.emit('change', 'change', 'first.png')
        writeFileSync(join(ws, 'second.png'), 'next')
        watcher.emit('change', 'rename', 'second.png')
        await vi.waitFor(() => {
          expect(
            orch.board
              .stageSnapshot()
              .artifacts.map((item) => item.target)
              .sort(),
          ).toEqual(['first.png', 'second.png'])
        })
        expect(orch.board.stageSnapshot().stageVersion).toBe(2)
      } finally {
        orch.close()
      }
    } finally {
      resume.resolve()
      vi.doUnmock('node:fs')
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  })

  it('uses 175ms default debounce when stageWatchDebounceMs is omitted', async () => {
    const { ws, orch } = setupOrch()
    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')

    writeFileSync(join(ws, 'default-debounce.png'), 'chunk-1', 'utf8')
    await sleep(70)
    expect(
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'default-debounce.png'),
    ).toBeUndefined()

    await vi.waitFor(
      () => {
        expect(
          orch.board
            .stageSnapshot()
            .artifacts.find((item) => item.target === 'default-debounce.png'),
        ).toBeDefined()
      },
      { timeout: 2000 },
    )
  })

  it('reconciles view.json reel.frames on initial activation and writeView with strict idempotency and security containment', async () => {
    const { root, ws, dir, orch, deliveries } = setupOrch({ stageWatchDebounceMs: 40 })

    const outsideSecret = join(root, 'secret-reel.png')
    writeFileSync(outsideSecret, 'outside-secret', 'utf8')
    mkdirSync(join(ws, 'shots'), { recursive: true })
    writeFileSync(join(ws, 'shots/boot.png'), 'boot-frame', 'utf8')
    writeFileSync(join(ws, 'shots/step2.svg'), '<svg>step2</svg>', 'utf8')
    symlinkSync(outsideSecret, join(ws, 'shots/escape.png'))
    symlinkSync(join(root, 'dangling-outside.png'), join(ws, 'shots/dangling.png'))

    mkdirSync(join(dir, 'swarm_view'), { recursive: true })
    writeFileSync(
      join(dir, 'swarm_view', 'view.json'),
      JSON.stringify({
        version: 1,
        as_of_seq: 0,
        updated_at: '2026-12-18T10:00:00.000Z',
        headline: 'Boot overview',
        phase: { label: 'Running', index: 1, total: 2 },
        goal: { title: 'Stage Reel', line: 'Reconcile reel frames' },
        running_summary: 'Initial view',
        threads: [],
        workstreams: [],
        attention: [],
        milestones: [],
        risks: [],
        reel: {
          frames: [
            { path: 'shots/boot.png', seq: 1, caption: 'Boot Screen' },
            { path: '../secret-reel.png', seq: 1, caption: 'Traversal' },
            { path: 'https://evil.example.com/x.png', seq: 1, caption: 'External' },
            { path: 'shots/escape.png', seq: 1, caption: 'Symlink Escape' },
            { path: 'shots/dangling.png', seq: 1, caption: 'Dangling Escape' },
          ],
        },
        now: {},
      }),
      'utf8',
    )

    orch.ensureCoordinator({ model: 'mock-fast' })

    const initialArtifacts = orch.board.stageSnapshot().artifacts
    expect(initialArtifacts).toHaveLength(1)
    expect(initialArtifacts[0]).toMatchObject({
      dedupeKey: 'inherit:shots/boot.png',
      target: 'shots/boot.png',
      title: 'Boot Screen',
      kind: 'image',
      revision: 1,
      seq: 1,
    })
    expect(orch.board.head).toBe(0)
    expect(existsSync(orch.board.boardFile)).toBe(false)
    expect(deliveries).toHaveLength(0)

    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'webgl',
      brief: 'Render scene',
      workspace: 'share',
      paths: ['shots/step2.svg'],
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Maintain view.json',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm_wait', { since: orch.board.head })

    const webglWs = orch.board.member('webgl')!.workspace!.path
    mkdirSync(join(webglWs, 'renders'), { recursive: true })
    writeFileSync(join(webglWs, 'renders/webgl-shot.png'), 'webgl-shot-bytes', 'utf8')
    const webglDone = await orch.executeTool('webgl', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator [checkpoint] captured frame',
    })

    const stageEvents: StageSnapshot[] = []
    const unsubStage = orch.board.onStageChange((snap) => stageEvents.push(snap))
    const headBeforeWriteView = orch.board.head
    const deliveriesBeforeWriteView = deliveries.length

    orch.writeView('narrator', {
      version: 1,
      as_of_seq: webglDone.seq,
      updated_at: '2026-12-18T10:01:00.000Z',
      headline: 'Updated overview',
      phase: { label: 'Running', index: 1, total: 2 },
      goal: { title: 'Stage Reel', line: 'Reconcile reel frames' },
      running_summary: 'Added new frames',
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      reel: {
        frames: [
          { path: 'shots/boot.png', seq: 1, caption: 'Boot Screen' },
          { path: 'shots/step2.svg', seq: webglDone.seq, caption: 'Step 2 Vector' },
          { path: 'renders/webgl-shot.png', seq: webglDone.seq, caption: 'WebGL Shot' },
          { path: 'http://localhost:5173/preview', seq: webglDone.seq, caption: 'Dev Preview' },
          { path: 'notes/readme.txt', seq: webglDone.seq, caption: 'Non-media' },
        ],
      },
      now: {},
    })

    const afterFirstWrite = orch.board.stageSnapshot().artifacts
    expect(afterFirstWrite).toHaveLength(4)
    expect(afterFirstWrite.find((a) => a.dedupeKey === 'inherit:shots/boot.png')?.revision).toBe(1)
    expect(
      afterFirstWrite.find((a) => a.dedupeKey === privateKey(orch, 'webgl', 'shots/step2.svg')),
    ).toMatchObject({
      kind: 'svg',
      title: 'Step 2 Vector',
      revision: 1,
    })
    expect(
      afterFirstWrite.find(
        (a) => a.dedupeKey === privateKey(orch, 'webgl', 'renders/webgl-shot.png'),
      ),
    ).toMatchObject({
      member: 'webgl',
      workspaceMode: 'share',
      kind: 'image',
      title: 'WebGL Shot',
      revision: 1,
    })
    expect(afterFirstWrite.find((a) => a.target === 'http://localhost:5173/preview')).toMatchObject(
      {
        kind: 'localhost',
        title: 'Dev Preview',
        revision: 1,
      },
    )

    const stageCountAfterFirstWrite = stageEvents.length

    orch.writeView('narrator', {
      version: 1,
      as_of_seq: webglDone.seq,
      updated_at: '2026-12-18T10:02:00.000Z',
      headline: 'Updated overview again',
      phase: { label: 'Running', index: 2, total: 2 },
      goal: { title: 'Stage Reel', line: 'Reconcile reel frames' },
      running_summary: 'Summary changed, reel unchanged',
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      reel: {
        frames: [
          { path: 'shots/boot.png', seq: 1, caption: 'Boot Screen' },
          { path: 'shots/step2.svg', seq: webglDone.seq, caption: 'Step 2 Vector' },
          { path: 'renders/webgl-shot.png', seq: webglDone.seq, caption: 'WebGL Shot' },
          { path: 'http://localhost:5173/preview', seq: webglDone.seq, caption: 'Dev Preview' },
        ],
      },
      now: {},
    })

    expect(orch.board.stageSnapshot().artifacts).toHaveLength(4)
    expect(orch.board.stageSnapshot().artifacts.every((a) => a.revision === 1)).toBe(true)
    expect(stageEvents).toHaveLength(stageCountAfterFirstWrite)
    expect(orch.board.head).toBe(headBeforeWriteView)
    expect(deliveries).toHaveLength(deliveriesBeforeWriteView)
    unsubStage()
  })

  it('reconciles valid targets from [done] posts idempotently while ignoring briefs, external URLs, escapes, and missing paths', async () => {
    const { root, ws, orch, deliveries } = setupOrch({ stageWatchDebounceMs: 40 })

    const outsideFile = join(root, 'secret.html')
    writeFileSync(outsideFile, '<html>secret</html>', 'utf8')
    mkdirSync(join(ws, 'renders'), { recursive: true })
    mkdirSync(join(ws, 'dist'), { recursive: true })
    mkdirSync(join(ws, 'reports'), { recursive: true })
    writeFileSync(join(ws, 'renders/brief-only.png'), 'brief-only', 'utf8')
    writeFileSync(join(ws, 'renders/coord-final.svg'), '<svg>final</svg>', 'utf8')
    writeFileSync(join(ws, 'dist/ignored-done.png'), 'ignored-dist', 'utf8')
    writeFileSync(join(ws, 'reports/summary.md'), '# Ignored MD', 'utf8')
    writeFileSync(join(ws, 'reports/metrics.csv'), 'a,b\n1,2\n', 'utf8')
    writeFileSync(join(ws, 'reports/spec.pdf'), '%PDF-1.4\n', 'utf8')
    symlinkSync(outsideFile, join(ws, 'renders/escape-root.html'))

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')

    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'Create renders/brief-only.png and post @coordinator [done] when ready.',
      workspace: 'share',
      paths: ['renders/brief-only.png'],
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm_wait', { since: orch.board.head })

    expect(orch.board.stageSnapshot().artifacts).toHaveLength(0)

    const artistWs = orch.board.member('artist')!.workspace!.path
    writeFileSync(join(ws, 'renders/other-root-only.png'), 'root-only', 'utf8')
    mkdirSync(join(artistWs, 'dist'), { recursive: true })
    mkdirSync(join(artistWs, 'renders'), { recursive: true })
    mkdirSync(join(artistWs, 'node_modules/pkg'), { recursive: true })
    writeFileSync(join(artistWs, 'dist/already.html'), '<canvas>v1</canvas>', 'utf8')
    writeFileSync(join(artistWs, 'renders/cited.png'), 'cited-png-bytes', 'utf8')
    writeFileSync(join(artistWs, 'dist/ignored-done.png'), 'ignored-dist', 'utf8')
    writeFileSync(join(artistWs, 'node_modules/pkg/ignored.png'), 'ignored-nm', 'utf8')
    symlinkSync(outsideFile, join(artistWs, 'renders/escape.html'))

    const stagedBefore = await orch.executeTool('artist', 'stage_artifact', {
      path: 'dist/already.html',
      title: 'Already Staged',
    })
    expect(stagedBefore.revision).toBe(1)

    const stageEvents: StageSnapshot[] = []
    const unsubStage = orch.board.onStageChange((snap) => stageEvents.push(snap))
    const deliveriesBeforePost = deliveries.length
    const headBeforePost = orch.board.head

    await orch.executeTool('artist', 'post_message', {
      to: [],
      text: [
        '[done] Built dist/already.html, `renders/cited.png`, and [Live App](http://127.0.0.1:4173/demo).',
        'Repeated renders/cited.png and ignored dist/ignored-done.png node_modules/pkg/ignored.png, rejected ../secret.html, /etc/passwd.png, renders/escape.html, renders/missing.png, https://evil.com/x.png, javascript:alert(1), data:text/html,hi, renders/other-root-only.png.',
      ].join(' '),
    })

    const afterArtistDone = orch.board.stageSnapshot().artifacts
    expect(afterArtistDone).toHaveLength(3)
    expect(
      afterArtistDone.find((a) => a.dedupeKey === privateKey(orch, 'artist', 'dist/already.html')),
    ).toMatchObject({
      revision: 1,
      title: 'Already Staged',
    })
    expect(
      afterArtistDone.find((a) => a.dedupeKey === privateKey(orch, 'artist', 'renders/cited.png')),
    ).toMatchObject({
      member: 'artist',
      workspaceMode: 'share',
      kind: 'image',
      revision: 1,
    })
    expect(
      afterArtistDone.find((a) => a.dedupeKey === 'share:@artist:http://127.0.0.1:4173/demo'),
    ).toMatchObject({
      member: 'artist',
      workspaceMode: 'share',
      kind: 'localhost',
      title: 'Live App',
      revision: 1,
    })
    expect(orch.board.head).toBe(headBeforePost + 1)
    expect(deliveries).toHaveLength(deliveriesBeforePost)

    const headBeforeCoordDone = orch.board.head
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] Final delivery at renders/coord-final.svg, reports/summary.md, reports/metrics.csv, reports/spec.pdf, dist/ignored-done.png and http://127.0.0.1:4173/demo.',
    })

    const afterCoordDone = orch.board.stageSnapshot().artifacts
    expect(afterCoordDone).toHaveLength(4)
    expect(
      afterCoordDone.find((a) => a.dedupeKey === 'inherit:renders/coord-final.svg'),
    ).toMatchObject({
      member: 'coordinator',
      workspaceMode: 'inherit',
      kind: 'svg',
      revision: 1,
    })
    expect(orch.board.head).toBe(headBeforeCoordDone + 1)
    expect(deliveries).toHaveLength(deliveriesBeforePost)
    expect(stageEvents.length).toBe(3)
    unsubStage()
  })

  it('reconciles @coordinator [done] worker posts and direct narrator disk view.json writes on turn end', async () => {
    const { ws, dir, orch, deliveries } = setupOrch({ stageWatchDebounceMs: 40 })

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'audio',
      brief: 'Produce audio clip',
      workspace: 'share',
      paths: ['.'],
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Maintain view.json',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm_wait', { since: orch.board.head })

    const audioWs = orch.board.member('audio')!.workspace!.path
    writeFileSync(join(audioWs, 'theme.mp3'), 'mp3-bytes', 'utf8')
    await orch.executeTool('audio', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator [done] Exported theme.mp3',
    })
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((a) => a.dedupeKey === privateKey(orch, 'audio', 'theme.mp3')),
    ).toMatchObject({
      member: 'audio',
      kind: 'audio',
      revision: 1,
    })

    const deliveriesBeforeNarratorTurn = deliveries.length
    orch.onTurnStart('narrator')
    mkdirSync(join(ws, 'reel'), { recursive: true })
    writeFileSync(join(ws, 'reel/summary.webp'), 'webp-bytes', 'utf8')
    mkdirSync(join(dir, 'swarm_view'), { recursive: true })
    writeFileSync(
      join(dir, 'swarm_view', 'view.json'),
      JSON.stringify({
        version: 1,
        as_of_seq: orch.board.head,
        updated_at: '2026-12-18T10:10:00.000Z',
        headline: 'Disk overview',
        phase: { label: 'Done', index: 2, total: 2 },
        goal: { title: 'Audio + Reel', line: 'Complete' },
        running_summary: 'Narrator wrote view.json directly to disk',
        threads: [],
        workstreams: [],
        attention: [],
        milestones: [],
        risks: [],
        reel: {
          frames: [
            { path: 'theme.mp3', seq: orch.board.head, caption: 'Theme Audio' },
            { path: 'reel/summary.webp', seq: 1, caption: 'Summary WebP' },
          ],
        },
        now: {},
      }),
      'utf8',
    )
    orch.onTurnEnd('narrator')

    const artifacts = orch.board.stageSnapshot().artifacts
    expect(artifacts).toHaveLength(2)
    expect(
      artifacts.find((a) => a.dedupeKey === privateKey(orch, 'audio', 'theme.mp3'))?.revision,
    ).toBe(1)
    expect(artifacts.find((a) => a.dedupeKey === 'inherit:reel/summary.webp')).toMatchObject({
      kind: 'image',
      title: 'Summary WebP',
      revision: 1,
    })
    expect(deliveries).toHaveLength(deliveriesBeforeNarratorTurn)
  })

  it('ignores docs, data, PDFs, Mermaid, and build caches during passive watch while accepting them via explicit stage_artifact', async () => {
    const { ws, orch } = setupOrch({ stageWatchDebounceMs: 40 })

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'docs',
      brief: 'Write explicit docs and data reports',
      workspace: 'inherit',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('docs')

    mkdirSync(join(ws, '.next/static'), { recursive: true })
    mkdirSync(join(ws, 'build'), { recursive: true })
    mkdirSync(join(ws, 'target/debug'), { recursive: true })
    mkdirSync(join(ws, 'reports'), { recursive: true })
    writeFileSync(join(ws, '.next/static/chunk.html'), '<html></html>', 'utf8')
    writeFileSync(join(ws, 'build/app.html'), '<html></html>', 'utf8')
    writeFileSync(join(ws, 'target/debug/chart.svg'), '<svg></svg>', 'utf8')
    writeFileSync(join(ws, 'reports/design.md'), '# Report\n\nBody', 'utf8')
    writeFileSync(join(ws, 'reports/metrics.csv'), 'k,v\na,1\n', 'utf8')
    writeFileSync(join(ws, 'reports/summary.json'), '{"ok":true}', 'utf8')
    writeFileSync(join(ws, 'reports/brief.pdf'), '%PDF-1.4\n', 'utf8')
    writeFileSync(join(ws, 'reports/flow.mmd'), 'graph TD\nA-->B\n', 'utf8')

    await sleep(90)
    expect(orch.board.stageSnapshot().artifacts).toHaveLength(0)

    await orch.executeTool('docs', 'stage_artifact', { path: 'reports/design.md', title: 'Design' })
    await orch.executeTool('docs', 'stage_artifact', { path: 'reports/metrics.csv', title: 'CSV' })
    await orch.executeTool('docs', 'stage_artifact', {
      path: 'reports/summary.json',
      title: 'JSON',
    })
    await orch.executeTool('docs', 'stage_artifact', { path: 'reports/brief.pdf', title: 'PDF' })
    await orch.executeTool('docs', 'stage_artifact', { path: 'reports/flow.mmd', title: 'Mermaid' })

    writeFileSync(join(ws, 'reports/model.obj'), 'v 0 0 0\n', 'utf8')
    writeFileSync(join(ws, 'reports/part.stl'), 'solid part\nendsolid part\n', 'utf8')
    await orch.executeTool('docs', 'stage_artifact', { path: 'reports/model.obj', title: 'OBJ' })
    await orch.executeTool('docs', 'stage_artifact', { path: 'reports/part.stl', title: 'STL' })

    expect(orch.board.stageSnapshot().artifacts.map((item) => [item.target, item.kind])).toEqual([
      ['reports/design.md', 'markdown'],
      ['reports/metrics.csv', 'data'],
      ['reports/summary.json', 'data'],
      ['reports/brief.pdf', 'pdf'],
      ['reports/flow.mmd', 'mermaid'],
      ['reports/model.obj', 'model3d'],
      ['reports/part.stl', 'model3d'],
    ])

    writeFileSync(join(ws, 'reports/unstaged.md'), '# Unstaged\n', 'utf8')
    writeFileSync(join(ws, 'reports/design.md'), '# Report v2\n\nUpdated body', 'utf8')
    writeFileSync(join(ws, 'reports/metrics.csv'), 'k,v\na,2\n', 'utf8')
    writeFileSync(join(ws, 'reports/summary.json'), '{"ok":true,"v":2}', 'utf8')
    writeFileSync(join(ws, 'reports/brief.pdf'), '%PDF-1.4\n%v2\n', 'utf8')
    writeFileSync(join(ws, 'reports/flow.mmd'), 'graph TD\nA-->B\nB-->C\n', 'utf8')

    await vi.waitFor(() => {
      const current = orch.board.stageSnapshot().artifacts
      expect(current.find((a) => a.target === 'reports/design.md')?.revision).toBe(2)
      expect(current.find((a) => a.target === 'reports/metrics.csv')?.revision).toBe(2)
      expect(current.find((a) => a.target === 'reports/summary.json')?.revision).toBe(2)
      expect(current.find((a) => a.target === 'reports/brief.pdf')?.revision).toBe(2)
      expect(current.find((a) => a.target === 'reports/flow.mmd')?.revision).toBe(2)
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'reports/unstaged.md'),
    ).toBeUndefined()
  })

  it('handles CJK punctuation, markdown wrappers, fenced code blocks, and same-batch deduplication in [done] posts and view.json', async () => {
    const { root, ws, orch } = setupOrch({ stageWatchDebounceMs: 40 })
    const outsideSecret = join(root, 'outside-secret.png')
    writeFileSync(outsideSecret, 'secret-outside-bytes', 'utf8')

    mkdirSync(join(ws, 'renders'), { recursive: true })
    writeFileSync(join(ws, 'renders/a.png'), 'a-bytes', 'utf8')
    writeFileSync(join(ws, 'renders/b.svg'), '<svg>b</svg>', 'utf8')
    writeFileSync(join(ws, 'renders/c.html'), '<p>c</p>', 'utf8')
    writeFileSync(join(ws, 'renders/fenced-only.png'), 'fenced-bytes', 'utf8')
    writeFileSync(join(ws, 'renders/tilde-only.svg'), '<svg>tilde</svg>', 'utf8')

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'Render outputs',
      workspace: 'share',
      paths: ['.'],
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Maintain view',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm_wait', { since: orch.board.head })

    const artistWs = orch.board.member('artist')!.workspace!.path
    mkdirSync(join(artistWs, 'renders'), { recursive: true })
    writeFileSync(join(artistWs, 'renders/a.png'), 'artist-a-bytes', 'utf8')
    writeFileSync(join(artistWs, 'renders/b.svg'), '<svg>artist-b</svg>', 'utf8')
    writeFileSync(join(artistWs, 'renders/c.html'), '<p>artist-c</p>', 'utf8')
    writeFileSync(join(artistWs, 'renders/fenced-only.png'), 'fenced-bytes', 'utf8')
    writeFileSync(join(artistWs, 'renders/tilde-only.svg'), '<svg>tilde</svg>', 'utf8')
    symlinkSync(outsideSecret, join(artistWs, 'renders/escape-diff.png'))

    await orch.executeTool('artist', 'post_message', {
      to: [],
      text: [
        '[done]：已生成**renders/a.png**、_renders/b.svg_，（renders/c.html）。',
        '```ts',
        'const preview = "renders/fenced-only.png"',
        '[Fake](renders/fenced-only.png)',
        '```',
        '~~~',
        'renders/tilde-only.svg',
        '~~~',
      ].join('\n'),
    })

    const afterDone = orch.board.stageSnapshot().artifacts
    expect(afterDone.some((a) => a.target === 'renders/a.png')).toBe(true)
    expect(afterDone.some((a) => a.target === 'renders/b.svg')).toBe(true)
    expect(afterDone.some((a) => a.target === 'renders/c.html')).toBe(true)
    expect(afterDone.some((a) => a.target === 'renders/fenced-only.png')).toBe(false)
    expect(afterDone.some((a) => a.target === 'renders/tilde-only.svg')).toBe(false)

    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done]：重复检查 http://127.0.0.1:4199/app 以及 http://127.0.0.1:4199/app。',
    })
    const localhostMatches = orch.board
      .stageSnapshot()
      .artifacts.filter((a) => a.target === 'http://127.0.0.1:4199/app')
    expect(localhostMatches).toHaveLength(1)

    orch.writeView('narrator', {
      version: 1,
      as_of_seq: orch.board.head,
      updated_at: '2026-12-18T11:00:00.000Z',
      headline: 'Batch + containment',
      phase: { label: 'Verify', index: 1, total: 1 },
      goal: { title: 'Reel checks', line: 'Ensure no duplicates and no escape read' },
      running_summary: 'Checking batch dedupe',
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      reel: {
        frames: [
          { path: 'renders/escape-diff.png', seq: 1, caption: 'Symlink Escape' },
          { path: 'renders/a.png', seq: 1, caption: 'Duplicate Batch Frame 1' },
          { path: 'renders/a.png', seq: 1, caption: 'Duplicate Batch Frame 2' },
        ],
      },
      now: {},
    })
    const afterReel = orch.board.stageSnapshot().artifacts
    expect(afterReel.some((a) => a.target === 'renders/escape-diff.png')).toBe(false)
    expect(afterReel.filter((a) => a.target === 'renders/a.png')).toHaveLength(1)
  })

  it('applies passive-only ignore rules while keeping explicit targets eligible for hot-reload', async () => {
    const { ws, orch } = setupOrch({ stageWatchDebounceMs: 40 })
    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'Stage explicit deliverables',
      workspace: 'inherit',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('artist')

    mkdirSync(join(ws, '.capture'), { recursive: true })
    mkdirSync(join(ws, 'tmp'), { recursive: true })
    mkdirSync(join(ws, 'TEMP'), { recursive: true })
    mkdirSync(join(ws, 'reference'), { recursive: true })
    mkdirSync(join(ws, 'References'), { recursive: true })
    mkdirSync(join(ws, 'download'), { recursive: true })
    mkdirSync(join(ws, 'Downloads'), { recursive: true })
    mkdirSync(join(ws, 'stage_placeholder_shots'), { recursive: true })
    mkdirSync(join(ws, 'stage_v1_tmp'), { recursive: true })
    mkdirSync(join(ws, 'renders'), { recursive: true })

    writeFileSync(join(ws, '.capture/explicit.png'), 'explicit-v1', 'utf8')
    writeFileSync(join(ws, '.capture/passive.png'), 'passive', 'utf8')
    writeFileSync(join(ws, '.hidden.png'), 'hidden', 'utf8')
    writeFileSync(join(ws, 'tmp/explicit.svg'), '<svg>v1</svg>', 'utf8')
    writeFileSync(join(ws, 'tmp/scratch.png'), 'scratch', 'utf8')
    writeFileSync(join(ws, 'TEMP/scratch2.png'), 'scratch2', 'utf8')
    writeFileSync(join(ws, 'reference/mood.png'), 'mood', 'utf8')
    writeFileSync(join(ws, 'References/ref.png'), 'ref', 'utf8')
    writeFileSync(join(ws, 'download/input.png'), 'input', 'utf8')
    writeFileSync(join(ws, 'Downloads/input2.png'), 'input2', 'utf8')
    writeFileSync(join(ws, 'stage_placeholder_shots/01.png'), 'placeholder-dir', 'utf8')
    writeFileSync(join(ws, 'stage_v1_tmp/01.png'), 'tmp-suffix-dir', 'utf8')
    writeFileSync(join(ws, 'renders/mock-PLACEHOLDER.png'), 'placeholder', 'utf8')
    writeFileSync(join(ws, 'renders/bad-Corrupt.png'), 'corrupt', 'utf8')
    writeFileSync(join(ws, 'renders/valid.png'), 'valid', 'utf8')

    await orch.executeTool('artist', 'stage_artifact', {
      path: '.capture/explicit.png',
      title: 'Capture Hero',
    })
    await orch.executeTool('artist', 'stage_artifact', {
      path: 'tmp/explicit.svg',
      title: 'Tmp Vector',
    })

    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((a) => a.target === 'renders/valid.png'),
      ).toBeDefined()
    })
    await sleep(80)

    const targets = orch.board.stageSnapshot().artifacts.map((a) => a.target)
    expect(targets).toContain('.capture/explicit.png')
    expect(targets).toContain('tmp/explicit.svg')
    expect(targets).toContain('renders/valid.png')
    for (const ignored of [
      '.capture/passive.png',
      '.hidden.png',
      'tmp/scratch.png',
      'TEMP/scratch2.png',
      'reference/mood.png',
      'References/ref.png',
      'download/input.png',
      'Downloads/input2.png',
      'stage_placeholder_shots/01.png',
      'stage_v1_tmp/01.png',
      'renders/mock-PLACEHOLDER.png',
      'renders/bad-Corrupt.png',
    ]) {
      expect(targets).not.toContain(ignored)
    }

    writeFileSync(join(ws, '.capture/explicit.png'), 'explicit-v2-updated', 'utf8')
    writeFileSync(join(ws, 'tmp/explicit.svg'), '<svg>v2-updated</svg>', 'utf8')
    await vi.waitFor(() => {
      const cap = orch.board
        .stageSnapshot()
        .artifacts.find((a) => a.target === '.capture/explicit.png')
      const tmp = orch.board.stageSnapshot().artifacts.find((a) => a.target === 'tmp/explicit.svg')
      expect(cap?.revision).toBe(2)
      expect(tmp?.revision).toBe(2)
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === '.capture/explicit.png'),
    ).toMatchObject({ source: 'refresh', explicit: true })
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'tmp/explicit.svg'),
    ).toMatchObject({ source: 'refresh', explicit: true })
  })

  it('skips passive discovery while all members are idle and ignores non-explicit entries when seeding explicitTargets', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-stage-seed-'))
    tempDirs.push(root)
    const ws = join(root, 'ws')
    const dir = join(root, 'swarm-data')
    mkdirSync(join(ws, 'tmp'), { recursive: true })
    mkdirSync(join(ws, 'renders'), { recursive: true })
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(ws, 'tmp/seeded-discovery.png'), 'v1-disc', 'utf8')
    writeFileSync(join(ws, 'renders/seeded-discovery.png'), 'v1-disc', 'utf8')
    writeFileSync(
      join(dir, 'stage.json'),
      JSON.stringify({
        version: 1,
        artifacts: [
          {
            id: 'art-disc-seed',
            source: 'discovery',
            dedupeKey: 'inherit:tmp/seeded-discovery.png',
            member: 'worker',
            workspaceMode: 'inherit',
            target: 'tmp/seeded-discovery.png',
            title: 'Seeded Discovery',
            kind: 'image',
            revision: 1,
            seq: 0,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'art-disc-valid',
            source: 'discovery',
            dedupeKey: 'inherit:renders/seeded-discovery.png',
            member: 'worker',
            workspaceMode: 'inherit',
            target: 'renders/seeded-discovery.png',
            title: 'Seeded Valid',
            kind: 'image',
            revision: 1,
            seq: 0,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
        ],
      }),
      'utf8',
    )

    const { orch } = setupOrch({ workspaceRoot: ws, dir, stageWatchDebounceMs: 40 })
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'tmp/seeded-discovery.png'),
    ).toBeUndefined()
    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'Stage explicit deliverable',
      workspace: 'inherit',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('artist')
    writeFileSync(join(ws, 'explicit-idle.html'), '<h1>v1</h1>', 'utf8')
    await orch.executeTool('artist', 'stage_artifact', {
      path: 'explicit-idle.html',
      title: 'Idle Explicit',
    })
    await orch.executeTool('artist', 'swarm_wait', { since: orch.board.head })
    expect(orch.board.member('coordinator')?.status).toBe('waiting')
    expect(orch.board.member('artist')?.status).toBe('waiting')

    writeFileSync(join(ws, 'sibling-noise.png'), 'noise-v1', 'utf8')
    writeFileSync(join(ws, 'tmp/seeded-discovery.png'), 'v2-should-not-bypass', 'utf8')
    writeFileSync(join(ws, 'renders/seeded-discovery.png'), 'v2-should-not-bypass', 'utf8')
    await sleep(100)

    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'sibling-noise.png'),
    ).toBeUndefined()
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'tmp/seeded-discovery.png'),
    ).toBeUndefined()
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'renders/seeded-discovery.png')
        ?.revision,
    ).toBe(1)

    writeFileSync(join(ws, 'explicit-idle.html'), '<h1>v2-while-idle</h1>', 'utf8')
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((a) => a.target === 'explicit-idle.html')
          ?.revision,
      ).toBe(2)
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'explicit-idle.html'),
    ).toMatchObject({ source: 'refresh', explicit: true })

    orch.onTurnStart('artist')
    await sleep(100)
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'sibling-noise.png'),
    ).toBeUndefined()
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'tmp/seeded-discovery.png'),
    ).toBeUndefined()
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'renders/seeded-discovery.png')
        ?.revision,
    ).toBe(1)

    writeFileSync(join(ws, 'active-render.png'), 'active-bytes', 'utf8')
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((a) => a.target === 'active-render.png'),
      ).toBeDefined()
    })
  })

  it('removes missing explicit inherit artifacts on deletion and ignores cache directories passively', async () => {
    const { ws, orch } = setupOrch({ stageWatchDebounceMs: 35 })
    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'Stage final deliverable',
      workspace: 'inherit',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('artist')

    mkdirSync(join(ws, 'deliverables'), { recursive: true })
    mkdirSync(join(ws, '参考小说/原文摘存/截图缓存/上朝第一天吃瓜'), { recursive: true })
    mkdirSync(join(ws, 'cache'), { recursive: true })
    const filePath = join(ws, 'deliverables/final.png')
    writeFileSync(filePath, 'final-v1', 'utf8')
    const staged = await orch.executeTool('artist', 'stage_artifact', {
      path: 'deliverables/final.png',
      title: 'Final Render',
    })
    writeFileSync(
      join(ws, '参考小说/原文摘存/截图缓存/上朝第一天吃瓜/第005章_12.webp'),
      'ocr-temp',
      'utf8',
    )
    writeFileSync(join(ws, 'cache/preview.png'), 'cache-temp', 'utf8')
    await sleep(100)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find(
          (a) => a.target.includes('第005章_12.webp') || a.target === 'cache/preview.png',
        ),
    ).toBeUndefined()

    const explicitCache = await orch.executeTool('artist', 'stage_artifact', {
      path: 'cache/preview.png',
      title: 'Explicit Cache',
    })
    expect(explicitCache.ok).toBe(true)

    const versionBeforeDelete = orch.board.stageSnapshot().stageVersion ?? 0
    rmSync(filePath, { force: true })
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((a) => a.id === staged.artifactId),
      ).toBeUndefined()
      expect(orch.board.stageSnapshot().stageVersion ?? 0).toBeGreaterThan(versionBeforeDelete)
    })

    writeFileSync(filePath, 'final-v2', 'utf8')
    await vi.waitFor(() => {
      const recreated = orch.board
        .stageSnapshot()
        .artifacts.find((a) => a.target === 'deliverables/final.png')
      expect(recreated).toBeDefined()
      expect(recreated?.fileMissing).toBeUndefined()
      expect(recreated?.explicit).toBeUndefined()
    })
  })

  it('marks Narrator reel frames explicit and promotes matching non-explicit discovery entries cleanly', async () => {
    const { ws, orch } = setupOrch({ stageWatchDebounceMs: 40 })
    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker',
      brief: 'Create passive render',
      workspace: 'inherit',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Curate overview',
    })
    await orch.settleAfterTurn('coordinator')

    mkdirSync(join(ws, 'renders'), { recursive: true })
    writeFileSync(join(ws, 'renders/passive-first.png'), 'passive-bytes', 'utf8')
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((a) => a.target === 'renders/passive-first.png'),
      ).toBeDefined()
    })
    writeFileSync(join(ws, 'renders/new-reel.png'), 'reel-bytes', 'utf8')

    const beforePromote = orch.board
      .stageSnapshot()
      .artifacts.find((a) => a.target === 'renders/passive-first.png')!
    expect(beforePromote.explicit).toBeUndefined()

    orch.writeView('narrator', {
      version: 1,
      as_of_seq: orch.board.head,
      updated_at: '2026-12-19T12:00:00.000Z',
      headline: 'Curated reel',
      phase: { label: 'Run', index: 1, total: 1 },
      goal: { title: 'Reel', line: 'Promote discoveries' },
      running_summary: 'Promoting',
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      reel: {
        frames: [
          { path: 'renders/passive-first.png', seq: 1, caption: 'Promoted Frame' },
          { path: 'renders/passive-first.png', seq: 1, caption: 'Duplicate Frame' },
          { path: 'renders/new-reel.png', seq: 1, caption: 'New Curated Frame' },
        ],
      },
      now: {},
    })

    const artifacts = orch.board.stageSnapshot().artifacts
    expect(artifacts.filter((a) => a.target === 'renders/passive-first.png')).toHaveLength(1)
    expect(artifacts.find((a) => a.target === 'renders/passive-first.png')).toMatchObject({
      id: beforePromote.id,
      member: beforePromote.member,
      revision: beforePromote.revision,
      explicit: true,
    })
    expect(artifacts.find((a) => a.target === 'renders/new-reel.png')).toMatchObject({
      explicit: true,
      title: 'New Curated Frame',
    })

    const stageEvents: StageSnapshot[] = []
    const unsub = orch.board.onStageChange((snap) => stageEvents.push(snap))
    orch.writeView('narrator', {
      version: 1,
      as_of_seq: orch.board.head,
      updated_at: '2026-12-19T12:01:00.000Z',
      headline: 'Curated reel repeat',
      phase: { label: 'Run', index: 1, total: 1 },
      goal: { title: 'Reel', line: 'Promote discoveries' },
      running_summary: 'Idempotent',
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      reel: {
        frames: [
          { path: 'renders/passive-first.png', seq: 1, caption: 'Promoted Frame' },
          { path: 'renders/new-reel.png', seq: 1, caption: 'New Curated Frame' },
        ],
      },
      now: {},
    })
    expect(stageEvents).toHaveLength(0)
    unsub()

    rmSync(join(ws, 'renders/passive-first.png'), { force: true })
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((a) => a.target === 'renders/passive-first.png'),
      ).toBeUndefined()
    })

    orch.writeView('narrator', {
      version: 1,
      as_of_seq: orch.board.head,
      updated_at: '2026-12-19T12:02:00.000Z',
      headline: 'Missing reel frame omitted',
      phase: { label: 'Run', index: 1, total: 1 },
      goal: { title: 'Reel', line: 'Skip missing files' },
      running_summary: 'No missing backfill',
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      reel: {
        frames: [
          { path: 'renders/does-not-exist.png', seq: 1, caption: 'Deleted Frame' },
          { path: 'renders/new-reel.png', seq: 1, caption: 'Existing Frame' },
        ],
      },
      now: {},
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.target === 'renders/does-not-exist.png'),
    ).toBeUndefined()
  })

  it('promotes only unambiguous live private artifacts when reel frames cite a coordinator post', async () => {
    const { ws, orch } = setupOrch({ stageWatchDebounceMs: 40 })
    mkdirSync(join(ws, 'renders'), { recursive: true })
    writeFileSync(join(ws, 'renders/hero.png'), 'same-hero-bytes', 'utf8')
    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'Render in share workspace',
      workspace: 'share',
      paths: ['.'],
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'narrator',
      brief: 'Curate overview',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coordinator')
    const coordPost = await orch.executeTool('coordinator', 'post_message', {
      to: ['@artist'],
      text: '@artist Start rendering renders/hero.png and renders/moved.png.',
    })
    await orch.settleAfterTurn('coordinator')

    const artistWs = orch.board.member('artist')!.workspace!.path
    mkdirSync(join(artistWs, 'renders'), { recursive: true })
    writeFileSync(join(artistWs, 'renders/hero.png'), 'same-hero-bytes', 'utf8')
    writeFileSync(join(artistWs, 'renders/moved.png'), 'moved-bytes', 'utf8')
    writeFileSync(join(artistWs, 'renders/solo.png'), 'solo-bytes', 'utf8')

    await vi.waitFor(() => {
      const items = orch.board.stageSnapshot().artifacts
      expect(
        items.some((a) => a.dedupeKey === privateKey(orch, 'artist', 'renders/hero.png')),
      ).toBe(true)
      expect(
        items.some((a) => a.dedupeKey === privateKey(orch, 'artist', 'renders/moved.png')),
      ).toBe(true)
      expect(
        items.some((a) => a.dedupeKey === privateKey(orch, 'artist', 'renders/solo.png')),
      ).toBe(true)
    })

    const heroBefore = orch.board
      .stageSnapshot()
      .artifacts.find((a) => a.dedupeKey === privateKey(orch, 'artist', 'renders/hero.png'))!
    const movedBefore = orch.board
      .stageSnapshot()
      .artifacts.find((a) => a.dedupeKey === privateKey(orch, 'artist', 'renders/moved.png'))!
    const soloBefore = orch.board
      .stageSnapshot()
      .artifacts.find((a) => a.target === 'renders/solo.png')!
    expect(soloBefore.explicit).toBeUndefined()
    expect(heroBefore.explicit).toBeUndefined()
    expect(movedBefore.explicit).toBeUndefined()

    rmSync(join(artistWs, 'renders/moved.png'), { force: true })

    orch.writeView('narrator', {
      version: 1,
      as_of_seq: orch.board.head,
      updated_at: '2026-12-19T14:00:00.000Z',
      headline: 'Cross-key promotion',
      phase: { label: 'Review', index: 1, total: 1 },
      goal: { title: 'Reel', line: 'Promote share discovery' },
      running_summary: 'Promoting across dedupeKey',
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      reel: {
        frames: [
          { path: 'renders/hero.png', seq: coordPost.seq, caption: 'Hero Pick' },
          { path: 'renders/moved.png', seq: coordPost.seq, caption: 'Moved Pick' },
          { path: 'renders/solo.png', seq: coordPost.seq, caption: 'Solo Pick' },
        ],
      },
      now: {},
    })

    const after = orch.board.stageSnapshot().artifacts
    expect(after.filter((a) => a.target === 'renders/hero.png')).toHaveLength(1)
    expect(after.find((a) => a.target === 'renders/hero.png')).toMatchObject({
      id: heroBefore.id,
      dedupeKey: privateKey(orch, 'artist', 'renders/hero.png'),
      member: 'artist',
      workspaceMode: 'share',
      revision: heroBefore.revision,
    })
    expect(after.find((a) => a.id === heroBefore.id)?.explicit).toBeUndefined()
    expect(after.find((a) => a.id === soloBefore.id)).toMatchObject({
      revision: soloBefore.revision,
      explicit: true,
    })
    expect(after.find((a) => a.target === 'renders/moved.png')?.explicit).toBeUndefined()
    await vi.waitFor(() => {
      expect(
        orch.board.stageSnapshot().artifacts.find((a) => a.target === 'renders/moved.png'),
      ).toBeUndefined()
    })
  })

  it('removes artifacts deleted inside a live isolated share workspace', async () => {
    const { orch } = setupOrch({ stageWatchDebounceMs: 35 })
    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'Stage file in share workspace',
      workspace: 'share',
      paths: ['.'],
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('artist')
    const artistWs = orch.board.member('artist')!.workspace!.path
    mkdirSync(join(artistWs, 'renders'), { recursive: true })
    const filePath = join(artistWs, 'renders/share-temp.png')
    writeFileSync(filePath, 'share-v1', 'utf8')
    const staged = await orch.executeTool('artist', 'stage_artifact', {
      path: 'renders/share-temp.png',
      title: 'Share Temp',
    })
    expect(orch.board.stageSnapshot().artifacts.some((a) => a.id === staged.artifactId)).toBe(true)
    rmSync(filePath, { force: true })
    await vi.waitFor(() => {
      expect(orch.board.stageSnapshot().artifacts.some((a) => a.id === staged.artifactId)).toBe(
        false,
      )
    })
  })

  async function setupStageScenario(workspace: 'inherit' | 'share' | 'branch' = 'inherit') {
    const { orch, ws, dir } = setupOrch({
      stageWatchDebounceMs: 120,
      initGit: workspace !== 'inherit',
    })
    orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'draw',
      workspace,
      ...(workspace === 'share' ? { paths: ['.'] } : {}),
    })
    orch.onTurnEnd('coordinator')
    orch.onTurnStart('coordinator')
    const file = join(orch.board.member('artist')!.workspace!.path, 'hero.png')
    writeFileSync(file, 'hero', 'utf8')
    await orch.executeTool('artist', 'stage_artifact', { path: 'hero.png', title: 'Hero Title' })
    expect(orch.board.stageSnapshot().artifacts).toHaveLength(1)
    const finish = () =>
      orch.executeTool('coordinator', 'post_message', { to: [], text: '[done] close' })
    return { orch, ws, dir, file, finish }
  }

  it('propagates deletions within the debounce window on finish without resurrecting or double-bumping on reopen', async () => {
    const { orch, dir, file, finish } = await setupStageScenario()
    const events: StageSnapshot[] = []
    const unsub = orch.board.onStageChange((snapshot) => events.push(snapshot))
    try {
      rmSync(file)
      await finish()
      const closed = orch.board.stageSnapshot()
      expect(closed.artifacts).toEqual([])
      expect(closed.stageVersion).toBe(2)
      expect(events.at(-1)?.artifacts).toEqual([])
      expect(events).toHaveLength(1)
      const persisted = JSON.parse(readFileSync(join(dir, 'stage.json'), 'utf8')) as {
        readonly stageVersion: number
        readonly artifacts: readonly unknown[]
      }
      expect(persisted).toEqual({ version: 1, stageVersion: 2, artifacts: [] })

      await orch.reopen()
      await sleep(180)
      const reopened = orch.board.stageSnapshot()
      expect(reopened.artifacts).toEqual([])
      expect(reopened.stageVersion).toBe(2)
      expect(events).toHaveLength(1)
    } finally {
      unsub()
    }
  })

  it('removes files deleted while closed on reopen while preserving surviving sibling metadata and localhost previews', async () => {
    const { orch, ws, file, finish } = await setupStageScenario()
    const siblingPath = join(ws, 'sibling.png')
    writeFileSync(siblingPath, 'sibling-bytes', 'utf8')
    await orch.executeTool('artist', 'stage_artifact', {
      path: 'sibling.png',
      title: 'Sibling Title',
    })
    await orch.executeTool('artist', 'stage_artifact', {
      url: 'http://localhost:4173',
      title: 'Local Preview',
    })
    const before = orch.board.stageSnapshot()
    const versionBefore = before.stageVersion ?? 0
    const siblingBefore = before.artifacts.find((item) => item.target === 'sibling.png')!
    const localBefore = before.artifacts.find((item) => item.kind === 'localhost')!
    const events: StageSnapshot[] = []
    const unsub = orch.board.onStageChange((snapshot) => events.push(snapshot))
    try {
      await finish()
      expect(orch.board.stageSnapshot().stageVersion).toBe(versionBefore)
      expect(events).toHaveLength(0)

      rmSync(file)
      await orch.reopen()
      const reopened = orch.board.stageSnapshot()
      expect(reopened.stageVersion).toBe(versionBefore + 1)
      expect(events).toHaveLength(1)
      expect(reopened.artifacts.find((item) => item.target === 'hero.png')).toBeUndefined()
      expect(reopened.artifacts.find((item) => item.id === siblingBefore.id)).toMatchObject({
        id: siblingBefore.id,
        member: siblingBefore.member,
        title: 'Sibling Title',
        explicit: true,
        revision: siblingBefore.revision,
      })
      expect(reopened.artifacts.find((item) => item.id === localBefore.id)).toMatchObject({
        id: localBefore.id,
        kind: 'localhost',
        target: localBefore.target,
        title: 'Local Preview',
      })

      orch.onTurnStart('coordinator')
      await orch.executeTool('coordinator', 'post_message', {
        to: ['@artist'],
        text: '@artist Final sign-off.',
      })
      await orch.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] unchanged close',
      })
      expect(orch.board.stageSnapshot().stageVersion).toBe(reopened.stageVersion)
      expect(events).toHaveLength(1)
    } finally {
      unsub()
    }
  })

  it('retains the primary artifact when deleting a duplicate copy in a same-kind workspace via flush and directory scan and isolates members and modes', async () => {
    const { orch, file } = await setupStageScenario('share')
    const primary = orch.board.member('artist')!.workspace!
    const copy = { memberName: 'artist-extra', kind: 'share' as const, paths: ['.'] }
    const second = await orch.workspaces.create(copy)
    const branchCopy = await orch.workspaces.create({
      memberName: 'artist-branch',
      kind: 'branch',
    })
    orch.board.updateMemberMetadata('artist', { workspaces: [primary, second, branchCopy] })

    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'baker',
      brief: 'bake',
      workspace: 'share',
      paths: ['.'],
    })
    const bakerWs = orch.board.member('baker')!.workspace!

    const primaryDir = join(primary.path, 'renders')
    const secondDir = join(second.path, 'renders')
    mkdirSync(primaryDir, { recursive: true })
    mkdirSync(secondDir, { recursive: true })
    mkdirSync(join(branchCopy.path, 'renders'), { recursive: true })
    mkdirSync(join(bakerWs.path, 'renders'), { recursive: true })

    const primaryShot = join(primaryDir, 'shot.png')
    const duplicateHero = join(second.path, 'hero.png')
    const duplicateShot = join(secondDir, 'shot.png')
    const branchShot = join(branchCopy.path, 'renders', 'shot.png')
    const bakerShot = join(bakerWs.path, 'renders', 'shot.png')

    writeFileSync(primaryShot, 'primary-shot', 'utf8')
    writeFileSync(duplicateHero, 'second-hero', 'utf8')
    writeFileSync(duplicateShot, 'second-shot', 'utf8')
    writeFileSync(branchShot, 'branch-shot', 'utf8')
    writeFileSync(bakerShot, 'baker-shot', 'utf8')

    await orch.executeTool('artist', 'stage_artifact', {
      path: primaryShot,
      title: 'Artist Shot',
    })
    await orch.executeTool('baker', 'stage_artifact', {
      path: 'renders/shot.png',
      title: 'Baker Shot',
    })
    orch.onTurnStart('artist')
    const probePath = join(second.path, 'probe.png')
    writeFileSync(probePath, 'probe', 'utf8')
    await vi.waitFor(() => {
      expect(
        orch.board
          .stageSnapshot()
          .artifacts.some((item) => item.dedupeKey === privateKey(orch, 'artist', 'probe.png', 1)),
      ).toBe(true)
    })

    const heroBefore = orch.board
      .stageSnapshot()
      .artifacts.find((item) => item.dedupeKey === privateKey(orch, 'artist', 'hero.png'))!
    const shotBefore = orch.board
      .stageSnapshot()
      .artifacts.find((item) => item.dedupeKey === privateKey(orch, 'artist', 'renders/shot.png'))!
    const bakerBefore = orch.board
      .stageSnapshot()
      .artifacts.find((item) => item.dedupeKey === privateKey(orch, 'baker', 'renders/shot.png'))!
    const versionBeforeDeletes = orch.board.stageSnapshot().stageVersion ?? 0

    rmSync(duplicateHero)
    const afterHeroMarker = join(second.path, 'after-hero.png')
    writeFileSync(afterHeroMarker, 'marker-1', 'utf8')
    await vi.waitFor(() => {
      expect(
        orch.board
          .stageSnapshot()
          .artifacts.some(
            (item) => item.dedupeKey === privateKey(orch, 'artist', 'after-hero.png', 1),
          ),
      ).toBe(true)
    })
    expect(existsSync(file)).toBe(true)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.dedupeKey === privateKey(orch, 'artist', 'hero.png')),
    ).toMatchObject({
      id: heroBefore.id,
      explicit: true,
      revision: heroBefore.revision,
    })

    rmSync(secondDir, { recursive: true, force: true })
    const afterScanMarker = join(second.path, 'after-scan.png')
    writeFileSync(afterScanMarker, 'marker-2', 'utf8')
    await vi.waitFor(() => {
      expect(
        orch.board
          .stageSnapshot()
          .artifacts.some(
            (item) => item.dedupeKey === privateKey(orch, 'artist', 'after-scan.png', 1),
          ),
      ).toBe(true)
    })
    expect(existsSync(primaryShot)).toBe(true)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find(
          (item) => item.dedupeKey === privateKey(orch, 'artist', 'renders/shot.png'),
        ),
    ).toMatchObject({
      id: shotBefore.id,
      explicit: true,
      revision: shotBefore.revision,
    })

    const versionBeforeFinal = orch.board.stageSnapshot().stageVersion ?? 0
    rmSync(primaryShot)
    await vi.waitFor(() => {
      expect(
        orch.board
          .stageSnapshot()
          .artifacts.find(
            (item) => item.dedupeKey === privateKey(orch, 'artist', 'renders/shot.png'),
          ),
      ).toBeUndefined()
      expect(orch.board.stageSnapshot().stageVersion).toBe(versionBeforeFinal + 1)
    })
    expect(versionBeforeFinal).toBeGreaterThan(versionBeforeDeletes)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.dedupeKey === privateKey(orch, 'baker', 'renders/shot.png'))
        ?.id,
    ).toBe(bakerBefore.id)

    orch.board.updateMemberMetadata('artist', { workspaces: [primary] })
    const artistOnlyBranch = await orch.workspaces.create({
      memberName: 'artist-mode',
      kind: 'branch',
    })
    mkdirSync(join(artistOnlyBranch.path, 'renders'), { recursive: true })
    writeFileSync(join(artistOnlyBranch.path, 'renders', 'mode.png'), 'branch-mode', 'utf8')
    orch.board.updateMemberMetadata('artist', { workspaces: [artistOnlyBranch] })
    const modeShare = orch.board.upsertStageArtifact({
      member: 'artist',
      workspaceMode: 'share',
      dedupeKey: 'share:@artist:renders/mode.png',
      target: 'renders/mode.png',
      kind: 'image',
    })
    expect(orch.board.handleStageTargetMissing(modeShare.artifact.dedupeKey)).toBe(true)
    expect(orch.board.stageArtifact(modeShare.artifact.id)).toBeNull()

    const modeShareRefresh = orch.board.upsertStageArtifact({
      member: 'artist',
      workspaceMode: 'share',
      dedupeKey: 'share:@artist:renders/mode.png',
      target: 'renders/mode.png',
      kind: 'image',
    })
    expect(orch.board.refreshStageReleaseState()).toBe(true)
    expect(orch.board.stageArtifact(modeShareRefresh.artifact.id)).toBeNull()
  })

  it('omits deleted files in retained share and branch workspaces on read-only load and subsequent reads without mutating disk', async () => {
    const { orch, ws, dir, file: shareKept, finish } = await setupStageScenario('share')
    const shareWs = orch.board.member('artist')!.workspace!.path
    const shareDeleted = join(shareWs, 'deleted.png')
    writeFileSync(shareDeleted, 'share-deleted', 'utf8')
    const shareDeletedStaged = await orch.executeTool('artist', 'stage_artifact', {
      path: 'deleted.png',
      title: 'Share Deleted',
    })

    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'brancher',
      brief: 'branch work',
      workspace: 'branch',
    })
    const branchWs = orch.board.member('brancher')!.workspace!.path
    const branchKept = join(branchWs, 'branch-kept.png')
    const branchDeleted = join(branchWs, 'branch-deleted.png')
    writeFileSync(branchKept, 'branch-kept', 'utf8')
    writeFileSync(branchDeleted, 'branch-deleted', 'utf8')
    const branchKeptStaged = await orch.executeTool('brancher', 'stage_artifact', {
      path: 'branch-kept.png',
      title: 'Branch Kept',
    })
    const branchDeletedStaged = await orch.executeTool('brancher', 'stage_artifact', {
      path: 'branch-deleted.png',
      title: 'Branch Deleted',
    })

    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'merger',
      brief: 'merged work',
      workspace: 'share',
      paths: ['.'],
    })
    const mergerWs = orch.board.member('merger')!.workspace!.path
    writeFileSync(join(mergerWs, 'merged.png'), 'merged-bytes', 'utf8')
    writeFileSync(join(ws, 'merged.png'), 'merged-bytes', 'utf8')
    const mergedStaged = await orch.executeTool('merger', 'stage_artifact', {
      path: 'merged.png',
      title: 'Merged',
    })
    orch.board.transitionMember('merger', { type: 'kill' })
    rmSync(mergerWs, { recursive: true, force: true })

    orch.board.addMember({
      name: 'legacy',
      role: 'worker',
      conversation_id: 'conv-legacy',
      status: 'waiting',
    })
    const legacyStaged = orch.board.upsertStageArtifact({
      member: 'legacy',
      workspaceMode: 'share',
      dedupeKey: 'share:@legacy:legacy.png',
      target: 'legacy.png',
      kind: 'image',
    })

    await finish()
    orch.close()
    rmSync(shareDeleted)
    rmSync(branchDeleted)

    const stageBytes = readFileSync(join(dir, 'stage.json'), 'utf8')
    const membersBytes = readFileSync(join(dir, 'members.json'), 'utf8')
    const runtimeBytes = readFileSync(join(dir, 'runtime.json'), 'utf8')

    const { Board } = await import('@host/board')
    const cold = new Board({ dir, swarmId: 'stage-discovery-test', readOnly: true })
    try {
      const initialTargets = cold
        .stageSnapshot()
        .artifacts.map((artifact) => artifact.dedupeKey)
        .sort()
      expect(initialTargets).toEqual(
        [
          privateKey(orch, 'brancher', 'branch-kept.png'),
          privateKey(orch, 'artist', 'hero.png'),
        ].sort(),
      )
      expect(cold.stageArtifact(shareDeletedStaged.artifactId!)).toBeNull()
      expect(cold.stageArtifact(branchDeletedStaged.artifactId!)).toBeNull()
      expect(cold.stageArtifact(branchKeptStaged.artifactId!)?.target).toBe('branch-kept.png')
      expect(cold.stageArtifact(mergedStaged.artifactId!)).toBeNull()
      expect(cold.stageArtifact(legacyStaged.artifact.id)).toBeNull()

      rmSync(shareKept)
      rmSync(branchKept)
      expect(
        cold
          .stageSnapshot()
          .artifacts.map((artifact) => artifact.dedupeKey)
          .sort(),
      ).toEqual([])
      expect(cold.stageArtifact(branchKeptStaged.artifactId!)).toBeNull()
      expect(readFileSync(join(dir, 'stage.json'), 'utf8')).toBe(stageBytes)
      expect(readFileSync(join(dir, 'members.json'), 'utf8')).toBe(membersBytes)
      expect(readFileSync(join(dir, 'runtime.json'), 'utf8')).toBe(runtimeBytes)
    } finally {
      cold.close()
    }
  })

  it('rejects a directory replacing a staged file on refresh, read-only load, and missing report, and allows re-staging a regular file', async () => {
    const { orch, dir, file } = await setupStageScenario()
    const stagedId = orch.board.stageSnapshot().artifacts[0]!.id
    const versionBefore = orch.board.stageSnapshot().stageVersion ?? 0
    const stageBytesBefore = readFileSync(join(dir, 'stage.json'), 'utf8')
    rmSync(file)
    mkdirSync(file)

    const { Board } = await import('@host/board')
    const cold = new Board({ dir, swarmId: 'stage-discovery-test', readOnly: true })
    try {
      expect(cold.stageSnapshot().artifacts).toEqual([])
      expect(cold.stageArtifact(stagedId)).toBeNull()
      expect(readFileSync(join(dir, 'stage.json'), 'utf8')).toBe(stageBytesBefore)
    } finally {
      cold.close()
    }

    expect(orch.board.refreshStageReleaseState()).toBe(true)
    expect(orch.board.stageSnapshot().artifacts).toEqual([])
    expect(orch.board.stageSnapshot().stageVersion).toBe(versionBefore + 1)

    rmSync(file, { recursive: true, force: true })
    writeFileSync(file, 'hero-restored', 'utf8')
    const restaged = await orch.executeTool('artist', 'stage_artifact', {
      path: 'hero.png',
      title: 'Restored Hero',
    })
    expect(restaged.ok).toBe(true)
    expect(orch.board.stageSnapshot().artifacts.map((artifact) => artifact.target)).toEqual([
      'hero.png',
    ])

    rmSync(file)
    mkdirSync(file)
    expect(orch.board.handleStageTargetMissing('inherit:hero.png')).toBe(true)
    expect(orch.board.stageSnapshot().artifacts).toEqual([])
  })

  it('scans initial stage watcher baseline asynchronously without calling readdirSync on workspace directories', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-agy-stage-async-base-'))
    tempDirs.push(root)
    const ws = join(root, 'ws')
    const dir = join(root, 'board')
    mkdirSync(join(ws, 'preexisting'), { recursive: true })
    mkdirSync(join(ws, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(ws, 'preexisting', 'untouched.png'), 'baseline-png', 'utf8')
    writeFileSync(join(ws, 'node_modules', 'pkg', 'ignored.png'), 'ignored-png', 'utf8')

    const syncScannedDirs: string[] = []
    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof nodeFs>()
      return {
        ...actual,
        readdirSync: (...args: Parameters<typeof actual.readdirSync>) => {
          const target = String(args[0])
          if (target.startsWith(ws)) {
            syncScannedDirs.push(target)
          }
          return actual.readdirSync(...args)
        },
      }
    })
    try {
      const { SwarmOrchestrator: IsolatedOrchestrator } = await import('@host/swarm')
      const { adapter } = createMockAdapter()
      const orch = new IsolatedOrchestrator({
        dir,
        swarmId: 'stage-async-baseline',
        workspaceRoot: ws,
        stageWatchDebounceMs: 30,
        adapter,
      })
      try {
        orch.ensureCoordinator({ model: 'mock-fast' })
        orch.onTurnStart('coordinator')
        await orch.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'artist',
          brief: 'create visuals',
          workspace: 'inherit',
        })
        await sleep(120)
        expect(syncScannedDirs).toEqual([])
        expect(orch.board.stageSnapshot().artifacts).toEqual([])

        orch.onTurnStart('artist')
        writeFileSync(join(ws, 'live.png'), 'new-png', 'utf8')
        await vi.waitFor(() => {
          expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
            'live.png',
          ])
        })
        expect(orch.board.stageSnapshot().artifacts[0]?.member).toBe('artist')
        expect(syncScannedDirs).toEqual([])
      } finally {
        orch.close()
      }
    } finally {
      vi.doUnmock('node:fs')
      vi.resetModules()
    }
  })

  async function runWithMockedStageWatch(
    options: {
      readonly ws: string
      readonly dir: string
      readonly swarmId: string
      readonly debounceMs?: number
      readonly manualWatch?: boolean
      readonly onFirstExistsSync?: () => void
      readonly readdirOverride?: (
        actual: typeof nodeFsPromises.readdir,
        ...args: Parameters<typeof nodeFsPromises.readdir>
      ) => ReturnType<typeof nodeFsPromises.readdir>
    },
    run: (ctx: {
      readonly orch: SwarmOrchestrator
      readonly subscription: Promise<nodeFs.FSWatcher>
    }) => Promise<void>,
  ): Promise<void> {
    const subscription = Promise.withResolvers<nodeFs.FSWatcher>()
    let triggeredExists = false
    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof nodeFs>()
      return {
        ...actual,
        existsSync: (target: nodeFs.PathLike) => {
          if (
            options.onFirstExistsSync !== undefined &&
            !triggeredExists &&
            String(target) === options.ws
          ) {
            triggeredExists = true
            options.onFirstExistsSync()
          }
          return actual.existsSync(target)
        },
        watch: (...args: Parameters<typeof actual.watch>) => {
          const rawArgs: readonly unknown[] = args
          if (options.manualWatch === true && String(rawArgs[0]) === options.ws) {
            const fake = Object.assign(new EventEmitter(), {
              close: () => undefined,
              ref: () => fake,
              unref: () => fake,
            }) as unknown as nodeFs.FSWatcher
            const listener = typeof rawArgs[1] === 'function' ? rawArgs[1] : rawArgs[2]
            if (typeof listener === 'function') {
              fake.on('change', listener as (...eventArgs: unknown[]) => void)
            }
            subscription.resolve(fake)
            return fake
          }
          const watcher = actual.watch(...args)
          if (String(rawArgs[0]) === options.ws) subscription.resolve(watcher)
          return watcher
        },
      }
    })
    if (options.readdirOverride !== undefined) {
      const override = options.readdirOverride
      vi.doMock('node:fs/promises', async (importOriginal) => {
        const actual = await importOriginal<typeof nodeFsPromises>()
        return {
          ...actual,
          readdir: (...args: Parameters<typeof actual.readdir>) =>
            override(actual.readdir, ...args),
        }
      })
    }
    try {
      const { SwarmOrchestrator: IsolatedOrchestrator } = await import('@host/swarm')
      const orch = new IsolatedOrchestrator({
        dir: options.dir,
        swarmId: options.swarmId,
        workspaceRoot: options.ws,
        adapter: createMockAdapter().adapter,
        stageWatchDebounceMs: options.debounceMs ?? 30,
      })
      try {
        await run({ orch, subscription: subscription.promise })
      } finally {
        orch.close()
      }
    } finally {
      vi.doUnmock('node:fs')
      if (options.readdirOverride !== undefined) vi.doUnmock('node:fs/promises')
      vi.resetModules()
    }
  }

  it('ignores unchanged pre-existing, future-mtime, same-ms, and ctime-only baseline events while staging real edits', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-stage-baseline-guards-'))
    tempDirs.push(root)
    const ws = join(root, 'ws')
    mkdirSync(join(ws, 'archive'), { recursive: true })
    const oldDate = new Date('2026-06-15T08:00:00.000Z')
    const futureDate = new Date(Date.now() + 86_400_000)

    const oldHtml = join(ws, 'archive/old.html')
    const futureHtml = join(ws, 'archive/future.html')
    const chmodHtml = join(ws, 'archive/chmod-only.html')
    const sameMsHtml = join(ws, 'archive/same-ms.html')
    writeFileSync(oldHtml, '<html>old</html>', 'utf8')
    utimesSync(oldHtml, oldDate, oldDate)
    writeFileSync(futureHtml, '<html>future</html>', 'utf8')
    utimesSync(futureHtml, futureDate, futureDate)
    writeFileSync(chmodHtml, '<html>chmod</html>', 'utf8')
    utimesSync(chmodHtml, oldDate, oldDate)

    await runWithMockedStageWatch(
      {
        ws,
        dir: join(root, 'board'),
        swarmId: 'stage-baseline-guards',
        onFirstExistsSync: () => {
          writeFileSync(sameMsHtml, '<html>same-ms-preexisting</html>', 'utf8')
        },
      },
      async ({ orch, subscription }) => {
        orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
        const watcher = await subscription
        await sleep(120)

        watcher.emit('change', 'change', 'archive/old.html')
        watcher.emit('change', 'change', 'archive/future.html')
        watcher.emit('change', 'change', 'archive/same-ms.html')
        chmodSync(chmodHtml, 0o640)
        watcher.emit('change', 'change', 'archive/chmod-only.html')
        await sleep(120)

        expect(orch.board.stageSnapshot().artifacts).toEqual([])

        writeFileSync(oldHtml, '<html>edited-old</html>', 'utf8')
        watcher.emit('change', 'change', 'archive/old.html')
        await vi.waitFor(() => {
          expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
            'archive/old.html',
          ])
        })
      },
    )
  })

  it('stages baseline-window writes via startup catch-up or grace window and suppresses them after grace expires', async () => {
    const catchupRoot = mkdtempSync(join(tmpdir(), 'dsh-stage-catchup-'))
    tempDirs.push(catchupRoot)
    const catchupWs = join(catchupRoot, 'ws')
    mkdirSync(catchupWs, { recursive: true })
    const catchupEntered = Promise.withResolvers<void>()
    const catchupResume = Promise.withResolvers<void>()
    let catchupCalls = 0

    try {
      await runWithMockedStageWatch(
        {
          ws: catchupWs,
          dir: join(catchupRoot, 'board'),
          swarmId: 'stage-catchup',
          manualWatch: true,
          readdirOverride: async (actual, ...args) => {
            if (String(args[0]) === catchupWs) {
              catchupCalls += 1
              if (catchupCalls === 1) {
                catchupEntered.resolve()
                await catchupResume.promise
              }
            }
            return actual(...args)
          },
        },
        async ({ orch, subscription }) => {
          orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
          await catchupEntered.promise
          const watcher = await subscription
          await sleep(5)
          writeFileSync(join(catchupWs, 'catchup-live.html'), '<html>catchup</html>', 'utf8')
          catchupResume.resolve()

          await vi.waitFor(() => {
            expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
              'catchup-live.html',
            ])
          })
          watcher.emit('change', 'change', 'catchup-live.html')
          await sleep(90)
          expect(orch.board.stageSnapshot().artifacts[0]?.revision).toBe(1)
        },
      )
    } finally {
      catchupResume.resolve()
    }

    const root = mkdtempSync(join(tmpdir(), 'dsh-stage-grace-window-'))
    tempDirs.push(root)
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let wsReaddirCalls = 0

    try {
      await runWithMockedStageWatch(
        {
          ws,
          dir: join(root, 'board'),
          swarmId: 'stage-grace-window',
          manualWatch: true,
          readdirOverride: async (actual, ...args) => {
            if (String(args[0]) === ws) {
              wsReaddirCalls += 1
              if (wsReaddirCalls === 1) {
                entered.resolve()
                await resume.promise
                return actual(...args)
              }
              throw Object.assign(new Error('skip catchup'), { code: 'EBUSY' })
            }
            return actual(...args)
          },
        },
        async ({ orch, subscription }) => {
          orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
          await entered.promise
          const watcher = await subscription
          await sleep(5)
          writeFileSync(join(ws, 'delayed-in-grace.html'), '<html>in-grace</html>', 'utf8')
          writeFileSync(join(ws, 'late-after-grace.html'), '<html>after-grace</html>', 'utf8')
          resume.resolve()
          await sleep(140)

          watcher.emit('change', 'change', 'delayed-in-grace.html')
          await vi.waitFor(() => {
            expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
              'delayed-in-grace.html',
            ])
          })
          watcher.emit('change', 'change', 'delayed-in-grace.html')
          await sleep(90)
          expect(orch.board.stageSnapshot().artifacts[0]?.revision).toBe(1)

          await sleep(2_100)
          watcher.emit('change', 'change', 'late-after-grace.html')
          await sleep(120)
          expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
            'delayed-in-grace.html',
          ])
        },
      )
    } finally {
      resume.resolve()
    }
  })

  it('suppresses pre-existing files after 10k baseline truncation via both file and directory events while staging preserved-mtime, coarse-clock, and queued baseline subdir writes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-stage-truncation-'))
    tempDirs.push(root)
    const ws = join(root, 'ws')
    mkdirSync(join(ws, 'zz_archive'), { recursive: true })
    const oldDate = new Date('2026-06-15T08:00:00.000Z')
    for (let i = 0; i < 4; i += 1) {
      const p = join(ws, `zz_archive/old-${String(i)}.html`)
      writeFileSync(p, `<html>old-${String(i)}</html>`, 'utf8')
      utimesSync(p, oldDate, oldDate)
    }

    const syntheticFillers = Array.from({ length: 10_005 }, (_, index) => ({
      name: `00_filler_${String(index).padStart(5, '0')}.txt`,
      isSymbolicLink: () => false,
      isDirectory: () => false,
      isFile: () => true,
    }))
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    await sleep(35)

    try {
      await runWithMockedStageWatch(
        {
          ws,
          dir: join(root, 'board'),
          swarmId: 'stage-truncation',
          readdirOverride: async (actual, ...args) => {
            if (String(args[0]) === ws) {
              entered.resolve()
              await resume.promise
              const entries = await actual(...args)
              if (Array.isArray(entries)) {
                return [...syntheticFillers, ...entries] as unknown as Awaited<
                  ReturnType<typeof actual>
                >
              }
              return entries
            }
            return actual(...args)
          },
        },
        async ({ orch, subscription }) => {
          orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
          await entered.promise
          const watcher = await subscription

          mkdirSync(join(ws, 'zz_live'), { recursive: true })
          writeFileSync(join(ws, 'zz_live/created-during-base.html'), '<html>live</html>', 'utf8')
          watcher.emit('change', 'rename', 'zz_live')
          resume.resolve()

          await vi.waitFor(
            () => {
              expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
                'zz_live/created-during-base.html',
              ])
            },
            { timeout: 4000 },
          )

          watcher.emit('change', 'change', 'zz_archive/old-0.html')
          await sleep(140)
          expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
            'zz_live/created-during-base.html',
          ])

          watcher.emit('change', 'change', 'zz_archive')
          await sleep(180)
          expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
            'zz_live/created-during-base.html',
          ])

          const copied = join(ws, 'zz_archive/copied.html')
          writeFileSync(copied, '<html>copied-old-mtime</html>', 'utf8')
          utimesSync(copied, oldDate, oldDate)
          watcher.emit('change', 'rename', 'zz_archive/copied.html')

          const coarseNew = join(ws, 'zz_archive/coarse-new.html')
          writeFileSync(coarseNew, '<html>coarse-clock</html>', 'utf8')
          const coarseDate = new Date(Date.now() - 10)
          utimesSync(coarseNew, coarseDate, coarseDate)
          watcher.emit('change', 'rename', 'zz_archive/coarse-new.html')

          await vi.waitFor(() => {
            expect(
              orch.board
                .stageSnapshot()
                .artifacts.map((item) => item.target)
                .sort(),
            ).toEqual([
              'zz_archive/coarse-new.html',
              'zz_archive/copied.html',
              'zz_live/created-during-base.html',
            ])
          })
        },
      )
    } finally {
      resume.resolve()
    }
  })

  it('treats non-ENOENT baseline readdir failures as fail-closed truncation for pre-existing files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-stage-readdir-fail-'))
    tempDirs.push(root)
    const ws = join(root, 'ws')
    const archiveDir = join(ws, 'archive')
    mkdirSync(archiveDir, { recursive: true })
    const oldDate = new Date('2026-06-15T08:00:00.000Z')
    const oldHtml = join(archiveDir, 'old.html')
    writeFileSync(oldHtml, '<html>old</html>', 'utf8')
    utimesSync(oldHtml, oldDate, oldDate)

    let failedOnce = false
    await sleep(35)
    await runWithMockedStageWatch(
      {
        ws,
        dir: join(root, 'board'),
        swarmId: 'stage-readdir-fail',
        readdirOverride: async (actual, ...args) => {
          if (!failedOnce && String(args[0]) === archiveDir) {
            failedOnce = true
            throw Object.assign(new Error('busy'), { code: 'EBUSY' })
          }
          return actual(...args)
        },
      },
      async ({ orch, subscription }) => {
        orch.ensureCoordinator({ model: 'mock-fast', isRunning: true })
        const watcher = await subscription
        await sleep(160)

        watcher.emit('change', 'change', 'archive')
        await sleep(160)
        expect(orch.board.stageSnapshot().artifacts).toEqual([])

        writeFileSync(oldHtml, '<html>edited-after-busy</html>', 'utf8')
        watcher.emit('change', 'change', 'archive/old.html')
        await vi.waitFor(() => {
          expect(orch.board.stageSnapshot().artifacts.map((item) => item.target)).toEqual([
            'archive/old.html',
          ])
        })
      },
    )
  })

  it('scopes passive discovery by workspace across share, branch, verifier, and paused owners', async () => {
    const { ws, orch } = setupOrch({ stageWatchDebounceMs: 60, initGit: true })
    writeFileSync(join(ws, 'seed.txt'), 'seed', 'utf8')

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'verifier-1',
      role: 'verifier',
      brief: 'Verify outputs only',
      workspace: 'inherit',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'iso',
      brief: 'Render in isolated share',
      workspace: 'share',
      paths: ['seed.txt'],
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'br',
      brief: 'Render in isolated branch',
      workspace: 'branch',
    })
    await orch.settleAfterTurn('coordinator')
    await sleep(180)

    orch.onTurnStart('verifier-1')
    expect(orch.board.member('coordinator')?.status).toBe('waiting')
    expect(orch.board.member('iso')?.status).toBe('starting')
    expect(orch.board.member('br')?.status).toBe('starting')

    writeFileSync(join(ws, 'external-inherit-noise.html'), '<html>unrelated</html>', 'utf8')
    await sleep(180)
    expect(orch.board.stageSnapshot().artifacts).toEqual([])

    const isoWs = orch.board.member('iso')!.workspace!.path
    const brWs = orch.board.member('br')!.workspace!.path
    orch.onTurnStart('iso')
    orch.onTurnStart('br')
    writeFileSync(join(isoWs, 'share-render.html'), '<html>iso-render</html>', 'utf8')
    writeFileSync(join(brWs, 'branch-render.html'), '<html>br-render</html>', 'utf8')
    await orch.executeTool('iso', 'swarm_wait', { since: orch.board.head })
    await orch.executeTool('br', 'swarm_wait', { since: orch.board.head })
    expect(orch.board.member('coordinator')?.status).toBe('waiting')
    expect(orch.board.member('iso')?.status).toBe('waiting')
    expect(orch.board.member('br')?.status).toBe('waiting')

    await vi.waitFor(() => {
      expect(
        orch.board
          .stageSnapshot()
          .artifacts.map((item) => item.target)
          .sort(),
      ).toEqual(['branch-render.html', 'share-render.html'])
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'share-render.html'),
    ).toMatchObject({ member: 'iso', workspaceMode: 'share', source: 'discovery' })
    expect(
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'branch-render.html'),
    ).toMatchObject({ member: 'br', workspaceMode: 'branch', source: 'discovery' })

    await orch.handleTurnError('iso', new Error('429 rate limit exceeded'))
    expect(orch.board.member('iso')?.paused).toBe(true)
    writeFileSync(join(isoWs, 'while-paused.html'), '<html>paused</html>', 'utf8')
    await sleep(180)
    expect(
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'while-paused.html'),
    ).toBeUndefined()
  })

  it('excludes source code and patches from passive watch and [done] posts while supporting explicit stage_artifact, hot-reload, dedupe, and containment', async () => {
    const { root, ws, orch } = setupOrch({ stageWatchDebounceMs: 40 })

    const outsideSecret = join(root, 'outside.ts')
    writeFileSync(outsideSecret, 'export const secret = true\n', 'utf8')

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'coder',
      brief: 'Implement and stage code artifacts explicitly',
      workspace: 'inherit',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coder')

    mkdirSync(join(ws, 'src'), { recursive: true })
    mkdirSync(join(ws, 'patches'), { recursive: true })
    mkdirSync(join(ws, '.git'), { recursive: true })
    writeFileSync(join(ws, 'src/app.ts'), 'export const v = 1\n', 'utf8')
    writeFileSync(join(ws, 'src/unstaged.ts'), 'export const noise = true\n', 'utf8')
    writeFileSync(join(ws, 'patches/fix.diff'), '--- a/src/app.ts\n+++ b/src/app.ts\n', 'utf8')
    writeFileSync(join(ws, 'patches/review.patch'), '@@ -1 +1 @@\n-old\n+new\n', 'utf8')
    writeFileSync(join(ws, '.env'), 'API_MODE=dev\n', 'utf8')
    writeFileSync(join(ws, '.dockerfile'), 'FROM node:24\n', 'utf8')
    writeFileSync(join(ws, '.git/hook.sh'), '#!/bin/sh\n', 'utf8')
    symlinkSync(outsideSecret, join(ws, 'src/escape.ts'))

    await sleep(90)
    expect(orch.board.stageSnapshot().artifacts).toHaveLength(0)

    await orch.executeTool('coder', 'post_message', {
      to: ['@coordinator'],
      text: '@coordinator [done] Updated src/app.ts, patches/fix.diff, patches/review.patch, and .env.',
    })
    expect(orch.board.stageSnapshot().artifacts).toHaveLength(0)

    const stagedTs = await orch.executeTool('coder', 'stage_artifact', {
      path: 'src/app.ts',
      title: 'App Entry',
    })
    const stagedDiff = await orch.executeTool('coder', 'stage_artifact', {
      path: 'patches/fix.diff',
      title: 'Fix Diff',
    })
    const stagedEnv = await orch.executeTool('coder', 'stage_artifact', {
      path: '.env',
      title: 'Env Config',
    })
    const stagedDocker = await orch.executeTool('coder', 'stage_artifact', {
      path: '.dockerfile',
      title: 'Dockerfile',
    })
    expect(stagedTs).toMatchObject({ ok: true, revision: 1, hotReload: true })
    expect(stagedDiff).toMatchObject({ ok: true, revision: 1, hotReload: true })
    expect(stagedEnv).toMatchObject({ ok: true, revision: 1, hotReload: true })
    expect(stagedDocker).toMatchObject({ ok: true, revision: 1, hotReload: true })

    const repeatTs = await orch.executeTool('coder', 'stage_artifact', {
      path: './src/app.ts',
    })
    expect(repeatTs).toMatchObject({
      ok: true,
      unchanged: true,
      artifactId: stagedTs.artifactId,
      revision: 1,
    })

    expect(
      orch.board.stageSnapshot().artifacts.map((item) => [item.target, item.kind, item.explicit]),
    ).toEqual([
      ['src/app.ts', 'code', true],
      ['patches/fix.diff', 'code', true],
      ['.env', 'code', true],
      ['.dockerfile', 'code', true],
    ])

    await expect(
      orch.executeTool('coder', 'stage_artifact', { path: '../outside.ts' }),
    ).rejects.toThrow()
    await expect(
      orch.executeTool('coder', 'stage_artifact', { path: 'src/escape.ts' }),
    ).rejects.toThrow(/escapes/i)
    await expect(
      orch.executeTool('coder', 'stage_artifact', { path: '.git/hook.sh' }),
    ).rejects.toThrow(/escapes/i)

    writeFileSync(join(ws, 'src/unstaged.ts'), 'export const noise = 2\n', 'utf8')
    writeFileSync(join(ws, 'patches/review.patch'), '@@ -1 +1 @@\n-old\n+newer\n', 'utf8')
    writeFileSync(join(ws, 'src/app.ts'), 'export const v = 2\n', 'utf8')
    writeFileSync(join(ws, 'patches/fix.diff'), '--- a/src/app.ts\n+++ b/src/app.ts\n+v2\n', 'utf8')
    writeFileSync(join(ws, '.env'), 'API_MODE=staging\n', 'utf8')

    await vi.waitFor(() => {
      const artifacts = orch.board.stageSnapshot().artifacts
      expect(artifacts.find((item) => item.target === 'src/app.ts')?.revision).toBe(2)
      expect(artifacts.find((item) => item.target === 'patches/fix.diff')?.revision).toBe(2)
      expect(artifacts.find((item) => item.target === '.env')?.revision).toBe(2)
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'src/unstaged.ts'),
    ).toBeUndefined()
    expect(
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'patches/review.patch'),
    ).toBeUndefined()
  })
})
