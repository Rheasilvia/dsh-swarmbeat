import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StageSnapshot, SwarmProjectionSnapshot } from '@shared'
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
    switchModel: () => undefined,
    stopMember: () => undefined,
    listModels: () => [
      { id: 'mock-fast', display_name: 'Mock Fast', quota_remaining: null, quota_resets: null },
    ],
    startMonitorTimer: () => undefined,
    stopMonitorTimer: () => undefined,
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
      expect(items.some((item) => item.dedupeKey === 'share:@webgl:shots/frame.png')).toBe(true)
      expect(items.some((item) => item.dedupeKey === 'branch:@shader:models/mesh.glb')).toBe(true)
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
    expect(afterSettle?.title).toBe('Explicit Title')

    writeFileSync(join(ws, 'explicit.html'), '<h1>v2-edited-on-disk</h1>', 'utf8')
    await vi.waitFor(() => {
      const updated = orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'explicit.html')
      expect(updated?.revision).toBe(2)
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((item) => item.target === 'explicit.html')?.title,
    ).toBe('Explicit Title')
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
    })
    await orch.settleAfterTurn('coordinator')

    const webglWs = orch.board.member('webgl')!.workspace!.path
    writeFileSync(join(webglWs, 'pending-before-kill.png'), 'bytes', 'utf8')
    await orch.executeTool('coordinator', 'swarm', { action: 'kill', name: 'webgl' })

    await sleep(90)
    expect(
      orch.board
        .stageSnapshot()
        .artifacts.find((item) => item.target === 'pending-before-kill.png'),
    ).toBeUndefined()

    orch.onTurnStart('coordinator')
    writeFileSync(join(ws, 'pending-before-done.png'), 'bytes', 'utf8')
    await orch.executeTool('coordinator', 'post_message', { text: '[done] Round 1 complete.' })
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

  it('uses 175ms default debounce when stageWatchDebounceMs is omitted', async () => {
    const { ws, orch } = setupOrch()
    orch.ensureCoordinator({ model: 'mock-fast' })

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
    expect(afterFirstWrite.find((a) => a.dedupeKey === 'inherit:shots/step2.svg')).toMatchObject({
      kind: 'svg',
      title: 'Step 2 Vector',
      revision: 1,
    })
    expect(
      afterFirstWrite.find((a) => a.dedupeKey === 'share:@webgl:renders/webgl-shot.png'),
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
    mkdirSync(join(ws, 'out'), { recursive: true })
    writeFileSync(join(ws, 'out/brief-only.png'), 'brief-only', 'utf8')
    writeFileSync(join(ws, 'out/coord-final.svg'), '<svg>final</svg>', 'utf8')
    symlinkSync(outsideFile, join(ws, 'out/escape.html'))

    orch.ensureCoordinator({ model: 'mock-fast' })
    orch.onTurnStart('coordinator')

    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'artist',
      brief: 'Create out/brief-only.png and post @coordinator [done] when ready.',
      workspace: 'share',
    })
    await orch.settleAfterTurn('coordinator')
    orch.onTurnStart('coordinator')
    await orch.executeTool('coordinator', 'swarm_wait', { since: orch.board.head })

    expect(orch.board.stageSnapshot().artifacts).toHaveLength(0)

    const artistWs = orch.board.member('artist')!.workspace!.path
    writeFileSync(join(ws, 'out/other-root-only.png'), 'root-only', 'utf8')
    mkdirSync(join(artistWs, 'dist'), { recursive: true })
    writeFileSync(join(artistWs, 'dist/already.html'), '<canvas>v1</canvas>', 'utf8')
    writeFileSync(join(artistWs, 'dist/cited.png'), 'cited-png-bytes', 'utf8')
    symlinkSync(outsideFile, join(artistWs, 'dist/escape.html'))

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
      text: [
        '[done] Built dist/already.html, `dist/cited.png`, and [Live App](http://127.0.0.1:4173/demo).',
        'Repeated dist/cited.png and rejected ../secret.html, /etc/passwd.png, dist/escape.html, dist/missing.png, https://evil.com/x.png, javascript:alert(1), data:text/html,hi, out/other-root-only.png.',
      ].join(' '),
    })

    const afterArtistDone = orch.board.stageSnapshot().artifacts
    expect(afterArtistDone).toHaveLength(3)
    expect(
      afterArtistDone.find((a) => a.dedupeKey === 'share:@artist:dist/already.html'),
    ).toMatchObject({
      revision: 1,
      title: 'Already Staged',
    })
    expect(
      afterArtistDone.find((a) => a.dedupeKey === 'share:@artist:dist/cited.png'),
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
      text: '[done] Final delivery at out/coord-final.svg and http://127.0.0.1:4173/demo.',
    })

    const afterCoordDone = orch.board.stageSnapshot().artifacts
    expect(afterCoordDone).toHaveLength(4)
    expect(afterCoordDone.find((a) => a.dedupeKey === 'inherit:out/coord-final.svg')).toMatchObject(
      {
        member: 'coordinator',
        workspaceMode: 'inherit',
        kind: 'svg',
        revision: 1,
      },
    )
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
      text: '@coordinator [done] Exported theme.mp3',
    })
    expect(
      orch.board.stageSnapshot().artifacts.find((a) => a.dedupeKey === 'share:@audio:theme.mp3'),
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
            { path: 'reel/summary.webp', seq: orch.board.head, caption: 'Summary WebP' },
          ],
        },
        now: {},
      }),
      'utf8',
    )
    orch.onTurnEnd('narrator')

    const artifacts = orch.board.stageSnapshot().artifacts
    expect(artifacts).toHaveLength(2)
    expect(artifacts.find((a) => a.dedupeKey === 'share:@audio:theme.mp3')?.revision).toBe(1)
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
  })
})
