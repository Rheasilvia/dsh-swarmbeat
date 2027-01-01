import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  symlinkSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectPersistedSwarmMemberBySession } from '@host/board'
import { SwarmOrchestrator, type SwarmKillToolOutcome } from '@host/swarm'
import { isMemberWakeBlocked, type BoardEventRecord, type SwarmMemberRecord } from '@shared'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

function gitFixture() {
  const cleanEnv: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  )
  const runGit = (cwd: string, args: readonly string[]) => {
    execFileSync('git', args, { cwd, env: cleanEnv })
  }
  const repo = mkdtempSync(join(tmpdir(), 'swarmbeat-t10-git-'))
  tempDirs.push(repo)
  runGit(repo, ['init', '-q'])
  runGit(repo, ['config', 'user.email', 'test@example.com'])
  runGit(repo, ['config', 'user.name', 'Test'])
  writeFileSync(join(repo, 'README.md'), 'init\n', 'utf8')
  writeFileSync(join(repo, '.gitignore'), 'local.tmp\n')
  runGit(repo, ['add', '.'])
  runGit(repo, ['commit', '-m', 'init'])

  return { repo, runGit }
}

function makeHarness(
  options: {
    readonly dir?: string
    readonly root?: string
    readonly maxLiveWorkers?: number
    readonly isMemberStopped?: (member: SwarmMemberRecord) => boolean
    readonly memberTurn?: (member: SwarmMemberRecord) => number | null
  } = {},
) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'swarmbeat-t10-'))
  if (options.root === undefined) tempDirs.push(root)
  const dir = options.dir ?? join(root, 'board')
  const deliveries: Array<{
    readonly member: string
    readonly kind: string
    readonly text: string
  }> = []
  const baseAdapter = new ScriptedSwarmAdapter({
    swarmDir: dir,
    workspaceRoot: root,
    models: ['mock-fast'],
    onDeliverTurn: (member, delivery) => {
      deliveries.push({ member: member.name, kind: delivery.kind, text: delivery.text })
    },
  })
  const adapter = Object.assign(baseAdapter, {
    ...(options.isMemberStopped !== undefined
      ? {
          isMemberStopped: async (member: SwarmMemberRecord) => options.isMemberStopped!(member),
        }
      : {}),
    ...(options.memberTurn !== undefined
      ? {
          memberTurn: (member: SwarmMemberRecord) => options.memberTurn!(member),
        }
      : {}),
  })
  const swarm = new SwarmOrchestrator({
    dir,
    swarmId: 'retire-test',
    workspaceRoot: root,
    maxLiveWorkers: options.maxLiveWorkers ?? 2,
    adapter,
  })
  adapter.attachOrchestrator(swarm)
  swarm.ensureCoordinator({ model: 'mock-fast' })
  return { root, dir, adapter, swarm, deliveries }
}

