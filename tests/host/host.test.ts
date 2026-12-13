import { Context } from '@deepseek-ai/cordis'
import type {
  Agent,
  AgentOptions,
  CreateAgentOptions,
  ModelSelection,
} from '@deepseek-ai/dsh-agent'
import {
  parseCommand,
  type CommandDefinition,
  type CommandInvocation,
} from '@deepseek-ai/dsh-commands'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import {
  createAssistantMessage,
  createUserMessage,
  type LlmFailure,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { pluginRecordOf, Session } from '@deepseek-ai/dsh-session-store'
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition, ToolRestriction, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import legacySession from '@fixtures/legacy-swarm/session.json'
import * as commandsPlugin from '@host/commands'
import * as hostPlugin from '@host'
import * as toolsPlugin from '@host/tools'

vi.mock(import('node:fs'), async (original) => {
  const fs = await original()
  return { ...fs, appendFileSync: vi.fn(fs.appendFileSync) }
})

const FIBER_STATE_ACTIVE = 2
const FIBER_STATE_DISPOSED = 4

function createInMemorySession(id: string, cwd: string): Session {
  const events: SessionEvent[] = []
  const header = Object.freeze({
    version: 4 as const,
    id: id as SessionId,
    createdAt: Date.now(),
    cwd,
  }) as SessionHeader

  const data = {
    header,
    inheritedEventCount: 0 as never,
    get seq() {
      return events.length as never
    },
    get isEmpty() {
      return events.length === 0
    },
    async readEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(from as number, to as number))
    },
    eventAt(seq: SessionSeq) {
      return events[seq as number]
    },
    snapshotEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(from as number, to as number))
    },
    evaluateState() {
      return undefined as never
    },
    async fork() {
      throw new Error('not implemented in test')
    },
    append(added: readonly SessionEvent[]) {
      for (const item of added) events.push(item)
    },
    readonlyView() {
      return data as never
    },
  }
  return Session.fromData(data as never, { mode: 'create' })
}

interface MockAgentHandle {
  readonly agent: Agent
  readonly tools: Map<string, ToolDefinition>
  readonly restrictions: ToolRestriction[]
  readonly promptSections: Map<
    string,
    { readonly name: string; readonly order: number; readonly text: unknown }
  >
  readonly steered: UserMessage[]
  readonly followups: UserMessage[]
  readonly injected: UserMessage[]
  readonly modelSelections: ModelSelection[]
  readonly stopListeners: Array<
    (payload: { agent: Agent; turn: number; signal: AbortSignal }) => Promise<void> | void
  >
  readonly statusListeners: Array<(payload: { agent: Agent; status: 'idle' | 'running' }) => void>
  readonly sessionEventListeners: Array<
    (session: Agent['session'], event: { readonly type: string }) => void
  >
  readonly requestErrorListeners: Array<
    (
      payload: {
        agent: Agent
        turn: number
        step: number
        provider: string
        failure: LlmFailure
        retryPolicy: undefined
        signal: AbortSignal
      },
      next: () => Promise<undefined>,
    ) => Promise<unknown>
  >
}

