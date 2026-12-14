import { snapshotPrefix } from './forks.ts'
import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MessageId, StreamChunk, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { observeHarborWording } from './wording.ts'
import type { DriverConfig, DriverContext, Swarm } from './context.ts'

export type History = { workspace: string } & (
  { phase: 'none' } | { phase: 'pre'; prompt: string; marker: string } | Post
)

function workspaceDigest() {
  const files: string[] = []
  for (const entry of readdirSync('.', { recursive: true, withFileTypes: true })) {
    const file = relative('.', join(entry.parentPath, entry.name))
    if (file.startsWith('.git/') || entry.isDirectory()) continue
    if (!entry.isFile()) throw new Error('Unexpected non-file in initial workspace')
    files.push(file)
  }
  const digest = createHash('sha256')
  for (const file of files.sort()) {
    const checksum = createHash('sha256').update(readFileSync(file)).digest('hex')
    digest.update(checksum + '  ' + file + '\n')
  }
  return digest.digest('hex')
}

async function* reply(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function followup(agent: Agent, text: string) {
  agent.followup(
    Object.freeze({
      id: randomUUID() as MessageId,
      role: 'user',
      content: Object.freeze([Object.freeze({ type: 'text', text })]),
      source: Object.freeze({ kind: 'user' }),
    }),
  )
}

interface Post {
  phase: 'post'
  worker: string
  prompt: string
  state: 'waiting' | 'killed'
  marker: string
  private: string
}

async function* useTool(
  key: string,
  name: string,
  input: Record<string, unknown>,
): AsyncGenerator<StreamChunk> {
  const id = ('call_' + key) as ToolCallId
  const args = JSON.stringify(input)
  yield { type: 'block-start', blockType: 'tool-call', index: 0 }
  yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
  yield {
    type: 'block-end',
    index: 0,
    block: { type: 'tool-call', id, name, arguments: args },
  }
  yield { type: 'finish', reason: { kind: 'tool-calls' } }
}

function endedTurns(agent: Agent, prompts: string[]) {
  const events = agent.session.snapshotEvents()
  const ends = events.filter((event) => event.type === 'turn/end')
  const users = events.filter((event) => event.type === 'user/message')
  if (
    ends.length !== prompts.length ||
    ends.some((event) => event.data.reason.kind !== 'completed') ||
    events.filter((event) => event.type === 'turn/start').length !== ends.length ||
    !prompts.every((prompt, index) => {
      const end = ends[index]
      return (
        end &&
        users.some(
          (event) =>
            event.seq < end.seq &&
            event.seq > (ends[index - 1]?.seq ?? -1) &&
            event.data.content.some((part) => part.type === 'text' && part.text.includes(prompt)),
        )
      )
    })
  )
    throw new Error('Missing ended preparation turn or private decision')
  return ends.length
}

async function prepareWorker(
  ctx: DriverContext,
  swarm: Swarm,
  agent: Agent,
  agents: ReadonlyMap<string, Agent>,
  fixture: Post,
) {
  await agent.whenIdle()
  const name = fixture.worker
  const board = swarm.board
  const member = board.allMembers().find((record) => record.name === name)
  const worker = member?.dsh_session_id && agents.get(member.dsh_session_id)
  if (
    !worker ||
    member?.role !== 'worker' ||
    member.added_by !== 'coordinator' ||
    member.fork_of !== null ||
    board.allMembers().length !== 2
  ) {
    throw new Error('Missing historical worker')
  }
  await worker.whenIdle()
  const brief = '@' + name + ' ' + fixture.prompt
  endedTurns(worker, [brief])
  followup(worker, fixture.private)
  await worker.whenIdle()
  const ended = endedTurns(worker, [brief, fixture.private])
  await ctx.get('sessions').flush(worker.session)
  const prompts = ['/beat ' + fixture.prompt]
  if (fixture.state === 'killed') {
    const terminate = 'Terminate @' + name + ' now that the review has ended.'
    followup(agent, terminate)
    await agent.whenIdle()
    prompts.push(terminate)
  }
  const state = board.graph().nodes.find((node) => node.id === name)?.state
  const assignment = board.messages[0]
  if (
    !assignment ||
    !('text' in assignment) ||
    assignment.text !== brief ||
    assignment.agent !== 'coordinator' ||
    board.finished ||
    state !== fixture.state ||
    board.messages.length !== (state === 'killed' ? 2 : 1) ||
    !fixture.private.includes(fixture.marker) ||
    JSON.stringify([board.messages, agent.session.snapshotEvents()]).includes(fixture.marker)
  )
    throw new Error('Historical assignment, lifecycle or privacy mismatch')
  return { ended, state, prompts }
}

export function replayHistory(
  ctx: DriverContext,
  config: DriverConfig,
  sessionId: string,
  wording: ReturnType<typeof observeHarborWording>,
) {
  const fixture = config.history
  let preparing = true
  let scriptedCalls = 0
  let rootStep = 0
  ctx.on('llm/stream', (request, next) => {
    if (!preparing) return next()
    scriptedCalls++
    if (
      fixture?.phase === 'post' &&
      request.sessionId === sessionId &&
      request.tools?.some((tool) => tool.name === 'swarm')
    ) {
      rootStep++
      if (rootStep === 1)
        return useTool('assign', 'swarm', {
          action: 'add',
          name: fixture.worker,
          brief: fixture.prompt,
        })
      if (fixture.state === 'killed') {
        if (rootStep === 3)
          return useTool('kill', 'swarm', { action: 'kill', name: fixture.worker })
        if (rootStep === 4) return useTool('read', 'read_board', { since: 0 })
      }
    }
    return reply('Decision recorded.')
  })

  async function activate(agent: Agent, goal: string) {
    const result = await ctx
      .get('commands')
      .execute(agent, '/beat ' + goal, [], AbortSignal.timeout(config.timeoutMs))
    const swarm = ctx.get('agySwarm').getSwarm(agent.id)
    if (result?.result.kind !== 'success' || !swarm) throw new Error('Missing /beat activation')
    if (swarm.maxLiveWorkers !== config.maxLiveWorkers) throw new Error('Worker cap mismatch')
    return swarm
  }

  return async (agent: Agent, agents: ReadonlyMap<string, Agent>, goal: string) => {
    const phase = fixture?.phase ?? 'none'
    const ended: Record<string, number> = { coordinator: 0 }
    let active: Swarm | undefined
    let state
    if (fixture?.phase === 'pre') {
      followup(agent, fixture.prompt)
      await agent.whenIdle()
      if (!fixture.prompt.includes(fixture.marker)) throw new Error('Missing private marker')
      ended['coordinator'] = endedTurns(agent, [fixture.prompt])
    }
    if (fixture?.phase === 'post') {
      active = await activate(agent, fixture.prompt)
      const worker = await prepareWorker(ctx, active, agent, agents, fixture)
      state = worker.state
      ended[fixture.worker] = worker.ended
      ended['coordinator'] = endedTurns(agent, worker.prompts)
    }
    const workspace = fixture && workspaceDigest()
    if (workspace !== fixture?.workspace) throw new Error('Initial workspace differs from fixture')
    const startup = active ? wording(active.board.allMembers()).slice() : []
    const history = {
      phase,
      state,
      members: Object.keys(ended),
      endedTurns: ended,
      scriptedCalls,
      workspace,
      wording: startup,
    }
    const prefix = snapshotPrefix(agent)
    preparing = false
    if (active) {
      followup(agent, goal)
      return { prefix, history, message: goal, swarm: active }
    }
    return { prefix, history, message: '/beat ' + goal, swarm: await activate(agent, goal) }
  }
}
