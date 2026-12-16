import { describe, expect, it } from 'vitest'
import { ROLE_CAPABILITIES, SWARM_MEMBER_ROLES, SwarmOverviewViewSchema } from '@shared'
import * as promptsModule from '@shared/prompts'
import {
  assembleSystemPrompt,
  buildMonitorTickPrompt,
  buildSystemPrompt,
  DEFAULT_PROMPT_CAPABILITIES,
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

  it('requires a task worker on every /beat round and keeps the coordinator out of implementation', () => {
    const { fullText } = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })

    expect(fullText).toMatch(/every .*\/beat.*at least one task worker.*simple/i)
    expect(fullText).toMatch(/new board.*1–2 quick read-only lookups.*add.*worker/i)
    expect(fullText).toMatch(/explorer.*scout.*blocks authors/i)
    expect(fullText).toMatch(/reopen.*assign.*existing.*or add/i)
    expect(fullText).toMatch(/observers do not count/i)
    expect(fullText).toMatch(/implementation edits.*builds.*tests.*go to workers/i)
    expect(fullText).toMatch(/file-edit and shell tools.*integrat/i)
    expect(fullText).not.toMatch(/never edit files.*builds.*tests/i)
    expect(fullText).not.toMatch(/complete and verify directly|without adding members/i)
  })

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

  it('keeps integration checks and evidence review with the coordinator', () => {
    const { fullText } = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })

    expect(fullText).toMatch(/review.*evidence.*applied/i)
    expect(fullText).toMatch(/integrate.*smoke check/i)
    expect(fullText).toMatch(/two (?:task )?workers.*cross-slice.*yourself/i)
    expect(fullText).toMatch(/failures.*owner.*rerun/i)
    expect(fullText).not.toMatch(
      /answer immediately|resolve the blocker yourself|yourself or through a verifier/i,
    )
  })

  it('allows closure only after delegation by a single unaddressed coordinator post', () => {
    const { fullText } = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })

    expect(fullText).toMatch(/ordinary chat.*until.*\/beat/i)
    expect(fullText).toMatch(/no task worker.*retry.*open/i)
    expect(fullText).toMatch(/do not call `swarm_wait`.*poll `swarm\{action:"status"\}`/i)
    expect(fullText).toMatch(/stop calling tools and end the turn/i)
    expect(fullText).toMatch(/partial_failure.*end.*turn.*@coordinator/i)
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
    const parsedExample = SwarmOverviewViewSchema.parse(JSON.parse(jsonMatch![1]!))
    expect(parsedExample.version).toBe(1)
    expect(parsedExample.threads.length).toBeGreaterThan(0)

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

    for (const role of SWARM_MEMBER_ROLES) {
      for (const channels of booleans) {
        for (const monitor of booleans) {
          for (const narrator of booleans) {
            for (const openBoard of booleans) {
              const prompt = buildSystemPrompt({
                role,
                name: role === 'worker' ? 'alpha' : role,
                capabilities: { channels, monitor, narrator, openBoard },
                workspace:
                  role === 'worker'
                    ? { kind: 'share', path: '/tmp/ws/alpha' }
                    : { kind: 'inherit', path: '/tmp/ws' },
                overviewFile: role === 'narrator' ? '/tmp/ws/view.json' : undefined,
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

    expect(buildMonitorTickPrompt()).toBe('[monitor] tick: check the swarm for a stall')
  })

  it('enforces prompt invariants against ROLE_CAPABILITIES across every role', () => {
    for (const role of SWARM_MEMBER_ROLES) {
      const prompt = buildSystemPrompt({
        role,
        name: role === 'worker' ? 'alpha' : role,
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
      if (!caps.canSetTitle) {
        expect(prompt).not.toContain('swarm{action:"title"')
      }
      if (role !== 'coordinator') {
        expect(prompt).not.toContain('replying directly to the user')
      }
    }
  })
})
