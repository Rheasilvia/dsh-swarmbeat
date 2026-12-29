import type * as Fs from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SwarmOrchestrator } from '@host/swarm'
import { apply } from './driver.ts'

let receipt: unknown

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>()
  return {
    ...fs,
    unlinkSync(path: string) {
      if (path !== '/tmp/driver.yml') fs.unlinkSync(path)
    },
    writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
      const path = String(args[0])
      if (path === '/logs/agent/receipt.json.tmp' && typeof args[1] === 'string')
        receipt = JSON.parse(args[1])
      if (!path.startsWith('/logs/agent/')) fs.writeFileSync(...args)
    },
    renameSync(from: string, to: string) {
      if (!String(to).startsWith('/logs/agent/')) fs.renameSync(from, to)
    },
  }
})

vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => vi.advanceTimersByTimeAsync(ms),
}))

function trial(monitorIntervalMs = 30_000) {
  vi.useFakeTimers()
  vi.stubEnv('TRIAL_TIMEOUT', '150')
  vi.stubEnv('GOAL', 'Inspect quotas')
  vi.stubEnv('OPENENV_DSH_API_KEY', 'local-test-secret')
  const root = mkdtempSync(join(tmpdir(), 'harbor-driver-'))
  const swarm = new SwarmOrchestrator({
    dir: join(root, 'board'),
    workspaceRoot: root,
    maxLiveWorkers: 2,
    monitorIntervalMs,
    adapter: {
      createMember: ({ name }) => ({ conversationId: name }),
      currentModel: () => undefined,
      listModels: () => ({ models: [] }),
      prepareModelSwitch: vi.fn(),
      stopMember: vi.fn(),
      deliverTurn(_, turn) {
        if (turn.kind === 'monitor_tick') setTimeout(() => swarm.board.setFinished(), 1500)
      },
    },
  })
  onTestFinished(() => {
    swarm.close()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })
  return swarm
}

function message(kind: string, ...texts: string[]) {
  return {
    type: 'user/message',
    data: {
      role: 'user',
      source: { kind },
      content: texts.map((text) => ({ type: 'text', text })),
    },
  }
}

const run = {
  type: 'command/run',
  data: { commandId: '1', name: 'swarmit', args: ' Inspect quotas', source: { kind: 'user' } },
}
const done = { type: 'command/done', data: { commandId: '1', kind: 'success' } }
const goal = '/swarmit Inspect quotas'
const activation = [run, done, message('user', goal)]

async function runDriver(
  swarm: SwarmOrchestrator,
  verifierPresets: string[] = [],
  events = activation,
) {
  receipt = undefined
  const exit = Promise.withResolvers<number>()
  const listeners = new Map<string, (event: unknown, next?: () => void) => void>()
  const agent = {
    id: 'coordinator',
    status: 'idle',
    session: { id: 'coordinator', inheritedEventCount: 0, snapshotEvents: () => events },
    whenIdle: vi.fn(),
  }
  const full = 'danger-full-access'
  let verifierPreset = 'default'
  const services = {
    appReady: { onReady: (ready: () => void) => ready() },
    appExit: exit.resolve,
    agentDefaultModel: { currentSelection: () => ({}) },
    agents: { create: () => ({ agent }) },
    permissionPresets: {
      current: ({ id }: { id: string }) => (id === 'inspector' ? verifierPreset : full),
    },
    approval: { overrideOf: () => 'never' },
    sandboxPolicy: {
      resolve: ({ session }: { session: { id: string } }) => ({
        mode: session.id === 'inspector' ? 'read-only' : full,
      }),
    },
    commands: {
      execute() {
        listeners.get('agent/created')!({ agent })
        listeners.get('llm/stream')!({ sessionId: agent.id }, vi.fn())
        if (verifierPresets.length) {
          const session = { id: 'inspector', inheritedEventCount: 0, snapshotEvents: () => [] }
          listeners.get('agent/created')!({ agent: { session, status: 'idle' } })
          for (const preset of verifierPresets) {
            verifierPreset = preset
            listeners.get('llm/stream')!({ sessionId: session.id }, vi.fn())
          }
        }
        return { result: { kind: 'success' } }
      },
    },
    agySwarm: { getSwarm: () => swarm },
  }
  const start = Date.now()
  apply({
    get: (key: keyof typeof services) => services[key],
    on: listeners.set.bind(listeners),
  } as unknown as Parameters<typeof apply>[0])
  expect(await exit.promise).toBe(0)
  return { receipt, elapsed: Date.now() - start }
}

it('keeps Harbor alive through the first eligible Monitor Tick after recent progress', async () => {
  const swarm = trial()
  const { board } = swarm
  board.addMember({ name: 'watch', role: 'monitor', status: 'waiting' })
  board.addMember({ name: 'author', role: 'worker', status: 'waiting' })
  swarm.ensureCoordinator()
  board.transitionMember('coordinator', { type: 'park', since: board.head, mentionsOnly: true })
  await vi.advanceTimersByTimeAsync(100)
  swarm.onTurnStart('author')
  await swarm.executeTool('author', 'post_message', { to: [], text: 'Checked the quota' })
  board.transitionMember('author', { type: 'park', since: board.head, mentionsOnly: true })
  const { receipt, elapsed } = await runDriver(swarm)
  await vi.advanceTimersByTimeAsync(62_000 - elapsed)
  expect(board.finished).toBe(true)
  expect(receipt).toMatchObject({ exit: 'finished', closed: true })
  expect(elapsed).toBeGreaterThan(60_000)
})

