import { provideDsh03Runtime } from '@fixtures/dsh-runtime'
import { mockLlm } from '@fixtures/llm'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { Dsh03CreateAgentOptions as CreateAgentOptions } from '@host/adapter/dsh-03'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { createAssistantMessage, type LlmFailure, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { pluginRecordOf, Session } from '@deepseek-ai/dsh-session-store'
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition, ToolRestriction, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as commandsEntry from '@host/commands'
import * as hostEntry from '@host'
import { NATIVE_MEMBER_KEYS } from '@shared'
import * as toolsEntry from '@host/tools'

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

interface E2EAgent {
  readonly agent: Agent
  readonly tools: Map<string, ToolDefinition>
  readonly restrictions: ToolRestriction[]
  readonly steered: UserMessage[]
  readonly followups: UserMessage[]
  readonly injected: UserMessage[]
  readonly modelSelections: ModelSelection[]
  readonly stopListeners: Array<
    (payload: { agent: Agent; turn: number; signal: AbortSignal }) => Promise<void> | void
  >
  readonly statusListeners: Array<(payload: { agent: Agent; status: 'idle' | 'running' }) => void>
  readonly errorListeners: Array<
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

function setupE2EHarness(ctx: Context, wsDir: string) {
  provideDsh03Runtime(ctx)
  const agents = new Map<string, E2EAgent>()
  const createdListeners: Array<
    (payload: { agent: Agent; source: 'startup' }) => Promise<void> | void
  > = []
  const routes = new Map<string, ConnectionFetchRoute>()
  const commands = new Map<string, CommandDefinition>()
  const projections = new Map<string, ProjectionDefinition<'agySwarm', unknown>>()
  const activations: SubagentActivationSpec[] = []
  const seededCreates: Array<{
    readonly sessionId: string
    readonly isSeeded: boolean
    readonly seed?: readonly SessionEvent[]
    readonly inheritedEventCount?: number
    readonly parentSource?: CreateAgentOptions['parentSource']
  }> = []
  const wdMoves: Array<{ readonly sessionId: string; readonly path: string }> = []
  const sessionCwds = new Map<string, string>()

  function spawnAgent(
    sessionId: string,
    opts: AgentOptions = { provider: 'mock', model: 'mock-fast' },
    cwd = wsDir,
  ): E2EAgent {
    const session = createInMemorySession(sessionId, cwd)
    const tools = new Map<string, ToolDefinition>()
    const restrictions: ToolRestriction[] = []
    const steered: UserMessage[] = []
    const followups: UserMessage[] = []
    const injected: UserMessage[] = []
    const modelSelections: ModelSelection[] = []
    const stopListeners: E2EAgent['stopListeners'] = []
    const statusListeners: E2EAgent['statusListeners'] = []
    const errorListeners: E2EAgent['errorListeners'] = []
    let selection: ModelSelection = {
      provider: opts.provider ?? 'mock',
      model: opts.model ?? 'mock-fast',
    }

    const agentCtx = {
      effect: (fn: () => (() => void) | void) => fn(),
      on: (event: string, fn: (...args: never[]) => unknown) => {
        if (event === 'agent/turn-stopping')
          stopListeners.push(fn as E2EAgent['stopListeners'][number])
        else if (event === 'agent/status')
          statusListeners.push(fn as E2EAgent['statusListeners'][number])
        else if (event === 'agent/request-error')
          errorListeners.push(fn as E2EAgent['errorListeners'][number])
        return () => {}
      },
      tools: {
        register: (tool: ToolDefinition) => {
          tools.set(tool.name, tool)
          return () => {
            tools.delete(tool.name)
          }
        },
        restrict: (filter: ToolRestriction) => {
          restrictions.push(filter)
          return () => {}
        },
      },
      systemPrompt: {
        getSectionOrder: () => 600,
        section: () => () => {},
      },
    }

    const agent = {
      id: sessionId as SessionId,
      options: opts,
      session,
      status: 'idle' as const,
      ctx: agentCtx as unknown as Context,
      model: {
        current: () => selection,
        select: (next: Readonly<ModelSelection>) => {
          selection = { ...next }
          modelSelections.push({ ...next })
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

    const entry: E2EAgent = {
      agent,
      tools,
      restrictions,
      steered,
      followups,
      injected,
      modelSelections,
      stopListeners,
      statusListeners,
      errorListeners,
    }
    agents.set(sessionId, entry)
    return entry
  }

  const services: Record<string, unknown> = {
    tools: { register: () => () => {}, restrict: () => () => {} },
    commands: {
      register: (def: CommandDefinition) => {
        commands.set(def.name, def)
        return () => {
          commands.delete(def.name)
        }
      },
    },
    systemPrompt: { getSectionOrder: () => 600, section: () => () => {} },
    llm: mockLlm(),
    sandboxPolicy: {
      resolve: ({ session }: { session: Session }) => ({
        mode: 'workspace-write',
        workspaceRoot: sessionCwds.get(session.id) ?? session.header.cwd ?? wsDir,
      }),
    },
    workingDirectory: {
      get: (session: Session) => sessionCwds.get(session.id) ?? session.header.cwd ?? wsDir,
      set: async (agent: Agent, path: string) => {
        sessionCwds.set(agent.id, path)
        wdMoves.push({ sessionId: agent.id, path })
        return path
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
    jobs: { list: () => [] },
    agents: {
      get: (id: string) => agents.get(id)?.agent,
      create: async (opts: CreateAgentOptions) => {
        seededCreates.push({
          sessionId: opts.sessionId,
          isSeeded: Boolean(opts.meta?.isSeeded),
          ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
          ...(opts.inheritedEventCount !== undefined
            ? { inheritedEventCount: Number(opts.inheritedEventCount) }
            : {}),
          ...(opts.parentSource !== undefined ? { parentSource: opts.parentSource } : {}),
        })
        const handle = spawnAgent(
          opts.sessionId,
          opts.agentOptions ?? { provider: 'mock', model: 'mock-fast' },
          opts.meta?.cwd ?? wsDir,
        )
        for (const fn of createdListeners) {
          await fn({ agent: handle.agent, source: 'startup' })
        }
        return {
          agent: handle.agent,
          dispose: async () => {
            agents.delete(handle.agent.id)
          },
        }
      },
      resume: async (opts: { resumeSessionId: string }) => {
        const handle = agents.get(opts.resumeSessionId) ?? spawnAgent(opts.resumeSessionId)
        return {
          agent: handle.agent,
          dispose: async () => {
            agents.delete(handle.agent.id)
          },
        }
      },
    },
    subagents: {
      startActivation: async (spec: SubagentActivationSpec) => {
        activations.push(spec)
        const id = spec.childId ?? (`child-${String(activations.length)}` as SessionId)
        const handle = spawnAgent(id, spec.agentOptions)
        for (const fn of createdListeners) {
          await fn({ agent: handle.agent, source: 'startup' })
        }
        return {
          childId: id,
          name: spec.name ?? 'worker',
          messageId: 'msg-init',
          result: new Promise(() => {}),
          dispose: async () => {
            agents.delete(id)
          },
        }
      },
    },
  }

  for (const [key, value] of Object.entries(services)) {
    ctx.provide(key, value)
  }

  const originalOn = ctx.on.bind(ctx)
  ctx.on = ((event: string, listener: (...args: never[]) => unknown) => {
    if (event === 'agent/created') {
      createdListeners.push(listener as (typeof createdListeners)[number])
      return () => {}
    }
    return originalOn(event as never, listener as never)
  }) as typeof ctx.on

  return { agents, routes, commands, projections, activations, seededCreates, wdMoves, spawnAgent }
}

describe('dsh-swarmbeat end-to-end integration', () => {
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

  it('runs complete Tier 2 disk + DSH host + read-only SSE + workspace cleanup lifecycle', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-e2e-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    writeFileSync(join(ws, 'README.md'), '# e2e workspace\n', 'utf8')
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const harness = setupE2EHarness(ctx, ws)

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootAgent = harness.spawnAgent('e2e-root')
    expect(harness.commands.get('beat')).toBeUndefined()
    const activationRes = await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-e2e' as never,
      agent: rootAgent.agent,
      rawInput: 'execute end to end flow',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(activationRes.kind).toBe('success')

    const rootExec = {
      agent: rootAgent.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootAgent.tools.get('swarm')!

    const initialAdd = await coordSwarm.execute(
      {
        action: 'add',
        name: 'alpha',
        brief: 'Own shared workspace slice',
        workspace: 'share',
        paths: ['README.md'],
      },
      rootExec,
    )
    expect(initialAdd).toMatchObject({ ok: true })
    const alphaId = harness.activations[0]!.childId!
    const alphaHandle = harness.agents.get(alphaId)!

    const board = ctx.agySwarm.getSwarm('e2e-root')!.board
    const alphaRoot = board.member('alpha')!.workspace!.path
    expect(alphaRoot).not.toBe(ws)
    const alphaSharedFile = join(alphaRoot, 'README.md')
    expect(existsSync(alphaSharedFile)).toBe(true)
    expect(harness.wdMoves.some((m) => m.sessionId === alphaId && m.path === alphaRoot)).toBe(true)

    const forkStarting = (await coordSwarm.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'Peer fork while starting' },
      rootExec,
    )) as Record<string, unknown>
    expect(forkStarting).toMatchObject({ ok: false, code: 'source_unavailable' })

    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }
    const forkNoEndedTurn = (await coordSwarm.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'Peer fork before ended turn' },
      rootExec,
    )) as Record<string, unknown>
    expect(forkNoEndedTurn).toMatchObject({ ok: false, code: 'no_ended_turn' })

    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'ALPHA_TURN_1_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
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
          content: [{ type: 'text', text: 'ALPHA_OPEN_TURN_2' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )

    const betaRes = await coordSwarm.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'Peer fork slice' },
      rootExec,
    )
    expect(betaRes).toMatchObject({ ok: true })
    expect(harness.seededCreates.some((c) => c.isSeeded)).toBe(true)
    const seededBeta = harness.seededCreates.find((c) => c.isSeeded)!
    expect(seededBeta.inheritedEventCount).toBe(turn1EndSeq)
    expect(seededBeta.parentSource).toEqual({ sessionId: alphaId, endSeq: turn1EndSeq })
    const seededBetaJson = JSON.stringify(seededBeta.seed)
    expect(seededBetaJson).toContain('ALPHA_TURN_1_FACT')
    expect(seededBetaJson).not.toContain('ALPHA_OPEN_TURN_2')

    for (const listener of rootAgent.statusListeners) {
      listener({ agent: rootAgent.agent, status: 'running' })
    }
    expect(rootAgent.tools.has('post_message')).toBe(true)

    await coordSwarm.execute(
      { action: 'channel', op: 'create', channel: 'review', topic: 'Peer review' },
      rootExec,
    )
    await coordSwarm.execute(
      { action: 'channel', op: 'subscribe', name: 'alpha', channel: 'review' },
      rootExec,
    )

    await rootAgent.tools
      .get('post_message')!
      .execute(
        { to: ['@alpha'], text: '@alpha please verify share copy', channel: 'review' },
        rootExec,
      )

    const blockedConclude = vi.fn()
    const waitBlocked = await alphaHandle.tools
      .get('swarm_wait')!
      .execute({ since: 1, mentions_only: true }, {
        agent: alphaHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: blockedConclude,
      } as unknown as ToolRunContext)
    expect(waitBlocked).toMatchObject({ parked: false })
    expect(blockedConclude).not.toHaveBeenCalled()

    for (const stopListener of alphaHandle.stopListeners) {
      await stopListener({
        agent: alphaHandle.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
    }
    expect(alphaHandle.steered.length).toBeGreaterThan(0)

    const readRes = (await alphaHandle.tools.get('read_board')!.execute({ since: 0, limit: 50 }, {
      agent: alphaHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)) as { readonly head: number }

    const parkedConclude = vi.fn()
    const waitParked = await alphaHandle.tools
      .get('swarm_wait')!
      .execute({ since: readRes.head, mentions_only: true }, {
        agent: alphaHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: parkedConclude,
      } as unknown as ToolRunContext)
    expect(waitParked).toMatchObject({ parked: true })
    expect(parkedConclude).toHaveBeenCalledTimes(1)

    for (const errListener of alphaHandle.errorListeners) {
      await errListener(
        {
          agent: alphaHandle.agent,
          turn: 2,
          step: 1,
          provider: 'mock',
          failure: {
            code: 'RATE_LIMIT',
            message: '429 quota exceeded',
            retryable: false,
          } as unknown as LlmFailure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        async () => undefined,
      )
    }

    await coordSwarm.execute({ action: 'model', name: 'alpha', model: 'mock-backup' }, rootExec)
    expect(alphaHandle.modelSelections.some((m) => m.model === 'mock-backup')).toBe(true)
    expect(
      alphaHandle.followups.some(
        (m) =>
          m.source.kind === 'agy-swarm/board-wake' &&
          (m.source as { readonly reason?: string }).reason === 'model_switch',
      ),
    ).toBe(true)
    expect(
      ctx.agySwarm
        .getSwarm('e2e-root')!
        .board.posts()
        .filter(
          (p) =>
            p.agent === 'system' && (/\[quota\]/.test(p.text) || /Model switched:/.test(p.text)),
        ),
    ).toHaveLength(0)

    const sseAbort = new AbortController()
    const sseResp = await harness.routes.get('/api/agy-swarm/events')!.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=e2e-root', {
        signal: sseAbort.signal,
      }),
    )
    expect(sseResp.status).toBe(200)
    const sseReader = sseResp.body!.getReader()
    const initialChunk = new TextDecoder().decode((await sseReader.read()).value)
    expect(initialChunk).toContain('event: snapshot')

    await rootAgent.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] All integration checks passed.' }, rootExec)
    const liveChunk = new TextDecoder().decode((await sseReader.read()).value)
    expect(liveChunk).toContain('[done] All integration checks passed.')
    sseAbort.abort()
    await sseReader.cancel()

    const writeAttempt = await harness.routes
      .get('/api/agy-swarm/snapshot')!
      .fetch(new Request('http://localhost/api/agy-swarm/snapshot', { method: 'POST', body: '{}' }))
    expect(writeAttempt.status).toBe(405)

    expect(rootAgent.tools.has('swarm')).toBe(false)
    await expect(coordSwarm.execute({ action: 'kill', name: 'alpha' }, rootExec)).rejects.toThrow(
      /finished.*\/swarmit/i,
    )
    const reopenRes = await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-e2e-reopen' as never,
      agent: rootAgent.agent,
      rawInput: 'cleanup alpha',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(reopenRes.kind).toBe('success')
    const betaRoot = board.member('beta')!.workspace!.path
    expect(betaRoot).not.toBe(alphaRoot)
    expect(existsSync(join(betaRoot, 'README.md'))).toBe(true)
    ctx.agySwarm.getSwarm('e2e-root')!.acceptUserInput('user-kill', 'confirm kill @alpha')
    const killed = await rootAgent.tools
      .get('swarm')!
      .execute({ action: 'kill', name: 'alpha' }, rootExec)
    expect(killed).toMatchObject({
      retained: [{ member: 'alpha', path: alphaRoot }],
    })
    expect(harness.agents.has(alphaId)).toBe(false)
    expect(killed).toHaveProperty('retained.0.reason', expect.stringMatching(/referenced by @beta/))
    expect(existsSync(alphaSharedFile)).toBe(true)
    ctx.agySwarm.getSwarm('e2e-root')!.acceptUserInput('user-kill', 'confirm kill @beta')
    await rootAgent.tools.get('swarm')!.execute({ action: 'kill', name: 'beta' }, rootExec)
    expect(existsSync(betaRoot)).toBe(false)

    const swarmDir = join(dataDir, 'e2e-root')
    expect(existsSync(join(swarmDir, 'board.jsonl'))).toBe(true)
    expect(existsSync(join(swarmDir, 'members.json'))).toBe(true)
    expect(existsSync(join(swarmDir, 'runtime.json'))).toBe(true)
    expect(existsSync(join(swarmDir, 'channels.json'))).toBe(false)

    const rawMembers = JSON.parse(readFileSync(join(swarmDir, 'members.json'), 'utf8')) as {
      readonly members: Readonly<Record<string, Record<string, unknown>>>
    }
    expect(Object.keys(rawMembers.members['alpha'] ?? {}).sort()).toEqual(
      [...NATIVE_MEMBER_KEYS].sort(),
    )

    const pluginRecords = rootAgent.agent.session
      .snapshotEvents()
      .map(pluginRecordOf)
      .filter((r) => r?.type === 'plugin:agy-swarm/state')
    expect(pluginRecords).toEqual([])
    expect(ctx.agySwarm.getSwarm('e2e-root')?.board.projectionSummary().swarmId).toBe('e2e-root')
  })
})
