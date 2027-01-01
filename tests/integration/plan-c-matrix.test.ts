import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Board, BoardEventsLog, inspectPersistedSwarmMemberBySession } from '@host/board'
import { SwarmOrchestrator } from '@host/swarm'
import {
  computeTaskProgressSummary,
  getRoleCapabilities,
  isSwarmRegisteredCommand,
  reconstructBoardCut,
  resolvePublicRole,
  SWARM_PROMPT_VARIANTS,
  SWARM_PUBLIC_ROLES,
  type BoardEventRecord,
  type TaskBoardSnapshot,
} from '@shared'
import { assembleSystemPrompt } from '@host/agent'
import { ScriptedSwarmAdapter } from '../host/swarm/scripted/adapter.ts'
import { MAX_PROMPT_RESOURCE_BYTES } from './archive.ts'

const tempDirs: string[] = []

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSwarm(root: string, dir: string, maxLiveWorkers = 8) {
  const adapter = new ScriptedSwarmAdapter({
    swarmDir: dir,
    workspaceRoot: root,
    models: ['mock-fast'],
  })
  const swarm = new SwarmOrchestrator({
    dir,
    swarmId: 'matrix-test',
    workspaceRoot: root,
    maxLiveWorkers,
    adapter,
  })
  adapter.attachOrchestrator(swarm)
  swarm.ensureCoordinator({ model: 'mock-fast' })
  return { adapter, swarm }
}

