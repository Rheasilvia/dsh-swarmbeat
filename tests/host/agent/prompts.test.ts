import { describe, expect, it } from 'vitest'
import {
  ROLE_CAPABILITIES,
  SWARM_MEMBER_ROLES,
  SWARM_PROMPT_VARIANTS,
  SwarmOverviewViewSchema,
  type SwarmMemberDuty,
  type SwarmMemberRole,
  type SwarmPromptVariant,
} from '@shared'
import * as promptsModule from '@host/agent'
import {
  assembleSystemPrompt,
  buildMonitorTickPrompt,
  buildSystemPrompt,
  DEFAULT_PROMPT_CAPABILITIES,
  DEFAULT_PROMPT_VARIANT,
  skillsForPublicRole,
} from '@host/agent'
import { buildSwarmToolsForMember } from '@host'
import type { SwarmOrchestrator } from '@host/swarm'

const NOOP_EXEC = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']

function serializeRoleTools(options: {
  readonly role: SwarmMemberRole
  readonly duty?: SwarmMemberDuty
  readonly name: string
  readonly channels?: boolean
}): string {
  const tools = buildSwarmToolsForMember(NOOP_EXEC, options.name, {
    role: options.role,
    ...(options.duty !== undefined ? { duty: options.duty } : {}),
    channels: options.channels ?? true,
  })
  return JSON.stringify(
    Object.entries(tools)
      .filter(([k, t]) => t !== undefined && !(options.role === 'narrator' && k === 'post_message'))
      .map(([, t]) => ({
        name: t!.name,
        description: t!.description,
        parameters: t!.parameters,
      })),
  )
}

const FORBIDDEN_DRIFT_PATTERNS = [
  'board{action:',
  'CronExpression',
  'manage_task',
  '<appData>',
  'view.html',
  'swarm_monitor',
  'swarm_narrator',
  '<swarm_worker>',
  '%[1]s',
  '[checkpoint]',
  '-j4',
  '15–20',
  '15-20',
  '/beat',
  'action:"finish"',
] as const

interface RoleBudgetCase {
  readonly label: string
  readonly role: SwarmMemberRole
  readonly duty?: SwarmMemberDuty
  readonly name: string
  readonly variant: SwarmPromptVariant
  readonly overviewFile?: string
  readonly maxChars: number
}

const PROMPT_CHAR_BUDGETS: readonly RoleBudgetCase[] = [
  {
    label: 'coordinator:base',
    role: 'coordinator',
    name: 'coordinator',
    variant: 'base',
    maxChars: 3_150,
  },
  {
    label: 'coordinator:coordination',
    role: 'coordinator',
    name: 'coordinator',
    variant: 'coordination',
    maxChars: 3_300,
  },
  {
    label: 'coordinator:sizing',
    role: 'coordinator',
    name: 'coordinator',
    variant: 'sizing',
    maxChars: 2_800,
  },
  {
    label: 'worker:base',
    role: 'worker',
    name: 'api-owner',
    variant: 'base',
    maxChars: 1_400,
  },
  {
    label: 'worker:coordination',
    role: 'worker',
    name: 'api-owner',
    variant: 'coordination',
    maxChars: 1_500,
  },
  {
    label: 'worker:sizing',
    role: 'worker',
    name: 'api-owner',
    variant: 'sizing',
    maxChars: 1_600,
  },
  {
    label: 'verifier:base',
    role: 'worker',
    duty: 'verifier',
    name: 'verifier',
    variant: 'base',
    maxChars: 1_120,
  },
  {
    label: 'monitor:base',
    role: 'monitor',
    name: 'monitor',
    variant: 'base',
    maxChars: 1_950,
  },
  {
    label: 'narrator:base',
    role: 'narrator',
    name: 'narrator',
    variant: 'base',
    overviewFile: '/tmp/swarm/view.json',
    maxChars: 1_150,
  },
] as const

