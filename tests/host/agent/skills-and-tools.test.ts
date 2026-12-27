import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  REVIEW_POLICIES,
  SWARM_ADDABLE_ROLES,
  SWARM_CHANNEL_OPS,
  SWARM_MONITOR_MODES,
  SWARM_POST_KINDS,
  SWARM_THREAD_OPS,
  SWARM_TOOL_NAMES,
  SWARM_WORKSPACE_MODES,
  SwarmOverviewViewSchema,
  TASK_STATES,
  VERDICT_DECISIONS,
  type SwarmMemberDuty,
  type SwarmMemberRole,
  type SwarmPublicRole,
} from '@shared'
import { assembleSystemPrompt, skillsForPublicRole, TOOL_JSON_SCHEMAS } from '@host/agent'
import { buildSwarmToolsForMember } from '@host'
import { DshAgentComposer, DshSessionRegistry } from '@host/adapter'
import { createDsh03RuntimeProvider } from '@host/providers'
import { SwarmOrchestrator } from '@host/swarm'
import { ScriptedSwarmAdapter } from '../swarm/scripted/adapter.ts'

interface SkillDefLike {
  readonly name: string
  readonly description: string
  readonly content: string
  readonly invocation: {
    readonly modelInvocable: boolean
    readonly userInvocable: boolean
  }
}

function propsOf(tool: { readonly parameters: unknown }): Record<string, { enum?: string[] }> {
  return (tool.parameters as { properties: Record<string, { enum?: string[] }> }).properties
}

