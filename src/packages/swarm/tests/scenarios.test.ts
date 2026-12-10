import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseSwarmOverviewView } from '../../protocol/view-schema.ts'
import {
  buildDefaultScenarioSpec,
  buildForkScenarioSpec,
  buildQuotaScenarioSpec,
  buildStallScenarioSpec,
  runScriptedScenario,
} from '../index.ts'

function createTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-agy-swarm-scenario-'))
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
    const root = createTempDir()
    dirs.push(root)
    const swarmDir = join(root, 'swarm-default')
    const result = await runScriptedScenario({
      dir: swarmDir,
      workspaceRoot: root,
      swarmId: 'scn-default',
      spec: buildDefaultScenarioSpec(),
    })

    expect(result.finished).toBe(true)
    expect(lastTextOf(result.messages, 'api')).toContain('[done]')
    expect(lastTextOf(result.messages, 'web')).toContain('[done]')
    expect(lastTextOf(result.messages, 'verifier')).toContain('[done]')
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
    const quotaAlert = result.messages.find(
      (m) => m.agent === 'system' && m.text.includes('[quota]'),
    )
    expect(quotaAlert).toBeDefined()
    const switchNotice = result.messages.find(
      (m) => m.agent === 'system' && m.text.includes('Model switched:'),
    )
    expect(switchNotice).toBeDefined()
    const worker = result.snapshot.members.find((m) => m.name === 'worker-a')
    expect(worker?.model).toBe('mock-backup')
    expect(lastTextOf(result.messages, 'worker-a')).toContain('[done]')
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
    expect(
      result.messages.some((m) => m.agent === 'coordinator' && m.text.includes('@stuck [nudge]')),
    ).toBe(true)
    expect(lastTextOf(result.messages, 'stuck')).toContain('[done]')
  })
})