function createMockHarness(
  ctx: Context,
  workspaceDir: string,
  hooks: {
    onListProviders?: () => void
    onAgentCreate?: (opts: CreateAgentOptions) => void
  } = {},
) {
  const agents = new Map<string, MockAgentHandle>()
  const createdListeners: Array<
    (payload: { agent: Agent; source: 'startup' }) => Promise<void> | void
  > = []
  const routes = new Map<string, ConnectionFetchRoute>()
  const commands = new Map<string, CommandDefinition>()
  const projections = new Map<string, ProjectionDefinition<'agySwarm', unknown>>()
  const activations: SubagentActivationSpec[] = []
  const agentCreates: CreateAgentOptions[] = []
  const workingDirCalls: Array<{ sessionId: string; path: string }> = []
  const writableRoots: Array<{ sessionId: string; directory: string; disposed: boolean }> = []

  function createMockAgent(
    sessionId: string,
    options: AgentOptions = { provider: 'mock', model: 'mock-fast' },
  ): MockAgentHandle {
    const session = createInMemorySession(sessionId, workspaceDir)
    const tools = new Map<string, ToolDefinition>()
    const restrictions: ToolRestriction[] = []
    const promptSections = new Map<
      string,
      { readonly name: string; readonly order: number; readonly text: unknown }
    >()
    const steered: UserMessage[] = []
    const followups: UserMessage[] = []
    const injected: UserMessage[] = []
    const modelSelections: ModelSelection[] = []
    const stopListeners: MockAgentHandle['stopListeners'] = []
    const statusListeners: MockAgentHandle['statusListeners'] = []
    const sessionEventListeners: MockAgentHandle['sessionEventListeners'] = []
    const requestErrorListeners: MockAgentHandle['requestErrorListeners'] = []
    let currentSelection: ModelSelection = {
      provider: options.provider ?? 'mock',
      model: options.model ?? 'mock-fast',
    }

    const agentCtx = {
      effect: (fn: () => (() => void) | void) => fn(),
      on: (event: string, listener: (...args: never[]) => unknown) => {
        if (event === 'agent/turn-stopping') {
          stopListeners.push(listener as MockAgentHandle['stopListeners'][number])
        } else if (event === 'agent/status') {
          statusListeners.push(listener as MockAgentHandle['statusListeners'][number])
        } else if (event === 'session/event') {
          sessionEventListeners.push(listener as MockAgentHandle['sessionEventListeners'][number])
        } else if (event === 'agent/request-error') {
          requestErrorListeners.push(listener as MockAgentHandle['requestErrorListeners'][number])
        }
        return () => {}
      },
      tools: {
        register(tool: ToolDefinition) {
          tools.set(tool.name, tool)
          return () => {
            tools.delete(tool.name)
          }
        },
        restrict(filter: ToolRestriction) {
          restrictions.push(filter)
          return () => {
            const idx = restrictions.indexOf(filter)
            if (idx >= 0) restrictions.splice(idx, 1)
          }
        },
      },
      systemPrompt: {
        getSectionOrder: () => 600,
        section(sec: { name: string; order: number; text: unknown }) {
          promptSections.set(sec.name, sec)
          return () => {
            promptSections.delete(sec.name)
          }
        },
      },
    }

    const agent = {
      id: sessionId as SessionId,
      options,
      session,
      status: 'idle' as const,
      ctx: agentCtx as unknown as Context,
      model: {
        current: () => currentSelection,
        select: (selection: Readonly<ModelSelection>) => {
          currentSelection = { ...selection }
          modelSelections.push({ ...selection })
        },
      },
      inbox: {
        nextTurn: [],
        nextStep: [],
        clear: () => {},
        append: () => {},
        prepend: () => {},
        replace: () => false,
        remove: () => false,
        splice: () => [],
      },
      cancel: vi.fn(),
      whenIdle: async () => {},
      runMaintenance: async <T>(task: (signal: AbortSignal) => Promise<T>) =>
        task(new AbortController().signal),
      send: () => {},
      followup: (msg: UserMessage) => {
        followups.push(msg)
      },
      steer: (msg: UserMessage) => {
        steered.push(msg)
      },
      inject: (msg: UserMessage) => {
        injected.push(msg)
      },
    } as unknown as Agent

    const handle: MockAgentHandle = {
      agent,
      tools,
      restrictions,
      promptSections,
      steered,
      followups,
      injected,
      modelSelections,
      stopListeners,
      statusListeners,
      sessionEventListeners,
      requestErrorListeners,
    }
    agents.set(sessionId, handle)
    return handle
  }

  const services: Record<string, unknown> = {
    tools: {
      register: vi.fn(() => () => {}),
      restrict: vi.fn(() => () => {}),
    },
    commands: {
      register: (def: CommandDefinition) => {
        commands.set(def.name, def)
        return () => {
          commands.delete(def.name)
        }
      },
    },
    systemPrompt: {
      getSectionOrder: () => 600,
      section: vi.fn(() => () => {}),
    },
    llm: {
      listProviders: () => {
        hooks.onListProviders?.()
        return [{ id: 'mock', name: 'Mock', models: ['mock-fast', 'mock-backup'] }]
      },
      listConfigurableProviders: () => [],
    },
    workingDirectory: {
      get: (session: Session) => session.header.cwd ?? workspaceDir,
      set: async (agent: Agent, path: string) => {
        workingDirCalls.push({ sessionId: agent.id, path })
        return path
      },
    },
    sandboxPolicy: {
      registerWritableRoot: (session: Session, directory: string) => {
        const record = { sessionId: session.id, directory, disposed: false }
        writableRoots.push(record)
        return () => {
          record.disposed = true
        }
      },
    },
    sessionProjections: {
      register: (def: ProjectionDefinition<'agySwarm', unknown>) => {
        projections.set(def.key, def)
        return Promise.resolve({
          dispose: async () => {
            projections.delete(def.key)
          },
          stateOf: () => null,
          readerFor: () => () => null,
        })
      },
    },
    connection: {
      fetch: {
        register: (route: ConnectionFetchRoute) => {
          routes.set(route.path, route)
          return async () => {
            routes.delete(route.path)
          }
        },
      },
    },
    agents: {
      get: (id: string) => agents.get(id)?.agent,
      create: async (opts: CreateAgentOptions) => {
        agentCreates.push(opts)
        hooks.onAgentCreate?.(opts)
        const handle = createMockAgent(opts.sessionId, { provider: 'mock', model: 'mock-fast' })
        for (const listener of createdListeners) {
          await listener({ agent: handle.agent, source: 'startup' })
        }
        return { agent: handle.agent, dispose: async () => {} }
      },
      resume: async (opts: { resumeSessionId: string }) => {
        const handle = agents.get(opts.resumeSessionId) ?? createMockAgent(opts.resumeSessionId)
        return { agent: handle.agent, dispose: async () => {} }
      },
    },
    subagents: {
      startActivation: async (spec: SubagentActivationSpec) => {
        activations.push(spec)
        const id = spec.childId ?? (`child-${String(activations.length)}` as SessionId)
        const handle = createMockAgent(id, spec.agentOptions)
        for (const listener of createdListeners) {
          await listener({ agent: handle.agent, source: 'startup' })
        }
        return {
          childId: id,
          name: spec.name ?? 'agent-1',
          messageId: 'msg-1',
          result: new Promise(() => {}),
          dispose: async () => {
            agents.delete(id)
          },
        }
      },
    },
  }
  for (const [serviceName, value] of Object.entries(services)) {
    ctx.provide(serviceName, value)
  }

  ctx.on('agent/created', async (payload) => {
    void payload
  })

  const originalOn = ctx.on.bind(ctx)
  ctx.on = ((event: string, listener: (...args: never[]) => unknown) => {
    if (event === 'agent/created') {
      createdListeners.push(listener as (typeof createdListeners)[number])
      return () => {}
    }
    return originalOn(event as never, listener as never)
  }) as typeof ctx.on

  return {
    agents,
    routes,
    commands,
    projections,
    activations,
    agentCreates,
    workingDirCalls,
    writableRoots,
    createMockAgent,
  }
}