describe('assembleSystemPrompt', () => {
  it('removes legacy monolithic and internal template exports while keeping ADR-0014 §5 API', () => {
    expect('COORDINATOR_MANUAL' in promptsModule).toBe(false)
    expect('WORKER_SECTION' in promptsModule).toBe(false)
    expect('MONITOR_SKILL' in promptsModule).toBe(false)
    expect('NARRATOR_SKILL' in promptsModule).toBe(false)
    expect('buildWorkerSection' in promptsModule).toBe(false)
    expect('renderPromptTemplate' in promptsModule).toBe(false)
    expect(typeof assembleSystemPrompt).toBe('function')
    expect(typeof buildSystemPrompt).toBe('function')
    expect(typeof buildMonitorTickPrompt).toBe('function')
    expect(DEFAULT_PROMPT_CAPABILITIES).toBeDefined()
  })

  it('enforces per-role assembled system prompt character budgets across roles and variants', () => {
    const violations: string[] = []
    for (const budget of PROMPT_CHAR_BUDGETS) {
      const assembled = assembleSystemPrompt({
        role: budget.role,
        ...(budget.duty !== undefined ? { duty: budget.duty } : {}),
        name: budget.name,
        variant: budget.variant,
        ...(budget.overviewFile !== undefined ? { overviewFile: budget.overviewFile } : {}),
      })
      if (assembled.fullText.length > budget.maxChars) {
        violations.push(`${budget.label}: ${assembled.fullText.length} > ${budget.maxChars}`)
      }
    }
    expect(violations).toEqual([])
  })

  it('interpolates runtime placeholders and preserves valid narrator schema JSON', () => {
    const narrator = assembleSystemPrompt({
      role: 'narrator',
      name: 'narrator-1',
      overviewFile: '/tmp/swarm/$view.json',
    })
    const runtimeText = narrator.sections[1]?.text ?? ''
    expect(runtimeText).toContain('@narrator-1')
    expect(runtimeText).toContain('`narrator`')
    expect(runtimeText).toContain('/tmp/swarm/$view.json')
    expect(runtimeText).not.toMatch(/\{\{[^}]+\}\}/)
    expect(narrator.sections[0]?.text).toContain('swarm-narrator-schema')
    const skillText = skillsForPublicRole('narrator')[0]?.content ?? ''
    const jsonMatch = skillText.match(/```json\n([\s\S]*?)\n```/)
    expect(jsonMatch).not.toBeNull()
    expect(SwarmOverviewViewSchema.parse(JSON.parse(jsonMatch![1]!)).version).toBe(1)
  })

  it('uses DSH-compatible default capabilities', () => {
    expect(DEFAULT_PROMPT_CAPABILITIES).toEqual({
      channels: true,
      monitor: true,
      narrator: false,
      openBoard: true,
    })
  })

  it('keeps agy-swarm:protocol byte-for-byte identical across sibling workers', () => {
    const alpha = assembleSystemPrompt({
      role: 'worker',
      name: 'alpha',
      capabilities: { openBoard: false },
      workspace: { kind: 'share', path: '/repo/.worktrees/alpha' },
    })
    const beta = assembleSystemPrompt({
      role: 'worker',
      name: 'beta',
      capabilities: { openBoard: false },
      workspace: { kind: 'branch', path: '/repo/.worktrees/beta' },
    })

    expect(alpha.sections).toHaveLength(2)
    expect(beta.sections).toHaveLength(2)

    const alphaProtocol = alpha.sections[0]
    const betaProtocol = beta.sections[0]
    expect(alphaProtocol?.name).toBe('agy-swarm:protocol')
    expect(betaProtocol?.name).toBe('agy-swarm:protocol')
    expect(alphaProtocol?.orderOffset).toBe(0)
    expect(alphaProtocol?.text).toBe(betaProtocol?.text)
    expect(alphaProtocol?.text).toContain('post_message')
    expect(alphaProtocol?.text).toContain('swarm_wait')
    expect(alphaProtocol?.text).toContain('swarm-worker-ops')
    expect(skillsForPublicRole('worker')[0]?.content).toContain('swarm{action:"channel"}')
    expect(alphaProtocol?.text).not.toContain('replying directly to the user')
    expect(alphaProtocol?.text).toMatch(/unseen|not delivered/i)
    expect(alphaProtocol?.text).not.toContain('alpha')
    expect(alphaProtocol?.text).not.toContain('beta')
    expect(alphaProtocol?.text).not.toMatch(/\{\{[^}]+\}\}/)

    const alphaRuntime = alpha.sections[1]
    const betaRuntime = beta.sections[1]
    expect(alphaRuntime?.name).toBe('agy-swarm:runtime')
    expect(alphaRuntime?.orderOffset).toBe(1)
    expect(alphaRuntime?.text).toContain('@alpha')
    expect(alphaRuntime?.text).toContain('/repo/.worktrees/alpha')
    expect(alphaRuntime?.text).toContain('share')
    expect(betaRuntime?.text).toContain('@beta')
    expect(betaRuntime?.text).toContain('/repo/.worktrees/beta')
    expect(betaRuntime?.text).toContain('branch')
  })

  it('omits agy-swarm:runtime for default coordinator and gates capabilities cleanly', () => {
    const dshCoordinator = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      capabilities: { openBoard: false, narrator: false, monitor: true, channels: true },
      workspace: { kind: 'inherit', path: '/repo' },
    })

    expect(dshCoordinator.sections).toHaveLength(1)
    expect(dshCoordinator.sections[0]?.name).toBe('agy-swarm:protocol')
    expect(dshCoordinator.fullText).toContain('# You are the swarm coordinator')
    expect(dshCoordinator.fullText).toContain('post_message')
    expect(dshCoordinator.fullText).toContain('read_board')
    expect(dshCoordinator.fullText).toContain('swarm_wait')
    expect(dshCoordinator.fullText).toContain('[done]')
    expect(dshCoordinator.fullText).toContain('@coordinator')
    expect(dshCoordinator.fullText).toContain('swarm-ops')
    expect(dshCoordinator.fullText).not.toContain('Showing the Board')
    expect(dshCoordinator.fullText).not.toContain('open_board')
    expect(dshCoordinator.fullText).not.toContain('Swarm Narrator')

    const dshCoordSkill = skillsForPublicRole('coordinator', {
      monitor: true,
      narrator: false,
      channels: true,
    })[0]?.content
    expect(dshCoordSkill).toContain('## Swarm Monitor (Active Mode)')
    expect(dshCoordSkill).toContain('## Swarm Channels')
    expect(dshCoordSkill).not.toContain('Swarm Narrator')

    const fullCapCoordinator = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      capabilities: {
        openBoard: true,
        narrator: true,
        monitor: true,
        channels: false,
        skills: false,
      },
    })

    expect(fullCapCoordinator.fullText).toContain('Showing the Board')
    expect(fullCapCoordinator.fullText).toContain('open_board')
    expect(fullCapCoordinator.fullText).toContain('Swarm Narrator')
    expect(fullCapCoordinator.fullText).not.toContain('## Swarm Channels')
  })

  it.each(['base', 'coordination'] as const)(
    'keeps coordinator delegation discipline, hypothesis checks, and model-drift hygiene in %s',
    (variant) => {
      const { fullText } = assembleSystemPrompt({
        role: 'coordinator',
        name: 'coordinator',
        variant,
      })

      expect(fullText).toMatch(/outcome.*constraints.*acceptance checks/i)
      expect(fullText).toMatch(/hypothes/i)
      expect(fullText).toMatch(/separate.*goal.*proposed means/i)
      expect(fullText).toMatch(/counterexample/i)
      expect(fullText).toMatch(/failing baseline/i)
      expect(fullText).toMatch(/3 consecutive failed attempts/i)
      expect(fullText).toMatch(/\/swarmit[\s\S]{0,80}at least one task worker/i)
      expect(fullText).toMatch(/observers do not count/i)
      expect(fullText).toMatch(/parallel/i)
      expect(fullText).toMatch(/verifier/i)
      expect(fullText).not.toMatch(/1[–-]2 quick|at most .*lookups|first post a plan/i)
      expect(fullText).not.toMatch(/complete and verify directly|without adding members/i)
      expect(fullText).not.toMatch(/explicit choice in `add` or `model`/i)
      expect(fullText).not.toMatch(/leave `model` off/i)
      expect(fullText).not.toMatch(/status tags:[\s\S]*`\[quota\]`/i)
    },
  )

  it.each(SWARM_PROMPT_VARIANTS)(
    'models tracked tasks before dispatch and enforces independent review boundaries in %s',
    (variant) => {
      const { fullText } = assembleSystemPrompt({
        role: 'coordinator',
        name: 'coordinator',
        variant,
      })
      const toolsSurface = serializeRoleTools({ role: 'coordinator', name: 'coordinator' })
      const surface = `${fullText}\n${toolsSurface}`

      expect(surface).toContain('set_goal')
      expect(fullText).toContain('swarm_thread')
      expect(fullText).toContain('swarm_task')
      expect(fullText).toContain('review_policy')
      expect(fullText).toContain('independent')
      expect(fullText).toContain('assign_reviewer')
      expect(surface).toContain('reviewer_id')
      expect(fullText.indexOf('swarm_thread')).toBeLessThan(fullText.indexOf('action:"add"'))
      expect(surface).toMatch(/omit brief after add/i)
      expect(surface).toMatch(/verifier[\s\S]{0,60}no review authority/i)
      expect(surface).toMatch(/read-only[\s\S]{0,120}browser/i)
      expect(fullText).toMatch(/skipped tests.*weakened assertions/i)
      expect(fullText).toMatch(/accepted verdict.*final submission/i)
      expect(surface).toMatch(/stale/i)
    },
  )

  it.each(['coordinator', 'worker'] as const)(
    'preserves %s fork turn boundaries, workspace rules, and quota recovery',
    (role) => {
      const eager = assembleSystemPrompt({ role, name: role }).fullText
      const expectedSkill = role === 'coordinator' ? 'swarm-ops' : 'swarm-worker-ops'
      expect(eager).toContain(expectedSkill)

      const { fullText } = assembleSystemPrompt({
        role,
        name: role,
        capabilities: { skills: false },
      })
      const surface = `${fullText}\n${serializeRoleTools({ role, name: role })}`

      expect(surface).toMatch(/waiting[\s\S]{0,60}@name/i)
      expect(surface).toMatch(/cold[\s\S]{0,100}`?fork`?/i)
      expect(surface).toMatch(/fork/i)
      expect(surface).toMatch(/killed/i)
      expect(surface).toMatch(/open turn/i)
      expect(fullText).toMatch(/\[quota\]/)
      expect(fullText).toContain('action:"models"')
      expect(fullText).toMatch(/quota_exceeded/i)
      expect(fullText).toMatch(/partial_failure/i)
      expect(fullText).toMatch(/`share`/)
      expect(fullText).toMatch(/`branch`/)
      expect(fullText).toMatch(/`inherit`/)
      expect(surface).toMatch(/integrate[\s\S]{0,80}(?:verify[\s\S]{0,80})?`?kill`?/i)
      expect(fullText).not.toMatch(/kill idle workers|kill all helpers/i)
    },
  )

  it('delegates final workspace checks to a named worker and enforces honest closeout reporting', () => {
    for (const variant of ['base', 'coordination'] as const) {
      const { fullText } = assembleSystemPrompt({
        role: 'coordinator',
        name: 'coordinator',
        variant,
      })

      expect(fullText, variant).toMatch(/count actual task authors/i)
      expect(fullText, variant).toMatch(
        /named worker with final-workspace access[\s\S]{0,120}cross-slice regressions/i,
      )
      expect(fullText, variant).toMatch(/side-effecting checks[\s\S]{0,40}read-only verifier/i)
      expect(fullText, variant).toMatch(/unverified paths or gaps/i)
      expect(fullText, variant).not.toMatch(/two (?:task )?workers.*cross-slice.*yourself/i)
      expect(fullText, variant).not.toMatch(
        /answer immediately|resolve the blocker yourself|yourself or through a verifier/i,
      )
    }

    const sizing = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      variant: 'sizing',
    })
    expect(sizing.fullText).toMatch(/zero-author[\s\S]{0,60}final check yourself/i)
    expect(sizing.fullText).toMatch(/named worker with final-workspace access/i)
    expect(sizing.fullText).toMatch(/side-effecting checks[\s\S]{0,40}read-only verifier/i)
    expect(sizing.fullText).toMatch(/unverified paths or gaps/i)
  })

  it('enforces coordinator turn-1 discipline, active control boundaries, and unaddressed closeout', () => {
    const { fullText } = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })
    const surface = `${fullText}\n${serializeRoleTools({ role: 'coordinator', name: 'coordinator' })}`

    expect(fullText).toMatch(/ordinary chat[\s\S]{0,40}\/swarmit/i)
    expect(fullText).toMatch(/poll[\s\S]{0,20}`?(?:swarm\{action:")?status/i)
    expect(fullText).toMatch(/post_message\{text:"\[done\] [^@"]+"\}[\s\S]{0,20}no `@`/i)
    expect(surface).toMatch(/interrupt/i)
    expect(surface).toMatch(/resume/i)
    expect(surface).toMatch(/never[\s\S]{0,20}`?kill`?[\s\S]{0,40}pause/i)
  })

  it('enforces worker reporting, tracked submission, and helper routing contracts', () => {
    const { fullText } = assembleSystemPrompt({ role: 'worker', name: 'parser' })
    const surface = `${fullText}\n${serializeRoleTools({ role: 'worker', name: 'parser' })}`

    expect(fullText).toMatch(/brief[\s\S]{0,140}inherited plans/i)
    expect(fullText).toMatch(/polish loops/i)
    expect(fullText).toMatch(/`post_message`/i)
    expect(fullText).toContain('@coordinator [done]')
    expect(fullText).toMatch(/helper/i)
    expect(surface).toMatch(/submit/i)
    expect(surface).toContain('expected_revision')
    expect(surface).toContain('artifact_id')
    expect(fullText).not.toMatch(/kill all helpers/i)
  })

  it('assembles standalone monitor without worker instructions or cron drift', () => {
    const monitor = assembleSystemPrompt({
      role: 'worker',
      name: 'monitor',
      capabilities: { openBoard: false },
    })

    expect(monitor.effectiveRole).toBe('monitor')
    expect(monitor.sections).toHaveLength(2)
    expect(monitor.sections[0]?.text).toContain('# You are the swarm monitor')
    expect(monitor.sections[0]?.text).toContain('[monitor] tick: check the swarm for a stall')
    expect(monitor.sections[0]?.text).toContain('read_board{status: true}')
    expect(monitor.sections[0]?.text).toContain('swarm_wait')
    expect(monitor.sections[0]?.text).toContain('[stall]')
    expect(monitor.sections[0]?.text).not.toContain('# You are a swarm worker')
    expect(monitor.sections[0]?.text).not.toContain('10 minutes')
    expect(monitor.sections[1]?.text).toContain('@monitor')
    expect(monitor.sections[1]?.text).toContain('monitor')
  })

  it('assembles standalone narrator with a schema-valid view.json example and strict read-only contract', () => {
    const narrator = assembleSystemPrompt({
      role: 'worker',
      name: 'narrator',
      capabilities: { openBoard: false },
      overviewFile: '/tmp/swarm/view.json',
    })

    expect(narrator.effectiveRole).toBe('narrator')
    expect(narrator.sections).toHaveLength(2)
    const protocolText = narrator.sections[0]?.text ?? ''
    expect(protocolText).toContain('# You are the swarm narrator')
    expect(protocolText).toContain('read_board{since: 0, limit: 200}')
    expect(protocolText).toContain('swarm_wait{mentions_only: false, since: LAST}')
    expect(protocolText).not.toContain('# You are a swarm worker')
    expect(protocolText).not.toContain('through `post_message`')
    expect(protocolText).toMatch(/never call `post_message`/i)
    expect(narrator.sections[1]?.text).toContain('@narrator')
    expect(narrator.sections[1]?.text).toContain('/tmp/swarm/view.json')

    expect(protocolText).toContain('swarm-narrator-schema')
    const narratorSkillText = skillsForPublicRole('narrator')[0]?.content ?? ''
    const jsonMatch = narratorSkillText.match(/```json\n([\s\S]*?)\n```/)
    expect(jsonMatch).not.toBeNull()
    expect(narratorSkillText).toContain('owners')
    expect(narratorSkillText).toContain('suggested_prompt')
    const parsedExample = SwarmOverviewViewSchema.parse(JSON.parse(jsonMatch![1]!))
    expect(parsedExample.version).toBe(1)
    expect(parsedExample.threads.length).toBeGreaterThan(0)
    expect(parsedExample.workstreams[0]?.owners).toEqual(['parser'])
    expect(parsedExample.suggested_prompt).toBe(
      'Review parser edge-case decision or check AST test output',
    )

    const workerWithOverview = assembleSystemPrompt({
      role: 'worker',
      name: 'alpha',
      overviewFile: '/tmp/swarm/view.json',
    })
    expect(workerWithOverview.sections[1]?.text).not.toContain('/tmp/swarm/view.json')
  })

  it('assembles verifier-named workers without verifier duty under worker protocol prefix', () => {
    const worker = assembleSystemPrompt({ role: 'worker', name: 'alpha' })
    const verifierNamedWorker = assembleSystemPrompt({ role: 'worker', name: 'verifier' })

    expect(verifierNamedWorker.effectiveRole).toBe('worker')
    expect(verifierNamedWorker.sections[0]?.text).toBe(worker.sections[0]?.text)
    expect(verifierNamedWorker.sections[1]?.text).toContain('@verifier')
    expect(verifierNamedWorker.sections[1]?.text).toContain('effective role: `worker`')
  })

  it('leaves zero unresolved placeholders or legacy drift across every role and capability combination', () => {
    const booleans = [false, true] as const

    for (const variant of SWARM_PROMPT_VARIANTS) {
      for (const role of SWARM_MEMBER_ROLES) {
        for (const channels of booleans) {
          for (const monitor of booleans) {
            for (const narrator of booleans) {
              for (const openBoard of booleans) {
                const prompt = buildSystemPrompt({
                  role,
                  name: role === 'worker' ? 'alpha' : role,
                  variant,
                  capabilities: { channels, monitor, narrator, openBoard },
                  workspace:
                    role === 'worker'
                      ? { kind: 'share', path: '/tmp/ws/alpha' }
                      : { kind: 'inherit', path: '/tmp/ws' },
                  overviewFile: role === 'narrator' ? '/tmp/ws/view.json' : undefined,
                  channels: role === 'worker' ? ['api', 'web'] : undefined,
                  homeChannel: role === 'worker' ? 'api' : undefined,
                })
                expect(prompt).not.toMatch(/\{\{[^}]+\}\}/)
                for (const forbidden of FORBIDDEN_DRIFT_PATTERNS) {
                  expect(prompt).not.toContain(forbidden)
                }
              }
            }
          }
        }
      }
    }

    expect(buildMonitorTickPrompt()).toBe('[monitor] tick: check the swarm for a stall')
  })

  it('enforces prompt invariants against ROLE_CAPABILITIES across every role', () => {
    for (const variant of SWARM_PROMPT_VARIANTS) {
      for (const role of SWARM_MEMBER_ROLES) {
        const prompt = buildSystemPrompt({
          role,
          name: role === 'worker' ? 'alpha' : role,
          variant,
          capabilities: { channels: true, monitor: true, narrator: true, openBoard: false },
          workspace:
            role === 'worker'
              ? { kind: 'share', path: '/tmp/ws/alpha' }
              : { kind: 'inherit', path: '/tmp/ws' },
          overviewFile: role === 'narrator' ? '/tmp/ws/view.json' : undefined,
        })
        const caps = ROLE_CAPABILITIES[role]
        if (!caps.canPostMessage) {
          expect(prompt).toMatch(/never call `post_message`/i)
          expect(prompt).not.toMatch(/through\s+`post_message`/i)
          expect(prompt).not.toMatch(/(?<!never )call\s+`post_message`/i)
        }
        expect(caps.canStageArtifact).toBe(role === 'coordinator' || role === 'worker')
        const tools = buildSwarmToolsForMember(NOOP_EXEC, role === 'worker' ? 'alpha' : role, {
          role,
          channels: true,
        })
        if (caps.canStageArtifact) {
          expect(tools.stage_artifact).toBeDefined()
        } else {
          expect(tools.stage_artifact).toBeUndefined()
          expect(prompt).not.toContain('stage_artifact')
        }
        if (!caps.canSetTitle) {
          expect(prompt).not.toContain('swarm{action:"title"')
        }
        if (role !== 'coordinator') {
          expect(prompt).not.toContain('replying directly to the user')
        }
      }
    }
  })

  it('differentiates base, coordination, and sizing variants while preserving static prefix invariance', () => {
    expect(DEFAULT_PROMPT_VARIANT).toBe('base')
    const baseDefault = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })
    const baseExplicit = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      variant: 'base',
    })
    expect(baseDefault.variant).toBe('base')
    expect(baseDefault.fullText).toBe(baseExplicit.fullText)

    const coordCoordination = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      variant: 'coordination',
    })
    expect(coordCoordination.variant).toBe('coordination')
    expect(coordCoordination.sections[0]?.text).not.toBe(baseExplicit.sections[0]?.text)
    expect(coordCoordination.fullText).toMatch(/breadth-first/i)
    expect(coordCoordination.fullText).toMatch(/2\+.*parallel authors.*locked builds/i)
    expect(coordCoordination.fullText).toMatch(/fall back[\s\S]{0,40}`inherit`/i)

    const workerCoordination = assembleSystemPrompt({
      role: 'worker',
      name: 'alpha',
      variant: 'coordination',
    })
    expect(workerCoordination.sections[0]?.text).not.toBe(
      assembleSystemPrompt({ role: 'worker', name: 'alpha', variant: 'base' }).sections[0]?.text,
    )
    expect(workerCoordination.fullText).toMatch(/overlapping locked builds/i)
    expect(workerCoordination.fullText).toMatch(/fall back[\s\S]{0,40}`inherit`/i)

    const coordSizing = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      variant: 'sizing',
    })
    expect(coordSizing.variant).toBe('sizing')
    expect(coordSizing.sections[0]?.text).not.toBe(baseExplicit.sections[0]?.text)
    expect(coordSizing.sections[0]?.text).not.toBe(coordCoordination.sections[0]?.text)
    expect(coordSizing.fullText).not.toMatch(/every .*\/swarmit.*at least one task worker/i)
    expect(coordSizing.fullText).toMatch(/small, sequential.*yourself/i)
    expect(coordSizing.fullText).toMatch(/brief only what is real/i)
    expect(coordSizing.fullText).toMatch(/zero-worker|zero task workers/i)

    const workerSizing = assembleSystemPrompt({
      role: 'worker',
      name: 'alpha',
      variant: 'sizing',
    })
    expect(workerSizing.sections[0]?.text).not.toBe(
      assembleSystemPrompt({ role: 'worker', name: 'alpha', variant: 'base' }).sections[0]?.text,
    )
    expect(workerSizing.fullText).toMatch(/refused[\s\S]{0,90}do not retry/i)

    for (const variant of SWARM_PROMPT_VARIANTS) {
      for (const channelsEnabled of [true, false] as const) {
        const workerA = assembleSystemPrompt({
          role: 'worker',
          name: 'alpha',
          variant,
          capabilities: { channels: channelsEnabled, openBoard: false },
          workspace: { kind: 'share', path: '/tmp/ws/alpha' },
          channels: ['api', 'web'],
          homeChannel: 'api',
        })
        const workerB = assembleSystemPrompt({
          role: 'worker',
          name: 'beta',
          variant,
          capabilities: { channels: channelsEnabled, openBoard: false },
          workspace: { kind: 'branch', path: '/tmp/ws/beta' },
          channels: ['docs'],
          homeChannel: 'docs',
        })
        const workerMain = assembleSystemPrompt({
          role: 'worker',
          name: 'gamma',
          variant,
          capabilities: { channels: channelsEnabled, openBoard: false },
          workspace: { kind: 'inherit', path: '/tmp/ws' },
        })
        expect(workerA.sections[0]?.text).toBe(workerB.sections[0]?.text)
        expect(workerA.sections[0]?.text).toBe(workerMain.sections[0]?.text)

        const coordA = assembleSystemPrompt({
          role: 'coordinator',
          name: 'coordinator',
          variant,
          capabilities: { channels: channelsEnabled, openBoard: false },
        })
        const coordB = assembleSystemPrompt({
          role: 'coordinator',
          name: 'coordinator',
          variant,
          capabilities: { channels: channelsEnabled, openBoard: false },
          workspace: { kind: 'inherit', path: '/tmp/other' },
        })
        expect(coordA.sections[0]?.text).toBe(coordB.sections[0]?.text)
      }
    }
  })

  it('injects the native worker channels paragraph into agy-swarm:runtime only for eligible workers', () => {
    const expectedParagraph = [
      'Channels:',
      '',
      'The board is split into channels, one per work area. You are in #api, #web and',
      "#main; you see their posts, and any post that names you. Post your area's work",
      'in #api (post_message\'s default); use #main (post_message{channel:"main"})',
      'only for what the whole swarm needs: results, decisions, asks of other areas.',
      '@name reaches anyone, whatever channel it is posted in. read_board{channel}',
      'reads another channel when you need it.',
    ].join('\n')

    const worker = assembleSystemPrompt({
      role: 'worker',
      name: 'alpha',
      channels: ['main', 'API', '#web', 'api'],
    })
    const plainWorker = assembleSystemPrompt({
      role: 'worker',
      name: 'alpha',
    })
    expect(worker.sections[0]?.text).toBe(plainWorker.sections[0]?.text)
    expect(worker.sections[1]?.name).toBe('agy-swarm:runtime')
    expect(worker.sections[1]?.text).toContain(expectedParagraph)
    expect(worker.sections[1]?.text.startsWith('## Instance Identity')).toBe(true)

    const customHome = assembleSystemPrompt({
      role: 'worker',
      name: 'beta',
      channels: ['api', 'web'],
      homeChannel: 'web',
    })
    expect(customHome.sections[1]?.text).toContain('You are in #api, #web and')
    expect(customHome.sections[1]?.text).toContain("in #web (post_message's default)")

    const fallbackHome = assembleSystemPrompt({
      role: 'worker',
      name: 'gamma',
      channels: ['api', 'web'],
      homeChannel: 'main',
    })
    expect(fallbackHome.sections[1]?.text).toContain("in #api (post_message's default)")

    const verifier = assembleSystemPrompt({
      role: 'worker',
      name: 'verifier',
      channels: ['api'],
    })
    expect(verifier.sections[1]?.text).toContain('You are in #api and')
    expect(verifier.sections[1]?.text).toContain("in #api (post_message's default)")

    const wildcardOnly = assembleSystemPrompt({
      role: 'worker',
      name: 'delta',
      channels: ['*'],
    })
    expect(wildcardOnly.sections[1]?.text).not.toContain('Channels:')

    const wildcardMixed = assembleSystemPrompt({
      role: 'worker',
      name: 'epsilon',
      channels: ['*', 'api'],
    })
    expect(wildcardMixed.sections[1]?.text).not.toContain('Channels:')

    const mainOnly = assembleSystemPrompt({
      role: 'worker',
      name: 'zeta',
      channels: ['main'],
    })
    expect(mainOnly.sections[1]?.text).not.toContain('Channels:')

    const disabledChannels = assembleSystemPrompt({
      role: 'worker',
      name: 'eta',
      capabilities: { channels: false },
      channels: ['api', 'web'],
      homeChannel: 'api',
    })
    expect(disabledChannels.sections[1]?.text).not.toContain('Channels:')

    for (const nonWorker of [
      assembleSystemPrompt({ role: 'coordinator', name: 'coordinator', channels: ['api'] }),
      assembleSystemPrompt({ role: 'monitor', name: 'monitor', channels: ['api'] }),
      assembleSystemPrompt({
        role: 'narrator',
        name: 'narrator',
        channels: ['api'],
        overviewFile: '/tmp/view.json',
      }),
    ]) {
      expect(nonWorker.sections[1]?.text ?? '').not.toContain('The board is split into channels')
    }
  })

  it('teaches /swarmit across all coordinator variants and keeps static protocol sections byte-identical per tuple', () => {
    for (const variant of SWARM_PROMPT_VARIANTS) {
      const coord = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator', variant })
      expect(coord.fullText).toContain('/swarmit')
      expect(coord.fullText).not.toContain('/beat')
    }

    for (const role of SWARM_MEMBER_ROLES) {
      for (const variant of SWARM_PROMPT_VARIANTS) {
        for (const channelsEnabled of [false, true] as const) {
          const first = assembleSystemPrompt({
            role,
            name: role === 'coordinator' ? 'coordinator' : `${role}-1`,
            variant,
            capabilities: { channels: channelsEnabled },
            workspace: { kind: 'share', path: '/tmp/ws/one' },
            overviewFile: role === 'narrator' ? '/tmp/ws/one-view.json' : undefined,
            channels: role === 'worker' ? ['api'] : undefined,
            homeChannel: role === 'worker' ? 'api' : undefined,
          })
          const second = assembleSystemPrompt({
            role,
            name: role === 'coordinator' ? 'coordinator' : `${role}-2`,
            variant,
            capabilities: { channels: channelsEnabled },
            workspace: { kind: 'branch', path: '/tmp/ws/two' },
            overviewFile: role === 'narrator' ? '/tmp/ws/two-view.json' : undefined,
            channels: role === 'worker' ? ['docs'] : undefined,
            homeChannel: role === 'worker' ? 'docs' : undefined,
          })
          expect(first.sections[0]?.name).toBe('agy-swarm:protocol')
          expect(first.sections[0]?.text).toBe(second.sections[0]?.text)
        }
      }
    }
  })

  it('includes optional suggest_prompt guidance only for coordinator across all variants while keeping non-coordinators free of it', () => {
    const coordTools = serializeRoleTools({ role: 'coordinator', name: 'coordinator' })
    expect(coordTools).toContain('suggest_prompt')
    expect(coordTools).toMatch(/never post-completion/i)
    expect(coordTools).toContain('.pdf')
    expect(coordTools).toContain('.md')
    expect(coordTools).toContain('.csv')
    expect(coordTools).toContain('.mmd')

    for (const variant of SWARM_PROMPT_VARIANTS) {
      for (const nonCoord of [
        assembleSystemPrompt({ role: 'worker', name: 'alpha', variant }),
        assembleSystemPrompt({ role: 'monitor', name: 'monitor', variant }),
        assembleSystemPrompt({
          role: 'narrator',
          name: 'narrator',
          variant,
          overviewFile: '/tmp/view.json',
        }),
      ]) {
        const nonCoordTools = serializeRoleTools({
          role: nonCoord.effectiveRole,
          name: nonCoord.effectiveRole === 'worker' ? 'alpha' : nonCoord.effectiveRole,
        })
        expect(nonCoord.fullText, `${nonCoord.effectiveRole}:${variant}`).not.toContain(
          'suggest_prompt',
        )
        expect(nonCoordTools, `${nonCoord.effectiveRole}:tools`).not.toContain('suggest_prompt')
        if (nonCoord.effectiveRole === 'narrator') {
          expect(nonCoord.fullText, `narrator:${variant}`).toMatch(/never suggest post-completion/i)
        }
      }
    }
  })
})