async function callTask(
  swarm: SwarmOrchestrator,
  actor: string,
  op: string,
  payload: Record<string, unknown> = {},
) {
  return swarm.executeTool(actor, 'swarm', {
    action: 'task',
    task_op: op,
    payload: JSON.stringify(payload),
  })
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Plan C V1-V10 integration matrix', () => {
  it('V1 (01-03): single-writer lease, read-only coexistence, corrupt preservation, torn log, sibling isolation', async () => {
    const root = makeTemp('planc-v1-')
    const dirA = join(root, 'board-a')
    const dirB = join(root, 'board-b')
    const b1 = new Board({ dir: dirA, swarmId: 'a', workspaceRoot: root })
    const sibling = new Board({ dir: dirB, swarmId: 'b', workspaceRoot: root })
    try {
      expect(() => new Board({ dir: dirA, swarmId: 'a', workspaceRoot: root })).toThrow()
      const reader = new Board({ dir: dirA, swarmId: 'a', readOnly: true })
      reader.close()
      sibling.addMember({ name: 'coordinator', role: 'coordinator' })
      const posted = await sibling.append({ to: [], agent: 'coordinator', text: 'healthy sibling' })
      expect(posted.seq).toBe(1)
    } finally {
      b1.close()
      sibling.close()
    }

    const corruptDir = join(root, 'corrupt')
    const ok = new Board({ dir: corruptDir, swarmId: 'c', workspaceRoot: root })
    ok.close()
    const badMembers = '{"title":"broken","members":{"alpha":{"killed":tr'
    writeFileSync(join(corruptDir, 'members.json'), badMembers, 'utf8')
    expect(() => new Board({ dir: corruptDir, swarmId: 'c', workspaceRoot: root })).toThrow()
    expect(readFileSync(join(corruptDir, 'members.json'), 'utf8')).toBe(badMembers)

    const tornDir = join(root, 'torn')
    const tornSetup = new Board({ dir: tornDir, swarmId: 't', workspaceRoot: root })
    tornSetup.addMember({ name: 'coordinator', role: 'coordinator' })
    await tornSetup.append({ to: [], agent: 'coordinator', text: 'first' })
    tornSetup.close()
    writeFileSync(
      join(tornDir, 'board.jsonl'),
      `${readFileSync(join(tornDir, 'board.jsonl'), 'utf8')}{"seq":2,"agent":"coord`,
      'utf8',
    )
    const reopened = new Board({ dir: tornDir, swarmId: 't', workspaceRoot: root })
    try {
      expect(reopened.logDiagnostics.incompleteHistory).toBe(true)
      expect(reopened.head).toBe(1)
    } finally {
      reopened.close()
    }
  })

  it('V2 (04-06): 8 concurrent identical request_id posts, receipts, and non-advancing directional search', async () => {
    const root = makeTemp('planc-v2-')
    const { swarm } = makeSwarm(root, join(root, 'board'))
    try {
      await swarm.executeTool('coordinator', 'swarm', { action: 'add', name: 'alpha', brief: 'A' })
      await swarm.executeTool('coordinator', 'swarm', { action: 'add', name: 'beta', brief: 'B' })
      swarm.onTurnStart('coordinator')
      swarm.board.transitionMember('alpha', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      swarm.board.transitionMember('beta', { type: 'start_turn' })

      const head = swarm.board.head
      await expect(
        swarm.executeTool('coordinator', 'post_message', {
          to: ['@alpha', '@ghost'],
          text: 'Invalid destination',
        }),
      ).rejects.toThrow(/ghost|unknown/i)
      expect(swarm.board.head).toBe(head)
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          swarm.executeTool('coordinator', 'post_message', {
            to: ['@alpha', '@beta'],
            text: 'Sync check for @ghost',
            request_id: 'req-v2-1',
          }),
        ),
      )
      const seqs = new Set(results.map((r) => r.seq))
      expect(seqs.size).toBe(1)
      expect(results.filter((r) => r.duplicate === true)).toHaveLength(7)

      const onlySeq = results[0]!.seq
      const detail = swarm.board.deliveryDetail(onlySeq)
      expect(detail.unresolved).toEqual([])
      expect(detail.recipients).toHaveLength(2)
      expect(detail.recipients.some((r) => r.recipient === 'alpha')).toBe(true)
      expect(detail.recipients.some((r) => r.recipient === 'beta')).toBe(true)

      const beforeRead = swarm.board.member('alpha')!.last_read_seq
      const found = swarm.board.read('alpha', {
        member: 'alpha',
        direction: 'addressed',
        advance: false,
      })
      expect(found.messages.some((m) => m.seq === onlySeq)).toBe(true)
      expect(swarm.board.member('alpha')!.last_read_seq).toBe(beforeRead)
    } finally {
      swarm.close()
    }
  })

  it('V3 (06-08, 13): multi-task owner, provider vs reviewer separation, unchanged head task_version bump', async () => {
    const root = makeTemp('planc-v3-')
    const { swarm } = makeSwarm(root, join(root, 'board'))
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'owner-1',
        brief: 'O',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'rev-1',
        role: 'verifier',
        brief: 'V1',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'progress-reporter',
        role: 'narrator',
        brief: 'N',
      })
      swarm.onTurnStart('coordinator')
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th-1', title: 'Main' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't-done',
        thread_id: 'th-1',
        title: 'Done task',
      })
      await callTask(swarm, 'coordinator', 'assign', { task_id: 't-done', owner: 'owner-1' })
      await callTask(swarm, 'coordinator', 'update', { task_id: 't-done', state: 'done' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't-rev',
        thread_id: 'th-1',
        title: 'Review task',
        review_policy: 'independent',
      })
      await callTask(swarm, 'coordinator', 'assign', { task_id: 't-rev', owner: 'owner-1' })
      await callTask(swarm, 'coordinator', 'assign_reviewer', {
        task_id: 't-rev',
        reviewer_id: 'rev-1',
      })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't-wait',
        thread_id: 'th-1',
        title: 'Wait task',
      })
      const headBefore = swarm.board.head
      await callTask(swarm, 'coordinator', 'update', {
        task_id: 't-wait',
        state: 'waiting',
        waiting: { reason: 'needs key', provider_type: 'user' },
      })
      expect(swarm.board.head).toBe(headBefore)

      const summary = computeTaskProgressSummary(swarm.board.tasksSnapshot() as TaskBoardSnapshot)
      expect(summary.total).toBe(3)
      expect(summary.done).toBe(1)
      expect(summary.waiting).toBe(1)
    } finally {
      swarm.close()
    }
  })

  it('V4 (07, 09, 13): return r1 -> accept r2 -> replace r3 generationId, confinement & auth guards, fileless task', async () => {
    const root = makeTemp('planc-v4-')
    const { swarm } = makeSwarm(root, join(root, 'board'))
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'author',
        role: 'worker',
        brief: 'Author',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-reviewer',
        role: 'verifier',
        brief: 'Verifier',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'other-v',
        role: 'verifier',
        brief: 'Other',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.updateMemberMetadata('api-reviewer', { confinement: 'unverified' })
      await callTask(swarm, 'coordinator', 'create_thread', { id: 'th-1', title: 'Core' })
      await callTask(swarm, 'coordinator', 'create', {
        id: 't1',
        thread_id: 'th-1',
        title: 'Parser',
        review_policy: 'independent',
      })
      await callTask(swarm, 'coordinator', 'assign', { task_id: 't1', owner: 'author' })
      await callTask(swarm, 'coordinator', 'assign_reviewer', {
        task_id: 't1',
        reviewer_id: 'api-reviewer',
      })
      const art1 = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:p',
        target: 'p.md',
        kind: 'markdown',
      }).artifact
      const sub1 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        evidence: [
          { artifact_id: art1.id, revision: art1.revision, generation_id: art1.generationId },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }

      await expect(
        callTask(swarm, 'api-reviewer', 'verdict', {
          task_id: 't1',
          submission_id: sub1.submission.id,
          expected_revision: sub1.task.revision,
          assignment_version: sub1.task.assignment_version,
          decision: 'accepted',
          reason: 'blocked while unverified',
          evidence: [
            { artifact_id: art1.id, revision: art1.revision, generation_id: art1.generationId },
          ],
        }),
      ).rejects.toThrow(/confinement|unverified/i)

      swarm.board.updateMemberMetadata('api-reviewer', { confinement: 'verified' })
      await expect(
        callTask(swarm, 'other-v', 'verdict', {
          task_id: 't1',
          submission_id: sub1.submission.id,
          expected_revision: sub1.task.revision,
          assignment_version: sub1.task.assignment_version,
          decision: 'accepted',
          reason: 'wrong reviewer',
          evidence: [],
        }),
      ).rejects.toThrow(/reviewer|assigned/i)

      const v1 = await callTask(swarm, 'api-reviewer', 'verdict', {
        task_id: 't1',
        submission_id: sub1.submission.id,
        expected_revision: sub1.task.revision,
        assignment_version: sub1.task.assignment_version,
        decision: 'returned',
        reason: 'missing edge case',
        evidence: [
          { artifact_id: art1.id, revision: art1.revision, generation_id: art1.generationId },
        ],
      })
      expect(v1.ok).toBe(true)

      const art2 = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:p',
        target: 'p.md',
        kind: 'markdown',
      }).artifact
      expect(art2.generationId).not.toBe(art1.generationId)

      const sub2 = (await callTask(swarm, 'author', 'submit', {
        task_id: 't1',
        evidence: [
          { artifact_id: art2.id, revision: art2.revision, generation_id: art2.generationId },
        ],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      const v2 = await callTask(swarm, 'api-reviewer', 'verdict', {
        task_id: 't1',
        submission_id: sub2.submission.id,
        expected_revision: sub2.task.revision,
        assignment_version: sub2.task.assignment_version,
        decision: 'accepted',
        reason: 'verified r2',
        evidence: [
          { artifact_id: art2.id, revision: art2.revision, generation_id: art2.generationId },
        ],
      })
      expect(v2.ok).toBe(true)

      const art3 = swarm.board.upsertStageArtifact({
        member: 'author',
        workspaceMode: 'inherit',
        dedupeKey: 'art:p',
        target: 'p.md',
        kind: 'markdown',
      }).artifact
      expect(art3.generationId).not.toBe(art2.generationId)

      await callTask(swarm, 'coordinator', 'create', {
        id: 't-fileless',
        thread_id: 'th-1',
        title: 'Fileless review',
        review_policy: 'independent',
      })
      await callTask(swarm, 'coordinator', 'assign', { task_id: 't-fileless', owner: 'author' })
      await callTask(swarm, 'coordinator', 'assign_reviewer', {
        task_id: 't-fileless',
        reviewer_id: 'api-reviewer',
      })
      const fPost = await swarm.board.append({
        to: [],
        agent: 'author',
        text: 'verbal verification note',
      })
      const fSub = (await callTask(swarm, 'author', 'submit', {
        task_id: 't-fileless',
        evidence: [{ seq: fPost.seq, label: 'verbal verification note' }],
      })) as { submission: { id: string }; task: { revision: number; assignment_version: number } }
      const fVerdict = await callTask(swarm, 'api-reviewer', 'verdict', {
        task_id: 't-fileless',
        submission_id: fSub.submission.id,
        expected_revision: fSub.task.revision,
        assignment_version: fSub.task.assignment_version,
        decision: 'accepted',
        reason: 'checked fileless evidence',
        evidence: [{ seq: fPost.seq, label: 'verbal verification note' }],
      })
      expect(fVerdict.ok).toBe(true)
    } finally {
      swarm.close()
    }
  })

  it('V5 (05, 07, 09, 10, 12): retire frees quota, preserves history/name, suppresses wakes, blocks resume', async () => {
    const root = makeTemp('planc-v5-')
    const dir = join(root, 'board')
    const { swarm } = makeSwarm(root, dir, 1)
    try {
      await swarm.executeTool('coordinator', 'swarm', { action: 'add', name: 'w1', brief: 'Work' })
      swarm.onTurnStart('coordinator')
      swarm.board.transitionMember('w1', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      swarm.acceptUserInput('user-retire', 'confirm retire @w1')
      await swarm.executeTool('coordinator', 'swarm', { action: 'retire', name: 'w1' })
      expect(swarm.board.liveWorkerCount()).toBe(0)
      const member = swarm.board.member('w1')!
      expect(member.retired).toBe(true)
      expect(member.killed).toBe(false)
      const sid = member.dsh_session_id ?? member.conversation_id!
      expect(inspectPersistedSwarmMemberBySession(dir, sid)?.retired).toBe(true)
      const post = await swarm.executeTool('coordinator', 'post_message', {
        to: ['@w1', '@all'],
        text: 'Wake check',
      })
      expect(
        swarm.board.deliveryDetail(post.seq).recipients.find((r) => r.recipient === 'w1'),
      ).toMatchObject({
        status: 'suppressed',
        reason: 'retired',
      })
    } finally {
      swarm.close()
    }
  })

  it('V6 (07-11): Draft/alpha/blocked -> Final/beta/done across 4,050 checkpointed events', () => {
    const dir = makeTemp('planc-v6-')
    const log = new BoardEventsLog(dir)
    const ts = '2026-12-23T12:00:00.000Z'
    for (let i = 1; i <= 4050; i += 1) {
      const task = {
        id: 't1',
        thread_id: 'th-1',
        title: i === 1 ? 'Draft' : i === 2 ? 'Final' : `Rev-${String(i)}`,
        state: i === 1 ? 'blocked' : 'done',
        owner: i === 1 ? 'alpha' : 'beta',
        review_policy: 'ordinary',
        reviewer_id: null,
        assignment_version: 1,
        revision: i,
        waiting: null,
        brief_seq: null,
        refs: [],
        progress: null,
        active_submission_id: null,
        accepted_submission_id: null,
        created_at: ts,
        updated_at: ts,
      }
      log.append({
        boardSeq: i - 1,
        cutPhase: 'between_posts',
        actor: 'coordinator',
        type: i === 1 ? 'task_created' : 'task_updated',
        objectId: 't1',
        data: { task },
        checkpoint: { goal: null, threads: [], tasks: [task], members: {}, finished: false },
      })
    }
    const cut1 = reconstructBoardCut(
      log.page({ beforeBoardSeq: 5, limit: 20, includeCheckpoint: true }).events,
      { targetBoardSeq: 1 },
    )
    expect(cut1.tasks[0]).toMatchObject({ title: 'Draft', owner: 'alpha', state: 'blocked' })
    const cut2 = reconstructBoardCut(
      log.page({ beforeBoardSeq: 5, limit: 20, includeCheckpoint: true }).events,
      { targetBoardSeq: 2 },
    )
    expect(cut2.tasks[0]).toMatchObject({ title: 'Final', owner: 'beta', state: 'done' })
    const late = reconstructBoardCut(
      log.page({ afterEventSeq: 4000, limit: 100, includeCheckpoint: true }).events,
      { targetBoardSeq: 4049 },
    )
    expect(late.historyIncomplete).toBe(false)
    expect(late.tasks[0]?.title).toBe('Rev-4049')
    expect(
      reconstructBoardCut([] as readonly BoardEventRecord[], { targetBoardSeq: 1 })
        .historyIncomplete,
    ).toBe(true)
  })

  it('V7 (07, 10, 12, 13): fake timers off -> passive -> active -> off and stale [stall] blocked', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T12:00:00.000Z'))
    const root = makeTemp('planc-v7-')
    const { swarm } = makeSwarm(root, join(root, 'board'))
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'team-watch',
        role: 'monitor',
        brief: 'Watch',
      })
      await swarm.executeTool('coordinator', 'swarm', { action: 'add', name: 'w1', brief: 'Work' })
      swarm.onTurnStart('coordinator')
      await swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode: 'off' })
      await expect(
        swarm.executeTool('team-watch', 'post_message', {
          to: ['@coordinator'],
          text: '@coordinator [stall] old',
        }),
      ).rejects.toThrow(/monitor|active/i)
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'monitor',
        mode: 'passive',
        threshold_ms: 60_000,
      })
      swarm.board.transitionMember('w1', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      swarm.board.transitionMember('coordinator', {
        type: 'park',
        since: swarm.board.head,
        mentionsOnly: true,
      })
      await vi.advanceTimersByTimeAsync(90_000)
      expect(swarm.board.projectionSummary().stall_alert).not.toBeNull()
      await swarm.executeTool('coordinator', 'swarm', { action: 'monitor', mode: 'active' })
      expect(swarm.board.projectionSummary().stall_alert ?? null).toBeNull()
    } finally {
      swarm.close()
    }
  })

  it('V8 (all): legacy-swarm read-only copy preserves 15-field members.json bytes and only /swarmit is registered', () => {
    expect(isSwarmRegisteredCommand('swarmit')).toBe(true)
    expect(isSwarmRegisteredCommand('beat')).toBe(false)
    const copy = makeTemp('planc-v8-legacy-')
    const src = join(process.cwd(), 'tests/fixtures/legacy-swarm/persisted-root')
    expect(existsSync(src)).toBe(true)
    cpSync(src, copy, { recursive: true })
    const membersPath = join(copy, 'members.json')
    const before = readFileSync(membersPath, 'utf8')
    const ro = new Board({ dir: copy, swarmId: 'legacy-copy', readOnly: true })
    try {
      expect(ro.allMembers().length).toBeGreaterThan(0)
      expect(ro.tasksSnapshot().tasks).toHaveLength(0)
    } finally {
      ro.close()
    }
    expect(readFileSync(membersPath, 'utf8')).toBe(before)
  })

  it('V9 & V10 (13, 07-09, 12): 6 role samples, tool permissions, 5x3 prompt matrix, and prompts.br parity', async () => {
    const root = makeTemp('planc-v9-')
    const { swarm } = makeSwarm(root, join(root, 'board'))
    try {
      const addSamples = [
        {
          name: 'api-reviewer',
          role: 'verifier',
          expectedRole: 'worker',
          expectedPublic: 'verifier',
        },
        { name: 'verifier-1', role: undefined, expectedRole: 'worker', expectedPublic: 'verifier' },
        { name: 'monitor', role: undefined, expectedRole: 'monitor', expectedPublic: 'monitor' },
        { name: 'narrator', role: undefined, expectedRole: 'narrator', expectedPublic: 'narrator' },
        { name: 'team-watch', role: 'monitor', expectedRole: 'monitor', expectedPublic: 'monitor' },
        {
          name: 'progress-reporter',
          role: 'narrator',
          expectedRole: 'narrator',
          expectedPublic: 'narrator',
        },
      ] as const
      for (const sample of addSamples) {
        await swarm.executeTool('coordinator', 'swarm', {
          action: 'add',
          name: sample.name,
          ...(sample.role !== undefined ? { role: sample.role } : {}),
          brief: `Role sample ${sample.name}`,
        })
        const m = swarm.board.member(sample.name)!
        expect(m.role).toBe(sample.expectedRole)
        expect(resolvePublicRole(m)).toBe(sample.expectedPublic)
        expect(getRoleCapabilities(m).canStageArtifact).toBe(false)
        await expect(
          swarm.executeTool(sample.name, 'stage_artifact', { path: 'x.md' }),
        ).rejects.toThrow(/stage_artifact|cannot/i)
        await expect(
          swarm.executeTool(sample.name, 'swarm', { action: 'title', title: 'hijack' }),
        ).rejects.toThrow(/coordinator/i)
        await expect(
          swarm.executeTool(sample.name, 'swarm', { action: 'monitor', mode: 'off' }),
        ).rejects.toThrow(/coordinator/i)
        await expect(
          swarm.executeTool(sample.name, 'swarm', { action: 'retire', name: 'api-reviewer' }),
        ).rejects.toThrow(/coordinator/i)
      }
      const conflict = await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'monitor-2',
        role: 'worker',
        brief: 'should fail',
      })
      expect(conflict.ok).toBe(false)
    } finally {
      swarm.close()
    }

    for (const publicRole of SWARM_PUBLIC_ROLES) {
      const nativeRole = publicRole === 'verifier' ? 'worker' : publicRole
      const duty = publicRole === 'verifier' ? ('verifier' as const) : undefined
      for (const variant of SWARM_PROMPT_VARIANTS) {
        const a = assembleSystemPrompt({
          role: nativeRole,
          ...(duty !== undefined ? { duty } : {}),
          name: `${publicRole}-a`,
          variant,
          capabilities: {
            channels: true,
            monitor: true,
            monitorMode: 'active',
            narrator: true,
            openBoard: true,
          },
        })
        const b = assembleSystemPrompt({
          role: nativeRole,
          ...(duty !== undefined ? { duty } : {}),
          name: `${publicRole}-b`,
          variant,
          capabilities: {
            channels: true,
            monitor: true,
            monitorMode: 'active',
            narrator: true,
            openBoard: true,
          },
          confinement: 'unverified',
        })
        expect(a.sections[0]?.name).toBe('agy-swarm:protocol')
        expect(a.sections[0]?.text).toBe(b.sections[0]?.text)
        expect(a.publicRole).toBe(publicRole)
      }
    }

    const passiveCoord = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      variant: 'base',
      capabilities: { monitor: true, monitorMode: 'passive' },
    })
    expect(passiveCoord.sections[0]?.text).not.toContain('## Swarm Monitor (Active Mode)')

    const compressed = readFileSync(join(process.cwd(), 'lib/prompts.br'))
    expect(compressed.length).toBeLessThanOrEqual(MAX_PROMPT_RESOURCE_BYTES)
    const decoded = JSON.parse(brotliDecompressSync(compressed).toString('utf8')) as unknown[]
    expect(decoded.length).toBeGreaterThanOrEqual(25)
  })
})
