import { describe, expect, it } from 'vitest'
import {
  ROLE_CAPABILITIES,
  SWARM_MEMBER_ROLES,
  SWARM_PROMPT_VARIANTS,
  SwarmOverviewViewSchema,
} from '@shared'
import * as promptsModule from '@shared/prompts'
import {
  assembleSystemPrompt,
  buildMonitorTickPrompt,
  buildSystemPrompt,
  DEFAULT_PROMPT_CAPABILITIES,
  DEFAULT_PROMPT_VARIANT,
} from '@shared/prompts'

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

  it('interpolates runtime placeholders and preserves single-brace JSON blocks', () => {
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
    expect(narrator.sections[0]?.text).toContain('"version": 1')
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
    expect(alphaProtocol?.text).toContain('read_board')
    expect(alphaProtocol?.text).toContain('swarm_wait')
    expect(alphaProtocol?.text).toContain('swarm{action:"channel"')
    expect(alphaProtocol?.text).not.toContain('replying directly to the user')
    expect(alphaProtocol?.text).toContain('not delivered')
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
    expect(dshCoordinator.fullText).not.toContain('[checkpoint]')
    expect(dshCoordinator.fullText).toContain('[done]')
    expect(dshCoordinator.fullText).toContain('mentions')
    expect(dshCoordinator.fullText).toContain('@coordinator')
    expect(dshCoordinator.fullText).toContain('Swarm Monitor')
    expect(dshCoordinator.fullText).toContain('Swarm Channels')
    expect(dshCoordinator.fullText).not.toContain('Showing the Board')
    expect(dshCoordinator.fullText).not.toContain('open_board')
    expect(dshCoordinator.fullText).not.toContain('Swarm Narrator')

    const fullCapCoordinator = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      capabilities: { openBoard: true, narrator: true, monitor: true, channels: false },
    })

    expect(fullCapCoordinator.fullText).toContain('Showing the Board')
    expect(fullCapCoordinator.fullText).toContain('open_board')
    expect(fullCapCoordinator.fullText).toContain('Swarm Narrator')
    expect(fullCapCoordinator.fullText).not.toContain('## Swarm Channels')
  })

  it.each(['base', 'coordination'] as const)(
    'frames the outcome and delegates as soon as work is clear in %s',
    (variant) => {
      const { fullText } = assembleSystemPrompt({
        role: 'coordinator',
        name: 'coordinator',
        variant,
      })

      expect(fullText).toMatch(/outcome, constraints and acceptance checks/i)
      expect(fullText).toMatch(
        /cause or fix.*hypothesis.*separate.*goal.*proposed means.*argue against.*plan.*counterexample/i,
      )
      expect(fullText).toMatch(/check conflicting sources as needed.*dispatch as soon as/i)
      expect(fullText).not.toMatch(/1[–-]2 quick|at most .*lookups|first post a plan/i)
      expect(fullText).toMatch(/every .*\/swarmit.*at least one task worker.*simple/i)
      expect(fullText).toMatch(/explorer.*scout.*blocks authors.*independent work in parallel/i)
      expect(fullText).toMatch(/reopen.*assign.*existing.*or add/i)
      expect(fullText).toMatch(/observers do not count/i)
      expect(fullText).toMatch(/implementation edits.*builds.*tests.*go to workers/i)
      expect(fullText).toMatch(/file-edit and shell tools.*integrat/i)
      expect(fullText).toMatch(/failing baseline.*3 consecutive failed attempts/i)
      expect(fullText).not.toMatch(/never edit files.*builds.*tests/i)
      expect(fullText).not.toMatch(/complete and verify directly|without adding members/i)
      expect(fullText).toMatch(/aim for one verifier per two to four workers.*one author/i)
      expect(fullText).not.toMatch(/delete temporary check scripts|must .*two to four workers/i)
      expect(fullText).not.toMatch(/explicit choice in `add` or `model`/i)
      expect(fullText).not.toMatch(/leave `model` off/i)
      expect(fullText).not.toMatch(/status tags:[\s\S]*`\[quota\]`/i)
    },
  )

  it.each(SWARM_PROMPT_VARIANTS)(
    'models tracked work before dispatch and binds existing members without a second brief in %s',
    (variant) => {
      const { fullText } = assembleSystemPrompt({
        role: 'coordinator',
        name: 'coordinator',
        variant,
      })

      expect(fullText).toMatch(/task_op:"set_goal".*create_thread.*create` per task.*thread_id/i)
      expect(fullText).toMatch(/review_policy.*independent.*preflight checks can skip tracking/i)
      expect(fullText).toMatch(/action:"add".*tasks.*slice descriptions.*off-limits paths/i)
      expect(fullText.indexOf('`create_thread`')).toBeLessThan(fullText.indexOf('action:"add"'))
      expect(fullText).toMatch(/optional `thread_id` and `task_id`.*references.*batch/i)
      expect(fullText).toMatch(/members exist.*`assign`.*owner.*omit `brief` after `add`/i)
      expect(fullText).toMatch(/assign_reviewer.*reviewer_id.*before submission/i)
      expect(fullText).toMatch(/verifier alone grants no review authority/i)
      expect(fullText).toMatch(/same task.*worker.*owner.*verifier.*reviewer/i)
      expect(fullText).toMatch(/unowned.*assign.*same task/i)
      expect(fullText).toMatch(
        /verifier.*sandbox.*read-only.*never change permissions.*share browser control.*worker.*save reports/i,
      )
      expect(fullText).toMatch(/brief.*leading.*mentions/i)
      expect(fullText).toMatch(/skipped tests.*weakened assertions.*catches the original failure/i)
      expect(fullText).toMatch(/independent review.*accepted verdict.*final submission/i)
      expect(fullText).toMatch(/current owners and reviewers.*get.*list.*references may be stale/i)
    },
  )

  it.each(['coordinator', 'worker'] as const)(
    'guides %s assignments using the source and turn boundary',
    (role) => {
      const { fullText } = assembleSystemPrompt({ role, name: role })

      expect(fullText).toMatch(/reuse.*`waiting`.*@name/i)
      expect(fullText).toMatch(/independent.*cold.*omit.*`fork`/i)
      expect(fullText).toMatch(/fork: "<member>".*ended turn/i)
      expect(fullText).toMatch(/killed.*source.*new name/i)
      expect(fullText).toMatch(/open turn.*brief.*@name/i)
    },
  )

  it('preserves active assignments at capacity and gives the next actor work before parking', () => {
    const { fullText } = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })

    expect(fullText).toMatch(/quota_exceeded.*reuse/i)
    expect(fullText).toMatch(/partial_failure.*`started`/i)
    expect(fullText).toMatch(/everyone.*waiting.*@name/i)
    expect(fullText).toMatch(/swarm_wait.*poll/i)
    expect(fullText).not.toMatch(/kill idle workers|kill all helpers/i)
  })

  it('delegates final workspace integration checks to a named worker and keeps evidence review with the coordinator', () => {
    for (const variant of ['base', 'coordination'] as const) {
      const { fullText } = assembleSystemPrompt({
        role: 'coordinator',
        name: 'coordinator',
        variant,
      })

      expect(fullText, variant).toMatch(/review.*evidence.*applied/i)
      expect(fullText, variant).toMatch(
        /integrate.*named worker.*final-workspace access.*smoke checks/i,
      )
      expect(fullText, variant).toMatch(
        /count actual task authors.*reused workers.*excluding observers.*read-only verifiers/i,
      )
      expect(fullText, variant).toMatch(
        /named worker.*final-workspace access.*builds, tests, browser checks.*cross-slice regressions/i,
      )
      expect(fullText, variant).toMatch(/do not assign side-effecting checks.*read-only verifier/i)
      expect(fullText, variant).toMatch(/failures.*owner.*rerun/i)
      expect(fullText, variant).toMatch(
        /what landed, what was verified with exact checks, and any unverified paths or gaps/i,
      )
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
    expect(sizing.fullText).toMatch(
      /eligible zero-author change handled directly, run the final check yourself/i,
    )
    expect(sizing.fullText).toMatch(
      /when task authors ran.*named worker.*final-workspace access.*cross-slice regressions/i,
    )
    expect(sizing.fullText).toMatch(/do not assign side-effecting checks.*read-only verifier/i)
    expect(sizing.fullText).toMatch(
      /what landed, what was verified with exact checks, and any unverified paths or gaps/i,
    )
  })

  it('allows closure only after delegation by a single unaddressed coordinator post', () => {
    const { fullText } = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })

    expect(fullText).toMatch(/ordinary chat.*until.*\/swarmit/i)
    expect(fullText).toMatch(/no task worker.*retry.*open/i)
    expect(fullText).toMatch(/do not call `swarm_wait`.*poll `swarm\{action:"status"\}`/i)
    expect(fullText).toMatch(/unlocked.*post_message\{text:"\[done\] [^@"]+"\}.*no `@`/i)
    for (const role of SWARM_MEMBER_ROLES) {
      expect(assembleSystemPrompt({ role, name: role }).fullText).not.toContain('action:"finish"')
    }
  })

  it('requires integration before removing isolated workspaces and preserves inherited owners', () => {
    const { fullText } = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })

    expect(fullText).toMatch(/`share`.*private copy.*`\.git`/i)
    expect(fullText).toMatch(/`branch`.*detached.*worktree.*private copy/i)
    expect(fullText).toMatch(/integrate.*verify.*before.*kill/i)
    expect(fullText).toMatch(/keep.*`inherit`.*follow-up/i)
  })

  it('routes verified worker results to the coordinator and helper results to their owner', () => {
    const { fullText } = assembleSystemPrompt({ role: 'worker', name: 'parser' })

    expect(fullText).toMatch(/brief.*inherited plans/i)
    expect(fullText).not.toMatch(/15[–-]20\s+tool\s+calls|-j4|\[checkpoint\]/i)
    expect(fullText).toMatch(/no open-ended polish loops/i)
    expect(fullText).toMatch(/evidence.*applied/i)
    expect(fullText).toMatch(/@coordinator \[done\].*helper.*@owner \[done\]/i)
    expect(fullText).not.toMatch(/kill all helpers|only.*@coordinator.*final `\[done\]`/i)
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
    expect(monitor.sections[0]?.text).not.toContain('# You are a swarm worker')
    expect(monitor.sections[0]?.text).not.toContain('do not apply')
    expect(monitor.sections[0]?.text).not.toContain('10 minutes')
    expect(monitor.sections[1]?.text).toContain('@monitor')
    expect(monitor.sections[1]?.text).toContain('monitor')
  })

  it('assembles standalone narrator with a schema-valid view.json example and no Antigravity drift', () => {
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
    expect(protocolText).not.toContain('do not apply')
    expect(protocolText).not.toContain('through `post_message`')
    expect(protocolText).toContain('Never call `post_message`')
    expect(narrator.sections[1]?.text).toContain('@narrator')
    expect(narrator.sections[1]?.text).toContain('/tmp/swarm/view.json')

    const jsonMatch = protocolText.match(/```json\n([\s\S]*?)\n```/)
    expect(jsonMatch).not.toBeNull()
    expect(protocolText).toContain('owners')
    expect(protocolText).toContain('suggested_prompt')
    expect(protocolText).toMatch(/populate\s+`owners`.*responsible worker names.*whenever known/i)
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

  it('assembles verifier workers under the worker role with identical protocol prefix', () => {
    const worker = assembleSystemPrompt({ role: 'worker', name: 'alpha' })
    const verifier = assembleSystemPrompt({ role: 'worker', name: 'verifier' })

    expect(verifier.effectiveRole).toBe('worker')
    expect(verifier.sections[0]?.text).toBe(worker.sections[0]?.text)
    expect(verifier.sections[1]?.text).toContain('@verifier')
    expect(verifier.sections[1]?.text).toContain('effective role: `worker`')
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
          expect(prompt).toContain('Never call `post_message`')
          expect(prompt).not.toMatch(/through\s+`post_message`/i)
          expect(prompt).not.toMatch(/(?<!Never )call\s+`post_message`/i)
        }
        expect(caps.canStageArtifact).toBe(role === 'coordinator' || role === 'worker')
        if (caps.canStageArtifact) {
          expect(prompt).toContain('stage_artifact')
        } else {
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

  it('supports base, coordination, and sizing variants while keeping agy-swarm:protocol identical per (role, variant, channels)', () => {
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
    expect(coordCoordination.fullText).toMatch(/every .*\/swarmit.*at least one task worker/i)
    expect(coordCoordination.fullText).toMatch(/one verifier per two to four workers/i)
    expect(coordCoordination.fullText).toMatch(
      /breadth-first suite across the full external contract/i,
    )
    expect(coordCoordination.fullText).toMatch(/2\+.*parallel authors.*locked builds/i)
    expect(coordCoordination.fullText).toMatch(/fall back immediately to .*inherit.*disjoint/i)

    const workerCoordination = assembleSystemPrompt({
      role: 'worker',
      name: 'alpha',
      variant: 'coordination',
    })
    expect(workerCoordination.sections[0]?.text).not.toBe(
      assembleSystemPrompt({ role: 'worker', name: 'alpha', variant: 'base' }).sections[0]?.text,
    )
    expect(workerCoordination.fullText).toMatch(
      /workspace:"share".*overlapping locked builds|overlapping locked builds/i,
    )
    expect(workerCoordination.fullText).toMatch(
      /fall back immediately to disjoint files on .*inherit/i,
    )

    const coordSizing = assembleSystemPrompt({
      role: 'coordinator',
      name: 'coordinator',
      variant: 'sizing',
    })
    expect(coordSizing.variant).toBe('sizing')
    expect(coordSizing.sections[0]?.text).not.toBe(baseExplicit.sections[0]?.text)
    expect(coordSizing.sections[0]?.text).not.toBe(coordCoordination.sections[0]?.text)
    expect(coordSizing.fullText).not.toMatch(
      /every .*\/swarmit.*requires at least one task worker/i,
    )
    expect(coordSizing.fullText).toMatch(/small, sequential or tightly coupled work yourself/i)
    expect(coordSizing.fullText).toMatch(/doing it yourself when the work does not split/i)
    expect(coordSizing.fullText).toMatch(/brief only what is real/i)
    expect(coordSizing.fullText).toMatch(/verifiers, when the change needs a second pair of eyes/i)
    expect(coordSizing.fullText).toMatch(/zero task workers/i)

    const workerSizing = assembleSystemPrompt({
      role: 'worker',
      name: 'alpha',
      variant: 'sizing',
    })
    expect(workerSizing.sections[0]?.text).not.toBe(
      assembleSystemPrompt({ role: 'worker', name: 'alpha', variant: 'base' }).sections[0]?.text,
    )
    expect(workerSizing.fullText).toMatch(/refused.*do not retry the same command or path/i)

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

  it('includes optional suggest_prompt guidance only for coordinator across all variants while keeping worker, monitor, and narrator free of it', () => {
    for (const variant of SWARM_PROMPT_VARIANTS) {
      const coord = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator', variant })
      expect(coord.fullText, variant).toContain('suggest_prompt')
      expect(coord.fullText, variant).toMatch(
        /swarm_wait[\s\S]{0,160}post_message[\s\S]{0,160}suggest_prompt/i,
      )
      expect(coord.fullText, variant).toMatch(/never suggest post-completion/i)
      expect(coord.fullText, variant).toContain('.pdf')
      expect(coord.fullText, variant).toContain('.md')
      expect(coord.fullText, variant).toContain('.csv')
      expect(coord.fullText, variant).toContain('.mmd')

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
        expect(nonCoord.fullText, `${nonCoord.effectiveRole}:${variant}`).not.toContain(
          'suggest_prompt',
        )
        if (nonCoord.effectiveRole === 'narrator') {
          expect(nonCoord.fullText, `narrator:${variant}`).toMatch(/never suggest post-completion/i)
        }
      }
    }
  })
})