function readEvents(dir: string): readonly BoardEventRecord[] {
  const file = join(dir, 'events.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as BoardEventRecord)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 10 graceful member retirement', () => {
  it('preserves delegation after the last worker retires without crediting a later round', async () => {
    const { swarm, deliveries } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'writer',
        brief: 'Write the answer',
      })
      swarm.onTurnStart('coordinator')
      await swarm.executeTool('writer', 'read_board', { since: 0 })
      await swarm.executeTool('writer', 'post_message', {
        to: ['@coordinator'],
        text: 'Wrote and checked the answer',
      })
      swarm.board.transitionMember('writer', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      swarm.acceptUserInput('user-retire', 'confirm retire @writer')
      await swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'writer' })
      const before = deliveries.filter((d) => d.member === 'writer').length
      const closeRound = () =>
        swarm.executeTool('coordinator', 'post_message', { to: [], text: '[done] Answer verified' })
      await closeRound()
      expect(swarm.board.finished).toBe(true)

      await swarm.reopen()
      await swarm.executeTool('coordinator', 'post_message', {
        to: ['@writer'],
        text: 'Check again',
      })
      await expect(closeRound()).rejects.toThrow(/Delegate this round/)
      expect(swarm.board.finished).toBe(false)
      expect(swarm.board.member('writer')?.retired).toBe(true)
      expect(deliveries.filter((d) => d.member === 'writer')).toHaveLength(before)
    } finally {
      swarm.close()
    }
  })

  it('rejects unsafe retire attempts without releasing quota, setting retired, or deleting files', async () => {
    let allowStop = false
    const { swarm, root } = makeHarness({
      maxLiveWorkers: 2,
      isMemberStopped: () => allowStop,
    })
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-a',
        role: 'worker',
        brief: 'Own task A',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev-a',
        role: 'verifier',
        brief: 'Verify task A',
      })
      swarm.onTurnStart('coordinator')

      await expect(
        swarm.executeTool('worker-a', 'swarm', { action: 'retire', name: 'rev-a' }),
      ).rejects.toThrow(/coordinator/i)
      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'coordinator' }),
      ).rejects.toThrow(/coordinator/i)

      swarm.board.transitionMember('worker-a', { type: 'start_turn' })
      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'worker-a' }),
      ).rejects.toThrow(/active|working|turn/i)

      swarm.board.transitionMember('worker-a', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'worker-a' }),
      ).rejects.toThrow(/stop|unconfirmed/i)

      allowStop = true
      swarm.board.transitionMember('worker-a', {
        type: 'hold',
        pause: { id: 'p1', session: 's1', turn: 1, state: 'paused', brief: '' },
      })
      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'worker-a' }),
      ).rejects.toThrow(/paused|manual/i)
      swarm.board.transitionMember('worker-a', { type: 'release_hold' })
      swarm.board.transitionMember('worker-a', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })

      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create_thread',
        payload: JSON.stringify({ id: 'th-1', title: 'Core' }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create',
        payload: JSON.stringify({
          id: 't1',
          thread_id: 'th-1',
          title: 'Task 1',
          review_policy: 'independent',
        }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign',
        payload: JSON.stringify({ task_id: 't1', owner: 'worker-a' }),
      })
      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'worker-a' }),
      ).rejects.toThrow(/task|obligation|owned/i)

      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign_reviewer',
        payload: JSON.stringify({ task_id: 't1', reviewer_id: 'rev-a' }),
      })
      await swarm.executeTool('worker-a', 'swarm', {
        action: 'task',
        task_op: 'submit',
        payload: JSON.stringify({ task_id: 't1', evidence: [{ seq: 1, label: 'note' }] }),
      })
      swarm.board.transitionMember('rev-a', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'rev-a' }),
      ).rejects.toThrow(/review|pending|obligation/i)

      expect(swarm.board.liveWorkerCount()).toBe(2)
      expect(swarm.board.member('worker-a')?.retired).not.toBe(true)
      expect(existsSync(root)).toBe(true)
    } finally {
      swarm.close()
    }
  })

  it('rejects retiring a member with uncommitted changes in an owned share workspace without deleting files', async () => {
    const { repo, runGit } = gitFixture()
    const { swarm } = makeHarness({ root: repo, maxLiveWorkers: 2, isMemberStopped: () => true })
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-ws',
        role: 'worker',
        workspace: 'share',
        paths: ['README.md'],
        brief: 'Edit files',
      })
      swarm.onTurnStart('coordinator')
      const wsPath = swarm.board.member('worker-ws')!.workspace!.path
      writeFileSync(join(wsPath, 'unmerged.txt'), 'draft\n', 'utf8')
      swarm.board.transitionMember('worker-ws', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })

      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'worker-ws' }),
      ).rejects.toThrow(/workspace|unmerged|uncommitted|dirty/i)
      expect(existsSync(join(wsPath, 'unmerged.txt'))).toBe(true)
      expect(swarm.board.member('worker-ws')?.retired).not.toBe(true)

      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-br',
        role: 'worker',
        workspace: 'branch',
        brief: 'Commit files in worktree',
      })
      swarm.onTurnStart('coordinator')
      const brPath = swarm.board.member('worker-br')!.workspace!.path
      writeFileSync(join(brPath, 'branch-commit.txt'), 'draft\n', 'utf8')
      swarm.board.transitionMember('worker-br', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      runGit(brPath, ['add', '.'])
      runGit(brPath, ['config', 'user.email', 'test@example.com'])
      runGit(brPath, ['config', 'user.name', 'Test'])
      runGit(brPath, ['commit', '-m', 'local unmerged'])
      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'worker-br' }),
      ).rejects.toThrow(/unmerged local commits/i)
      expect(swarm.board.member('worker-br')?.retired).not.toBe(true)
    } finally {
      swarm.close()
    }
  })

  it('retires idle member cleanly, frees quota, reserves name, blocks wakes/resume/tools, persists across reload, and records event', async () => {
    const { swarm, dir, root, deliveries } = makeHarness({ maxLiveWorkers: 1 })
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-a',
        role: 'worker',
        brief: 'Complete slice A',
      })
      swarm.onTurnStart('coordinator')
      await swarm.executeTool('worker-a', 'post_message', { to: [], text: 'slice A delivered' })
      swarm.board.transitionMember('worker-a', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })

      swarm.acceptUserInput('user-retire', 'confirm retire @worker-a')
      const retireRes = (await swarm.executeTool('coordinator', 'swarm', {
        action: 'retire',
        name: 'worker-a',
        reason: 'finished slice A',
      })) as { ok: true; name: string; retired: true; already_retired?: boolean }
      expect(retireRes.ok).toBe(true)
      expect(retireRes.name).toBe('worker-a')
      expect(retireRes.retired).toBe(true)

      const member = swarm.board.member('worker-a')!
      expect(member.retired).toBe(true)
      expect(member.killed).toBe(false)
      expect(member.status).toBe('stopped')
      expect(member.phase).toBe('stopped')
      expect(isMemberWakeBlocked(member, false)).toBe(true)
      expect(swarm.board.liveWorkerCount()).toBe(0)

      const retryRes = (await swarm.executeTool('coordinator', 'swarm', {
        action: 'retire',
        name: 'worker-a',
      })) as { ok: true; already_retired?: boolean }
      expect(retryRes.already_retired).toBe(true)
      expect(readEvents(dir).filter((e) => e.type === 'member_retired')).toHaveLength(1)

      const reuseRes = await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-a',
        brief: 'reuse banned',
      })
      expect(reuseRes.ok).toBe(false)

      const addReplacement = await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-b',
        brief: 'Use freed slot',
      })
      expect(addReplacement.ok).toBe(true)

      const deliveriesBefore = deliveries.filter((d) => d.member === 'worker-a').length
      const postRes = await swarm.executeTool('coordinator', 'post_message', {
        to: ['@worker-a', '@all'],
        text: '@worker-a @all check after retire',
      })
      expect(postRes.ok).toBe(true)
      const detail = swarm.board.deliveryDetail(postRes.seq)
      expect(detail.recipients.find((r) => r.recipient === 'worker-a')).toMatchObject({
        status: 'suppressed',
        reason: 'retired',
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(deliveries.filter((d) => d.member === 'worker-a').length).toBe(deliveriesBefore)

      await expect(
        swarm.executeTool('worker-a', 'post_message', { to: [], text: 'ghost post' }),
      ).rejects.toThrow(/retired|no active/i)
      await expect(
        swarm.executeTool('coordinator', 'swarm', { action: 'resume', name: 'worker-a' }),
      ).rejects.toThrow(/retired|active/i)

      const history = swarm.board.read('coordinator', {
        member: 'worker-a',
        direction: 'authored',
        advance: false,
      })
      expect(history.messages.some((m) => m.text.includes('slice A delivered'))).toBe(true)

      const sessionId = member.dsh_session_id ?? member.conversation_id!
      const persisted = inspectPersistedSwarmMemberBySession(dir, sessionId)
      expect(persisted?.retired).toBe(true)
      expect(persisted?.killed).toBe(false)

      swarm.close()
      const reloaded = makeHarness({ dir, root, maxLiveWorkers: 1 })
      try {
        expect(reloaded.swarm.board.member('worker-a')?.retired).toBe(true)
        expect(reloaded.swarm.board.member('worker-a')?.killed).toBe(false)
        expect(reloaded.swarm.board.liveWorkerCount()).toBe(1)
        const events = readEvents(dir)
        expect(events.some((e) => e.type === 'member_added' && e.object_id === 'worker-a')).toBe(
          true,
        )
        expect(events.some((e) => e.type === 'member_retired' && e.object_id === 'worker-a')).toBe(
          true,
        )
      } finally {
        reloaded.swarm.close()
      }
    } finally {
      swarm.close()
    }
  })

  it('retires a parked member when memberTurn reports a completed turn and passes no synthetic pause', async () => {
    const receivedPauses: unknown[] = []
    let stopped = true
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-t10-turn-'))
    tempDirs.push(root)
    const dir = join(root, 'board')
    const adapter = new ScriptedSwarmAdapter({
      swarmDir: dir,
      workspaceRoot: root,
      models: ['mock-fast'],
    })
    const wrappedAdapter = Object.assign(adapter, {
      memberTurn: () => 2,
      isMemberStopped: async (_member: SwarmMemberRecord, pause?: unknown) => {
        receivedPauses.push(pause)
        return stopped
      },
    })
    const s2 = new SwarmOrchestrator({
      dir,
      swarmId: 'retire-turn-test',
      workspaceRoot: root,
      maxLiveWorkers: 1,
      adapter: wrappedAdapter,
    })
    wrappedAdapter.attachOrchestrator(s2)
    s2.ensureCoordinator({ model: 'mock-fast' })
    try {
      await s2.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-t2',
        role: 'worker',
        brief: 'Completed turn 2',
      })
      s2.onTurnStart('coordinator')
      s2.board.transitionMember('worker-t2', {
        type: 'park',
        since: s2.board.head,
        mentionsOnly: true,
      })

      stopped = false
      await expect(
        s2.executeTool('coordinator', 'swarm', { action: 'retire', name: 'worker-t2' }),
      ).rejects.toThrow(/cannot confirm member @worker-t2 is stopped/i)
      expect(receivedPauses.at(-1)).toBeUndefined()

      stopped = true
      s2.acceptUserInput('user-retire', 'confirm retire @worker-t2')
      const res = (await s2.executeTool('coordinator', 'swarm', {
        action: 'retire',
        name: 'worker-t2',
      })) as { ok: true; retired: true }
      expect(res.ok).toBe(true)
      expect(res.retired).toBe(true)
      expect(receivedPauses.at(-1)).toBeUndefined()
      expect(s2.board.member('worker-t2')?.retired).toBe(true)
    } finally {
      s2.close()
    }
  })
})

