import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DshAgentComposer, DshSessionRegistry, type DshRuntimeProvider } from '@host/adapter'
import { createDsh03RuntimeProvider, createDsh04RuntimeProvider } from '@fixtures/dsh-runtime'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import type {
  SwarmMemberDuty,
  SwarmMemberRole,
  SwarmPublicRole,
  TaskRecord,
  TaskSubmission,
  TaskThread,
  TaskVerdict,
} from '@shared'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from './swarm/scripted/adapter.ts'

const tempDirs: string[] = []

function makeHarness() {
  const root = mkdtempSync(join(tmpdir(), 'swarmbeat-t01-'))
  tempDirs.push(root)
  const dir = join(root, 'board')
  const adapter = new ScriptedSwarmAdapter({
    swarmDir: dir,
    workspaceRoot: root,
    models: ['mock-fast'],
  })
  const swarm = new SwarmOrchestrator({
    dir,
    swarmId: 'task-read-model',
    workspaceRoot: root,
    maxLiveWorkers: 8,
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

interface TaskOutcome {
  readonly ok: true
  readonly open_board: string
  readonly task?: TaskRecord
  readonly next_action?: string
  readonly tasks?: readonly TaskRecord[]
  readonly thread?: TaskThread
  readonly threads?: readonly TaskThread[]
  readonly submission?: TaskSubmission
  readonly verdict?: TaskVerdict
  readonly submissions?: readonly TaskSubmission[]
  readonly verdicts?: readonly TaskVerdict[]
  readonly brief_seq?: number
  readonly duplicate?: boolean
}

async function captureRoleTools(
  spec: {
    readonly name: string
    readonly role: SwarmMemberRole
    readonly duty?: SwarmMemberDuty
    readonly publicRole?: SwarmPublicRole
  },
  provider: DshRuntimeProvider = createDsh03RuntimeProvider(),
) {
  const tools = new Map<string, ToolDefinition>()
  const skills = new Set<string>()
  const fakeAgent = {
    id: `agent-${spec.name}`,
    session: { id: `agent-${spec.name}`, header: { cwd: '/tmp' } },
    ctx: {
      on: () => () => undefined,
      skills: {
        register: ({ name }: { name: string }) => {
          skills.add(name)
          return () => skills.delete(name)
        },
      },
      tools: {
        register: (def: ToolDefinition) => {
          tools.set(def.name, def)
          return () => tools.delete(def.name)
        },
        restrict: () => () => undefined,
        guard: () => () => undefined,
      },
      systemPrompt: {
        getSectionOrder: () => 600,
        section: () => () => undefined,
      },
    },
  } as unknown as Agent
  const composer = new DshAgentComposer({
    ctx: {} as Context,
    provider,
    registry: new DshSessionRegistry(),
    requireRuntime: () => ({
      channelsEnabled: true,
      resolveMember: () => null,
      assembleMemberPrompt: () => ({ fullText: 'test', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnEnd: () => undefined,
      onAssistantText: () => undefined,
      onUserInput: () => undefined,
      onMentionsAdmitted: () => undefined,
      onPreStep: () => null,
      onTurnStopping: () => Promise.resolve(),
      onTurnError: () => Promise.resolve(),
      onTurnAborted: () => undefined,
      executeTool: () => Promise.resolve({ ok: true } as never),
    }),
  })
  if (spec.role === 'coordinator') {
    composer.composeCoordinator(fakeAgent, { baseSystemPrompt: 'coord' })
  } else {
    await composer.composeMember(fakeAgent, {
      memberName: spec.name,
      role: spec.role,
      ...(spec.duty !== undefined ? { duty: spec.duty } : {}),
      ...(spec.publicRole !== undefined ? { publicRole: spec.publicRole } : {}),
      baseSystemPrompt: 'member',
      workspace: null,
    })
  }
  if (!tools.has('swarm')) throw new Error(`missing swarm tool for ${spec.name}`)
  return { tools, skills }
}

async function callTask(
  swarm: SwarmOrchestrator,
  actor: string,
  args: Record<string, unknown>,
): Promise<TaskOutcome> {
  return (await swarm.executeTool(actor, 'swarm', {
    action: 'task',
    ...args,
  })) as TaskOutcome
}

async function seedShortFixture(swarm: SwarmOrchestrator) {
  await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    name: 'alpha',
    role: 'worker',
    brief: 'Author alpha',
    workspace: 'inherit',
  })
  await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    name: 'beta',
    role: 'worker',
    brief: 'Author beta',
    workspace: 'inherit',
  })
  await swarm.executeTool('coordinator', 'swarm', {
    action: 'add',
    name: 'checker',
    role: 'verifier',
    brief: 'Verify work',
    workspace: 'inherit',
  })
  swarm.onTurnStart('coordinator')
  swarm.board.updateMemberMetadata('checker', { confinement: 'verified' })

  await swarm.executeTool('coordinator', 'swarm', {
    action: 'task',
    task_op: 'set_goal',
    title: 'Ship lean task reads',
  })
  for (let i = 1; i <= 4; i += 1) {
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'create_thread',
      payload: JSON.stringify({ id: `th-${String(i)}`, title: `Thread ${String(i)}`, goal: 'g' }),
    })
  }
  for (let i = 1; i <= 8; i += 1) {
    const threadId = `th-${String(((i - 1) % 4) + 1)}`
    const owner = i % 2 === 1 ? 'alpha' : 'beta'
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'create',
      thread_id: threadId,
      title: `Task ${String(i)}`,
      acceptance: `Criteria ${String(i)}`,
      review_policy: i <= 6 ? 'independent' : 'ordinary',
      payload: JSON.stringify({ id: `t-${String(i)}` }),
    })
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'assign',
      task_id: `t-${String(i)}`,
      owner,
      payload: JSON.stringify({
        brief: `Work on task ${String(i)}`,
        request_id: `req-${String(i)}`,
      }),
    })
    if (i <= 6) {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign_reviewer',
        task_id: `t-${String(i)}`,
        reviewer_id: 'checker',
      })
      const t = swarm.board.tasks.getTask(`t-${String(i)}`)!
      const evidencePost = await swarm.executeTool(owner, 'post_message', {
        to: [],
        text: `Evidence for t-${String(i)}`,
      })
      const subRes = await callTask(swarm, owner, {
        task_op: 'submit',
        task_id: `t-${String(i)}`,
        expected_revision: t.revision,
        payload: JSON.stringify({ summary: `Submit ${String(i)}`, seq: evidencePost.seq }),
      })
      const afterSub = swarm.board.tasks.getTask(`t-${String(i)}`)!
      await callTask(swarm, 'checker', {
        task_op: 'verdict',
        task_id: `t-${String(i)}`,
        submission_id: subRes.submission!.id,
        decision: i === 1 ? 'returned' : 'accepted',
        expected_revision: afterSub.revision,
        payload: JSON.stringify({
          assignment_version: afterSub.assignment_version,
          reason: i === 1 ? 'Needs fix on edge case' : 'Looks good',
        }),
      })
    }
  }
}

