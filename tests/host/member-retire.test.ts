import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectPersistedSwarmMemberBySession } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import { isMemberWakeBlocked, type BoardEventRecord, type SwarmMemberRecord } from '@shared'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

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
    const cleanEnv: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
    )
    const runGit = (cwd: string, args: readonly string[]) => {
      execFileSync('git', args, { cwd, env: cleanEnv })
    }
    const repo = mkdtempSync(join(tmpdir(), 'swarmbeat-t10-git-'))
    tempDirs.push(repo)
    runGit(repo, ['init'])
    runGit(repo, ['config', 'user.email', 'test@example.com'])
    runGit(repo, ['config', 'user.name', 'Test'])
    writeFileSync(join(repo, 'README.md'), 'init\n', 'utf8')
    runGit(repo, ['add', '.'])
    runGit(repo, ['commit', '-m', 'init'])

    const { swarm } = makeHarness({ root: repo, maxLiveWorkers: 2 })
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-ws',
        role: 'worker',
        workspace: 'share',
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
      await swarm.executeTool('worker-a', 'post_message', { text: 'slice A delivered' })
      swarm.board.transitionMember('worker-a', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })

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
        swarm.executeTool('worker-a', 'post_message', { text: 'ghost post' }),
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