describe('private workspace handoff', () => {
  it('kills the member while preserving unmerged private work and reporting the retained path', async () => {
    const { swarm, root } = makeHarness({ isMemberStopped: () => true })
    try {
      writeFileSync(join(root, 'draft.txt'), 'original')
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'writer',
        workspace: 'share',
        paths: ['draft.txt'],
        brief: 'Edit files',
      })
      const path = swarm.board.member('writer')!.workspace!.path
      writeFileSync(join(path, 'draft.txt'), 'private')
      swarm.acceptUserInput('user-kill', 'confirm kill @writer')
      const result = await swarm.executeTool('coordinator', 'swarm', {
        action: 'kill',
        name: 'writer',
      })
      expect((result as SwarmKillToolOutcome).retained[0]?.reason).toMatch(/draft.txt/)
      expect(swarm.board.member('writer')?.killed).toBe(true)
      expect(readFileSync(join(path, 'draft.txt'), 'utf8')).toBe('private')
      expect(readFileSync(join(root, 'draft.txt'), 'utf8')).toBe('original')
      expect(result).toMatchObject({
        killed: ['writer'],
        retained: [{ path }],
      })
    } finally {
      swarm.close()
    }
  })
})

async function privateCopy(stopped: () => boolean = () => true) {
  const harness = makeHarness({ isMemberStopped: stopped })
  const { swarm, root } = harness
  const source = join(root, 'input')
  writeFileSync(source, 'before')
  expect(
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'author',
      workspace: 'share',
      paths: ['input'],
      brief: 'Edit private copy',
    }),
  ).toMatchObject({ ok: true })
  const workspace = swarm.board.member('author')!.workspace!
  swarm.board.transitionMember('author', {
    type: 'park',
    since: swarm.board.head,
    mentionsOnly: true,
  })
  const retire = (name = 'author') => {
    swarm.acceptUserInput('user-retire', 'confirm retire @' + name)
    return swarm.executeTool('coordinator', 'swarm', { action: 'retire', name })
  }
  const kill = () => {
    swarm.acceptUserInput('user-kill', 'confirm kill @author')
    return swarm.executeTool('coordinator', 'swarm', {
      action: 'kill',
      name: 'author',
    }) as Promise<SwarmKillToolOutcome>
  }
  return { ...harness, retire, kill, source, workspace, copy: join(workspace.path, 'input') }
}

