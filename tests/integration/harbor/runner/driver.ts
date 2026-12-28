import { randomUUID } from 'node:crypto'
import { renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'

type Session = Agent['session']
type Services = Pick<Context, 'commands' | 'agents' | 'agySwarm'> & {
  appReady: { onReady(handler: () => void): void }
  appExit: (status: number) => void
  agentDefaultModel: { currentSelection(): AgentOptions }
  permissionPresets: { current(session: Session): string }
  sandboxPolicy: { resolve(input: { session: Session }): { mode: string } }
  approval: { overrideOf(session: Session): string | undefined; config: { policy?: string } }
}

interface DriverContext {
  get<K extends keyof Services>(key: K): Services[K]
  on(event: 'agent/created', listener: (context: { agent: Agent }) => void): void
  on(
    event: 'llm/stream',
    handler: (request: { sessionId?: string }, next: () => unknown) => unknown,
  ): void
}

async function run(ctx: DriverContext) {
  unlinkSync('/tmp/driver.yml')
  const sessions = new Map<string, Agent>()
  const requests: { id: string; preset: string; sandbox: string; approval: string | undefined }[] =
    []
  ctx.on('agent/created', ({ agent }) => {
    sessions.set(agent.session.id, agent)
  })
  ctx.on('llm/stream', (request, next) => {
    const session = request.sessionId && sessions.get(request.sessionId)?.session
    if (session) {
      const approval = ctx.get('approval')
      requests.push({
        id: session.id,
        preset: ctx.get('permissionPresets').current(session),
        sandbox: ctx.get('sandboxPolicy').resolve({ session }).mode,
        approval: approval.overrideOf(session) ?? approval.config.policy,
      })
    }
    return next()
  })
  const { agent } = await ctx.get('agents').create({
    sessionId: randomUUID() as Agent['id'],
    meta: { cwd: process.cwd() },
    agentOptions: ctx.get('agentDefaultModel').currentSelection(),
  })
  await agent.whenIdle()
  const command = '/swarmit'
  const instruction = process.env['GOAL']
  const goal = command + ' ' + instruction
  const limit = Number(process.env['TRIAL_TIMEOUT'] ?? 300) * 1000
  const result = await ctx
    .get('commands')
    .execute(agent, goal, [], AbortSignal.timeout(limit - 20000))
  const swarm = ctx.get('agySwarm').getSwarm(agent.id)
  if (result?.result.kind !== 'success' || swarm?.maxLiveWorkers !== 2)
    throw new Error('Activation or worker limit mismatch')
  const { board } = swarm
  const token = process.env['OPENENV_DSH_API_KEY']
  if (!token) throw new Error('Missing proxy session')
  const save = (file: string, data: unknown) => {
    const json = JSON.stringify(data, null, 2).replaceAll(token, '[redacted]')
    const path = '/logs/agent/' + file + '.json'
    writeFileSync(path + '.tmp', json)
    renameSync(path + '.tmp', path)
  }
  const reviews = () =>
    board
      .tasksSnapshot()
      .tasks.filter((t) => t.review_policy === 'independent')
      .map((t) => ({
        id: t.id,
        owner: t.owner,
        reviewer: t.reviewer_id,
        submission: t.active_submission_id,
        accepted: t.accepted_submission_id,
        assignment: t.assignment_version,
        status: board.tasks.reviewStatus(t),
      }))
  function evidence() {
    const traces = [...sessions].map(([id, { session }]) => ({
      id,
      events: session
        .snapshotEvents()
        .slice(session.inheritedEventCount)
        .filter(({ type }) =>
          [
            'command/run',
            'command/done',
            'user/message',
            'turn/start',
            'turn/end',
            'tool/call',
            'tool/result',
          ].includes(type),
        ),
    }))
    save('session-events', traces)
    save('board', board.messages)
    save('events', board.events.all())
    save('tasks', board.tasksSnapshot())
    save('progress', {
      closed: board.finished,
      reviews: reviews(),
      requests: requests.length,
      head: board.head,
    })
  }
  const monitorGraceMs = () => {
    if (board.monitorMode === 'off' || board.monitorMode === 'passive') return 0
    const available = board
      .liveWorkers()
      .filter((m) => !m.finished && !m.manual_pause && !m.paused && m.phase !== 'failed')
    return available.some((m) => m.role === 'monitor') && available.some((m) => m.role === 'worker')
      ? 2 * swarm.monitorIntervalMs
      : 0
  }
  let saved = 0
  const deadline = Date.now() + limit - 30000
  let lastActive = Date.now()
  while (!board.finished && Date.now() < deadline) {
    const working = board.graph().nodes.some(({ state }) => state === 'working')
    if (
      working ||
      swarm.wake.hasPendingWakes() ||
      [...sessions.values()].some((a) => a.status !== 'idle')
    )
      lastActive = Date.now()
    if (Date.now() - lastActive > 15_000 + monitorGraceMs()) break
    if (requests.length !== saved) {
      saved = requests.length
      evidence()
    }
    await sleep(100)
  }
  if (board.finished) await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  const runs = events.filter((event) => event.type === 'command/run')
  const results = events.filter((event) => event.type === 'command/done')
  const deliveries = events
    .filter((event) => event.type === 'user/message')
    .filter(({ data }) => data.source.kind === 'user')
  const invocation = runs[0]?.data
  const resultEvent = results[0]?.data
  const content = deliveries[0]?.data.content
  const validActivation =
    runs.length === 1 &&
    invocation?.source?.kind === 'user' &&
    invocation.name === command.slice(1) &&
    invocation.args?.trimStart() === instruction &&
    Boolean(invocation.commandId) &&
    results.length === 1 &&
    resultEvent?.commandId === invocation.commandId &&
    resultEvent.kind === 'success' &&
    deliveries.length === 1 &&
    content?.length === 1 &&
    content[0]?.type === 'text' &&
    content[0].text === goal
  const members = board.allMembers().map(({ name, role, duty, dsh_session_id, confinement }) => {
    const observed = requests.filter(({ id }) => id === dsh_session_id)
    const verifier = duty === 'verifier'
    const valid =
      observed.length > 0 &&
      observed.every(
        ({ approval, preset, sandbox }) =>
          approval === 'never' &&
          (verifier
            ? sandbox === 'read-only' &&
              confinement === 'verified' &&
              preset !== 'auto' &&
              preset !== 'danger-full-access'
            : sandbox === 'danger-full-access' && preset === 'danger-full-access'),
      )
    return {
      name,
      role: verifier ? 'verifier' : role,
      confinement,
      requests: observed.length,
      permissions: observed[0],
      valid,
    }
  })
  const receipt = {
    command,
    closed: board.finished,
    exit: board.finished ? 'finished' : Date.now() >= deadline ? 'timeout' : 'stalled_without_done',
    maxLiveWorkers: swarm.maxLiveWorkers,
    runs: runs.length,
    results: results.length,
    deliveries: deliveries.length,
    members,
    reviews: reviews(),
    valid: validActivation && members.length > 0 && members.every((m) => m.valid),
  }
  evidence()
  save('receipt', receipt)
}

export function apply(ctx: DriverContext) {
  ctx.get('appReady').onReady(() => {
    const exit = ctx.get('appExit')
    void run(ctx).then(
      () => exit(0),
      (error: unknown) => {
        process.stderr.write(String(error) + '\n')
        exit(1)
      },
    )
  })
}