describe('Architecture B tools, scoped DSH skills, and full-stack eager context budgets', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exposes capped 7-tool SWARM_TOOL_NAMES with role-pruned swarm_thread and swarm_task schemas', () => {
    expect(SWARM_TOOL_NAMES).toEqual([
      'swarm',
      'swarm_thread',
      'swarm_task',
      'post_message',
      'read_board',
      'swarm_wait',
      'stage_artifact',
    ])

    const noopExec = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']

    const coordTools = buildSwarmToolsForMember(noopExec, 'coordinator', {
      role: 'coordinator',
      channels: true,
    })
    expect(Object.keys(coordTools).sort()).toEqual([...SWARM_TOOL_NAMES].sort())
    const coordSwarmProps = propsOf(coordTools.swarm)
    expect(coordSwarmProps['action']?.enum).not.toContain('task')
    expect(coordSwarmProps['task_op']).toBeUndefined()
    const threadProps = propsOf(coordTools.swarm_thread!)
    expect(threadProps['action']?.enum).toEqual(['set_goal', 'create', 'update', 'list'])
    const coordTaskProps = propsOf(coordTools.swarm_task!)
    expect(coordTaskProps['action']).toHaveProperty(
      'description',
      expect.stringMatching(/update.*state.*move.*thread_id/i),
    )
    expect(coordTaskProps['action']?.enum).toEqual([
      'list',
      'get',
      'create',
      'assign',
      'assign_reviewer',
      'update',
      'move',
      'reopen',
    ])

    const workerTools = buildSwarmToolsForMember(noopExec, 'api-owner', {
      role: 'worker',
      channels: true,
    })
    expect(workerTools.swarm_thread).toBeUndefined()
    expect(workerTools.stage_artifact).toBeDefined()
    const workerTaskProps = propsOf(workerTools.swarm_task!)
    expect(workerTaskProps['action']?.enum).toEqual(['list', 'get', 'update', 'submit'])
    expect(workerTaskProps['evidence']).toBeDefined()
    expect(workerTaskProps['decision']).toBeUndefined()
    expect(workerTaskProps['reviewer_id']).toBeUndefined()

    const verifierTools = buildSwarmToolsForMember(noopExec, 'qa-rev', {
      role: 'worker',
      duty: 'verifier',
      channels: true,
    })
    expect(verifierTools.swarm_thread).toBeUndefined()
    expect(verifierTools.stage_artifact).toBeUndefined()
    const verifierTaskProps = propsOf(verifierTools.swarm_task!)
    expect(verifierTaskProps['action']?.enum).toEqual(['list', 'get', 'verdict'])
    expect(verifierTaskProps['submission_id']).toBeDefined()
    expect(verifierTaskProps['decision']).toBeDefined()
    expect(verifierTaskProps['assignment_version']).toBeDefined()
    expect(verifierTaskProps['reason']).toBeDefined()

    const monitorTools = buildSwarmToolsForMember(noopExec, 'monitor', {
      role: 'monitor',
      channels: true,
    })
    expect(monitorTools.swarm_thread).toBeUndefined()
    expect(monitorTools.swarm_task).toBeUndefined()
    expect(monitorTools.stage_artifact).toBeUndefined()

    const narratorTools = buildSwarmToolsForMember(noopExec, 'narrator', {
      role: 'narrator',
      channels: true,
    })
    expect(narratorTools.swarm_thread).toBeUndefined()
    expect(narratorTools.stage_artifact).toBeUndefined()
    const narratorTaskProps = propsOf(narratorTools.swarm_task!)
    expect(narratorTaskProps['action']?.enum).toEqual(['list', 'get'])
  })

  it('executes Turn-1 planning, flat-arg worker submit, and flat-arg verifier verdict end to end', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-archb-e2e-'))
    tempDirs.push(dir)
    const ws = join(dir, 'ws')
    const boardDir = join(dir, 'board')
    mkdirSync(ws, { recursive: true })

    const adapter = new ScriptedSwarmAdapter({
      swarmDir: boardDir,
      workspaceRoot: ws,
      models: ['mock-fast'],
    })
    const orch = new SwarmOrchestrator({
      dir: boardDir,
      swarmId: 'arch-b-e2e',
      workspaceRoot: ws,
      adapter,
      channels: true,
    })
    adapter.attachOrchestrator(orch)
    orch.ensureCoordinator({ model: 'mock-fast' })
    writeFileSync(join(ws, 'report.md'), '# CSV Report\nAll 14 tests pass.\n')

    try {
      await expect(
        orch.executeTool('coordinator', 'post_message', { text: 'early post' }),
      ).rejects.toThrow(/not available until your next turn/i)

      const goalRes = await orch.executeTool('coordinator', 'swarm_thread' as never, {
        action: 'set_goal',
        title: 'Ship CSV exporter',
        goal: 'Export CSV cleanly with unit tests and formal review.',
      })
      expect(goalRes).toMatchObject({ ok: true })

      const threadRes = (await orch.executeTool('coordinator', 'swarm_thread' as never, {
        action: 'create',
        id: 'th-csv',
        title: 'CSV export pipeline',
        goal: 'Core implementation and test coverage',
      })) as unknown as { ok: boolean; thread: { id: string } }
      expect(threadRes.ok).toBe(true)
      expect(threadRes.thread.id).toBe('th-csv')

      const taskRes = (await orch.executeTool('coordinator', 'swarm_task' as never, {
        action: 'create',
        task_id: 't-csv',
        thread_id: 'th-csv',
        title: 'Implement CSV helper',
        acceptance: '14/14 unit tests pass',
        review_policy: 'independent',
      })) as unknown as { ok: boolean; task: { id: string; revision: number } }
      expect(taskRes.ok).toBe(true)
      expect(taskRes.task.id).toBe('t-csv')

      await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-owner',
        brief: 'Implement CSV helper and stage report.md',
      })
      await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'qa-rev',
        role: 'verifier',
        brief: 'Verify t-csv read-only',
      })
      orch.board.updateMemberMetadata('qa-rev', { confinement: 'verified' })

      await orch.executeTool('coordinator', 'swarm_task' as never, {
        action: 'assign',
        task_id: 't-csv',
        owner: 'api-owner',
      })
      await orch.executeTool('coordinator', 'swarm_task' as never, {
        action: 'assign_reviewer',
        task_id: 't-csv',
        reviewer_id: 'qa-rev',
      })

      await expect(
        orch.executeTool('api-owner', 'swarm_thread' as never, {
          action: 'create',
          title: 'illegal',
        }),
      ).rejects.toThrow(/coordinator/i)

      const staged = await orch.executeTool('api-owner', 'stage_artifact', {
        path: 'report.md',
        title: 'CSV Report',
      })

      const refreshedWorker = (await orch.executeTool('api-owner', 'swarm_task' as never, {
        action: 'get',
        task_id: 't-csv',
      })) as unknown as { task: { revision: number } }

      const submitted = (await orch.executeTool('api-owner', 'swarm_task' as never, {
        action: 'submit',
        task_id: 't-csv',
        expected_revision: refreshedWorker.task.revision,
        summary: '14/14 unit tests pass',
        evidence: [{ artifact_id: staged.artifactId, revision: staged.revision }],
      })) as unknown as { ok: boolean; submission: { id: string } }
      expect(submitted.ok).toBe(true)

      const refreshedVerifier = (await orch.executeTool('qa-rev', 'swarm_task' as never, {
        action: 'get',
        task_id: 't-csv',
      })) as unknown as {
        task: { revision: number; assignment_version: number; active_submission_id: string }
      }

      const verdict = (await orch.executeTool('qa-rev', 'swarm_task' as never, {
        action: 'verdict',
        task_id: 't-csv',
        submission_id: refreshedVerifier.task.active_submission_id,
        decision: 'accepted',
        expected_revision: refreshedVerifier.task.revision,
        assignment_version: refreshedVerifier.task.assignment_version,
        reason: 'Verified report.md revision 1 and reran all 14 tests read-only.',
      })) as unknown as { ok: boolean; task: { state: string } }
      expect(verdict.ok).toBe(true)
      expect(verdict.task.state).toBe('done')

      const legacyList = await orch.executeTool('coordinator', 'swarm', {
        action: 'task',
        task_op: 'list',
      })
      expect(legacyList).toMatchObject({ ok: true })
    } finally {
      orch.close()
    }
  })

  it('defines role-scoped non-user-invocable DSH skills and preserves skills:false fallback', () => {
    const coordSkills = skillsForPublicRole('coordinator')
    expect(coordSkills.map((s) => s.name)).toEqual(['swarm-ops'])
    expect(coordSkills[0]?.invocation).toEqual({ modelInvocable: true, userInvocable: false })

    const workerSkills = skillsForPublicRole('worker')
    expect(workerSkills.map((s) => s.name)).toEqual(['swarm-worker-ops'])
    expect(workerSkills[0]?.invocation).toEqual({ modelInvocable: true, userInvocable: false })

    expect(skillsForPublicRole('verifier')).toEqual([])
    expect(skillsForPublicRole('monitor')).toEqual([])

    const narratorSkills = skillsForPublicRole('narrator')
    expect(narratorSkills.map((s) => s.name)).toEqual(['swarm-narrator-schema'])
    const jsonMatch = narratorSkills[0]?.content.match(/```json\n([\s\S]*?)\n```/)
    expect(jsonMatch).not.toBeNull()
    const parsed = SwarmOverviewViewSchema.parse(JSON.parse(jsonMatch![1]!))
    expect(parsed.workstreams[0]?.owners).toEqual(['parser'])

    for (const skill of [...coordSkills, ...workerSkills, ...narratorSkills]) {
      const skillFile = resolve(process.cwd(), 'src/host/agent/skills', skill.name, 'SKILL.md')
      expect(existsSync(skillFile), skillFile).toBe(true)
      expect(readFileSync(skillFile, 'utf8')).toContain(`name: ${skill.name}`)
    }
    expect(existsSync(resolve(process.cwd(), 'src/shared/tool-schemas'))).toBe(false)
    expect(existsSync(resolve(process.cwd(), 'src/shared/skills'))).toBe(false)
    expect(existsSync(resolve(process.cwd(), 'src/shared/prompts'))).toBe(false)
    for (const fileName of [
      'swarm.json',
      'swarm-thread.json',
      'swarm-task.json',
      'post-message.json',
      'read-board.json',
      'swarm-wait.json',
      'stage-artifact.json',
    ]) {
      const schemaFile = resolve(process.cwd(), 'src/host/agent/tools', fileName)
      expect(existsSync(schemaFile), schemaFile).toBe(true)
    }
    expect(Object.keys(TOOL_JSON_SCHEMAS).sort()).toEqual([...SWARM_TOOL_NAMES].sort())
    expect(TOOL_JSON_SCHEMAS.swarm.parameters['role']?.['enum']).toEqual(SWARM_ADDABLE_ROLES)
    expect(TOOL_JSON_SCHEMAS.swarm.parameters['workspace']?.['enum']).toEqual(SWARM_WORKSPACE_MODES)
    expect(TOOL_JSON_SCHEMAS.swarm.parameters['op']?.['enum']).toEqual(SWARM_CHANNEL_OPS)
    expect(TOOL_JSON_SCHEMAS.swarm.parameters['mode']?.['enum']).toEqual(SWARM_MONITOR_MODES)
    expect(TOOL_JSON_SCHEMAS.swarm_thread.parameters['action']?.['enum']).toEqual(SWARM_THREAD_OPS)
    expect(TOOL_JSON_SCHEMAS.swarm_task.parameters['state']?.['enum']).toEqual(TASK_STATES)
    expect(TOOL_JSON_SCHEMAS.swarm_task.parameters['review_policy']?.['enum']).toEqual(
      REVIEW_POLICIES,
    )
    expect(TOOL_JSON_SCHEMAS.swarm_task.parameters['decision']?.['enum']).toEqual(VERDICT_DECISIONS)
    expect(TOOL_JSON_SCHEMAS.post_message.parameters['kind']?.['enum']).toEqual(SWARM_POST_KINDS)
    expect(TOOL_JSON_SCHEMAS.read_board.parameters['kind']?.['enum']).toEqual(SWARM_POST_KINDS)

    const registeredSkills: Array<{ who: string; skill: SkillDefLike; disposed: boolean }> = []
    const makeFakeAgent = (who: string) => ({
      session: { id: `sess-${who}` },
      ctx: {
        tools: {
          register: () => () => undefined,
          restrict: () => () => undefined,
          list: () => [],
        },
        systemPrompt: { section: () => () => undefined },
        skills: {
          register: (skill: SkillDefLike) => {
            const entry = { who, skill, disposed: false }
            registeredSkills.push(entry)
            return () => {
              entry.disposed = true
            }
          },
        },
        on: () => () => undefined,
      },
    })
    const registry = new DshSessionRegistry()
    const composer = new DshAgentComposer({
      ctx: {} as never,
      provider: createDsh03RuntimeProvider(),
      registry,
      channels: true,
      requireRuntime: () =>
        ({
          channelsEnabled: true,
          executeTool: async () => ({ ok: true }),
          orchestrator: null,
        }) as never,
    })
    composer.composeCoordinator(makeFakeAgent('coordinator') as never, {
      baseSystemPrompt: 'coord',
    })
    expect(registeredSkills.map((r) => `${r.who}:${r.skill.name}`)).toEqual([
      'coordinator:swarm-ops',
    ])
    composer.detachCoordinatorSurface()
    expect(registeredSkills[0]?.disposed).toBe(true)

    const narratorWithSkills = assembleSystemPrompt({
      role: 'narrator',
      name: 'narrator',
      overviewFile: '/tmp/view.json',
    })
    const narratorWithoutSkills = assembleSystemPrompt({
      role: 'narrator',
      name: 'narrator',
      overviewFile: '/tmp/view.json',
      capabilities: { skills: false } as never,
    })
    expect(narratorWithSkills.fullText).toContain('swarm-narrator-schema')
    expect(narratorWithoutSkills.fullText.length).toBeGreaterThan(
      narratorWithSkills.fullText.length + 1_000,
    )
    expect(narratorWithoutSkills.fullText).toContain('feedback_ack')
  })

  it('enforces full-stack eager context budgets (System Prompt + Role Tool Schemas + Skill Catalog Entry)', () => {
    const noopExec = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']
    const budgets: ReadonlyArray<{
      readonly publicRole: SwarmPublicRole
      readonly role: SwarmMemberRole
      readonly duty?: SwarmMemberDuty
      readonly name: string
      readonly overviewFile?: string
      readonly maxSysChars: number
      readonly maxFullEagerChars: number
    }> = [
      {
        publicRole: 'coordinator',
        role: 'coordinator',
        name: 'coordinator',
        maxSysChars: 3_150,
        maxFullEagerChars: 11_900,
      },
      {
        publicRole: 'worker',
        role: 'worker',
        name: 'api-owner',
        maxSysChars: 1_400,
        maxFullEagerChars: 7_950,
      },
      {
        publicRole: 'verifier',
        role: 'worker',
        duty: 'verifier',
        name: 'qa-rev',
        maxSysChars: 1_120,
        maxFullEagerChars: 5_550,
      },
      {
        publicRole: 'monitor',
        role: 'monitor',
        name: 'monitor',
        maxSysChars: 1_950,
        maxFullEagerChars: 5_060,
      },
      {
        publicRole: 'narrator',
        role: 'narrator',
        name: 'narrator',
        overviewFile: '/tmp/swarm/view.json',
        maxSysChars: 1_150,
        maxFullEagerChars: 4_200,
      },
    ]

    const violations: string[] = []
    for (const b of budgets) {
      const sys = assembleSystemPrompt({
        role: b.role,
        ...(b.duty ? { duty: b.duty } : {}),
        name: b.name,
        ...(b.overviewFile ? { overviewFile: b.overviewFile } : {}),
      }).fullText
      const toolMap = buildSwarmToolsForMember(noopExec, b.name, {
        role: b.role,
        ...(b.duty ? { duty: b.duty } : {}),
        channels: true,
      })
      const activeTools = Object.entries(toolMap)
        .filter(
          ([k, t]) => t !== undefined && !(b.publicRole === 'narrator' && k === 'post_message'),
        )
        .map(([, t]) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.parameters },
        }))
      const toolsJson = JSON.stringify(activeTools)
      const catalogChars = skillsForPublicRole(b.publicRole)
        .map((s) => `- \`${s.name}\`: ${s.description}`.length)
        .reduce((acc, n) => acc + n, 0)
      const fullEager = sys.length + toolsJson.length + catalogChars
      if (sys.length > b.maxSysChars) {
        violations.push(`${b.publicRole} sys: ${sys.length} > ${b.maxSysChars}`)
      }
      if (fullEager > b.maxFullEagerChars) {
        violations.push(`${b.publicRole} fullEager: ${fullEager} > ${b.maxFullEagerChars}`)
      }
    }
    expect(violations).toEqual([])
  })

  it('allows clearing reviewer_id with null and persists waiting, progress, and ref_seq via flat swarm_task tool calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-swarm-task-flat-'))
    tempDirs.push(dir)
    const ws = join(dir, 'ws')
    const boardDir = join(dir, 'board')
    mkdirSync(ws, { recursive: true })

    const adapter = new ScriptedSwarmAdapter({
      swarmDir: boardDir,
      workspaceRoot: ws,
      models: ['mock-fast'],
    })
    const orch = new SwarmOrchestrator({
      dir: boardDir,
      swarmId: 'task-flat-fields',
      workspaceRoot: ws,
      adapter,
      channels: true,
    })
    adapter.attachOrchestrator(orch)
    orch.ensureCoordinator({ model: 'mock-fast' })

    try {
      const execCtx = {
        signal: new AbortController().signal,
        concludeTurn: () => undefined,
      } as never
      const coordTaskTool = buildSwarmToolsForMember(
        (m, t, a) => orch.executeTool(m, t, a),
        'coordinator',
        { role: 'coordinator', channels: true },
      ).swarm_task!
      const workerTaskTool = buildSwarmToolsForMember(
        (m, t, a) => orch.executeTool(m, t, a),
        'api-owner',
        { role: 'worker', channels: true },
      ).swarm_task!
      const verifierTaskTool = buildSwarmToolsForMember(
        (m, t, a) => orch.executeTool(m, t, a),
        'qa-rev',
        { role: 'worker', duty: 'verifier', channels: true },
      ).swarm_task!

      expect(propsOf(workerTaskTool)['waiting']).toBeDefined()
      expect(propsOf(workerTaskTool)['progress']).toBeDefined()
      expect(propsOf(workerTaskTool)['ref_seq']).toBeDefined()
      expect(propsOf(coordTaskTool)['waiting']).toBeDefined()
      expect(propsOf(coordTaskTool)['progress']).toBeDefined()
      expect(propsOf(coordTaskTool)['ref_seq']).toBeDefined()
      expect(propsOf(verifierTaskTool)['waiting']).toBeUndefined()
      expect(propsOf(verifierTaskTool)['progress']).toBeUndefined()
      expect(propsOf(verifierTaskTool)['ref_seq']).toBeUndefined()

      await orch.executeTool('coordinator', 'swarm_thread', {
        action: 'create',
        id: 'th-1',
        title: 'Core',
      })
      await coordTaskTool.execute(
        {
          action: 'create',
          task_id: 't-1',
          thread_id: 'th-1',
          title: 'Parser',
          review_policy: 'independent',
        },
        execCtx,
      )
      await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'api-owner',
        brief: 'Build parser',
      })
      await orch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'qa-rev',
        role: 'verifier',
        brief: 'Review parser',
      })
      await coordTaskTool.execute({ action: 'assign', task_id: 't-1', owner: 'api-owner' }, execCtx)
      await coordTaskTool.execute(
        { action: 'assign_reviewer', task_id: 't-1', reviewer_id: 'qa-rev' },
        execCtx,
      )
      expect(orch.board.tasks.getTask('t-1')?.reviewer_id).toBe('qa-rev')

      await coordTaskTool.execute(
        { action: 'assign_reviewer', task_id: 't-1', reviewer_id: null },
        execCtx,
      )
      expect(orch.board.tasks.getTask('t-1')?.reviewer_id).toBeNull()

      const post = await orch.executeTool('api-owner', 'post_message', {
        text: '@coordinator Need sample fixture',
      })
      await workerTaskTool.execute(
        {
          action: 'update',
          task_id: 't-1',
          state: 'waiting',
          waiting: {
            reason: 'Need sample fixture',
            provider_type: 'user',
            missing_input: 'fixture.json',
          },
          progress: { done: 2, total: 3 },
          ref_seq: post.seq,
        },
        execCtx,
      )
      const waitingTask = orch.board.tasks.getTask('t-1')
      expect(waitingTask?.state).toBe('waiting')
      expect(waitingTask?.waiting).toEqual({
        reason: 'Need sample fixture',
        provider_type: 'user',
        missing_input: 'fixture.json',
      })
      expect(waitingTask?.progress).toEqual({ done: 2, total: 3 })
      expect(waitingTask?.refs).toContain(post.seq)

      await workerTaskTool.execute(
        {
          action: 'update',
          task_id: 't-1',
          state: 'in_progress',
          waiting: null,
          progress: null,
        },
        execCtx,
      )
      const resumedTask = orch.board.tasks.getTask('t-1')
      expect(resumedTask?.state).toBe('in_progress')
      expect(resumedTask?.waiting).toBeNull()
      expect(resumedTask?.progress).toBeNull()

      const goalFromGoalOnly = (await orch.executeTool('coordinator', 'swarm_thread', {
        action: 'set_goal',
        goal: 'Ship parser with verified tests',
      })) as unknown as { ok: boolean; goal: { title: string; line?: string } }
      expect(goalFromGoalOnly.ok).toBe(true)
      expect(goalFromGoalOnly.goal.title).toBe('Ship parser with verified tests')
      expect(goalFromGoalOnly.goal.line).toBeUndefined()

      const goalWithTitleAndGoal = (await orch.executeTool('coordinator', 'swarm_thread', {
        action: 'set_goal',
        title: 'Parser milestone',
        goal: 'Ship parser with verified tests',
      })) as unknown as { ok: boolean; goal: { title: string; line?: string } }
      expect(goalWithTitleAndGoal.ok).toBe(true)
      expect(goalWithTitleAndGoal.goal.title).toBe('Parser milestone')
      expect(goalWithTitleAndGoal.goal.line).toBe('Ship parser with verified tests')
    } finally {
      orch.close()
    }
  })

  it('auto-binds a sole thread on create and keeps task moves separate from state updates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-swarm-task-thread-fallback-'))
    tempDirs.push(dir)
    const ws = join(dir, 'ws')
    const boardDir = join(dir, 'board')
    mkdirSync(ws, { recursive: true })

    const adapter = new ScriptedSwarmAdapter({
      swarmDir: boardDir,
      workspaceRoot: ws,
      models: ['mock-fast'],
    })
    const orch = new SwarmOrchestrator({
      dir: boardDir,
      swarmId: 'task-thread-fallback',
      workspaceRoot: ws,
      adapter,
      channels: true,
    })
    adapter.attachOrchestrator(orch)
    orch.ensureCoordinator({ model: 'mock-fast' })

    try {
      await expect(
        orch.executeTool('coordinator', 'swarm_task', {
          action: 'create',
          title: 'Orphan task',
        }),
      ).rejects.toThrow(/swarm_thread/i)

      await orch.executeTool('coordinator', 'swarm_thread', {
        action: 'create',
        id: 'th-only',
        title: 'Primary thread',
      })
      const created = (await orch.executeTool('coordinator', 'swarm_task', {
        action: 'create',
        title: 'Auto-bound task',
        acceptance: 'Passes tests',
      })) as unknown as { ok: boolean; task: { thread_id: string; title: string } }
      expect(created.ok).toBe(true)
      expect(created.task.thread_id).toBe('th-only')
      expect(created.task.title).toBe('Auto-bound task')

      await orch.executeTool('coordinator', 'swarm_thread', {
        action: 'create',
        id: 'th-second',
        title: 'Second thread',
      })
      await expect(
        orch.executeTool('coordinator', 'swarm_task', {
          action: 'create',
          title: 'Ambiguous task',
        }),
      ).rejects.toThrow(/th-only.*th-second/)

      const before = orch.board.tasksSnapshot()
      const taskId = before.tasks[0]!.id
      const move = { action: 'move', task_id: taskId, thread_id: 'th-second' }
      await expect(
        orch.executeTool('coordinator', 'swarm_task', { ...move, action: 'update', state: 'done' }),
      ).rejects.toThrow(/move.*thread_id.*update.*state/i)
      await expect(
        orch.executeTool('coordinator', 'swarm_task', { ...move, state: 'done' }),
      ).rejects.toThrow(/move.*thread_id.*update.*state/i)
      await expect(
        orch.executeTool('coordinator', 'swarm_task', { action: 'move', task_id: taskId }),
      ).rejects.toThrow(/move.*thread_id.*update.*state/i)
      expect(orch.board.tasksSnapshot()).toEqual(before)
      await expect(orch.executeTool('coordinator', 'swarm_task', move)).resolves.toMatchObject({
        ok: true,
        task: { thread_id: 'th-second', state: 'todo' },
      })
      await expect(
        orch.executeTool('coordinator', 'swarm_task', {
          action: 'update',
          task_id: taskId,
          state: 'done',
        }),
      ).resolves.toMatchObject({ ok: true, task: { thread_id: 'th-second', state: 'done' } })
    } finally {
      orch.close()
    }
  })

  it('retains live-verified guardrails in always-on prompts and tool schemas (killed fork, delegation, self-contained briefs, seq evidence)', () => {
    const noopExec = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']
    const coordTools = buildSwarmToolsForMember(noopExec, 'coordinator', {
      role: 'coordinator',
      channels: true,
    })
    const nameProp = propsOf(coordTools.swarm)['name'] as { description?: string } | undefined
    expect(nameProp?.description).toMatch(/required for add/i)

    const nProp = propsOf(coordTools.swarm)['n'] as { description?: string } | undefined
    expect(nProp?.description).toMatch(/>1|single/i)

    const briefProp = propsOf(coordTools.swarm)['brief'] as { description?: string } | undefined
    expect(briefProp?.description).toMatch(/required for add/i)
    expect(briefProp?.description).toMatch(/cannot see user messages/i)
    expect(briefProp?.description).toMatch(/verbatim/i)

    const reviewerIdProp = propsOf(coordTools.swarm_task!)['reviewer_id'] as
      { description?: string } | undefined
    expect(reviewerIdProp?.description).toMatch(/not UUID/i)

    const forkProp = propsOf(coordTools.swarm)['fork'] as { description?: string } | undefined
    expect(forkProp?.description).toMatch(/killed/i)
    expect(forkProp?.description).toMatch(/new name/i)
    expect(forkProp?.description).toMatch(/open turn/i)

    const threadIdProp = propsOf(coordTools.swarm_task!)['thread_id'] as
      { description?: string } | undefined
    expect(threadIdProp?.description).toMatch(/1 thread|sole/i)

    const workerTools = buildSwarmToolsForMember(noopExec, 'editor', {
      role: 'worker',
      channels: true,
    })
    const evidenceProp = propsOf(workerTools.swarm_task!)['evidence'] as
      { description?: string } | undefined
    expect(evidenceProp?.description).toMatch(/seq/i)
    expect(evidenceProp?.description).toMatch(/stage_artifact/i)

    const verifierTools = buildSwarmToolsForMember(noopExec, 'qa-rev', {
      role: 'worker',
      duty: 'verifier',
      channels: true,
    })
    const coordTaskAction = propsOf(coordTools.swarm_task!)['action'] as
      { description?: string } | undefined
    const workerTaskAction = propsOf(workerTools.swarm_task!)['action'] as
      { description?: string } | undefined
    const verifierTaskAction = propsOf(verifierTools.swarm_task!)['action'] as
      { description?: string } | undefined
    expect(coordTaskAction?.description).toMatch(/assign_reviewer/i)
    expect(coordTaskAction?.description).not.toMatch(/\bverdict\b/i)
    expect(workerTaskAction?.description).toMatch(/submit/i)
    expect(workerTaskAction?.description).not.toMatch(/\bverdict\b|assign_reviewer/i)
    expect(verifierTaskAction?.description).toMatch(/verdict/i)
    expect(verifierTaskAction?.description).toMatch(/assignment_version/i)
    expect(verifierTaskAction?.description).toMatch(/confinement/i)
    expect(verifierTaskAction?.description).not.toMatch(/assign_reviewer/i)

    expect(coordTools.post_message.description).toMatch(/doorbell/i)
    const readSince = propsOf(coordTools.read_board)['since'] as
      { description?: string } | undefined
    const waitSince = propsOf(coordTools.swarm_wait)['since'] as
      { description?: string } | undefined
    expect(readSince?.description).toMatch(/highest read seq/i)
    expect(waitSince?.description).toMatch(/highest/i)
    expect(workerTools.stage_artifact?.description).toMatch(/hot-reload/i)

    for (const variant of ['base', 'coordination', 'sizing'] as const) {
      const coordPrompt = assembleSystemPrompt({
        role: 'coordinator',
        name: 'coordinator',
        variant,
      }).fullText
      if (variant !== 'sizing') {
        expect(coordPrompt).toMatch(/even for a simple request/i)
        expect(coordPrompt).toMatch(/todo_write/i)
      }

      const workerPrompt = assembleSystemPrompt({
        role: 'worker',
        name: 'editor',
        variant,
      }).fullText
      expect(workerPrompt).toContain('swarm_task')
    }
  })
})