describe('handoff proof before retirement or release', () => {
  it('detects deletion-only work until the destination also loses that path', async () => {
    const { swarm, source, copy, retire } = await privateCopy()
    try {
      rmSync(copy)
      await expect(retire()).rejects.toThrow(/input/)
      expect(swarm.board.member('author')?.retired).not.toBe(true)
      rmSync(source)
      await expect(retire()).resolves.toMatchObject({ retired: true })
    } finally {
      swarm.close()
    }
  })

  it('ignores destination drift on unchanged copy paths', async () => {
    const { swarm, source, retire } = await privateCopy()
    try {
      writeFileSync(source, 'new root content')
      await expect(retire()).resolves.toMatchObject({ retired: true })
      expect(readFileSync(source, 'utf8')).toBe('new root content')
    } finally {
      swarm.close()
    }
  })

  it('requires a baseline from original creation when a fork inherits outstanding work', async () => {
    const { swarm, adapter, source, copy, retire } = await privateCopy()
    try {
      writeFileSync(copy, 'pending')
      adapter.recordCompletedTurn('author')
      expect(
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'child',
          fork: 'author',
          brief: 'Continue',
        }),
      ).toMatchObject({ ok: true })
      swarm.board.transitionMember('child', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      await expect(retire('child')).rejects.toThrow(/input/)
      writeFileSync(source, 'pending')
      await expect(retire('child')).resolves.toMatchObject({ retired: true })
    } finally {
      swarm.close()
    }
  })

  it.each(['legacy', 'missing', 'replaced', 'tampered', 'symlink'] as const)(
    'blocks %s workspace evidence',
    async (fault) => {
      const { swarm, workspace, root, dir, retire, kill } = await privateCopy()
      const path = workspace.path
      try {
        if (fault === 'legacy')
          swarm.board.updateMemberMetadata('author', {
            workspace: { kind: 'branch', path, worktree: false, owned: true },
          })
        if (fault === 'missing' || fault === 'replaced') rmSync(path, { recursive: true })
        if (fault === 'replaced') {
          mkdirSync(path)
          writeFileSync(join(path, 'input'), 'before')
        }
        if (fault === 'tampered') {
          const manifest = join(dir, 'manifests', String(workspace.id) + '.json')
          chmodSync(manifest, 0o600)
          writeFileSync(manifest, '{}')
        }
        if (fault === 'symlink')
          symlinkSync(root, join(path, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
        await expect(retire()).rejects.toThrow(/workspace/i)
        await expect(kill()).resolves.toMatchObject({ retained: [{ path }] })
        expect(existsSync(path)).toBe(fault !== 'missing')
      } finally {
        swarm.close()
      }
    },
  )

  it.runIf(process.platform !== 'win32')(
    'checks mode changes even when file contents match',
    async () => {
      const { swarm, source, copy, retire } = await privateCopy()
      try {
        chmodSync(copy, 0o711)
        await expect(retire()).rejects.toThrow(/input/)
        chmodSync(source, 0o711)
        await expect(retire()).resolves.toMatchObject({ retired: true })
      } finally {
        swarm.close()
      }
    },
  )

  it('checks newly created files even under names omitted during copy', async () => {
    const { swarm, workspace, kill } = await privateCopy()
    try {
      const path = join(workspace.path, 'node_modules')
      mkdirSync(path)
      writeFileSync(join(path, 'draft'), 'must survive')
      expect((await kill()).retained[0]?.reason).toContain('node_modules')
      expect(readFileSync(join(path, 'draft'), 'utf8')).toBe('must survive')
    } finally {
      swarm.close()
    }
  })

  it('reports stop failures, preserves the clean copy and still terminates participation', async () => {
    const { swarm, adapter, workspace, kill } = await privateCopy()
    try {
      adapter.stopMember = () => {
        throw new Error('stop failed')
      }
      const result = await kill()
      expect(result.retained[0]?.reason).toMatch(/stop failed/i)
      expect(result).toMatchObject({
        killed: ['author'],
        stop_failed: [{ member: 'author' }],
        retained: [{ path: workspace.path }],
      })
      expect(swarm.board.member('author')?.killed).toBe(true)
      expect(existsSync(workspace.path)).toBe(true)
    } finally {
      swarm.close()
    }
  })

  it('retains a workspace with an unconfirmed stop', async () => {
    const { swarm, workspace, kill } = await privateCopy(() => false)
    try {
      const result = await kill()
      expect(result.retained[0]?.reason).toMatch(/stop/i)
      expect(result).toMatchObject({
        retained: [{ path: workspace.path }],
      })
      expect(existsSync(workspace.path)).toBe(true)
    } finally {
      swarm.close()
    }
  })

  it('retains a clean workspace referenced by another member', async () => {
    const { swarm, workspace, kill } = await privateCopy()
    try {
      swarm.board.addMember({ name: 'other', workspace })
      const result = await kill()
      expect(result.retained[0]?.reason).toMatch(/other/)
      expect(result).toMatchObject({
        retained: [{ path: workspace.path }],
      })
      expect(existsSync(workspace.path)).toBe(true)
    } finally {
      swarm.close()
    }
  })

  it('releases a stopped, unreferenced private copy after verified handoff', async () => {
    const { swarm, workspace, source, copy, kill } = await privateCopy()
    try {
      writeFileSync(source, 'merged')
      writeFileSync(copy, 'merged')
      await expect(kill()).resolves.toMatchObject({ retained: [], killed: ['author'] })
      expect(existsSync(workspace.path)).toBe(false)
      expect(readFileSync(source, 'utf8')).toBe('merged')
    } finally {
      swarm.close()
    }
  })
})

describe('revalidation of private workspace handoff', () => {
  it.each(['copy', 'destination', 'reference', 'writer'] as const)(
    'preserves work if %s changes during release',
    async (change) => {
      let checks = 0
      const harness = await privateCopy(() => {
        checks++
        if (checks === 2) {
          if (change === 'writer') return false
          if (change === 'copy') writeFileSync(harness.copy, 'changed')
          if (change === 'destination') writeFileSync(harness.source, 'changed')
          if (change === 'reference')
            harness.swarm.board.addMember({ name: 'peer', workspace: harness.workspace })
        }
        return true
      })
      const { swarm, source, copy, kill, workspace } = harness
      try {
        writeFileSync(copy, 'merged')
        writeFileSync(source, 'merged')
        await expect(kill()).resolves.toMatchObject({ retained: [{ path: workspace.path }] })
        expect(checks).toBeGreaterThan(1)
        expect(readFileSync(copy, 'utf8')).toBe(change === 'copy' ? 'changed' : 'merged')
      } finally {
        swarm.close()
      }
    },
  )

  it('uses the persisted baseline on restart, even when the original drifts', async () => {
    const { swarm, root, dir, source, copy } = await privateCopy()
    swarm.close()
    writeFileSync(source, 'destination edit')
    const restarted = makeHarness({ root, dir, isMemberStopped: () => true })
    try {
      restarted.swarm.acceptUserInput('user-retire', 'confirm retire @author')
      await expect(
        restarted.swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'author' }),
      ).resolves.toMatchObject({ retired: true })
      expect(readFileSync(copy, 'utf8')).toBe('before')
    } finally {
      restarted.swarm.close()
    }
  })

  it('retires only after a file-to-directory replacement and its nested file land', async () => {
    const { swarm, source, copy, retire } = await privateCopy()
    try {
      rmSync(copy)
      mkdirSync(copy)
      writeFileSync(join(copy, 'result'), 'new')
      await expect(retire()).rejects.toThrow(/input/)
      rmSync(source)
      mkdirSync(source)
      await expect(retire()).rejects.toThrow(/result/)
      writeFileSync(join(source, 'result'), 'new')
      await expect(retire()).resolves.toMatchObject({ retired: true })
    } finally {
      swarm.close()
    }
  })

  it('releases only independently verified roots of a multi-root member', async () => {
    const { swarm, workspace, copy, kill } = await privateCopy()
    try {
      const other = await swarm.workspaces.create({
        memberName: 'other',
        kind: 'share',
        paths: ['input'],
      })
      swarm.board.updateMemberMetadata('author', { workspaces: [workspace, other] })
      writeFileSync(copy, 'unmerged')
      await expect(kill()).resolves.toMatchObject({ retained: [{ path: workspace.path }] })
      expect(readFileSync(copy, 'utf8')).toBe('unmerged')
      expect(existsSync(other.path)).toBe(false)
    } finally {
      swarm.close()
    }
  })
})

