import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { attribution } from './attribution.ts'
import { observeForks } from './forks.ts'
import { replayHistory } from './history.ts'
import { settle } from './settle.ts'
import type { DriverConfig, DriverContext } from './context.ts'
import { observeHarborPermissions } from './permissions.ts'
import { observeHarborWording } from './wording.ts'

function rejectedForCapacity(text: string) {
  try {
    const result: unknown = JSON.parse(text)
    return (
      typeof result === 'object' &&
      result !== null &&
      'code' in result &&
      result.code === 'quota_exceeded'
    )
  } catch {
    return false
  }
}

async function run(ctx: DriverContext, config: DriverConfig) {
  unlinkSync('/tmp/driver.yml')
  const sessionId = 'session-' + randomUUID()
  const wording = observeHarborWording(ctx, sessionId, config.prompt.edits)
  const permissions = observeHarborPermissions(ctx)
  const prepare = replayHistory(ctx, config, sessionId, wording)
  const forks = observeForks()
  const agents = new Map<string, Agent>()
  ctx.on('agent/created', ({ agent }: { agent: Agent }) => {
    forks.created(agent.session)
    agents.set(agent.session.id, agent)
  })
  const entry = ctx.get('profileContext').dir + '/node_modules/dsh-swarmbeat/lib/index.js'
  const installedHost = createHash('sha256').update(readFileSync(entry)).digest('hex')
  if (installedHost !== config.installedHost) throw new Error('Installed host mismatch')
  const started = Date.now()
  const { agent } = await ctx.get('agents').create({
    sessionId,
    meta: { cwd: process.cwd() },
    agentOptions: ctx.get('agentDefaultModel').currentSelection(),
  })
  await agent.whenIdle()
  const goal = process.env['GOAL']?.trim()
  if (!goal) throw new Error('Missing trial goal')
  const { history, message, swarm } = await prepare(agent, agents, goal)
  const exit = await settle(agents, swarm, started + config.timeoutMs, config.graceMs)
  if (exit === 'finished') await agent.whenIdle()
  await ctx.get('sessions').flush(agent.session)
  const events = agent.session.snapshotEvents()
  const deliveries = events.filter(
    (event) =>
      event.type === 'user/message' &&
      event.data.source.kind === 'user' &&
      event.data.content.some((part) => part.type === 'text' && part.text === message),
  ).length
  const roster = swarm.board.allMembers()
  const receipt = {
    history,
    workers: forks.evidence(roster),
    installedHost,
    exit,
    elapsedMs: Date.now() - started,
    finished: swarm.board.finished,
    maxLiveWorkers: swarm.maxLiveWorkers,
    permissions: permissions(roster),
    telemetry: attribution(agents, roster, history.endedTurns),
    wording: wording(roster).slice(history.wording.length),
    members: roster.map(({ name }) => name),
    commandRuns: events.filter((event) => event.type === 'command/run').length,
    commandResults: events.filter((event) => event.type === 'command/done').length,
    deliveries,
    quotaRejected: events.some(
      (event) =>
        event.type === 'tool/result' &&
        event.data.message.content.some(
          (part) => part.type === 'text' && rejectedForCapacity(part.text),
        ),
    ),
  }
  writeFileSync('/tmp/receipt.json', JSON.stringify(receipt))
}

export function apply(ctx: DriverContext, config: DriverConfig) {
  ctx.get('appReady').onReady(() => {
    const exit = ctx.get('appExit')
    void run(ctx, config).then(
      () => exit(0),
      (error: unknown) => {
        process.stderr.write(String(error) + '\n')
        exit(1)
      },
    )
  })
}
