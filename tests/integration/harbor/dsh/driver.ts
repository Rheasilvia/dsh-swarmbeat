import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import type { DriverConfig, DriverContext, Swarm } from './context.ts'
import { observeHarborPermissions } from './permissions.ts'
import { observeHarborWording } from './wording.ts'

async function settle(swarm: Swarm, deadline: number) {
  while (Date.now() < deadline) {
    if (swarm.board.finished) return 'finished'
    await sleep(100)
  }
  return 'timeout'
}

async function run(ctx: DriverContext, config: DriverConfig) {
  const sessionId = 'session-' + randomUUID()
  const wording = observeHarborWording(ctx, sessionId, config.prompt.edits)
  const permissions = observeHarborPermissions(ctx)
  const entry = ctx.get('profileContext').dir + '/node_modules/dsh-swarmbeat/lib/index.js'
  const installedHost = createHash('sha256').update(readFileSync(entry)).digest('hex')
  if (installedHost !== config.installedHost) throw new Error('Installed host mismatch')
  const deadline = Date.now() + config.timeoutMs
  const { agent } = await ctx.get('agents').create({
    sessionId,
    meta: { cwd: process.cwd() },
    agentOptions: ctx.get('agentDefaultModel').currentSelection(),
  })
  await agent.whenIdle()
  const goal = process.env['GOAL']?.trim()
  if (!goal) throw new Error('Missing trial goal')
  const message = '/beat ' + goal
  const result = await ctx
    .get('commands')
    .execute(agent, message, [], AbortSignal.timeout(config.timeoutMs))
  const swarm = ctx.get('agySwarm').getSwarm(agent.id)
  if (result?.result.kind !== 'success' || !swarm) throw new Error('Missing /beat activation')
  if (swarm.maxLiveWorkers !== config.maxLiveWorkers) throw new Error('Worker cap mismatch')
  const exit = await settle(swarm, deadline)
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
    installedHost,
    exit,
    finished: swarm.board.finished,
    maxLiveWorkers: swarm.maxLiveWorkers,
    permissions: permissions(roster),
    wording: wording(roster),
    members: roster.map(({ name }) => name),
    commandRuns: events.filter((event) => event.type === 'command/run').length,
    commandResults: events.filter((event) => event.type === 'command/done').length,
    deliveries,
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