describe('host package', () => {
  const dirs: string[] = []
  const contexts: Context[] = []

  afterEach(async () => {
    for (const ctx of contexts.splice(0)) {
      await ctx.fiber.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates default plugin config through Schemastery and mounts cleanly on Cordis', async () => {
    const resolved = hostPlugin.Config({})
    expect(resolved).toEqual({
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })

    const ctx = new Context()
    contexts.push(ctx)
    const fork = await ctx.plugin(hostPlugin, resolved)
    expect(fork.state).toBe(FIBER_STATE_ACTIVE)
    await fork.dispose()
    expect(fork.state).toBe(FIBER_STATE_DISPOSED)
  })

  it('declares inject contracts for tools and commands plugins', () => {
    expect(toolsPlugin.name).toBe('swarmbeat-tools')
    expect(toolsPlugin.inject).toEqual(['tools'])
    expect(commandsPlugin.name).toBe('swarmbeat-commands')
    expect(commandsPlugin.inject).toEqual(['commands'])
  })

  it('keeps non-swarm sessions isolated and activates swarm via /beat', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-host-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const ordinarySession = mock.createMockAgent('sess-ordinary')
    const rootSession = mock.createMockAgent('sess-root')

    expect(ordinarySession.tools.size).toBe(0)
    expect(ordinarySession.promptSections.size).toBe(0)
    expect(rootSession.tools.size).toBe(0)

    expect([...mock.commands.keys()]).toEqual(['beat'])
    for (const line of ['explain /beat flow', '/beatles', '/beat-v2', '/agy-swarm']) {
      expect(mock.commands.has(parseCommand(line)?.name ?? '')).toBe(false)
    }
    const input = parseCommand('/beat ship feature cleanly ')!
    const cmd = mock.commands.get(input.name)
    expect(cmd).toBeDefined()
    const bareSession = mock.createMockAgent('bare-root')
    const bareResult = await cmd!.handler({
      commandId: 'cmd-empty' as never,
      agent: bareSession.agent,
      rawInput: '  ',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(bareResult.kind).toBe('success')
    expect(bareResult.text).toContain('/beat')
    expect(bareSession.followups).toHaveLength(0)
    const cmdResult = await cmd!.handler({
      commandId: 'cmd-1' as never,
      agent: rootSession.agent,
      rawInput: input.rawInput,
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(cmdResult.kind).toBe('success')
    expect(rootSession.followups).toMatchObject([
      { source: { kind: 'user' }, content: [{ type: 'text', text: '/beat ship feature cleanly' }] },
    ])

    expect(rootSession.tools.has('swarm')).toBe(true)
    expect(rootSession.tools.has('post_message')).toBe(false)
    expect(rootSession.promptSections.has('agy-swarm:protocol')).toBe(true)
    expect(rootSession.promptSections.has('agy-swarm:runtime')).toBe(false)
    expect(rootSession.promptSections.get('agy-swarm:protocol')?.text).not.toContain(
      'Showing the Board',
    )
    expect(rootSession.promptSections.get('agy-swarm:protocol')?.text).not.toContain('open_board')
    expect(ordinarySession.tools.size).toBe(0)

    const records = rootSession.agent.session.snapshotEvents().map(pluginRecordOf).filter(Boolean)
    expect(records.some((r) => r?.type === 'plugin:agy-swarm/state')).toBe(true)

    const agyProjection = mock.projections.get('agySwarm')
    expect(agyProjection).toBeDefined()
    expect(agyProjection?.wire?.summary).toBe(false)
    const initState = agyProjection!.init(rootSession.agent.session.header, 0 as never)
    expect(initState).toBeNull()
    const unrelatedEvent = {
      seq: 0,
      time: Date.now(),
      type: 'user/message',
      data: {},
    } as unknown as SessionEvent
    expect(agyProjection!.apply(initState, unrelatedEvent)).toBe(initState)

    const swarmTool = rootSession.tools.get('swarm')!
    const execCtx = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const statusPayload = (await swarmTool.execute({ action: 'status' }, execCtx)) as Record<
      string,
      unknown
    >
    expect(statusPayload['open_board']).toBe('')
    const addPayload = (await swarmTool.execute(
      {
        action: 'add',
        name: 'worker_1',
        brief: 'Implement slice 1',
        workspace: 'share',
      },
      execCtx,
    )) as Record<string, unknown>
    expect(addPayload['open_board']).toBe('')

    expect(mock.activations).toHaveLength(1)
    expect(mock.activations[0]?.provider).toBe('spawn')
    expect(mock.activations[0]?.delivery).toBe('caller')
    expect(mock.activations[0]?.name).toBe('worker-1')

    const workerId = mock.activations[0]!.childId!
    const workerHandle = mock.agents.get(workerId)!
    expect(workerHandle.tools.has('swarm')).toBe(true)
    expect(workerHandle.tools.has('post_message')).toBe(true)
    expect(workerHandle.tools.has('read_board')).toBe(true)
    expect(workerHandle.tools.has('swarm_wait')).toBe(true)
    expect(workerHandle.promptSections.has('agy-swarm:protocol')).toBe(true)
    expect(workerHandle.promptSections.has('agy-swarm:runtime')).toBe(true)
    expect(workerHandle.promptSections.get('agy-swarm:runtime')?.text).toContain('@worker_1')
    expect(workerHandle.promptSections.get('agy-swarm:runtime')?.text).toContain('share')
    const workerProtoOrder = workerHandle.promptSections.get('agy-swarm:protocol')?.order ?? 0
    const workerRuntimeOrder = workerHandle.promptSections.get('agy-swarm:runtime')?.order ?? 0
    expect(workerRuntimeOrder).toBeGreaterThan(workerProtoOrder)
    expect(workerHandle.restrictions[0]?.deny).toContain('subagent')
    expect(workerHandle.restrictions[0]?.deny).toContain('team_task_create')
    expect(mock.workingDirCalls.some((c) => c.sessionId === workerId)).toBe(true)

    for (const listener of rootSession.stopListeners) {
      await listener({ agent: rootSession.agent, turn: 1, signal: new AbortController().signal })
    }
    expect(rootSession.tools.has('post_message')).toBe(false)

    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    expect(rootSession.tools.has('post_message')).toBe(true)
    expect(rootSession.tools.has('read_board')).toBe(true)
    expect(rootSession.tools.has('swarm_wait')).toBe(true)

    await swarmTool.execute({ action: 'status' }, execCtx)
    const workerConclude = vi.fn()
    const workerWait = workerHandle.tools.get('swarm_wait')!
    const waitResult = await workerWait.execute({ since: 1, mentions_only: true }, {
      agent: workerHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: workerConclude,
    } as unknown as ToolRunContext)
    expect(waitResult).toMatchObject({ ok: true, parked: true })
    expect(workerConclude).toHaveBeenCalledTimes(1)
  })

  it('enforces park guard, quota model switching, peer fork fallback, and read-only HTTP routes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-api-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-api')
    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-2' as never,
      agent: rootSession.agent,
      rawInput: 'verify park guard and api',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const swarmTool = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await swarmTool.execute({ action: 'add', name: 'seed', brief: 'Hold context' }, rootExec)
    const seedId = mock.activations[0]!.childId!
    const seedHandle = mock.agents.get(seedId)!
    for (const listener of seedHandle.statusListeners) {
      listener({ agent: seedHandle.agent, status: 'running' })
    }
    seedHandle.agent.session.append('turn/start', { turn: 1 })
    seedHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'seed turn 1 complete' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    seedHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const forkRes = await swarmTool.execute(
      { action: 'add', name: 'peerfork', fork: 'seed', brief: 'Continue from seed' },
      rootExec,
    )
    expect(forkRes).toMatchObject({ ok: true })
    const peerForkHandle = [...mock.agents.values()].find(
      (h) => h.agent.id !== 'sess-api' && h.agent.id !== seedId,
    )!
    expect(peerForkHandle).toBeDefined()

    await rootSession.tools.get('swarm')!.execute(
      {
        action: 'status',
      },
      rootExec,
    )
    const seedPost = seedHandle.tools.get('post_message')!
    const seedExec = {
      agent: seedHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await seedPost.execute({ text: '@peerfork please check this unread mention' }, seedExec)

    const parkConclude = vi.fn()
    const blockedWait = await peerForkHandle.tools
      .get('swarm_wait')!
      .execute({ since: 1, mentions_only: true }, {
        agent: peerForkHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: parkConclude,
      } as unknown as ToolRunContext)
    expect(blockedWait).toMatchObject({ parked: false })
    expect(parkConclude).not.toHaveBeenCalled()

    for (const listener of peerForkHandle.stopListeners) {
      await listener({ agent: peerForkHandle.agent, turn: 1, signal: new AbortController().signal })
    }
    expect(peerForkHandle.steered.length).toBeGreaterThan(0)

    for (const errListener of seedHandle.requestErrorListeners) {
      await errListener(
        {
          agent: seedHandle.agent,
          turn: 1,
          step: 1,
          provider: 'mock',
          failure: {
            code: 'RATE_LIMIT',
            message: 'RESOURCE_EXHAUSTED: quota exceeded',
            retryable: false,
          } as unknown as LlmFailure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        async () => undefined,
      )
    }

    await swarmTool.execute({ action: 'model', name: 'seed', model: 'mock-backup' }, rootExec)
    expect(seedHandle.modelSelections.some((m) => m.model === 'mock-backup')).toBe(true)

    const snapshotRoute = mock.routes.get('/api/agy-swarm/snapshot')!
    expect(snapshotRoute).toBeDefined()
    const getResp = await snapshotRoute.fetch(
      new Request('http://localhost/api/agy-swarm/snapshot'),
    )
    expect(getResp.status).toBe(200)
    const snapshotJson = (await getResp.json()) as { readonly members: readonly unknown[] }
    expect(snapshotJson.members.length).toBeGreaterThanOrEqual(3)

    const postResp = await snapshotRoute.fetch(
      new Request('http://localhost/api/agy-swarm/snapshot', { method: 'POST', body: '{}' }),
    )
    expect(postResp.status).toBe(405)
    expect(postResp.headers.get('Allow')).toBe('GET, HEAD')

    const msgResp = await mock.routes
      .get('/api/agy-swarm/messages')!
      .fetch(new Request('http://localhost/api/agy-swarm/messages?since=0&limit=50'))
    expect(msgResp.status).toBe(200)

    const graphResp = await mock.routes
      .get('/api/agy-swarm/graph')!
      .fetch(new Request('http://localhost/api/agy-swarm/graph'))
    expect(graphResp.status).toBe(200)

    const viewResp = await mock.routes
      .get('/api/agy-swarm/view')!
      .fetch(new Request('http://localhost/api/agy-swarm/view'))
    expect(viewResp.status).toBe(200)

    const sseAbort = new AbortController()
    const sseResp = await mock.routes
      .get('/api/agy-swarm/events')!
      .fetch(new Request('http://localhost/api/agy-swarm/events', { signal: sseAbort.signal }))
    expect(sseResp.status).toBe(200)
    expect(sseResp.headers.get('Content-Type')).toContain('text/event-stream')
    const reader = sseResp.body!.getReader()
    const firstChunk = await reader.read()
    const chunkText = new TextDecoder().decode(firstChunk.value)
    expect(chunkText).toContain('event: snapshot')
    sseAbort.abort()
    await reader.cancel()
  })

  it('rejects /beat from spawned worker sessions and re-attaches tools on cold resume', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-resume-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-session-resume')
    const beatCommand = mock.commands.get('beat')!
    const rootResult = await beatCommand.handler({
      commandId: 'cmd-root' as never,
      agent: rootSession.agent,
      rawInput: 'verify root guard and cold resume',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(rootResult.kind).toBe('success')

    const swarmTool = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await swarmTool.execute(
      {
        action: 'add',
        name: 'worker-1',
        brief: 'handle initial work then suspend',
      },
      rootExec,
    )

    const workerId = mock.activations[0]!.childId!
    const initialWorkerHandle = mock.agents.get(workerId)!
    const workerCmdResult = await beatCommand.handler({
      commandId: 'cmd-worker' as never,
      agent: initialWorkerHandle.agent,
      rawInput: 'nested swarm attempt',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(workerCmdResult.kind).toBe('error')
    expect(workerCmdResult.text).toMatch(/\/beat.*root/)

    const waitRes = await initialWorkerHandle.tools
      .get('swarm_wait')!
      .execute({ since: 1, mentions_only: true }, {
        agent: initialWorkerHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)
    expect(waitRes).toMatchObject({ ok: true, parked: true })

    mock.agents.delete(workerId)

    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ text: '@worker-1 please wake on cold resume' }, rootExec)

    await new Promise((resolve) => setTimeout(resolve, 10))

    const resumedHandle = mock.agents.get(workerId)
    expect(resumedHandle).toBeDefined()
    expect(resumedHandle).not.toBe(initialWorkerHandle)
    expect(resumedHandle!.tools.has('swarm')).toBe(true)
    expect(resumedHandle!.tools.has('post_message')).toBe(true)
    expect(resumedHandle!.tools.has('read_board')).toBe(true)
    expect(resumedHandle!.tools.has('swarm_wait')).toBe(true)
    expect(resumedHandle!.restrictions[0]?.deny).toContain('subagent')
    expect(resumedHandle!.restrictions[0]?.deny).toContain('team_task_create')
    expect(resumedHandle!.followups.length).toBeGreaterThan(0)
  })

  it('registers sandbox writable roots for owned workspaces and narrator view dir across spawn and cold resume', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-sandbox-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-session-sandbox')
    const beatCommand = mock.commands.get('beat')!
    await beatCommand.handler({
      commandId: 'cmd-sb' as never,
      agent: rootSession.agent,
      rawInput: 'verify sandbox writable roots',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const swarmTool = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    await swarmTool.execute(
      {
        action: 'add',
        name: 'worker-1',
        brief: 'own a share workspace',
        workspace: 'share',
      },
      rootExec,
    )
    const workerId = mock.activations[0]!.childId!
    const initialWorkerGrants = mock.writableRoots.filter((entry) => entry.sessionId === workerId)
    expect(initialWorkerGrants).toHaveLength(1)
    expect(initialWorkerGrants[0]?.directory).toContain('workspaces/worker-1')

    await swarmTool.execute(
      {
        action: 'add',
        name: 'narrator',
        brief: 'maintain view.json',
      },
      rootExec,
    )
    const narratorId = mock.activations[1]!.childId!
    const narratorGrants = mock.writableRoots.filter((entry) => entry.sessionId === narratorId)
    expect(narratorGrants).toHaveLength(1)
    expect(narratorGrants[0]?.directory).toContain('swarm_view')

    const workerHandle = mock.agents.get(workerId)!
    await workerHandle.tools.get('swarm_wait')!.execute({ since: 1, mentions_only: true }, {
      agent: workerHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)

    mock.agents.delete(workerId)
    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ text: '@worker-1 resume with writable root' }, rootExec)
    await new Promise((resolve) => setTimeout(resolve, 10))

    const workerGrantsAfterResume = mock.writableRoots.filter(
      (entry) => entry.sessionId === workerId,
    )
    expect(workerGrantsAfterResume.length).toBeGreaterThanOrEqual(2)
  })

  it('keeps registered RC tools denied after an earlier agent restriction is lifted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-tools-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: root,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    const session = mock.createMockAgent('rc-root')
    const tools = session.agent.ctx.tools
    const registered = [{ name: 'subagent' }, { name: 'send_message' }]
    const restrict = tools.restrict.bind(tools)
    Object.assign(tools, {
      definitions: (scope?: Agent) => (scope ? registered : []),
      restrict: (filter: ToolRestriction) => {
        const missing = filter.deny?.filter(
          (name) => !registered.some((entry) => entry.name === name),
        )
        if (missing?.length) {
          const names = missing.map((name) => JSON.stringify(name)).join(', ')
          throw new Error(
            `tools.restrict() names unknown global tools ${names}; known global tools: send_message, subagent`,
          )
        }
        return restrict(filter)
      },
      get: (name: string, scope?: Agent) => {
        if (!scope || session.restrictions.some(({ deny }) => deny?.includes(name)))
          return undefined
        return registered.find((tool) => tool.name === name)
      },
    })
    const release = tools.restrict({ deny: ['send_message'] })
    await ctx.agySwarm.activateForAgent(session.agent)
    release()
    expect(tools.get('send_message', session.agent)).toBeUndefined()
    expect(tools.get('subagent', session.agent)).toBeUndefined()
    expect(session.restrictions[0]?.deny?.toSorted()).toEqual(['send_message', 'subagent'])
  })

  async function finishedSession(mode: string) {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-retry-'))
    dirs.push(root)
    cpSync(
      new URL('../fixtures/legacy-swarm/persisted-root/', import.meta.url),
      join(root, 'persisted-root'),
      { recursive: true },
    )
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: root,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(commandsPlugin)
    const session = mock.createMockAgent('persisted-root')
    const beat = (rawInput: string) =>
      mock.commands.get('beat')!.handler({
        commandId: 'cmd-retry' as never,
        agent: session.agent,
        rawInput,
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)
    if (mode === 'in memory') {
      expect(await beat('')).toMatchObject({ kind: 'success' })
      await session.tools.get('post_message')!.execute({ text: '[done] completed again' }, {
        agent: session.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)
    }
    const board = () => ctx.agySwarm.getBoard('persisted-root')!
    return { session, beat, board }
  }

  it.each(['after restart', 'in memory'])(
    'reopens only once for concurrent /beat goals %s',
    async (mode) => {
      const { beat, board, session } = await finishedSession(mode)
      const head = board().head
      expect(await Promise.all([beat('first'), beat('second')])).toMatchObject([
        { kind: 'success' },
        { kind: 'success' },
      ])
      expect(session.restrictions).toHaveLength(1)
      expect(session.followups).toMatchObject([
        { content: [{ text: '/beat first' }] },
        { content: [{ text: '/beat second' }] },
      ])
      expect(board().head).toBe(head + 1)
    },
  )

  it.each(['after restart', 'in memory'])(
    'preserves a finished board %s when /beat cannot append and allows a single retry',
    async (mode) => {
      const { beat, board, session } = await finishedSession(mode)
      const head = board().head
      const tools = [...session.tools.keys()]
      const prompts = [...session.promptSections.keys()]
      vi.mocked(appendFileSync).mockImplementationOnce(() => {
        throw new Error('ENOSPC: board.jsonl')
      })
      expect(await beat('dropped')).toMatchObject({ kind: 'error', text: 'ENOSPC: board.jsonl' })
      expect(session.restrictions).toHaveLength(0)
      expect([...session.tools.keys()]).toEqual(tools)
      expect([...session.promptSections.keys()]).toEqual(prompts)
      expect(session.followups).toHaveLength(0)
      expect(board().finished).toBe(true)
      expect(board().coordinator()?.finished).toBe(true)
      expect(board().head).toBe(head)
      expect(await beat('retry')).toMatchObject({ kind: 'success' })
      expect(session.restrictions).toHaveLength(1)
      expect(session.followups).toMatchObject([{ content: [{ text: '/beat retry' }] }])
      expect(board().finished).toBe(false)
      expect(board().posts().slice(head)).toMatchObject([
        { seq: head + 1, text: '[reopened] Starting a new swarm round on this board.' },
      ])
    },
  )

  it('reopens a finished pre-rename board after restart via /beat, preserving its projection and sequence', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-legacy-'))
    dirs.push(root)
    const dataDir = join(root, 'data')
    cpSync(
      new URL('../fixtures/legacy-swarm/persisted-root/', import.meta.url),
      join(dataDir, 'persisted-root'),
      { recursive: true },
    )
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(commandsPlugin)
    const session = mock.createMockAgent('persisted-root')
    const projection = mock.projections.get('agySwarm')!
    const state = projection.apply(
      projection.init(session.agent.session.header, 0 as never),
      legacySession.projection as unknown as SessionEvent,
    )
    expect(state).toMatchObject({ swarmId: 'persisted-root', head: 2, finished: true })
    expect(session.restrictions).toHaveLength(0)
    const messages = async (): Promise<unknown> =>
      (
        await mock.routes
          .get('/api/agy-swarm/messages')!
          .fetch(
            new Request('http://localhost/api/agy-swarm/messages?swarmId=persisted-root&since=0'),
          )
      ).json()
    expect(await messages()).toMatchObject({
      head: 2,
      messages: [{ seq: 1 }, { seq: 2, text: '[done] hello before restart' }],
    })
    const events = await mock.routes
      .get('/api/agy-swarm/events')!
      .fetch(new Request('http://localhost/api/agy-swarm/events?swarmId=persisted-root'))
    const reader = events.body!.getReader()
    const frame = async () => new TextDecoder().decode((await reader.read()).value)
    expect(await frame()).toContain('"head":2')
    const result = await mock.commands.get('beat')!.handler({
      commandId: 'cmd-reopen' as never,
      agent: session.agent,
      rawInput: 'continue',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(result.kind).toBe('success')
    const timer = setTimeout(() => {
      void reader.cancel()
    }, 500)
    try {
      expect(await frame()).toContain('"head":3')
    } finally {
      clearTimeout(timer)
      await reader.cancel()
    }
    expect(session.followups).toMatchObject([{ content: [{ text: '/beat continue' }] }])
    expect(session.restrictions).toHaveLength(1)
    expect(await messages()).toMatchObject({
      head: 3,
      messages: [
        { seq: 1 },
        { seq: 2, text: '[done] hello before restart' },
        { seq: 3, text: '[reopened] Starting a new swarm round on this board.' },
      ],
    })
  })

  it('serves persisted swarm boards read-only across fresh host restarts and rejects traversal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-restart-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx1 = new Context()
    const mock1 = createMockHarness(ctx1, ws)
    await ctx1.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx1.plugin(commandsPlugin)

    const rootSession = mock1.createMockAgent('persisted-root')
    await mock1.commands.get('beat')!.handler({
      commandId: 'cmd-restart' as never,
      agent: rootSession.agent,
      rawInput: 'persist before restart',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'title', title: 'Persisted Demo' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-a', brief: 'persist message test' }, rootExec)
    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ text: 'hello before restart [done]' }, rootExec)

    const viewDir = join(dataDir, 'persisted-root', 'swarm_view')
    mkdirSync(viewDir, { recursive: true })
    writeFileSync(
      join(viewDir, 'view.json'),
      JSON.stringify({
        version: 1,
        as_of_seq: 1,
        updated_at: '2026-12-10T08:00:00Z',
        goal: { title: 'Persisted Overview', line: 'Survives restart' },
        headline: 'Persisted swarm overview',
        phase: { label: 'Done', index: 1, total: 1 },
        running_summary: 'Completed before restart.',
        threads: [],
        workstreams: [
          {
            id: 'ws-init',
            state: 'done',
            short: { title: 'Init', line: 'Ready' },
            refs: [{ seq: 1 }],
          },
        ],
        milestones: [{ id: 'm-1', text: 'Posted done', refs: [{ seq: 1 }] }],
        risks: [],
        attention: [],
        now: { coordinator: 'Done' },
      }),
      'utf8',
    )

    await ctx1.fiber.dispose()

    const ctx2 = new Context()
    contexts.push(ctx2)
    const mock2 = createMockHarness(ctx2, ws)
    await ctx2.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })

    const snapResp = await mock2.routes
      .get('/api/agy-swarm/snapshot')!
      .fetch(new Request('http://localhost/api/agy-swarm/snapshot?swarmId=persisted-root'))
    expect(snapResp.status).toBe(200)
    const snapJson = (await snapResp.json()) as { readonly title: string }
    expect(snapJson.title).toBe('Persisted Demo')

    const msgResp = await mock2.routes
      .get('/api/agy-swarm/messages')!
      .fetch(new Request('http://localhost/api/agy-swarm/messages?swarmId=persisted-root&since=0'))
    expect(msgResp.status).toBe(200)
    const msgJson = (await msgResp.json()) as {
      readonly messages: ReadonlyArray<{ readonly text: string }>
    }
    expect(msgJson.messages.some((m) => m.text.includes('hello before restart'))).toBe(true)

    const viewResp = await mock2.routes
      .get('/api/agy-swarm/view')!
      .fetch(new Request('http://localhost/api/agy-swarm/view?swarmId=persisted-root'))
    expect(viewResp.status).toBe(200)
    const viewJson = (await viewResp.json()) as {
      readonly ok: boolean
      readonly view: { readonly milestones: ReadonlyArray<{ readonly title: string }> } | null
    }
    expect(viewJson.ok).toBe(true)
    expect(viewJson.view?.milestones[0]?.title).toBe('Posted done')

    const traversalResp = await mock2.routes
      .get('/api/agy-swarm/snapshot')!
      .fetch(new Request('http://localhost/api/agy-swarm/snapshot?swarmId=..'))
    expect(traversalResp.status).toBe(404)

    const postResp = await mock2.routes.get('/api/agy-swarm/snapshot')!.fetch(
      new Request('http://localhost/api/agy-swarm/snapshot?swarmId=persisted-root', {
        method: 'POST',
        body: '{}',
      }),
    )
    expect(postResp.status).toBe(405)
  })

  it('denies send_message/list_agents on coordinator & workers, uses board-wake notices, and toggles restriction across [done] and reopen', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-lifecycle-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-lifecycle')
    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-lc-1' as never,
      agent: rootSession.agent,
      rawInput: 'build round 1',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    expect(rootSession.restrictions).toHaveLength(1)
    expect(rootSession.restrictions[0]?.deny).toContain('send_message')
    expect(rootSession.restrictions[0]?.deny).toContain('list_agents')
    expect(rootSession.restrictions[0]?.deny).toContain('interrupt_agent')
    expect(rootSession.restrictions[0]?.deny).toContain('wait_agent')
    expect(rootSession.restrictions[0]?.deny).toContain('session_send_message')

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-lc', brief: 'run round 1' }, rootExec)

    const workerId = mock.activations[0]!.childId!
    const workerHandle = mock.agents.get(workerId)!
    expect(workerHandle.restrictions[0]?.deny).toContain('send_message')
    expect(workerHandle.restrictions[0]?.deny).toContain('list_agents')

    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ text: '@worker-lc please wake up' }, rootExec)
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(workerHandle.followups.length).toBeGreaterThan(0)
    const wakeMsg = workerHandle.followups[workerHandle.followups.length - 1]!
    expect(wakeMsg.source.kind).toBe('agy-swarm/board-wake')
    expect((wakeMsg.source as { readonly form?: string }).form).toBe('notice')

    await rootSession.tools
      .get('post_message')!
      .execute({ text: '[done] round 1 complete' }, rootExec)

    expect(rootSession.restrictions).toHaveLength(0)
    const completedEvents = rootSession.agent.session.snapshotEvents()
    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    for (const listener of rootSession.stopListeners) {
      await listener({ agent: rootSession.agent, turn: 2, signal: new AbortController().signal })
    }
    expect(rootSession.agent.session.snapshotEvents()).toEqual(completedEvents)
    expect(rootSession.restrictions).toHaveLength(0)
    expect(rootSession.steered).toHaveLength(0)

    const published = [...mock.projections.values()]
    expect(published.length).toBeGreaterThan(0)
    const latestSnapshot = rootSession.agent.session
      .snapshotEvents()
      .map((ev) => pluginRecordOf(ev))
      .filter((record) => record?.type === 'plugin:agy-swarm/state')
      .map(
        (record) =>
          record?.data as
            { readonly latest_post?: { readonly preview?: string } | null } | undefined,
      )
      .at(-1)
    expect(latestSnapshot?.latest_post?.preview).toContain('[done] round 1 complete')

    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-lc-2' as never,
      agent: rootSession.agent,
      rawInput: 'build round 2',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    expect(rootSession.restrictions).toHaveLength(1)
    expect(rootSession.restrictions[0]?.deny).toContain('send_message')
  })

  it('unlocks coordinator board tools on back-to-back session/event turn/start without agent/status running transition', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-turnstart-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-turnstart')
    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-ts-1' as never,
      agent: rootSession.agent,
      rawInput: 'verify back-to-back turn unlock',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-ts', brief: 'work' }, rootExec)

    expect(rootSession.tools.has('post_message')).toBe(false)
    expect(rootSession.tools.has('read_board')).toBe(false)
    expect(rootSession.tools.has('swarm_wait')).toBe(false)

    for (const listener of rootSession.sessionEventListeners) {
      listener(rootSession.agent.session, { type: 'turn/start' })
    }

    expect(rootSession.tools.has('post_message')).toBe(true)
    expect(rootSession.tools.has('read_board')).toBe(true)
    expect(rootSession.tools.has('swarm_wait')).toBe(true)

    const orchestrator = (
      ctx as { agySwarm?: { getSwarm: (id?: string) => unknown } }
    ).agySwarm?.getSwarm('root-turnstart') as
      | {
          readonly board: { member: (n: string) => { readonly boardToolsUnlocked: boolean } | null }
        }
      | undefined
    expect(orchestrator?.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
  })

  it('prevents DSH subagent name collisions for foo_bar vs foo-bar and supports injectable spawn strategies', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-strategy-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-collision')
    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-col-1' as never,
      agent: rootSession.agent,
      rawInput: 'test subagent name collision',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'foo_bar', brief: 'first' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'foo-bar', brief: 'second' }, rootExec)

    expect(mock.activations.map((spec) => spec.name)).toEqual(['foo-bar', 'foo-bar-2'])

    const customSpawnCalls: string[] = []
    const customStrategy: hostPlugin.DshMemberSpawnStrategy = {
      name: 'custom-test',
      canHandle: (_ctx, spec) => spec.name === 'custom-worker',
      spawn: async (_spawnCtx, spec) => {
        customSpawnCalls.push(spec.name)
        return {
          conversationId: 'custom-conv-1',
          dshSubagentName: 'custom-worker',
          dshSessionId: 'custom-conv-1',
        }
      },
    }
    const adapter = new hostPlugin.DshAgentAdapter(ctx, rootSession.agent, {
      spawnStrategies: [customStrategy, ...hostPlugin.createDefaultDshSpawnStrategies()],
    })
    const created = await adapter.createMember({
      name: 'custom-worker',
      role: 'worker',
      model: 'mock-fast',
      brief: 'custom',
      systemPrompt: 'system',
      workspace: { kind: 'inherit', path: ws, owned: false },
      addedBy: 'coordinator',
      forkFrom: null,
    })
    expect(customSpawnCalls).toEqual(['custom-worker'])
    expect(created.conversationId).toBe('custom-conv-1')
    adapter.dispose()
  })

  it('registers identical static agy-swarm:protocol for sibling workers and runtime overview path for narrator', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-prompts-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-prompt-sections')
    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-sections' as never,
      agent: rootSession.agent,
      rawInput: 'verify prompt section splitting',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const execCtx = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const swarmTool = rootSession.tools.get('swarm')!

    await swarmTool.execute(
      { action: 'add', name: 'alpha', brief: 'Own part A', workspace: 'share' },
      execCtx,
    )
    await swarmTool.execute(
      { action: 'add', name: 'beta', brief: 'Own part B', workspace: 'branch' },
      execCtx,
    )
    await swarmTool.execute(
      { action: 'add', name: 'narrator', brief: 'Summarize progress into view.json' },
      execCtx,
    )

    const alphaId = mock.activations.find((a) => a.name === 'alpha')?.childId
    const betaId = mock.activations.find((a) => a.name === 'beta')?.childId
    const narratorId = mock.activations.find((a) => a.name === 'narrator')?.childId
    const alphaHandle = mock.agents.get(alphaId!)!
    const betaHandle = mock.agents.get(betaId!)!
    const narratorHandle = mock.agents.get(narratorId!)!

    const alphaProtocol = alphaHandle.promptSections.get('agy-swarm:protocol')
    const betaProtocol = betaHandle.promptSections.get('agy-swarm:protocol')
    expect(alphaProtocol?.text).toBeDefined()
    expect(alphaProtocol?.text).toBe(betaProtocol?.text)

    expect(alphaHandle.promptSections.get('agy-swarm:runtime')?.text).toContain('@alpha')
    expect(betaHandle.promptSections.get('agy-swarm:runtime')?.text).toContain('@beta')

    const narratorProtocol = narratorHandle.promptSections.get('agy-swarm:protocol')?.text ?? ''
    const narratorRuntime = narratorHandle.promptSections.get('agy-swarm:runtime')?.text ?? ''
    expect(narratorProtocol).toContain('# You are the swarm narrator')
    expect(narratorProtocol).not.toContain('# You are a swarm worker')
    expect(narratorProtocol).not.toContain('view.html')
    expect(narratorRuntime).toContain('view.json')
    expect(narratorRuntime).toContain('@narrator')
  })

  it('preserves narrator mentions_only:false through swarm_wait and agent/turn-stopping', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-narrator-park-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-narrator-park')
    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-narrator-park' as never,
      agent: rootSession.agent,
      rawInput: 'verify narrator wake_mode across turn-stopping',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'alpha', brief: 'work slice' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'narrator', brief: 'maintain view.json' }, rootExec)

    const alphaId = mock.activations.find((a) => a.name === 'alpha')!.childId!
    const narratorId = mock.activations.find((a) => a.name === 'narrator')!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    const narratorHandle = mock.agents.get(narratorId)!

    const service = ctx.agySwarm
    const orchestrator = service.getSwarm('sess-narrator-park')!
    orchestrator.onTurnStart('narrator')

    const narratorConclude = vi.fn()
    const narratorExec = {
      agent: narratorHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: narratorConclude,
    } as unknown as ToolRunContext
    await narratorHandle.tools.get('read_board')!.execute({ since: 0, limit: 20 }, narratorExec)
    const waitResult = (await narratorHandle.tools
      .get('swarm_wait')!
      .execute({ since: orchestrator.board.head, mentions_only: false }, narratorExec)) as {
      readonly parked: boolean
    }
    expect(waitResult.parked).toBe(true)
    expect(narratorConclude).toHaveBeenCalledTimes(1)

    for (const stopListener of narratorHandle.stopListeners) {
      await stopListener({
        agent: narratorHandle.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
    }

    expect(orchestrator.board.member('narrator')?.wake_mode).toBe('anything')

    orchestrator.onTurnStart('alpha')
    await alphaHandle.tools
      .get('post_message')!
      .execute({ text: '[checkpoint] alpha unaddressed update' }, {
        agent: alphaHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)
    await new Promise((resolve) => setTimeout(resolve, 35))

    expect(narratorHandle.followups.length).toBeGreaterThan(0)
    const lastFollowup = narratorHandle.followups[narratorHandle.followups.length - 1]
    expect(lastFollowup?.source.kind).toBe('agy-swarm/board-wake')
  })

  it('returns structured atomic preflight errors from the DSH swarm tool for cold starts and explicit forks', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-add-preflight-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 2,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-add-preflight')
    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-add-preflight' as never,
      agent: rootSession.agent,
      rawInput: 'verify structured preflight through DSH tool',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const swarmTool = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('sess-add-preflight')!

    const invalidCases: Array<{
      readonly args: Readonly<Record<string, unknown>>
      readonly code: 'invalid_request' | 'quota_exceeded' | 'source_unavailable'
    }> = [
      {
        args: { action: 'add', name: 'bad--worker', brief: 'invalid name' },
        code: 'invalid_request',
      },
      { args: { action: 'add', name: 'alpha', brief: '   ' }, code: 'invalid_request' },
      { args: { action: 'add', name: 'alpha', brief: 'Ask @member' }, code: 'invalid_request' },
      {
        args: { action: 'add', name: 'alpha', brief: 'missing ch', channels: ['nope'] },
        code: 'invalid_request',
      },
      {
        args: { action: 'add', name: 'alpha', brief: 'bad model', model: 'no-such-model' },
        code: 'invalid_request',
      },
      {
        args: { action: 'add', name: 'batch', n: 3, brief: 'exceeds limit 2' },
        code: 'quota_exceeded',
      },
      {
        args: { action: 'add', name: 'batch', tasks: ['a', 'b', 'c'], brief: 'exceeds limit 2' },
        code: 'quota_exceeded',
      },
      {
        args: { action: 'add', name: 'alpha', fork: 'ghost', brief: 'unknown fork source' },
        code: 'source_unavailable',
      },
      {
        args: { action: 'add', name: 'alpha', fork: '   ', brief: 'blank fork source' },
        code: 'invalid_request',
      },
      {
        args: { action: 'add', name: 'alpha', fork: 'coordinator', brief: 'Ask @name' },
        code: 'invalid_request',
      },
      {
        args: {
          action: 'add',
          name: 'alpha',
          fork: 'coordinator',
          model: 'bad-model',
          brief: 'bad model',
        },
        code: 'invalid_request',
      },
      {
        args: { action: 'add', name: 'forkbatch', fork: 'coordinator', n: 3, brief: 'quota' },
        code: 'quota_exceeded',
      },
    ]

    const expectAddFailureEnvelope = (
      result: Readonly<Record<string, unknown>>,
      code: 'invalid_request' | 'quota_exceeded' | 'source_unavailable',
      pattern?: RegExp,
    ): void => {
      expect(Object.keys(result).sort()).toEqual(['code', 'ok', 'reason'])
      expect(result['ok']).toBe(false)
      expect(result['code']).toBe(code)
      expect(typeof result['reason']).toBe('string')
      if (pattern !== undefined) {
        expect(result['reason']).toMatch(pattern)
      } else {
        expect((result['reason'] as string).length).toBeGreaterThan(0)
      }
    }

    for (const testCase of invalidCases) {
      const result = (await swarmTool.execute(testCase.args, rootExec)) as Record<string, unknown>
      expectAddFailureEnvelope(result, testCase.code)
      expect(mock.activations).toHaveLength(0)
      expect(mock.agents.size).toBe(1)
      expect(orchestrator.board.head).toBe(0)
      expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).not.toBe(true)
    }

    const alphaRes = (await swarmTool.execute(
      { action: 'add', name: 'alpha', brief: 'work slice 1' },
      rootExec,
    )) as Record<string, unknown>
    expect(alphaRes).toMatchObject({ ok: true, open_board: '' })
    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }
    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'alpha turn 1 complete' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const forkRes = (await swarmTool.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'fork slice 2' },
      rootExec,
    )) as Record<string, unknown>
    expect(forkRes).toMatchObject({ ok: true, open_board: '' })

    const agentsBeforeOverflow = mock.agents.size
    const activationsBeforeOverflow = mock.activations.length
    const headBeforeOverflow = orchestrator.board.head

    const overflowRes = (await swarmTool.execute(
      { action: 'add', name: 'gamma', fork: 'alpha', brief: 'over capacity 2' },
      rootExec,
    )) as Record<string, unknown>
    expectAddFailureEnvelope(overflowRes, 'quota_exceeded', /limit 2/)
    expect(mock.agents.size).toBe(agentsBeforeOverflow)
    expect(mock.activations).toHaveLength(activationsBeforeOverflow)
    expect(orchestrator.board.head).toBe(headBeforeOverflow)
  })

  it('captures DSH session Fork Point below exclusive offset, rejects empty/metadata/open/starting sources, and shares one immutable batch boundary', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-fork-capture-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    let listProvidersCalls = 0
    let onListProvidersHook: (() => void) | undefined
    let onAgentCreateHook: ((opts: CreateAgentOptions) => void) | undefined
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws, {
      onListProviders: () => {
        listProvidersCalls += 1
        onListProvidersHook?.()
      },
      onAgentCreate: (opts) => {
        onAgentCreateHook?.(opts)
      },
    })

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-fork-capture')
    await mock.commands.get('beat')!.handler({
      commandId: 'cmd-fork-capture' as never,
      agent: rootSession.agent,
      rawInput: 'verify DSH fork point capture',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const swarmTool = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('sess-fork-capture')!

    await swarmTool.execute({ action: 'add', name: 'alpha', brief: 'gather evidence' }, rootExec)
    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!

    const listCallsBeforeStarting = listProvidersCalls
    const startingRes = (await swarmTool.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'fork while starting' },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(startingRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(startingRes['ok']).toBe(false)
    expect(startingRes['code']).toBe('source_unavailable')
    expect(listProvidersCalls).toBe(listCallsBeforeStarting)
    expect(mock.agentCreates).toHaveLength(0)

    const emptyCoordRes = (await swarmTool.execute(
      { action: 'add', name: 'beta-coord', fork: 'coordinator', brief: 'fork empty coordinator' },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(emptyCoordRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(emptyCoordRes['ok']).toBe(false)
    expect(emptyCoordRes['code']).toBe('no_ended_turn')
    expect(String(emptyCoordRes['reason'])).toMatch(/cold start|fresh/i)
    expect(mock.activations).toHaveLength(1)

    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }

    const emptyRes = (await swarmTool.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'fork empty log' },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(emptyRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(emptyRes['ok']).toBe(false)
    expect(emptyRes['code']).toBe('no_ended_turn')
    expect(String(emptyRes['reason'])).toMatch(/cold start|fresh/i)
    expect(String(emptyRes['reason'])).toMatch(/brief/i)
    expect(mock.agentCreates).toHaveLength(0)

    alphaHandle.agent.session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock-fast' } },
      reason: 'initial',
    })
    const metaOnlyRes = (await swarmTool.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'fork metadata-only log' },
      rootExec,
    )) as Record<string, unknown>
    expect(metaOnlyRes['ok']).toBe(false)
    expect(metaOnlyRes['code']).toBe('no_ended_turn')
    expect(mock.agentCreates).toHaveLength(0)

    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'first turn prompt' }],
        source: { kind: 'user' },
      }),
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'FACT_DSH_TURN_1' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )

    onListProvidersHook = () => {
      alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    }
    const openFirstTurnRes = (await swarmTool.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'fork open first turn' },
      rootExec,
    )) as Record<string, unknown>
    expect(openFirstTurnRes['ok']).toBe(false)
    expect(openFirstTurnRes['code']).toBe('no_ended_turn')
    expect(mock.agentCreates).toHaveLength(0)

    const turn1EndSeq = Number(alphaHandle.agent.session.seq)
    alphaHandle.agent.session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock-fast' } },
      reason: 'change',
    })
    alphaHandle.agent.session.append('turn/start', { turn: 2 })
    alphaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 2,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'FACT_DSH_OPEN_TURN_2' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )

    onListProvidersHook = () => {
      onListProvidersHook = undefined
      alphaHandle.agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    }
    let batchCreateCount = 0
    onAgentCreateHook = () => {
      batchCreateCount += 1
      if (batchCreateCount === 1) {
        alphaHandle.agent.session.append('turn/start', { turn: 3 })
        alphaHandle.agent.session.append(
          'assistant/message',
          {
            turn: 3,
            step: 1,
            message: createAssistantMessage({
              content: [{ type: 'text', text: 'FACT_DSH_BETWEEN_CHILDREN' }],
              source: { provider: 'mock', model: 'mock-fast' },
            }),
            stream: [],
          },
          { surfaceOp: 'append' },
        )
        alphaHandle.agent.session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
      }
    }

    const headBeforeBatch = orchestrator.board.head
    const batchRes = (await swarmTool.execute(
      { action: 'add', name: 'peer', n: 2, fork: 'alpha', brief: 'inherit turn 1 only' },
      rootExec,
    )) as Record<string, unknown>
    expect(batchRes).toMatchObject({ ok: true })
    expect(orchestrator.board.head).toBe(headBeforeBatch + 2)
    expect(mock.agentCreates).toHaveLength(2)

    for (const createCall of mock.agentCreates) {
      expect(createCall.meta?.isSeeded).toBe(true)
      expect(createCall.inheritedEventCount).toBe(turn1EndSeq)
      expect(createCall.parentSource).toEqual({
        sessionId: alphaId,
        endSeq: turn1EndSeq,
      })
      expect(createCall.seed).toHaveLength(turn1EndSeq)
      const serialized = JSON.stringify(createCall.seed)
      expect(serialized).toContain('FACT_DSH_TURN_1')
      expect(serialized).not.toContain('FACT_DSH_OPEN_TURN_2')
      expect(serialized).not.toContain('FACT_DSH_BETWEEN_CHILDREN')
      expect(createCall.seed?.[turn1EndSeq - 1]?.type).toBe('turn/end')
    }
  })
})