it.each(['off', 'passive', 'missing', 'paused', 'failed', 'killed', 'finished'] as const)(
  'keeps the short idle grace when the Monitor is %s',
  async (state) => {
    const swarm = trial()
    const { board } = swarm
    board.setMonitorConfig(state === 'off' || state === 'passive' ? state : 'active')
    board.addMember({ name: 'author', role: 'worker', status: 'waiting' })
    if (state !== 'missing') {
      board.addMember({
        name: 'watch',
        role: 'monitor',
        status: 'waiting',
        paused: state === 'paused',
        killed: state === 'killed',
        finished: state === 'finished',
        ...(state === 'failed' ? { phase: 'failed' } : {}),
      })
    }
    const { receipt, elapsed } = await runDriver(swarm)
    expect(receipt).toMatchObject({ exit: 'stalled_without_done' })
    expect(elapsed).toBeGreaterThanOrEqual(15_000)
    expect(elapsed).toBeLessThan(16_000)
  },
)

it.each(['missing', 'paused', 'finished'] as const)(
  'does not wait for a Monitor Tick when the only Worker is %s',
  async (state) => {
    const swarm = trial()
    swarm.board.addMember({ name: 'watch', role: 'monitor', status: 'waiting' })
    if (state !== 'missing') {
      swarm.board.addMember({
        name: 'author',
        role: 'worker',
        status: 'waiting',
        paused: state === 'paused',
        finished: state === 'finished',
      })
    }
    const { receipt, elapsed } = await runDriver(swarm)
    expect(receipt).toMatchObject({ exit: 'stalled_without_done' })
    expect(elapsed).toBeLessThan(16_000)
  },
)

it('bounds the active Monitor wait by two configured intervals and the idle grace', async () => {
  const swarm = trial(20_000)
  swarm.board.setMonitorConfig('active')
  swarm.board.addMember({ name: 'author', role: 'worker', status: 'waiting' })
  swarm.board.addMember({ name: 'watch', role: 'monitor', status: 'waiting' })
  const { receipt, elapsed } = await runDriver(swarm)
  expect(receipt).toMatchObject({ exit: 'stalled_without_done' })
  expect(elapsed).toBeGreaterThanOrEqual(55_000)
  expect(elapsed).toBeLessThan(56_000)
})

it('respects the trial deadline even if an active Monitor could still run', async () => {
  const swarm = trial()
  swarm.board.addMember({ name: 'author', role: 'worker', status: 'waiting' })
  swarm.board.addMember({ name: 'watch', role: 'monitor', status: 'waiting' })
  vi.stubEnv('TRIAL_TIMEOUT', '70')
  const { receipt, elapsed } = await runDriver(swarm)
  expect(receipt).toMatchObject({ exit: 'timeout' })
  expect(elapsed).toBe(40_000)
})

it.each([
  ['read-only', true],
  ['default', true],
  ['danger-full-access', false],
  ['auto', false],
] as const)('validates a Verifier whose second request uses preset %s', async (preset, valid) => {
  const swarm = trial()
  swarm.ensureCoordinator({ dshSessionId: 'coordinator' })
  swarm.board.addMember({
    name: 'inspector',
    role: 'worker',
    duty: 'verifier',
    confinement: 'verified',
    dsh_session_id: 'inspector',
  })
  swarm.board.setFinished()
  const { receipt } = await runDriver(swarm, ['read-only', preset])
  expect(receipt).toMatchObject({
    valid,
    members: [
      { name: 'coordinator', valid: true },
      { name: 'inspector', role: 'verifier', requests: 2, valid },
    ],
  })
})

it.each([
  ['a repeated command', [run, run, done, message('user', goal)]],
  ['a repeated success receipt', [run, done, done, message('user', goal)]],
  ['a second plain user message', [...activation, message('user', 'Inspect quotas')]],
  ['two goals in one message', [run, done, message('user', goal, goal)]],
  [
    'a different command',
    [{ ...run, data: { ...run.data, name: 'help' } }, done, message('user', goal)],
  ],
  [
    'different arguments',
    [{ ...run, data: { ...run.data, args: ' Other' } }, done, message('user', goal)],
  ],
  [
    'a mismatched result',
    [run, { ...done, data: { ...done.data, commandId: '2' } }, message('user', goal)],
  ],
  [
    'a failed command',
    [run, { ...done, data: { ...done.data, kind: 'error' } }, message('user', goal)],
  ],
] as const)('rejects an activation with %s', async (_, events) => {
  const swarm = trial()
  swarm.ensureCoordinator({ dshSessionId: 'coordinator' })
  swarm.board.setFinished()
  const { receipt } = await runDriver(swarm, [], [...events])
  expect(receipt).toMatchObject({ valid: false })
})

it('accepts one successful /swarmit activation followed by internal turns', async () => {
  const swarm = trial()
  swarm.ensureCoordinator({ dshSessionId: 'coordinator' })
  swarm.board.setFinished()
  const { receipt } = await runDriver(
    swarm,
    [],
    [
      ...activation,
      message('runtime-context', 'Session context'),
      message('agy-swarm/board-wake', 'Review ready'),
    ],
  )
  expect(receipt).toMatchObject({ runs: 1, results: 1, deliveries: 1, valid: true })
})
