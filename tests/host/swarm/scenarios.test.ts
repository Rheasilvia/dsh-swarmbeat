import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseSwarmOverviewView } from '@shared'
import { createGitRepoDir, runCleanGit } from './scripted/git.ts'
import {
  buildDefaultScenarioSpec,
  buildForkScenarioSpec,
  buildQuotaScenarioSpec,
  buildStallScenarioSpec,
  runScriptedScenario,
} from './scripted/scenarios.ts'

function createTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-scenario-'))
}

function lastTextOf(
  messages: readonly { readonly agent: string; readonly text: string }[],
  agent: string,
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const entry = messages[i]
    if (entry !== undefined && entry.agent === agent) return entry.text
  }
  return undefined
}

describe('swarm scripted scenarios', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('runs the default multi-worker + narrator + verifier scenario to [done]', async () => {
    const root = createGitRepoDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-default')
    const result = await runScriptedScenario({
      dir: swarmDir,
      workspaceRoot: root,
      swarmId: 'scn-default',
      spec: buildDefaultScenarioSpec(),
    })

    expect(result.finished).toBe(true)
    expect(runCleanGit(['worktree', 'list', '--porcelain'], root)).toMatch(/\ndetached\n/)
    expect(lastTextOf(result.messages, 'api')).toContain('[done]')
    expect(lastTextOf(result.messages, 'web')).toContain('[done]')
    expect(lastTextOf(result.messages, 'verifier')).toContain('[done]')
    expect(result.snapshot.members.find((m) => m.name === 'verifier')?.role).toBe('worker')
    expect(lastTextOf(result.messages, 'coordinator')).toContain('[done]')

    const viewFile = join(swarmDir, 'swarm_view', 'view.json')
    expect(existsSync(viewFile)).toBe(true)
    const parsedView = parseSwarmOverviewView(JSON.parse(readFileSync(viewFile, 'utf8')))
    expect(parsedView.workstreams.length).toBeGreaterThanOrEqual(2)
    expect(result.messages.some((m) => m.agent === 'narrator')).toBe(false)
  })

  it('runs the fork scenario isolating inherited context from fresh workers', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-fork')
    const result = await runScriptedScenario({
      dir: swarmDir,
      workspaceRoot: root,
      swarmId: 'scn-fork',
      spec: buildForkScenarioSpec(),
    })

    expect(result.finished).toBe(true)
    const forkling = result.snapshot.members.find((m) => m.name === 'forkling')
    const cold = result.snapshot.members.find((m) => m.name === 'cold')
    expect(forkling?.fork_of).toBe('seed')
    expect(cold?.fork_of).toBeNull()
    expect(lastTextOf(result.messages, 'forkling')).toContain('X-Swarm-Auth')
    expect(lastTextOf(result.messages, 'forkling')).toContain('5')
    expect(lastTextOf(result.messages, 'cold')).toContain('do not have')

    const forkConv = result.conversations['forkling']
    expect(forkConv).toBeDefined()
    expect(forkConv!.messages.some((m) => m.content.includes('<fork_notice>'))).toBe(true)
    expect(forkConv!.messages.some((m) => m.content.includes("@seed's memory"))).toBe(true)
  })

  it('inherits closed-turn private fact, excludes open-turn fact, keeps cold-start clean, and delivers combined initial message in order', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-fork-closed-vs-open')
    const baseSpec = buildForkScenarioSpec()
    const openSecret = 'OPEN_TURN_SECRET_99'
    const result = await runScriptedScenario({
      dir: swarmDir,
      workspaceRoot: root,
      swarmId: 'scn-fork-boundary',
      spec: {
        ...baseSpec,
        forkProbe: {
          source: 'seed',
          openTurnFactText: openSecret,
        },
      },
    })

    expect(result.finished).toBe(true)
    const forkConv = result.conversations['forkling']!
    const coldConv = result.conversations['cold']!
    const forkText = forkConv.messages.map((m) => m.content).join('\n')
    const coldText = coldConv.messages.map((m) => m.content).join('\n')

    expect(forkText).toContain('X-Swarm-Auth')
    expect(forkText).not.toContain(openSecret)
    expect(coldText).not.toContain('X-Swarm-Auth')
    expect(coldText).not.toContain(openSecret)

    expect(lastTextOf(result.messages, 'forkling')).toContain('X-Swarm-Auth')
    expect(lastTextOf(result.messages, 'forkling')).toContain('open-secret-absent')
    expect(lastTextOf(result.messages, 'cold')).toContain('do not have')

    const forkAt = forkConv.fork?.atMessage ?? 0
    expect(forkAt).toBeGreaterThan(0)
    const postForkUsers = forkConv.messages.slice(forkAt).filter((m) => m.role === 'user')
    expect(postForkUsers).toHaveLength(1)
    const initialMsg = postForkUsers[0]!.content
    const idxOpen = initialMsg.indexOf('<fork_notice>')
    const idxClose = initialMsg.indexOf('</fork_notice>')
    const idxPreamble = initialMsg.indexOf(
      "You are @forkling. Everything before this turn is @seed's memory",
    )
    const idxBrief = initialMsg.indexOf('@forkling Using the context you inherited')
    expect(idxOpen).toBeGreaterThanOrEqual(0)
    expect(idxClose).toBeGreaterThan(idxOpen)
    expect(idxPreamble).toBeGreaterThan(idxClose)
    expect(idxBrief).toBeGreaterThan(idxPreamble)
  })

  it('runs the quota scenario pausing worker, preserving conversation_id, switching model, and resuming', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-quota')
    const result = await runScriptedScenario({
      dir: swarmDir,
      workspaceRoot: root,
      swarmId: 'scn-quota',
      spec: buildQuotaScenarioSpec(),
    })

    expect(result.finished).toBe(true)
    expect(
      result.messages.filter((m) => m.agent === 'system' && m.text.includes('[quota]')),
    ).toHaveLength(0)
    expect(
      result.messages.filter((m) => m.agent === 'system' && m.text.includes('Model switched:')),
    ).toHaveLength(0)
    const worker = result.snapshot.members.find((m) => m.name === 'worker-a')
    expect(worker?.model).toBe('mock-backup')
    expect(lastTextOf(result.messages, 'worker-a')).toContain('[done]')
    expect(
      result.conversations['worker-a']?.messages.some(
        (m) => m.meta?.['kind'] === 'quota_warning' && m.content.includes('[quota]'),
      ),
    ).toBe(true)
    expect(
      result.conversations['worker-a']?.messages.some(
        (m) =>
          m.meta?.['kind'] === 'model_switch' &&
          m.content ===
            'coordinator switched you to the model mock-backup. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
      ),
    ).toBe(true)
    expect(
      result.conversations['coordinator']?.messages.some(
        (m) => m.meta?.['reason'] === 'quota_pause' && m.content.includes('worker-a'),
      ),
    ).toBe(true)
  })

  it('runs the stall scenario where monitor wakes coordinator to nudge waiting worker', async () => {
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-stall')
    const result = await runScriptedScenario({
      dir: swarmDir,
      workspaceRoot: root,
      swarmId: 'scn-stall',
      monitorIntervalMs: 40,
      spec: buildStallScenarioSpec(),
    })

    expect(result.finished).toBe(true)
    const stallAlerts = result.messages.filter(
      (m) => m.agent === 'monitor' && m.text.includes('[stall]'),
    )
    expect(stallAlerts).toHaveLength(1)
    const nudge = result.messages.find(
      (m) => m.agent === 'coordinator' && m.text.includes('@stuck [nudge]'),
    )
    expect(nudge?.route?.selectors).toEqual(['@stuck'])
    expect(nudge?.route?.targets.map((t) => t.member)).toEqual(['stuck'])
    expect(lastTextOf(result.messages, 'stuck')).toContain('[done]')
  })
})
