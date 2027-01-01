import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import {
  REVIEW_POLICIES,
  SWARM_ADDABLE_ROLES,
  SWARM_CHANNEL_OPS,
  SWARM_MONITOR_MODES,
  SWARM_POST_KINDS,
  SWARM_THREAD_OPS,
  SWARM_TOOL_NAMES,
  SWARM_WORKSPACE_MODES,
  TASK_STATES,
  VERDICT_DECISIONS,
} from '@shared'
import { assembleSystemPrompt, skillsForPublicRole, TOOL_JSON_SCHEMAS } from '@host/agent'
import { buildSwarmToolsForMember } from '@host'
import { DshAgentComposer, DshSessionRegistry } from '@host/adapter'
import { createDsh03RuntimeProvider } from '@fixtures/dsh-runtime'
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

type ToolProperties = Record<string, { enum?: string[]; description?: string }>

function propsOf(tool: { readonly parameters: unknown }): ToolProperties {
  return (tool.parameters as { properties: ToolProperties }).properties
}

describe('Architecture B tools, scoped DSH skills, and full-stack eager context budgets', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stores complete member name descriptions and selects them without fragments for each role', () => {
    const source = TOOL_JSON_SCHEMAS.swarm
    const coordinatorName = source.parameters['name']?.['description']
    const workerName = source.variants?.['workerName']
    expect(coordinatorName).toMatch(
      /^Required for add\/stop\/interrupt\/resume\/kill\/retire\. .*fresh name/,
    )
    expect(workerName).toMatch(/^Required for add\/kill\. .*fresh name/)
    const execute = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']
    for (const channels of [true, false]) {
      for (const role of ['coordinator', 'worker'] as const) {
        const { swarm } = buildSwarmToolsForMember(execute, role, { role, channels })
        const props = propsOf(swarm)
        expect(props['name']?.description).toBe(
          role === 'coordinator' ? coordinatorName : workerName,
        )
        const actions = props['action']?.enum ?? []
        const named = actions.filter((action) =>
          ['add', 'stop', 'interrupt', 'resume', 'kill', 'retire'].includes(action),
        )
        expect(props['name']?.description?.split('.')[0]).toBe(`Required for ${named.join('/')}`)
      }
    }
  })

  it.each([true, false])(
    'explains conditional swarm arguments before dispatch, channels=%s',
    (channels) => {
      const execute = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']
      for (const identity of [
        { role: 'coordinator' },
        { role: 'worker' },
        { role: 'worker', duty: 'verifier' },
        { role: 'monitor' },
        { role: 'narrator' },
      ] as const) {
        const { swarm } = buildSwarmToolsForMember(execute, identity.role, {
          ...identity,
          channels,
        })
        const props = propsOf(swarm)
        expect(swarm.parameters).toHaveProperty('required', ['action'])
        for (const [key, field] of Object.entries(props))
          expect(field.description, key).toMatch(/\S/)
        expect(props['provider']?.description).toMatch(/provider.*requires model/i)
        if (identity.role === 'monitor' || identity.role === 'narrator' || 'duty' in identity) {
          expect(props['action']?.enum).toEqual(['status', 'models', 'model'])
          expect(props['action']?.description).toMatch(/own model/i)
          expect(props['name']).toBeUndefined()
          continue
        }
        expect(props['n']?.description).toMatch(/1.*-1/)
        expect(props['tasks']?.description).toMatch(/nonempty.*match.*n/i)
        expect(props['model']?.description).toMatch(/self.*omit.*inherit/i)
        expect(props['action']?.description).toMatch(/confirm.*@name/i)
        expect(props['paths']?.description).toMatch(/only.*fresh share/i)
        expect(props['op']?.description ?? '').toMatch(channels ? /required.*channel/i : /^$/)
        if (channels) {
          expect(props['channel']?.description).toMatch(/except list.*name.*self/i)
          expect(props['topic']?.description).toMatch(/create.*1024/i)
        }
        if (identity.role === 'coordinator') {
          expect(swarm.description).toMatch(
            /stopped.*direct.*post_message.*board wake.*pending.*review/i,
          )
          expect(swarm.description).toMatch(/past standby requests.*current direct user turn/i)
          expect(swarm.description).toMatch(
            /explicit user request.*existing member.*post_message directly.*do not create or change tasks.*assign a reviewer.*standby/i,
          )
          expect(props['instruction']?.description).toMatch(/stop.*no brief/i)
          expect(props['mode']?.description).toMatch(/required.*monitor/i)
          expect(props['threshold_ms']?.description).toContain('86400000')
          expect(props['title']?.description).toContain('120')
        } else {
          expect(swarm.description).not.toMatch(/assign a reviewer just for standby/i)
        }
      }
    },
  )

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
    expect(coordSwarmProps['action']?.enum).toContain('stop')
    expect(coordSwarmProps['instruction']?.description).toMatch(/stop.*interrupt.*waiting/i)
    expect(coordSwarmProps['action']?.description).toMatch(/user.*confirm/i)
    expect(coordSwarmProps['action']?.description).toMatch(/kill.*force.*retire.*idle/i)
    expect(coordSwarmProps['instruction']?.description).toMatch(
      /required.*stop.*interrupt.*verbatim/i,
    )
    expect(coordTools.swarm.description).toMatch(
      /waiting.*online.*stop.*offline.*stopped.*direct.*post_message.*\["@name"\].*interrupt.*pause.*resume/i,
    )
    expect(coordTools.swarm.description).toMatch(
      /resume only a manual pause.*never use resume for a stopped member.*rejected delivery/i,
    )
    expect(coordSwarmProps['name']?.description).toMatch(
      /required for add.*stop.*interrupt.*resume.*kill.*retire/i,
    )
    expect(coordSwarmProps['action']?.description).toMatch(
      /permanent.*confirm <action> @name.*alone/i,
    )
    expect(coordSwarmProps['brief']?.description).toMatch(/interrupt.*restart.*resume/i)
    expect(coordSwarmProps['instruction']?.description).toMatch(/(entire|full).*latest user/i)
    expect(coordSwarmProps['model']?.description).toMatch(/model only/i)
    expect(coordSwarmProps['provider']?.description).toMatch(/requires model/i)
    expect(coordSwarmProps['instruction']?.description).toMatch(
      /only the full latest user message.*all requested actions.*never include prior messages.*worker context.*board text/i,
    )
    expect(coordSwarmProps['role']?.description).toMatch(
      /worker.*writ.*verifier.*read-only.*sandbox.*browser/i,
    )
    expect(coordSwarmProps['action']?.description).toMatch(/integrate.*edits.*kill/i)
    expect(coordSwarmProps['reason']).toBeUndefined()
    expect(coordSwarmProps['task_op']).toBeUndefined()
    const threadProps = propsOf(coordTools.swarm_thread!)
    expect(threadProps['action']?.enum).toEqual(['set_goal', 'create', 'update', 'list'])
    const coordTaskProps = propsOf(coordTools.swarm_task!)
    expect(coordTaskProps['owner']?.description).toMatch(
      /worker owner.*filter.*verifier cannot own.*assign_reviewer.*reviewer_id.*already assigned.*post_message/i,
    )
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
    const workerControl = propsOf(workerTools.swarm)
    for (const action of ['stop', 'interrupt', 'resume', 'retire']) {
      expect(workerControl['action']?.enum).not.toContain(action)
    }
    expect(workerControl['instruction']).toBeUndefined()
    expect(workerControl['brief']?.description).not.toMatch(/interrupt|resume/)
    expect(workerControl['action']?.description).toMatch(/kill.*confirm/i)
    expect(workerControl['name']?.description).toContain('Required for add/kill.')
    expect(workerTools.stage_artifact).toBeDefined()
    const workerTaskProps = propsOf(workerTools.swarm_task!)
    expect(workerTaskProps['action']?.enum).toEqual(['list', 'get', 'update', 'submit'])
    for (const key of ['owner', 'thread_id']) {
      expect(workerTaskProps[key]?.description).toMatch(/list filter only/i)
      expect(coordTaskProps[key]?.description).not.toMatch(/list filter only/i)
    }
    expect(workerTaskProps['action']?.description).toMatch(/only owners update/i)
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
    expect(JSON.stringify(verifierTools.swarm)).not.toMatch(
      /\b(stop|interrupt|resume|kill|retire|add)\b/,
    )
    expect(propsOf(verifierTools.swarm)['name']).toBeUndefined()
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

  it.each([true, false])(
    'preserves the board filters and their descriptions for every role with channels=%s',
    (channels) => {
      const execute = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']
      const fields = [
        'since',
        'limit',
        'seqs',
        'member',
        'direction',
        'kind',
        'task_id',
        'thread_id',
        'query',
        'include_delivery',
        'status',
      ]
      if (channels) fields.push('channel')
      for (const identity of [
        { role: 'coordinator' },
        { role: 'worker' },
        { role: 'worker', duty: 'verifier' },
        { role: 'monitor' },
        { role: 'narrator' },
      ] as const) {
        const { read_board } = buildSwarmToolsForMember(execute, identity.role, {
          ...identity,
          channels,
        })
        const properties = propsOf(read_board)
        expect(Object.keys(properties).sort()).toEqual([...fields].sort())
        for (const key of fields) expect(properties[key]?.description, key).toMatch(/\S/)
        expect(properties['direction']?.description).toMatch(/requires member.*default.*either/i)
        expect(properties['direction']?.enum).toEqual(['authored', 'addressed', 'either'])
      }
    },
  )

  it.each([true, false])(
    'exposes explicit delivery to every posting role with channels=%s',
    (channels) => {
      const execute = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']
      for (const identity of [
        { role: 'coordinator' },
        { role: 'worker' },
        { role: 'worker', duty: 'verifier' },
        { role: 'monitor' },
      ] as const) {
        const {
          post_message: post,
          swarm,
          swarm_wait: wait,
        } = buildSwarmToolsForMember(execute, identity.role, {
          ...identity,
          channels,
        })
        expect(post.parameters).toHaveProperty('required', expect.arrayContaining(['to', 'text']))
        expect(post.parameters).toMatchObject({
          properties: { to: { type: 'array', items: { type: 'string' } } },
        })
        const contract = JSON.stringify([post.description, post.parameters])
        expect(contract).toContain('[]')
        expect(contract).toContain('group:dev')
        expect(contract).toContain('@all')
        expect(contract.includes('@#channel')).toBe(channels)
        expect(contract).toMatch(/text never routes/i)
        for (const field of ['kind', 'task_id', 'thread_id']) {
          expect(propsOf(post)[field]?.description).toBeTruthy()
        }
        if (identity.role === 'coordinator') {
          expect(contract).toMatch(/\[done\] stops workers.*alone and last/i)
          expect(propsOf(post)['text']?.description).toMatch(/keep.*active.*wait/i)
          expect(propsOf(post)['to']?.description).toMatch(
            /board wake after restart.*stopped verifier.*pending review this round.*task_id.*standby.*direct user/i,
          )
        } else {
          expect(propsOf(post)['to']?.description).toMatch(/\["@coordinator"\].*DSH.*lead/i)
          expect(contract).not.toMatch(/closes with|alone and last/i)
          expect(propsOf(post)['to']?.description).not.toMatch(/board wake after restart/i)
          expect(swarm.description).not.toMatch(/resume only a manual pause/i)
        }
        const subscription = propsOf(wait)['mentions_only']?.description
        if (identity.role === 'monitor') {
          expect(subscription).toMatch(/always.*addressed/i)
        } else {
          expect(subscription).toMatch(/addressed only.*default.*false.*explicit.*all.*others/i)
          if ('duty' in identity) expect(subscription).toMatch(/standby/i)
        }
        if (identity.role === 'monitor' || 'duty' in identity) {
          expect(propsOf(swarm)['paths']).toBeUndefined()
        } else {
          expect(propsOf(swarm)['paths']).toMatchObject({
            type: 'array',
            items: { type: 'string' },
          })
          expect(propsOf(swarm)['paths']).toHaveProperty(
            'description',
            expect.stringMatching(/required.*share.*relative/i),
          )
          expect(propsOf(swarm)['brief']).not.toHaveProperty(
            'description',
            expect.stringMatching(/mentions route/i),
          )
        }
      }
    },
  )

  it('distinguishes independent submissions from progress updates and fresh reads from ownership', () => {
    const execute = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']
    const task = buildSwarmToolsForMember(execute, 'worker', { role: 'worker' }).swarm_task
    const fields = propsOf(task!)
    expect(fields['action']?.description).toMatch(/owner.*update.*state.*progress/i)
    expect(fields['action']?.description).toMatch(/owner.*null.*get again.*before.*update/i)
    expect(fields['summary']?.description).toMatch(/submit only.*independent.*not.*update/i)
    expect(fields['evidence']?.description).toMatch(
      /submit.*not.*update.*seq.*artifact_id.*revision/i,
    )
    expect(fields['expected_revision']?.description).toMatch(/revision.*get.*before/i)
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
        orch.executeTool('coordinator', 'post_message', { to: [], text: 'early post' }),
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

      const inspect = (actor: string) =>
        orch.executeTool(actor, 'swarm_task', {
          action: 'get',
          task_id: 't-csv',
        })
      for (const observer of ['api-owner', 'qa-rev']) {
        const snapshot = await inspect(observer)
        expect(snapshot).toMatchObject({ task: { revision: 1, owner: null } })
        expect(snapshot).toHaveProperty(
          'next_action',
          expect.stringMatching(/assignment.*in progress.*standby/i),
        )
      }
      expect(await inspect('coordinator')).toHaveProperty(
        'next_action',
        expect.stringMatching(/assign a live Worker/i),
      )

      await orch.executeTool('coordinator', 'swarm_task' as never, {
        action: 'assign',
        task_id: 't-csv',
        owner: 'api-owner',
      })
      expect(await inspect('qa-rev')).toHaveProperty(
        'next_action',
        expect.stringMatching(/assignment.*in progress/i),
      )
      expect(await inspect('coordinator')).toHaveProperty(
        'next_action',
        expect.stringMatching(/assign_reviewer/i),
      )
      await orch.executeTool('coordinator', 'swarm_task' as never, {
        action: 'assign_reviewer',
        task_id: 't-csv',
        reviewer_id: 'qa-rev',
      })
      expect(await inspect('qa-rev')).toHaveProperty(
        'next_action',
        expect.stringMatching(/wait.*submission/i),
      )
      expect(await inspect('api-owner')).toHaveProperty(
        'next_action',
        expect.stringMatching(/submit.*coordinator/i),
      )
      await expect(
        orch.executeTool('api-owner', 'swarm_task', {
          action: 'update',
          task_id: 't-csv',
          expected_revision: 1,
          state: 'in_progress',
        }),
      ).rejects.toThrow(/revision/i)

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
      expect(await inspect('qa-rev')).toHaveProperty(
        'next_action',
        expect.stringContaining(submitted.submission.id),
      )
      expect(await inspect('qa-rev')).toHaveProperty(
        'next_action',
        expect.stringMatching(/in memory.*temporary.*worker/i),
      )
      expect(await inspect('coordinator')).not.toHaveProperty(
        'next_action',
        expect.stringMatching(/temporary/i),
      )
      orch.board.updateMemberMetadata('qa-rev', { confinement: 'unverified' })
      expect(await inspect('qa-rev')).toHaveProperty(
        'next_action',
        expect.stringMatching(/unverified.*do not accept.*@coordinator/i),
      )
      orch.board.updateMemberMetadata('qa-rev', { confinement: 'verified' })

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
        to: ['@coordinator'],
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

  function threadHarness() {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-swarm-task-thread-fallback-'))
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

    onTestFinished(() => {
      orch.close()
      rmSync(dir, { recursive: true, force: true })
    })
    return orch
  }

  it('marks an unassigned ordinary revision as unusable for worker updates during dispatch', async () => {
    const orch = threadHarness()
    const task_id = 't-readme'
    await orch.executeTool('coordinator', 'swarm_thread', {
      action: 'create',
      title: 'Documentation',
    })
    await orch.executeTool('coordinator', 'swarm_task', {
      action: 'create',
      task_id,
      title: 'Inspect README.md',
      acceptance: 'Report gaps',
      review_policy: 'ordinary',
    })
    await orch.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'doc-worker',
      brief: 'Read README.md and report gaps',
      task_id,
    })
    const inspect = (actor: string) =>
      orch.executeTool(actor, 'swarm_task', { action: 'get', task_id })
    const update = (expected_revision: number) =>
      orch.executeTool('doc-worker', 'swarm_task', {
        action: 'update',
        task_id,
        state: 'done',
        expected_revision,
      })
    expect(await inspect('coordinator')).not.toHaveProperty('next_action')
    const initial = await inspect('doc-worker')
    expect(initial).toMatchObject({ task: { owner: null, revision: 1 } })
    expect(initial).toHaveProperty(
      'next_action',
      expect.stringMatching(/unassigned.*revision.*get again.*before.*update/i),
    )
    await orch.executeTool('coordinator', 'swarm_task', {
      action: 'assign',
      task_id,
      owner: 'doc-worker',
    })
    await expect(update(1)).rejects.toThrow(/revision conflict/i)
    const current = await inspect('doc-worker')
    expect(current).toMatchObject({ task: { owner: 'doc-worker', revision: 2 } })
    expect(current).not.toHaveProperty('next_action')
    await expect(update(2)).resolves.toMatchObject({ task: { state: 'done', revision: 3 } })
  })

  it('auto-binds a sole thread on create but refuses absent or ambiguous threads', async () => {
    const orch = threadHarness()
    const empty = orch.board.tasksSnapshot()
    await expect(
      orch.executeTool('coordinator', 'swarm_task', {
        action: 'create',
        title: 'Orphan task',
      }),
    ).rejects.toThrow(/swarm_thread/i)

    expect(orch.board.tasksSnapshot()).toEqual(empty)
    await orch.executeTool('coordinator', 'swarm_thread', {
      action: 'create',
      id: 'th-only',
      title: 'Primary thread',
    })
    await expect(
      orch.executeTool('coordinator', 'swarm_task', {
        action: 'create',
        title: 'Auto-bound task',
        acceptance: 'Passes tests',
      }),
    ).resolves.toMatchObject({ ok: true, task: { thread_id: 'th-only', title: 'Auto-bound task' } })

    await orch.executeTool('coordinator', 'swarm_thread', {
      action: 'create',
      id: 'th-second',
      title: 'Second thread',
    })
    const before = orch.board.tasksSnapshot()
    await expect(
      orch.executeTool('coordinator', 'swarm_task', {
        action: 'create',
        title: 'Ambiguous task',
      }),
    ).rejects.toThrow(/th-only.*th-second/)

    expect(orch.board.tasksSnapshot()).toEqual(before)
  })

  it('keeps task moves separate from state updates', async () => {
    const orch = threadHarness()
    for (const id of ['th-only', 'th-second']) {
      await orch.executeTool('coordinator', 'swarm_thread', { action: 'create', id, title: id })
    }
    await orch.executeTool('coordinator', 'swarm_task', {
      action: 'create',
      thread_id: 'th-only',
      title: 'Movable task',
      acceptance: 'Passes tests',
    })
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
  })

  it('retains live-verified guardrails in always-on prompts and tool schemas (killed fork, delegation, self-contained briefs, seq evidence)', () => {
    const noopExec = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']
    const coordTools = buildSwarmToolsForMember(noopExec, 'coordinator', {
      role: 'coordinator',
      channels: true,
    })
    const nameProp = propsOf(coordTools.swarm)['name']
    expect(nameProp?.description).toMatch(/required for add/i)

    const nProp = propsOf(coordTools.swarm)['n']
    expect(nProp?.description).toMatch(/>1|single/i)

    const briefProp = propsOf(coordTools.swarm)['brief']
    expect(briefProp?.description).toMatch(/required for add/i)
    expect(briefProp?.description).toMatch(/cannot see user messages/i)
    expect(briefProp?.description).toMatch(/verbatim/i)

    const reviewerIdProp = propsOf(coordTools.swarm_task!)['reviewer_id']
    expect(reviewerIdProp?.description).toMatch(/not UUID/i)

    const forkProp = propsOf(coordTools.swarm)['fork']
    expect(forkProp?.description).toMatch(/source name.*coordinator/i)
    expect(forkProp?.description).toMatch(/killed/i)
    expect(forkProp?.description).toMatch(/new name/i)
    expect(forkProp?.description).toMatch(/open turn/i)

    const threadIdProp = propsOf(coordTools.swarm_task!)['thread_id']
    expect(threadIdProp?.description).toMatch(/1 thread|sole/i)

    const workerTools = buildSwarmToolsForMember(noopExec, 'editor', {
      role: 'worker',
      channels: true,
    })
    const evidenceProp = propsOf(workerTools.swarm_task!)['evidence']
    expect(evidenceProp?.description).toMatch(/seq/i)
    expect(evidenceProp?.description).toMatch(/stage_artifact/i)

    const verifierTools = buildSwarmToolsForMember(noopExec, 'qa-rev', {
      role: 'worker',
      duty: 'verifier',
      channels: true,
    })
    const coordTaskAction = propsOf(coordTools.swarm_task!)['action']
    const workerTaskAction = propsOf(workerTools.swarm_task!)['action']
    const verifierTaskAction = propsOf(verifierTools.swarm_task!)['action']
    expect(coordTaskAction?.description).toMatch(/assign_reviewer/i)
    expect(coordTaskAction?.description).not.toMatch(/\bverdict\b/i)
    expect(workerTaskAction?.description).toMatch(/submit/i)
    expect(workerTaskAction?.description).not.toMatch(/\bverdict\b|assign_reviewer/i)
    expect(verifierTaskAction?.description).toMatch(/verdict/i)
    expect(verifierTaskAction?.description).toMatch(/assignment_version/i)
    expect(verifierTaskAction?.description).toMatch(/confinement/i)
    expect(verifierTaskAction?.description).not.toMatch(/assign_reviewer/i)

    expect(coordTools.post_message.description).toMatch(/text never routes/i)
    expect(coordTaskAction?.description).toMatch(/owners mark done.*get before update/i)
    expect(workerTaskAction?.description).toMatch(/done before reporting/i)
    const readSince = propsOf(coordTools.read_board)['since']
    const waitSince = propsOf(coordTools.swarm_wait)['since']
    expect(readSince?.description).toMatch(/highest read seq/i)
    expect(waitSince?.description).toMatch(/highest/i)
    expect(workerTools.stage_artifact?.description).toMatch(/hot-reload/i)
    expect(workerTools.stage_artifact?.description).toMatch(/source code/i)
    expect(workerTools.stage_artifact?.description).toContain('.diff')
    expect(workerTools.stage_artifact?.description).toContain('.patch')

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