describe('Git worktree release', () => {
  it.each(['clean', 'staged', 'stash', 'ignored', 'assume-unchanged', 'skip-worktree'] as const)(
    'checks %s at kill',
    async (state) => {
      const { repo, runGit } = gitFixture()
      const { swarm } = makeHarness({ root: repo, isMemberStopped: () => true })
      try {
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: 'brancher',
          workspace: 'branch',
          brief: 'worktree',
        })
        const path = swarm.board.member('brancher')!.workspace!.path
        if (state === 'assume-unchanged' || state === 'skip-worktree')
          runGit(path, ['update-index', '--' + state, 'README.md'])
        if (state !== 'clean')
          writeFileSync(join(path, state === 'ignored' ? 'local.tmp' : 'README.md'), 'work')
        if (state === 'staged') runGit(path, ['add', 'README.md'])
        if (state === 'stash') runGit(path, ['stash', 'push', '-m', 'pending'])
        swarm.acceptUserInput('user-kill', 'confirm kill @brancher')
        const result = (await swarm.executeTool('coordinator', 'swarm', {
          action: 'kill',
          name: 'brancher',
        })) as SwarmKillToolOutcome
        expect(existsSync(path)).toBe(state !== 'clean')
        expect(result.retained).toMatchObject(state === 'clean' ? [] : [{ path }])
        if (state === 'stash') expect(result.retained[0]?.reason).toMatch(/stash/i)
      } finally {
        swarm.close()
      }
    },
  )
})