describe('Ticket 01 bounded task read model and flat args', () => {
  it('returns only task, latest verdict, and at most two distinct submissions across 24 returns and resubmission', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'builder',
        role: 'worker',
        brief: 'Build',
        workspace: 'inherit',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'checker',
        role: 'verifier',
        brief: 'Check',
        workspace: 'inherit',
      })
      swarm.onTurnStart('coordinator')
      swarm.board.updateMemberMetadata('checker', { confinement: 'verified' })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create_thread',
        payload: JSON.stringify({ id: 'th', title: 'Main thread' }),
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'create',
        thread_id: 'th',
        title: 'Target task',
        review_policy: 'independent',
        payload: JSON.stringify({ id: 't1' }),
      })

      const emptyGet = await callTask(swarm, 'coordinator', {
        task_op: 'get',
        task_id: 't1',
      })
      expect(emptyGet.submissions).toEqual([])
      expect(emptyGet.verdicts).toEqual([])
      expect(emptyGet).not.toHaveProperty('tasks')
      expect(emptyGet).not.toHaveProperty('threads')
      expect(emptyGet).not.toHaveProperty('assign_requests')

      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign',
        task_id: 't1',
        owner: 'builder',
      })
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'assign_reviewer',
        task_id: 't1',
        reviewer_id: 'checker',
      })

      let lastReturnedSubId = ''
      let lastReturnedVerdictId = ''
      for (let i = 1; i <= 24; i += 1) {
        const current = swarm.board.tasks.getTask('t1')!
        const ev = await swarm.executeTool('builder', 'post_message', {
          to: [],
          text: `Round ${String(i)}`,
        })
        const sub = await callTask(swarm, 'builder', {
          task_op: 'submit',
          task_id: 't1',
          expected_revision: current.revision,
          payload: JSON.stringify({ summary: `Sub ${String(i)}`, seq: ev.seq }),
        })
        if (i === 1) {
          const pendingGet = await callTask(swarm, 'checker', {
            task_op: 'get',
            task_id: 't1',
          })
          expect(pendingGet.submissions?.map((s) => s.id)).toEqual([sub.submission!.id])
          expect(pendingGet.verdicts).toEqual([])
        }
        const afterSub = swarm.board.tasks.getTask('t1')!
        const vrd = await callTask(swarm, 'checker', {
          task_op: 'verdict',
          task_id: 't1',
          submission_id: sub.submission!.id,
          decision: 'returned',
          expected_revision: afterSub.revision,
          payload: JSON.stringify({
            assignment_version: afterSub.assignment_version,
            reason: `Return ${String(i)}`,
          }),
        })
        lastReturnedSubId = sub.submission!.id
        lastReturnedVerdictId = vrd.verdict!.id
      }

      const returnedGet = await callTask(swarm, 'builder', {
        task_op: 'get',
        task_id: 't1',
      })
      expect(returnedGet.task?.active_submission_id).toBeNull()
      expect(returnedGet.verdicts?.map((v) => v.id)).toEqual([lastReturnedVerdictId])
      expect(returnedGet.submissions?.map((s) => s.id)).toEqual([lastReturnedSubId])

      const evFinal = await swarm.executeTool('builder', 'post_message', { to: [], text: 'Final' })
      const finalSub = await callTask(swarm, 'builder', {
        task_op: 'submit',
        task_id: 't1',
        expected_revision: returnedGet.task!.revision,
        payload: JSON.stringify({ summary: 'Sub 25', seq: evFinal.seq }),
      })

      const resubGet = await callTask(swarm, 'checker', {
        task_op: 'get',
        task_id: 't1',
      })
      expect(resubGet.verdicts).toHaveLength(1)
      expect(resubGet.verdicts![0]?.id).toBe(lastReturnedVerdictId)
      expect(resubGet.verdicts![0]?.submission_id).toBe(lastReturnedSubId)
      expect(resubGet.submissions).toHaveLength(2)
      expect(new Set(resubGet.submissions!.map((s) => s.id))).toEqual(
        new Set([lastReturnedSubId, finalSub.submission!.id]),
      )

      await expect(
        swarm.executeTool('checker', 'swarm', {
          action: 'task',
          task_op: 'verdict',
          task_id: 't1',
          submission_id: lastReturnedSubId,
          decision: 'accepted',
          expected_revision: resubGet.task!.revision,
          payload: JSON.stringify({
            assignment_version: resubGet.task!.assignment_version,
            reason: 'Wrong old submission',
          }),
        }),
      ).rejects.toThrow(/terminal verdict/i)

      const accepted = await callTask(swarm, 'checker', {
        task_op: 'verdict',
        task_id: 't1',
        submission_id: resubGet.task!.active_submission_id!,
        decision: 'accepted',
        expected_revision: resubGet.task!.revision,
        payload: JSON.stringify({
          assignment_version: resubGet.task!.assignment_version,
          reason: 'Verified sub 25',
        }),
      })
      expect(accepted.task?.state).toBe('done')

      const acceptedGet = await callTask(swarm, 'coordinator', {
        task_op: 'get',
        task_id: 't1',
      })
      expect(acceptedGet.submissions?.map((s) => s.id)).toEqual([finalSub.submission!.id])
      expect(acceptedGet.verdicts?.map((v) => v.decision)).toEqual(['accepted'])
    } finally {
      swarm.close()
    }
  })

  it('filters task list cleanly, hides assign_requests, and meets short/long byte invariants', async () => {
    const { swarm, dir } = makeHarness()
    try {
      await seedShortFixture(swarm)

      const fullList = await callTask(swarm, 'coordinator', {
        task_op: 'list',
      })
      expect(fullList).not.toHaveProperty('assign_requests')
      expect(fullList.tasks).toHaveLength(8)
      expect(fullList.threads).toHaveLength(4)
      expect(fullList.submissions).toHaveLength(6)
      expect(fullList.verdicts).toHaveLength(6)

      const persisted = JSON.parse(readFileSync(join(dir, 'tasks.json'), 'utf8')) as {
        assign_requests?: Record<string, unknown>
      }
      expect(Object.keys(persisted.assign_requests ?? {})).toHaveLength(8)

      const byThread = await callTask(swarm, 'coordinator', {
        task_op: 'list',
        thread_id: 'th-1',
      })
      expect(byThread.tasks?.map((t) => t.id)).toEqual(['t-1', 't-5'])
      expect(byThread.threads?.map((th) => th.id)).toEqual(['th-1'])
      expect(byThread.submissions?.map((s) => s.task_id)).toEqual(['t-1', 't-5'])
      expect(byThread.verdicts?.map((v) => v.task_id)).toEqual(['t-1', 't-5'])
      expect(byThread).not.toHaveProperty('assign_requests')

      const byState = await callTask(swarm, 'coordinator', {
        task_op: 'list',
        state: 'done',
      })
      expect(byState.tasks?.map((t) => t.id)).toEqual(['t-2', 't-3', 't-4', 't-5', 't-6'])

      const byOwner = await callTask(swarm, 'coordinator', {
        task_op: 'list',
        owner: '@alpha',
      })
      expect(byOwner.tasks?.map((t) => t.id)).toEqual(['t-1', 't-3', 't-5', 't-7'])

      const intersection = await callTask(swarm, 'coordinator', {
        task_op: 'list',
        thread_id: 'th-1',
        state: 'done',
        owner: 'alpha',
      })
      expect(intersection.tasks?.map((t) => t.id)).toEqual(['t-5'])
      expect(intersection.threads?.map((th) => th.id)).toEqual(['th-1'])
      expect(intersection.submissions?.map((s) => s.task_id)).toEqual(['t-5'])
      expect(intersection.verdicts?.map((v) => v.task_id)).toEqual(['t-5'])

      const otherOwner = await callTask(swarm, 'coordinator', {
        task_op: 'list',
        thread_id: 'th-1',
        state: 'done',
        owner: 'beta',
      })
      expect(otherOwner).toMatchObject({ tasks: [], threads: [], submissions: [], verdicts: [] })

      const empty = await callTask(swarm, 'coordinator', {
        task_op: 'list',
        thread_id: 'th-1',
        state: 'blocked',
      })
      expect(empty.tasks).toEqual([])
      expect(empty.threads).toEqual([])
      expect(empty.submissions).toEqual([])
      expect(empty.verdicts).toEqual([])

      const shortGet = await callTask(swarm, 'coordinator', {
        task_op: 'get',
        task_id: 't-1',
      })
      const targetTask = swarm.board.tasks.getTask('t-1')!
      const trunkBaselineGet = {
        ok: true,
        task: targetTask,
        ...swarm.board.tasksSnapshot(),
        ...(shortGet.next_action ? { next_action: shortGet.next_action } : {}),
        open_board: shortGet.open_board,
      }
      const getBytes = Buffer.byteLength(JSON.stringify(shortGet), 'utf8')
      const baselineBytes = Buffer.byteLength(JSON.stringify(trunkBaselineGet), 'utf8')
      process.stdout.write(
        `[T01 bytes] shortGet=${String(getBytes)}B trunkBaselineGet=${String(baselineBytes)}B reduction=${((1 - getBytes / baselineBytes) * 100).toFixed(1)}%\n`,
      )
      expect(shortGet).not.toHaveProperty('tasks')
      expect(shortGet).not.toHaveProperty('threads')
      expect(shortGet).not.toHaveProperty('assign_requests')
      expect(getBytes).toBeLessThan(1500)
      expect(getBytes).toBeLessThanOrEqual(baselineBytes * 0.25)

      const longAcceptance = '测'.repeat(4000)
      await callTask(swarm, 'coordinator', {
        task_op: 'update',
        task_id: 't-8',
        acceptance: longAcceptance,
      })
      const getShortWithLongOther = await callTask(swarm, 'coordinator', {
        task_op: 'get',
        task_id: 't-1',
      })
      expect(Buffer.byteLength(JSON.stringify(getShortWithLongOther), 'utf8')).toBe(getBytes)

      const getLongTarget = await callTask(swarm, 'coordinator', {
        task_op: 'get',
        task_id: 't-8',
      })
      process.stdout.write(
        `[T01 long] unrelatedGet=${String(Buffer.byteLength(JSON.stringify(getShortWithLongOther), 'utf8'))}B longTargetGet=${String(Buffer.byteLength(JSON.stringify(getLongTarget), 'utf8'))}B list=${String(Buffer.byteLength(JSON.stringify(await callTask(swarm, 'coordinator', { task_op: 'list' })), 'utf8'))}B\n`,
      )
      expect(getLongTarget.task?.acceptance).toBe(longAcceptance)
    } finally {
      swarm.close()
    }
  })

  async function createFlatTask(swarm: SwarmOrchestrator) {
    await swarm.executeTool('coordinator', 'swarm', {
      action: 'task',
      task_op: 'create_thread',
      title: 'Flat Thread',
      payload: JSON.stringify({ id: 'flat-th' }),
    })
    return callTask(swarm, 'coordinator', {
      task_op: 'create',
      thread_id: 'flat-th',
      title: 'Flat Task',
      acceptance: 'Works',
      review_policy: 'ordinary',
      payload: JSON.stringify({ id: 'flat-t', title: 'Flat Task' }),
    })
  }

  it('merges flat args with matching payloads and rejects malformed or conflicting fields without writing', async () => {
    const { swarm } = makeHarness()
    try {
      const titled = await swarm.executeTool('coordinator', 'swarm', {
        action: 'title',
        title: 'Swarm Title',
      })
      expect(titled).toMatchObject({ ok: true, title: 'Swarm Title' })

      const created = await createFlatTask(swarm)
      expect(created.task).toMatchObject({
        id: 'flat-t',
        title: 'Flat Task',
        acceptance: 'Works',
        review_policy: 'ordinary',
      })

      const beforeConflict = {
        version: swarm.board.tasks.version,
        eventHead: swarm.board.events.eventHead,
        head: swarm.board.head,
      }
      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'update',
          task_id: 'flat-t',
          title: 'A',
          payload: JSON.stringify({ title: 'B' }),
        }),
      ).rejects.toThrow(/conflicting title/)
      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'update',
          task_id: 'flat-t',
          payload: '{not json',
        }),
      ).rejects.toThrow()
      expect({
        version: swarm.board.tasks.version,
        eventHead: swarm.board.events.eventHead,
        head: swarm.board.head,
      }).toEqual(beforeConflict)
    } finally {
      swarm.close()
    }
  })

  it('deduplicates assign request_id retries and rejects changed briefs without reposting', async () => {
    const { swarm } = makeHarness()
    try {
      await swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'alpha',
        role: 'worker',
        brief: 'Alpha',
        workspace: 'inherit',
      })
      swarm.onTurnStart('coordinator')

      await createFlatTask(swarm)
      const firstAssign = await callTask(swarm, 'coordinator', {
        task_op: 'assign',
        task_id: 'flat-t',
        owner: 'alpha',
        payload: JSON.stringify({ brief: 'Start flat-t', request_id: 'assign-1' }),
      })
      expect(firstAssign.brief_seq).toBeTypeOf('number')
      const headAfterFirst = swarm.board.head
      const versionAfterFirst = swarm.board.tasks.version
      const eventsAfterFirst = swarm.board.events.eventHead

      const replayAssign = await callTask(swarm, 'coordinator', {
        task_op: 'assign',
        task_id: 'flat-t',
        owner: 'alpha',
        payload: JSON.stringify({ brief: 'Start flat-t', request_id: 'assign-1' }),
      })
      expect(replayAssign).toMatchObject({
        ok: true,
        duplicate: true,
        brief_seq: firstAssign.brief_seq,
      })
      expect(swarm.board.head).toBe(headAfterFirst)
      expect(swarm.board.tasks.version).toBe(versionAfterFirst)
      expect(swarm.board.events.eventHead).toBe(eventsAfterFirst)

      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'assign',
          task_id: 'flat-t',
          owner: 'alpha',
          payload: JSON.stringify({ brief: 'Different brief', request_id: 'assign-1' }),
        }),
      ).rejects.toThrow(/conflict/)
      expect(swarm.board.head).toBe(headAfterFirst)
      expect(swarm.board.tasks.version).toBe(versionAfterFirst)
      expect(swarm.board.events.eventHead).toBe(eventsAfterFirst)

      await expect(
        swarm.executeTool('coordinator', 'swarm', {
          action: 'task',
          task_op: 'update',
          task_id: 'flat-t',
          state: 'done',
          expected_revision: 99,
        }),
      ).rejects.toThrow(/revision conflict/)
    } finally {
      swarm.close()
    }
  })

  it.each([
    { line: '0.3', create: createDsh03RuntimeProvider },
    { line: '0.4', create: createDsh04RuntimeProvider },
  ])(
    'registers post_message for Workers and hides it from Narrators on DSH $line',
    async ({ create }) => {
      const provider = create()
      const worker = await captureRoleTools({ name: 'alpha', role: 'worker' }, provider)
      const narrator = await captureRoleTools({ name: 'scribe', role: 'narrator' }, provider)
      expect(worker.tools.has('post_message')).toBe(true)
      expect(narrator.tools.has('post_message')).toBe(false)
      expect([...worker.skills]).toEqual(['swarm-worker-ops'])
      expect([...narrator.skills]).toEqual(['swarm-narrator-schema'])
    },
  )

  it('registers the task operations available to each role', async () => {
    const { tools: coordTools } = await captureRoleTools({
      name: 'coordinator',
      role: 'coordinator',
    })
    const { tools: workerTools } = await captureRoleTools({ name: 'alpha', role: 'worker' })
    const { tools: verifierTools } = await captureRoleTools({
      name: 'checker',
      role: 'worker',
      duty: 'verifier',
      publicRole: 'verifier',
    })
    const { tools: monitorTools } = await captureRoleTools({ name: 'watcher', role: 'monitor' })
    const { tools: narratorTools } = await captureRoleTools({ name: 'scribe', role: 'narrator' })
    const actionEnum = (tool: ToolDefinition | undefined) => {
      if (!tool) return undefined
      const params = tool.parameters as {
        properties?: { action?: { enum?: readonly string[] } }
        action?: { enum?: readonly string[] }
      }
      return params.properties?.action?.enum ?? params.action?.enum
    }
    expect(actionEnum(coordTools.get('swarm'))).not.toContain('task')
    expect(actionEnum(coordTools.get('swarm_thread'))).toEqual([
      'set_goal',
      'create',
      'update',
      'list',
    ])
    expect(actionEnum(coordTools.get('swarm_task'))).toEqual([
      'list',
      'get',
      'create',
      'assign',
      'assign_reviewer',
      'update',
      'move',
      'reopen',
    ])
    expect(workerTools.get('swarm_thread')).toBeUndefined()
    expect(actionEnum(workerTools.get('swarm_task'))).toEqual(['list', 'get', 'update', 'submit'])
    expect(actionEnum(verifierTools.get('swarm_task'))).toEqual(['list', 'get', 'verdict'])
    expect(monitorTools.get('swarm_task')).toBeUndefined()
    expect(actionEnum(narratorTools.get('swarm_task'))).toEqual(['list', 'get'])
  })
})
