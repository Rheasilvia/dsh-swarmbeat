import { createDsh03RuntimeProvider, provideDsh03Runtime } from '@fixtures/dsh-runtime'
import { mockLlm } from '@fixtures/llm'
import { Context } from '@deepseek-ai/cordis'
import type {
  Agent,
  AgentOptions,
  AssistantStreamFrame,
  ModelSelection,
  PreStepDecision,
} from '@deepseek-ai/dsh-agent'
import type { Dsh03CreateAgentOptions as CreateAgentOptions } from '@host/adapter/dsh-03'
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
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { Session } from '@deepseek-ai/dsh-session-store'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition, ToolRestriction, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { DshAgentAdapter, type DshAdapterRuntime } from '@host/adapter'
import * as hostPlugin from '@host'
import * as commandsPlugin from '@host/commands'
import * as toolsPlugin from '@host/tools'
import { SWARM_SILENT_USER_WAIT_REMINDER, SWARM_SILENT_USER_WAIT_REMINDER_MARKER } from '@shared'

type PreStepListener = (
  payload: {
    agent: Agent
    messages: UserMessage[]
    turn: number
    step: number
    signal: AbortSignal
    modelSelection: Readonly<ModelSelection>
  },
  next: () => Promise<PreStepDecision>,
) => Promise<PreStepDecision>

type StreamListener = (payload: { agent: Agent; frame: AssistantStreamFrame }) => void

interface HookAgentHandle {
  readonly agent: Agent
  readonly setStatus: (status: 'idle' | 'running') => void
  readonly tools: Map<string, ToolDefinition>
  readonly steered: UserMessage[]
  readonly followups: UserMessage[]
  readonly injected: UserMessage[]
  readonly preStepListeners: PreStepListener[]
  readonly streamListeners: StreamListener[]
  readonly stopListeners: Array<
    (payload: { agent: Agent; turn: number; signal: AbortSignal }) => Promise<void> | void
  >
  readonly statusListeners: Array<(payload: { agent: Agent; status: 'idle' | 'running' }) => void>
  readonly sessionEventListeners: Array<
    (session: Agent['session'], event: { readonly type: string; readonly data?: unknown }) => void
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
      next: () => Promise<unknown>,
    ) => Promise<unknown>
  >
}

function createMemorySession(id: string, cwd: string): Session {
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
      throw new Error('not implemented')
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

function setupHookHarness(ctx: Context, workspaceDir: string) {
  provideDsh03Runtime(ctx)
  const agents = new Map<string, HookAgentHandle>()
  const createdListeners: Array<
    (payload: { agent: Agent; source: 'startup' | 'resume' }) => Promise<void> | void
  > = []
  const commands = new Map<string, CommandDefinition>()
  const activations: SubagentActivationSpec[] = []

  function createMockAgent(
    sessionId: string,
    options: AgentOptions = { provider: 'mock', model: 'mock-fast' },
  ): HookAgentHandle {
    const session = createMemorySession(sessionId, workspaceDir)
    const tools = new Map<string, ToolDefinition>()
    const steered: UserMessage[] = []
    const followups: UserMessage[] = []
    const injected: UserMessage[] = []
    const preStepListeners: PreStepListener[] = []
    const streamListeners: StreamListener[] = []
    const stopListeners: HookAgentHandle['stopListeners'] = []
    const statusListeners: HookAgentHandle['statusListeners'] = []
    const sessionEventListeners: HookAgentHandle['sessionEventListeners'] = []
    const requestErrorListeners: HookAgentHandle['requestErrorListeners'] = []
    let currentStatus: 'idle' | 'running' = 'idle'
    let currentSelection: ModelSelection = {
      provider: options.provider ?? 'mock',
      model: options.model ?? 'mock-fast',
    }

    const removeFrom = <T>(arr: T[], item: T) => {
      const idx = arr.indexOf(item)
      if (idx >= 0) arr.splice(idx, 1)
    }

    const agentCtx = {
      effect: (fn: () => (() => void) | void) => fn(),
      on: (event: string, listener: (...args: never[]) => unknown) => {
        if (event === 'agent/pre-step') {
          const fn = listener as PreStepListener
          preStepListeners.push(fn)
          return () => removeFrom(preStepListeners, fn)
        }
        if (event === 'agent/assistant-stream') {
          const fn = listener as StreamListener
          streamListeners.push(fn)
          return () => removeFrom(streamListeners, fn)
        }
        if (event === 'agent/turn-stopping') {
          const fn = listener as HookAgentHandle['stopListeners'][number]
          stopListeners.push(fn)
          return () => removeFrom(stopListeners, fn)
        }
        if (event === 'agent/status') {
          const fn = listener as HookAgentHandle['statusListeners'][number]
          statusListeners.push(fn)
          return () => removeFrom(statusListeners, fn)
        }
        if (event === 'session/event') {
          const fn = listener as HookAgentHandle['sessionEventListeners'][number]
          sessionEventListeners.push(fn)
          return () => removeFrom(sessionEventListeners, fn)
        }
        if (event === 'agent/request-error') {
          const fn = listener as HookAgentHandle['requestErrorListeners'][number]
          requestErrorListeners.push(fn)
          return () => removeFrom(requestErrorListeners, fn)
        }
        return () => {}
      },
      tools: {
        register: (tool: ToolDefinition) => {
          tools.set(tool.name, tool)
          return () => {
            tools.delete(tool.name)
          }
        },
        restrict: (_filter: ToolRestriction) => () => {},
      },
      systemPrompt: {
        getSectionOrder: () => 600,
        section: () => () => {},
      },
    }

    const agent = {
      id: sessionId as SessionId,
      options,
      session,
      get status() {
        return currentStatus
      },
      ctx: agentCtx as unknown as Context,
      model: {
        current: () => currentSelection,
        select: (selection: Readonly<ModelSelection>) => {
          currentSelection = { ...selection }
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

    const handle: HookAgentHandle = {
      agent,
      setStatus: (status) => {
        currentStatus = status
      },
      tools,
      steered,
      followups,
      injected,
      preStepListeners,
      streamListeners,
      stopListeners,
      statusListeners,
      sessionEventListeners,
      requestErrorListeners,
    }
    agents.set(sessionId, handle)
    return handle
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
    workingDirectory: {
      get: (session: Session) => session.header.cwd ?? workspaceDir,
      set: async (_agent: Agent, path: string) => path,
    },
    sessionProjections: {
      register: (_def: ProjectionDefinition<'agySwarm', unknown>) =>
        Promise.resolve({
          dispose: async () => {},
          stateOf: () => null,
          readerFor: () => () => null,
        }),
    },
    connection: {
      fetch: {
        register: (_route: ConnectionFetchRoute) => async () => {},
      },
    },
    agents: {
      get: (id: string) => agents.get(id)?.agent,
      list: () => [...agents.values()].map((handle) => handle.agent),
      create: async (opts: CreateAgentOptions) => {
        const handle = createMockAgent(opts.sessionId, opts.agentOptions)
        await opts.setup?.(handle.agent.ctx, handle.agent)
        for (const listener of createdListeners) {
          await listener({ agent: handle.agent, source: 'startup' })
        }
        return {
          agent: handle.agent,
          dispose: async () => {
            agents.delete(opts.sessionId)
          },
        }
      },
      resume: async (opts: {
        readonly resumeSessionId: string
        readonly setup?: (childCtx: Context, childAgent: Agent) => Promise<void> | void
      }) => {
        const existing = agents.get(opts.resumeSessionId)
        if (existing !== undefined) {
          return {
            agent: existing.agent,
            dispose: async () => {
              agents.delete(opts.resumeSessionId)
            },
          }
        }
        const handle = createMockAgent(opts.resumeSessionId)
        await opts.setup?.(handle.agent.ctx, handle.agent)
        for (const listener of createdListeners) {
          await listener({ agent: handle.agent, source: 'resume' })
        }
        return {
          agent: handle.agent,
          dispose: async () => {
            agents.delete(opts.resumeSessionId)
          },
        }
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
  for (const [name, value] of Object.entries(services)) {
    ctx.provide(name, value)
  }

  const originalOn = ctx.on.bind(ctx)
  ctx.on = ((event: string, listener: (...args: never[]) => unknown) => {
    if (event === 'agent/created') {
      createdListeners.push(listener as (typeof createdListeners)[number])
      return () => {}
    }
    return originalOn(event as never, listener as never)
  }) as typeof ctx.on

  return { agents, commands, activations, createMockAgent }
}

async function runPreStep(
  handle: HookAgentHandle,
  params: {
    readonly step: number
    readonly turn?: number
    readonly messages: UserMessage[]
    readonly signal?: AbortSignal
    readonly downstream?: PreStepDecision
  },
): Promise<PreStepDecision> {
  const signal = params.signal ?? new AbortController().signal
  const modelSelection: ModelSelection = handle.agent.model.current() ?? {
    provider: 'mock',
    model: 'mock-fast',
  }
  const invoke = (index: number): Promise<PreStepDecision> => {
    const listener = handle.preStepListeners[index]
    if (listener === undefined) {
      return Promise.resolve(params.downstream ?? { kind: 'enter', messages: params.messages })
    }
    return listener(
      {
        agent: handle.agent,
        messages: params.messages,
        turn: params.turn ?? 1,
        step: params.step,
        signal,
        modelSelection,
      },
      () => invoke(index + 1),
    )
  }
  return invoke(0)
}

function admit(handle: HookAgentHandle, data: UserMessage) {
  for (const listen of handle.sessionEventListeners)
    listen(handle.agent.session, { type: 'user/message', data })
}

function emitTurnStart(handle: HookAgentHandle, turn: number): void {
  for (const listener of handle.statusListeners) {
    listener({ agent: handle.agent, status: 'running' })
  }
  for (const listener of handle.sessionEventListeners) {
    listener(handle.agent.session, { type: 'turn/start', data: { turn } })
  }
}

function emitTurnEnd(
  handle: HookAgentHandle,
  turn: number,
  reason: { readonly kind: 'completed' | 'aborted' | 'interrupted' } = { kind: 'completed' },
): void {
  for (const listener of handle.sessionEventListeners) {
    listener(handle.agent.session, {
      type: 'turn/end',
      data: { turn, reason },
    })
  }
}

async function emitTurnStopping(handle: HookAgentHandle, turn: number): Promise<void> {
  for (const listener of handle.stopListeners) {
    await listener({ agent: handle.agent, turn, signal: new AbortController().signal })
  }
}

function emitStreamText(handle: HookAgentHandle, turn: number, step: number, text: string): void {
  const attemptId = `att-${String(turn)}-${String(step)}` as never
  for (const listener of handle.streamListeners) {
    listener({
      agent: handle.agent,
      frame: { type: 'start', attemptId, revision: 1, turn, step },
    })
    listener({
      agent: handle.agent,
      frame: {
        type: 'chunk',
        attemptId,
        revision: 1,
        index: 0,
        time: Date.now(),
        chunk: { type: 'text-delta', index: 0, text },
      },
    })
    listener({
      agent: handle.agent,
      frame: {
        type: 'end',
        attemptId,
        revision: 1,
        index: 1,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 as never },
      },
    })
  }
}

function makeExecCtx(agent: Agent) {
  const concludeTurn = vi.fn()
  const execCtx = {
    agent,
    signal: new AbortController().signal,
    concludeTurn,
  } as unknown as ToolRunContext
  return { execCtx, concludeTurn }
}

describe('DSH turn hooks (DeferPark, self-switch bypass, head_hook, and Nudge)', () => {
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

  function bindAdapter(status: 'running' | 'idle') {
    const ctx = new Context()
    contexts.push(ctx)
    const root = setupHookHarness(ctx, '/ws').createMockAgent('root')
    root.setStatus(status)
    const confirm = vi.fn()
    const runtime = {
      resolveMember: () => null,
      assembleMemberPrompt: () => ({ fullText: '', sections: [] }),
      recordLastTurnEnd: vi.fn(),
      onTurnStart: vi.fn(),
      onTurnEnd: vi.fn(),
      onTurnError: vi.fn(async () => undefined),
      onTurnAborted: vi.fn(),
      onTurnStopping: async (_name, blocked) =>
        blocked('Read the post', undefined, {
          seq: 3,
          text: 'Review the full post',
          confirm,
        }),
      executeTool: async () => {
        throw new Error('Unexpected tool execution')
      },
    } satisfies DshAdapterRuntime
    const adapter = new DshAgentAdapter(ctx, root.agent, { provider: createDsh03RuntimeProvider() })
    onTestFinished(() => adapter.dispose())
    adapter.bindRuntime(runtime, { awaitInitialCoordinatorTurnStart: true })
    return { root, runtime, confirm }
  }

  it.each(['idle', 'running'] as const)(
    'ignores a pre-activation quota failure and turn end when the root is %s',
    async (status) => {
      const { root, runtime } = bindAdapter(status)
      const failure = {
        code: 'RESOURCE_EXHAUSTED',
        status: 429,
        message: 'quota exhausted',
      } as LlmFailure
      const next = vi.fn(async () => 'retry')
      const result = await root.requestErrorListeners[0]!(
        {
          agent: root.agent,
          turn: 1,
          step: 1,
          provider: 'mock',
          failure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        next,
      )
      expect(result).toBe('retry')
      expect(next).toHaveBeenCalledOnce()
      for (const notify of root.sessionEventListeners)
        notify(root.agent.session, {
          type: 'turn/end',
          data: { turn: 1, reason: { kind: 'error', error: failure } },
        })
      expect(runtime.onTurnError).not.toHaveBeenCalled()
      expect(runtime.onTurnEnd).not.toHaveBeenCalled()
      expect(runtime.recordLastTurnEnd).not.toHaveBeenCalled()
      emitTurnStart(root, 2)
      emitTurnEnd(root, 2)
      expect(runtime.onTurnEnd).toHaveBeenCalledWith('coordinator', 2, false)
    },
  )

  it.each(['exact', 'wrong ID', 'truncated text', 'extra block', 'next turn'])(
    'confirms a repeated park receipt once only for an exact current-turn admission (%s)',
    async (admission) => {
      const { root, confirm } = bindAdapter('idle')
      emitTurnStart(root, 1)
      await emitTurnStopping(root, 1)
      await emitTurnStopping(root, 1)
      const [note, receipt] = root.steered
      expect(root.steered).toHaveLength(2)
      expect(receipt!.source).toMatchObject({ reason: 'park_guard_read', seqs: [3] })
      if (admission === 'wrong ID') admit(root, { ...receipt!, id: note!.id })
      if (admission === 'truncated text')
        admit(root, { ...receipt!, content: [{ type: 'text', text: 'Review' }] })
      if (admission === 'extra block')
        admit(root, {
          ...receipt!,
          content: [...receipt!.content, { type: 'text', text: 'extra' }],
        })
      if (admission === 'next turn') {
        emitTurnEnd(root, 1)
        emitTurnStart(root, 2)
      }
      expect(confirm).not.toHaveBeenCalled()
      admit(root, receipt!)
      admit(root, receipt!)
      expect(confirm).toHaveBeenCalledTimes(admission === 'next turn' ? 0 : 1)
    },
  )

  it('defers coordinator silent swarm_wait via DSH tool-definitions and parks on agent/turn-stopping after visible reply', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-defer-park-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-defer')
    const swarmitInput = parseCommand('/swarmit coordinate slice')!
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-defer' as never,
      agent: rootHandle.agent,
      rawInput: swarmitInput.rawInput,
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-defer')!
    emitTurnStart(rootHandle, 1)
    const turn1Ctx = makeExecCtx(rootHandle.agent)
    await rootHandle.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'alpha', brief: 'work' }, turn1Ctx.execCtx)
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)
    expect(rootHandle.tools.has('swarm_wait')).toBe(true)

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!

    emitTurnStart(rootHandle, 2)
    await runPreStep(rootHandle, {
      turn: 2,
      step: 1,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text: 'Are workers running?' }],
          source: { kind: 'user' },
        }),
      ],
    })
    for (const listener of rootHandle.streamListeners) {
      listener({
        agent: rootHandle.agent,
        frame: { type: 'start', attemptId: 'att-r' as never, revision: 1, turn: 2, step: 1 },
      })
      listener({
        agent: rootHandle.agent,
        frame: {
          type: 'chunk',
          attemptId: 'att-r' as never,
          revision: 1,
          index: 0,
          time: Date.now(),
          chunk: { type: 'reasoning-delta', index: 0, text: 'I should check silently' },
        },
      })
      listener({
        agent: rootHandle.agent,
        frame: {
          type: 'chunk',
          attemptId: 'att-r' as never,
          revision: 1,
          index: 1,
          time: Date.now(),
          chunk: { type: 'text-delta', index: 1, text: '   \n\t  ' },
        },
      })
    }

    const silentWaitCtx = makeExecCtx(rootHandle.agent)
    const deferredResult = await rootHandle.tools
      .get('swarm_wait')!
      .execute({ since: orchestrator.board.head, mentions_only: true }, silentWaitCtx.execCtx)
    expect(silentWaitCtx.concludeTurn).not.toHaveBeenCalled()
    expect(deferredResult).toEqual({
      ok: true,
      parked: false,
      deferred: true,
      reminder: SWARM_SILENT_USER_WAIT_REMINDER,
      text: SWARM_SILENT_USER_WAIT_REMINDER,
      marker: SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
      note: SWARM_SILENT_USER_WAIT_REMINDER,
      open_board: '',
    })
    expect(orchestrator.board.member('coordinator')?.status).toBe('working')

    emitStreamText(rootHandle, 2, 2, 'Alpha is actively working on your slice.')
    await emitTurnStopping(rootHandle, 2)
    expect(orchestrator.board.member('coordinator')?.status).toBe('waiting')
    expect(orchestrator.board.member('coordinator')?.wake_mode).toBe('mentions')
    emitTurnEnd(rootHandle, 2)

    emitTurnStart(rootHandle, 3)
    await runPreStep(rootHandle, {
      turn: 3,
      step: 1,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text: 'Okay wait now' }],
          source: { kind: 'user' },
        }),
      ],
    })
    for (const listener of rootHandle.sessionEventListeners) {
      listener(rootHandle.agent.session, {
        type: 'assistant/message',
        data: {
          turn: 3,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'Waiting for alpha now.' }],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
      })
    }
    const visibleWaitCtx = makeExecCtx(rootHandle.agent)
    const immediateRes = await rootHandle.tools
      .get('swarm_wait')!
      .execute({ since: orchestrator.board.head, mentions_only: true }, visibleWaitCtx.execCtx)
    expect(immediateRes).toMatchObject({ ok: true, parked: true })
    expect(visibleWaitCtx.concludeTurn).toHaveBeenCalledTimes(1)
    await emitTurnStopping(rootHandle, 3)
    emitTurnEnd(rootHandle, 3)

    const alphaExec = makeExecCtx(alphaHandle.agent)
    await alphaHandle.tools
      .get('post_message')!
      .execute({ to: ['@coordinator'], text: '@coordinator ready for review' }, alphaExec.execCtx)
    await vi.waitFor(
      () => {
        expect(rootHandle.followups.length).toBeGreaterThan(1)
      },
      { timeout: 2500 },
    )
    const boardWakeMsg = rootHandle.followups.at(-1)!
    expect(boardWakeMsg.source.kind).toBe('agy-swarm/board-wake')

    emitTurnStart(rootHandle, 4)
    await runPreStep(rootHandle, { turn: 4, step: 1, messages: [boardWakeMsg] })
    const wakeWaitCtx = makeExecCtx(rootHandle.agent)
    await rootHandle.tools
      .get('read_board')!
      .execute(
        { since: orchestrator.board.member('coordinator')?.last_read_seq ?? 0 },
        wakeWaitCtx.execCtx,
      )
    const wakeWaitRes = await rootHandle.tools
      .get('swarm_wait')!
      .execute({ since: orchestrator.board.head, mentions_only: true }, wakeWaitCtx.execCtx)
    expect(wakeWaitRes).toMatchObject({ ok: true, parked: true })
    expect(wakeWaitCtx.concludeTurn).toHaveBeenCalledTimes(1)

    emitTurnStart(rootHandle, 5)
    await runPreStep(rootHandle, {
      turn: 5,
      step: 1,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text: 'abandoned attempt check' }],
          source: { kind: 'user' },
        }),
      ],
    })
    for (const listener of rootHandle.streamListeners) {
      listener({
        agent: rootHandle.agent,
        frame: { type: 'start', attemptId: 'att-ab' as never, revision: 1, turn: 5, step: 1 },
      })
      listener({
        agent: rootHandle.agent,
        frame: {
          type: 'chunk',
          attemptId: 'att-ab' as never,
          revision: 1,
          index: 0,
          time: Date.now(),
          chunk: { type: 'text-delta', index: 0, text: 'abandoned partial text' },
        },
      })
      listener({
        agent: rootHandle.agent,
        frame: {
          type: 'end',
          attemptId: 'att-ab' as never,
          revision: 1,
          index: 1,
          outcome: { kind: 'abandoned' },
        },
      })
    }
    const abandonedCtx = makeExecCtx(rootHandle.agent)
    const abandonedWait = await rootHandle.tools
      .get('swarm_wait')!
      .execute({ since: orchestrator.board.head, mentions_only: true }, abandonedCtx.execCtx)
    expect(abandonedWait).toMatchObject({ ok: true, parked: false, deferred: true })
    expect(abandonedCtx.concludeTurn).not.toHaveBeenCalled()
  })

  async function workingAgent() {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-feedback-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-feedback')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-bypass' as never,
      agent: rootHandle.agent,
      rawInput: 'verify in-turn feedback',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-feedback')!
    emitTurnStart(rootHandle, 1)
    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'alpha', brief: 'work' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)
    emitTurnStart(rootHandle, 2)

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    emitTurnStart(alphaHandle, 1)

    alphaHandle.setStatus('running')
    const instruction = 'Stop alpha now.'
    const authorize = () =>
      admit(
        rootHandle,
        createUserMessage({
          content: [{ type: 'text', text: instruction }],
          source: { kind: 'user' },
        }),
      )
    const interrupt = () =>
      orchestrator.executeTool('coordinator', 'swarm', {
        action: 'interrupt',
        name: 'alpha',
        instruction,
      })
    const resume = () =>
      orchestrator.executeTool('coordinator', 'swarm', { action: 'resume', name: 'alpha' })
    return { ctx, mock, alphaHandle, orchestrator, admit, authorize, interrupt, resume }
  }

  it('delivers a complete targeted read on repeated stop and waits for the exact DSH admission', async () => {
    const { alphaHandle: worker, orchestrator, admit } = await workingAgent()
    const { board } = orchestrator
    const cursor = board.member('alpha')!.last_read_seq
    const text = '@alpha ' + '总'.repeat(1300) + ' verify the revised sum'
    const first = await board.append({ agent: 'coordinator', to: ['@alpha'], text })
    await emitTurnStopping(worker, 1)
    const note = worker.steered.at(-1)!
    expect(note.source).toMatchObject({ reason: 'park_guard' })
    expect(JSON.stringify(note.content)).toContain('seqs')
    admit(worker, note)
    await emitTurnStopping(worker, 1)
    const read = worker.steered.at(-1)!
    expect(read.source).toMatchObject({ reason: 'park_guard_read', seqs: [first.seq] })
    expect(read.content[0]).toHaveProperty('text', expect.stringContaining(text))
    const later = await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha check an additional figure',
    })
    const pending = () => orchestrator.wake.unreadMentions(board.member('alpha')!).map((m) => m.seq)
    expect(pending()).toEqual([first.seq, later.seq])
    admit(worker, { ...read, id: note.id })
    admit(worker, { ...read, content: [{ type: 'text', text: 'clipped' }] })
    expect(pending()).toEqual([first.seq, later.seq])
    admit(worker, read)
    admit(worker, read)
    expect(pending()).toEqual([later.seq])
    expect(board.member('alpha')?.last_read_seq).toBe(cursor)
    expect(board.deliveryDetail(first.seq).recipients[0]?.read_status).toBe('read')
    await emitTurnStopping(worker, 1)
    expect(worker.steered).toHaveLength(3)
    expect(worker.steered[2]?.source).toMatchObject({ reason: 'park_guard' })
    await orchestrator.executeTool('alpha', 'read_board', { seqs: [later.seq] })
    await emitTurnStopping(worker, 1)
    expect(worker.steered).toHaveLength(3)
  })

  it('retains the original unread post after failed recovery or a stale admission in another turn', async () => {
    const { alphaHandle: worker, orchestrator, admit } = await workingAgent()
    const { board } = orchestrator
    const first = await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha inspect inputs',
    })
    await emitTurnStopping(worker, 1)
    admit(worker, worker.steered.at(-1)!)
    vi.spyOn(worker.agent, 'steer').mockImplementationOnce(() => {
      throw new Error('queue closed')
    })
    await expect(emitTurnStopping(worker, 1)).rejects.toThrow('queue closed')
    expect(orchestrator.checkStop('alpha').allow).toBe(false)
    await emitTurnStopping(worker, 1)
    const read = worker.steered.at(-1)!
    expect(read.source).toMatchObject({ reason: 'park_guard_read' })
    emitTurnEnd(worker, 1, { kind: 'aborted' })
    emitTurnStart(worker, 2)
    admit(worker, read)
    expect(board.deliveryDetail(first.seq).recipients[0]?.read_status).toBe('unread')
    expect(orchestrator.checkStop('alpha').allow).toBe(false)
    await emitTurnStopping(worker, 2)
    expect(worker.steered.at(-1)?.source).toMatchObject({ reason: 'park_guard' })
  })

  it('retries a rejected, aborted or discarded step until the actual board notice is admitted', async () => {
    const { alphaHandle: worker, orchestrator, admit } = await workingAgent()
    const post = await orchestrator.board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha revise mask',
    })
    const step = { step: 2, messages: [] }
    expect(await runPreStep(worker, { ...step, downstream: { kind: 'reject' } })).toEqual({
      kind: 'reject',
    })
    expect(await runPreStep(worker, { ...step, signal: AbortSignal.abort() })).toMatchObject({
      messages: [],
    })
    for (const index of [2, 3]) {
      const entered = await runPreStep(worker, { ...step, step: index })
      if (entered.kind !== 'enter') throw new Error('step rejected')
      const notice = entered.messages.find((m) => m.source.kind === 'agy-swarm/board-wake')
      expect(notice?.source).toMatchObject({ reason: 'working_mentions', seqs: [post.seq] })
      if (index === 3 && notice) admit(worker, notice)
    }
    expect(await runPreStep(worker, { ...step, step: 4 })).toMatchObject({ messages: [] })
  })

  it('confirms both the cancelled turn and its background jobs before a single resume', async () => {
    const { alphaHandle: worker, authorize, interrupt, resume } = await workingAgent()
    const idle = Promise.withResolvers<void>()
    const { agent } = worker
    const cancel = vi.spyOn(agent, 'cancel')
    const tasks = [{ status: 'running', owner: agent.id }]
    const finishWriting = Promise.withResolvers<void>()
    const path = join(agent.session.header.cwd!, 'draft.txt')
    const write = finishWriting.promise.then(() => {
      writeFileSync(path, 'late write')
      tasks[0]!.status = 'completed'
    })
    const list = vi.fn(() => tasks)
    Object.assign(agent.ctx, { jobs: { list } })
    vi.spyOn(agent, 'whenIdle').mockReturnValueOnce(idle.promise)
    authorize()
    const stopping = interrupt()
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' })
    await expect(resume()).rejects.toThrow(/pending/u)
    worker.setStatus('idle')
    idle.resolve()
    await expect(stopping).resolves.toMatchObject({ state: 'unconfirmed' })
    expect(list).not.toHaveBeenCalled()
    emitTurnEnd(worker, 1, { kind: 'aborted' })
    await expect(resume()).resolves.toMatchObject({ state: 'unconfirmed' })
    expect(list).toHaveBeenCalledWith(agent.id)
    expect(worker.followups).toHaveLength(0)
    finishWriting.resolve()
    await write
    expect(readFileSync(path, 'utf8')).toBe('late write')
    await expect(resume()).resolves.toMatchObject({ state: 'resumed' })
    expect(worker.followups).toHaveLength(1)
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('keeps a timed out cancellation held and never resumes on a newer task', async () => {
    const { alphaHandle: worker, authorize, interrupt, resume } = await workingAgent()
    const idle = Promise.withResolvers<void>()
    vi.spyOn(worker.agent, 'whenIdle').mockReturnValueOnce(idle.promise)
    Object.assign(worker.agent.ctx, { jobs: { list: () => [] } })
    authorize()
    vi.useFakeTimers()
    try {
      const pending = interrupt()
      await vi.advanceTimersByTimeAsync(5100)
      await expect(pending).resolves.toMatchObject({ state: 'unconfirmed' })
    } finally {
      vi.useRealTimers()
    }
    idle.resolve()
    emitTurnEnd(worker, 1, { kind: 'aborted' })
    emitTurnStart(worker, 2)
    emitTurnEnd(worker, 2)
    worker.setStatus('idle')
    await expect(resume()).resolves.toMatchObject({ state: 'unconfirmed' })
    expect(worker.followups).toHaveLength(0)
  })

  it('rechecks detached unconfirmed holds against host jobs', async () => {
    const {
      ctx,
      mock,
      alphaHandle: worker,
      orchestrator,
      authorize,
      interrupt,
      resume,
    } = await workingAgent()
    const { agent } = worker
    let tasks = [{ status: 'running', owner: agent.id }]
    const list = vi.fn(() => tasks)
    Object.assign(agent.ctx, { jobs: { list } })
    ctx.provide('jobs', { list })
    const idle = Promise.withResolvers<void>()
    vi.spyOn(agent, 'whenIdle').mockReturnValueOnce(idle.promise)
    authorize()
    vi.useFakeTimers()
    try {
      const pending = interrupt()
      await vi.advanceTimersByTimeAsync(5100)
      await expect(pending).resolves.toMatchObject({ state: 'unconfirmed' })
    } finally {
      vi.useRealTimers()
    }
    idle.resolve()
    emitTurnEnd(worker, 1, { kind: 'aborted' })

    mock.agents.delete(agent.id)
    try {
      await expect(resume()).resolves.toMatchObject({ state: 'unconfirmed' })
      expect(list).toHaveBeenCalledWith(agent.id)
      tasks = [{ status: 'completed', owner: agent.id }]
      await expect(resume()).resolves.toMatchObject({ state: 'resumed' })
      expect(orchestrator.board.member('alpha')?.manual_pause ?? null).toBeNull()
      expect(mock.agents.get(agent.id)?.followups).toHaveLength(1)
    } finally {
      mock.agents.set(agent.id, worker)
    }
  })

  it('awaits delayed restoreTurnBoundary before confirming stop on resume', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-boundary-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-boundary')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-boundary' as never,
      agent: rootHandle.agent,
      rawInput: 'verify boundary hydration',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-boundary')!
    emitTurnStart(rootHandle, 1)
    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'alpha', brief: 'work' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)
    emitTurnStart(rootHandle, 2)

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    alphaHandle.setStatus('idle')
    Object.assign(alphaHandle.agent.ctx, { jobs: { list: () => [] } })
    const readEvents = Promise.withResolvers<readonly SessionEvent[]>()
    vi.spyOn(alphaHandle.agent.session, 'readEvents').mockReturnValueOnce(readEvents.promise)
    orchestrator.board.transitionMember('alpha', {
      type: 'hold',
      pause: { id: 'm-b', session: alphaId, turn: 1, state: 'unconfirmed', brief: '' },
    })

    let settled = false
    const resuming = orchestrator
      .executeTool('coordinator', 'swarm', { action: 'resume', name: 'alpha' })
      .then((res) => {
        settled = true
        return res
      })
    await Promise.resolve()
    expect(settled).toBe(false)
    readEvents.resolve([{ type: 'turn/end', data: { turn: 1 } } as unknown as SessionEvent])
    await expect(resuming).resolves.toMatchObject({ state: 'resumed' })
  })

  it('confirms idle, running, and detached members without a manual pause during retire', async () => {
    const { ctx, mock, alphaHandle: worker, orchestrator } = await workingAgent()
    const { agent } = worker
    let tasks: Array<{ status: string; owner: SessionId }> = []
    const list = vi.fn(() => tasks)
    Object.assign(agent.ctx, { jobs: { list } })
    ctx.provide('jobs', { list })

    orchestrator.board.transitionMember('alpha', {
      type: 'park',
      since: orchestrator.board.head,
      mentionsOnly: true,
    })

    worker.setStatus('running')
    await expect(
      orchestrator.executeTool('coordinator', 'swarm', { action: 'retire', name: 'alpha' }),
    ).rejects.toThrow(/cannot confirm member @alpha is stopped/i)

    emitTurnEnd(worker, 2)
    worker.setStatus('idle')
    tasks = [{ status: 'running', owner: agent.id }]
    await expect(
      orchestrator.executeTool('coordinator', 'swarm', { action: 'retire', name: 'alpha' }),
    ).rejects.toThrow(/cannot confirm member @alpha is stopped/i)

    mock.agents.delete(agent.id)
    try {
      await expect(
        orchestrator.executeTool('coordinator', 'swarm', { action: 'retire', name: 'alpha' }),
      ).rejects.toThrow(/cannot confirm member @alpha is stopped/i)
      tasks = [{ status: 'completed', owner: agent.id }]
    } finally {
      mock.agents.set(agent.id, worker)
    }

    orchestrator.acceptUserInput('user-retire', 'confirm retire @alpha')
    const res = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'retire',
      name: 'alpha',
    })
    expect(res).toMatchObject({ ok: true, name: 'alpha', retired: true })
    expect(orchestrator.board.member('alpha')?.retired).toBe(true)

    const detach = await workingAgent()
    detach.orchestrator.board.transitionMember('alpha', {
      type: 'park',
      since: detach.orchestrator.board.head,
      mentionsOnly: true,
    })
    detach.ctx.provide('jobs', {
      list: () => [{ status: 'completed', owner: detach.alphaHandle.agent.id }],
    })
    detach.mock.agents.delete(detach.alphaHandle.agent.id)
    detach.orchestrator.acceptUserInput('user-retire', 'confirm retire @alpha')
    await expect(
      detach.orchestrator.executeTool('coordinator', 'swarm', { action: 'retire', name: 'alpha' }),
    ).resolves.toMatchObject({ ok: true, name: 'alpha', retired: true })
  })

  it('bypasses wait_check and park guard in DSH after self model switch and resets on next turn', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-dsh-bypass-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-dsh-bypass')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-bypass' as never,
      agent: rootHandle.agent,
      rawInput: 'verify self switch bypass in DSH',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-dsh-bypass')!
    emitTurnStart(rootHandle, 1)
    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'alpha', brief: 'work' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)
    emitTurnStart(rootHandle, 2)

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    emitTurnStart(alphaHandle, 1)

    await rootHandle.tools
      .get('post_message')!
      .execute(
        { to: ['@alpha'], text: '@alpha unread mention 1' },
        makeExecCtx(rootHandle.agent).execCtx,
      )

    const blockedCtx = makeExecCtx(alphaHandle.agent)
    const blockedRes = await alphaHandle.tools
      .get('swarm_wait')!
      .execute({ since: 2, mentions_only: true }, blockedCtx.execCtx)
    expect(blockedRes).toMatchObject({ ok: true, parked: false, blocked: true })
    expect(blockedCtx.concludeTurn).not.toHaveBeenCalled()

    await emitTurnStopping(alphaHandle, 1)
    expect(alphaHandle.steered).toHaveLength(1)

    await alphaHandle.tools
      .get('swarm')!
      .execute({ action: 'model', model: 'mock-backup' }, makeExecCtx(alphaHandle.agent).execCtx)

    const bypassedCtx = makeExecCtx(alphaHandle.agent)
    const bypassedRes = await alphaHandle.tools
      .get('swarm_wait')!
      .execute({ since: 0, mentions_only: true }, bypassedCtx.execCtx)
    expect(bypassedRes).toMatchObject({ ok: true, parked: true })
    expect(bypassedCtx.concludeTurn).toHaveBeenCalledTimes(1)

    const followupsBeforeWake = alphaHandle.followups.length
    await rootHandle.tools
      .get('post_message')!
      .execute(
        { to: ['@alpha'], text: '@alpha wake for turn-stopping bypass check' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await vi.waitFor(() => {
      expect(alphaHandle.followups.length).toBeGreaterThan(followupsBeforeWake)
      expect(orchestrator.board.member('alpha')?.status).toBe('working')
    })
    await emitTurnStopping(alphaHandle, 1)
    expect(alphaHandle.steered).toHaveLength(1)
    expect(orchestrator.board.member('alpha')?.status).toBe('waiting')
    emitTurnEnd(alphaHandle, 1)

    emitTurnStart(alphaHandle, 2)
    await emitTurnStopping(alphaHandle, 2)
    expect(alphaHandle.steered).toHaveLength(2)
  })

  it('injects head_hook at step 1 via agent/pre-step only on non-board-wake active turns and avoids duplicate Nudge on board-wake turns', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-prestep-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-prestep')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-prestep' as never,
      agent: rootHandle.agent,
      rawInput: 'verify pre-step head hook',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-prestep')!
    emitTurnStart(rootHandle, 1)

    const userMsg = createUserMessage({
      content: [{ type: 'text', text: '/swarmit verify pre-step head hook' }],
      source: { kind: 'user' },
    })
    const snapshotMsg = createUserMessage({
      content: [{ type: 'text', text: 'runtime snapshot' }],
      source: {
        kind: 'model-selection',
        form: 'snapshot',
        sections: [{ name: 'runtime', text: 'runtime snapshot' }],
      },
    })

    const step1Decision = await runPreStep(rootHandle, {
      turn: 1,
      step: 1,
      messages: [userMsg, snapshotMsg],
      downstream: {
        kind: 'enter',
        messages: [userMsg, snapshotMsg],
        startsRequestSeries: true,
      },
    })
    expect(step1Decision.kind).toBe('enter')
    if (step1Decision.kind !== 'enter') throw new Error('expected enter')
    expect(step1Decision.startsRequestSeries).toBe(true)
    expect(step1Decision.messages).toHaveLength(3)
    expect(step1Decision.messages[0]).toBe(userMsg)
    expect(step1Decision.messages[1]?.content).toEqual([
      {
        type: 'text',
        text: '[board] nothing has been posted yet. Wait for messages rather than looping.',
      },
    ])
    expect(step1Decision.messages[2]).toBe(snapshotMsg)

    const step2Decision = await runPreStep(rootHandle, {
      turn: 1,
      step: 2,
      messages: [userMsg],
    })
    expect(step2Decision).toEqual({ kind: 'enter', messages: [userMsg] })

    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'alpha', brief: 'work' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    await alphaHandle.tools
      .get('post_message')!
      .execute(
        { to: ['@coordinator'], text: '@coordinator update #2' },
        makeExecCtx(alphaHandle.agent).execCtx,
      )

    await vi.waitFor(
      () => {
        expect(rootHandle.followups.length).toBeGreaterThan(1)
      },
      { timeout: 2500 },
    )
    const wakeNotice = rootHandle.followups.at(-1)!
    expect(wakeNotice.source.kind).toBe('agy-swarm/board-wake')

    const nudgedBeforeWakePreStep = orchestrator.board.member('coordinator')!.last_nudged_seq
    emitTurnStart(rootHandle, 2)
    const wakePreStep = await runPreStep(rootHandle, {
      turn: 2,
      step: 1,
      messages: [wakeNotice],
    })
    expect(wakePreStep).toEqual({ kind: 'enter', messages: [wakeNotice] })
    expect(orchestrator.board.member('coordinator')!.last_nudged_seq).toBe(nudgedBeforeWakePreStep)

    const wakePreStepWithDownstreamSnapshot = await runPreStep(rootHandle, {
      turn: 2,
      step: 1,
      messages: [wakeNotice],
      downstream: {
        kind: 'enter',
        messages: [wakeNotice, snapshotMsg],
      },
    })
    expect(wakePreStepWithDownstreamSnapshot).toEqual({
      kind: 'enter',
      messages: [wakeNotice, snapshotMsg],
    })
    expect(orchestrator.board.member('coordinator')!.last_nudged_seq).toBe(nudgedBeforeWakePreStep)

    const wakePreStepWithIncomingSnapshot = await runPreStep(rootHandle, {
      turn: 2,
      step: 1,
      messages: [wakeNotice, snapshotMsg],
      downstream: {
        kind: 'enter',
        messages: [wakeNotice, snapshotMsg],
      },
    })
    expect(wakePreStepWithIncomingSnapshot).toEqual({
      kind: 'enter',
      messages: [wakeNotice, snapshotMsg],
    })
    expect(orchestrator.board.member('coordinator')!.last_nudged_seq).toBe(nudgedBeforeWakePreStep)
    emitTurnEnd(rootHandle, 2)

    await alphaHandle.tools
      .get('post_message')!
      .execute({ to: [], text: 'unaddressed update #3' }, makeExecCtx(alphaHandle.agent).execCtx)
    emitTurnStart(rootHandle, 3)

    const rejectedPreStep = await runPreStep(rootHandle, {
      turn: 3,
      step: 1,
      messages: [userMsg],
      downstream: { kind: 'reject' },
    })
    expect(rejectedPreStep).toEqual({ kind: 'reject' })
    expect(orchestrator.board.member('coordinator')!.last_nudged_seq).toBe(nudgedBeforeWakePreStep)

    const snapshotOnlyStep = await runPreStep(rootHandle, {
      turn: 3,
      step: 1,
      messages: [snapshotMsg],
    })
    expect(snapshotOnlyStep).toEqual({ kind: 'enter', messages: [snapshotMsg] })
    expect(orchestrator.board.member('coordinator')!.last_nudged_seq).toBe(nudgedBeforeWakePreStep)

    const userStep3 = await runPreStep(rootHandle, {
      turn: 3,
      step: 1,
      messages: [userMsg],
      downstream: {
        kind: 'enter',
        messages: [userMsg, snapshotMsg],
      },
    })
    expect(userStep3.kind).toBe('enter')
    if (userStep3.kind !== 'enter') throw new Error('expected enter')
    expect(userStep3.messages).toHaveLength(3)
    expect(userStep3.messages[0]).toBe(userMsg)
    expect(userStep3.messages[1]?.content).toEqual([
      {
        type: 'text',
        text: '[board] the latest message is #3 (you have read up to #1). Read anything you have missed, and wait for messages when you have nothing left to do.',
      },
    ])
    expect(userStep3.messages[2]).toBe(snapshotMsg)
    expect(orchestrator.board.member('coordinator')!.last_nudged_seq).toBe(3)
    expect(orchestrator.board.member('coordinator')!.last_read_seq).toBe(1)

    await rootHandle.tools
      .get('read_board')!
      .execute({ since: 1 }, makeExecCtx(rootHandle.agent).execCtx)
    await rootHandle.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] finished' }, makeExecCtx(rootHandle.agent).execCtx)
    emitTurnEnd(rootHandle, 3)

    emitTurnStart(rootHandle, 4)
    const postDoneStep = await runPreStep(rootHandle, {
      turn: 4,
      step: 1,
      messages: [userMsg],
    })
    expect(postDoneStep).toEqual({ kind: 'enter', messages: [userMsg] })
  })

  it('skips head_hook and nudge once for cold-start subagent activation relay turns', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-subagent-prestep-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-subagent-prestep')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-subagent-prestep' as never,
      agent: rootHandle.agent,
      rawInput: 'verify initial activation pre-step hook',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-subagent-prestep')!
    emitTurnStart(rootHandle, 1)
    for (const name of ['alpha', 'beta', 'gamma', 'delta'] as const) {
      await rootHandle.tools
        .get('swarm')!
        .execute(
          { action: 'add', name, brief: `${name} slice` },
          makeExecCtx(rootHandle.agent).execCtx,
        )
    }
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)

    emitTurnStart(rootHandle, 2)
    await rootHandle.tools
      .get('post_message')!
      .execute(
        { to: [], text: 'unaddressed update after worker spawns' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    const headBeforeWorkers = orchestrator.board.head

    const snapshotMsg = createUserMessage({
      content: [{ type: 'text', text: 'runtime snapshot' }],
      source: {
        kind: 'model-selection',
        form: 'snapshot',
        sections: [{ name: 'runtime', text: 'runtime snapshot' }],
      },
    })

    const alphaHandle = mock.agents.get(mock.activations[0]!.childId!)!
    const alphaNudgedBefore = orchestrator.board.member('alpha')!.last_nudged_seq
    expect(alphaNudgedBefore).toBeLessThan(headBeforeWorkers)
    const alphaRelayMsg = createUserMessage({
      content: [{ type: 'text', text: '@alpha alpha slice' }],
      source: {
        kind: 'agent-message',
        form: 'relay',
        senderSessionId: rootHandle.agent.id,
      },
    })

    emitTurnStart(alphaHandle, 1)
    expect(
      await runPreStep(alphaHandle, {
        turn: 1,
        step: 1,
        messages: [alphaRelayMsg],
        downstream: { kind: 'reject' },
      }),
    ).toEqual({ kind: 'reject' })
    expect(orchestrator.board.member('alpha')!.last_nudged_seq).toBe(alphaNudgedBefore)

    expect(
      await runPreStep(alphaHandle, {
        turn: 1,
        step: 1,
        messages: [snapshotMsg],
      }),
    ).toEqual({ kind: 'enter', messages: [snapshotMsg] })
    expect(orchestrator.board.member('alpha')!.last_nudged_seq).toBe(alphaNudgedBefore)

    expect(
      await runPreStep(alphaHandle, {
        turn: 1,
        step: 1,
        messages: [alphaRelayMsg],
        downstream: { kind: 'enter', messages: [alphaRelayMsg, snapshotMsg] },
      }),
    ).toEqual({ kind: 'enter', messages: [alphaRelayMsg, snapshotMsg] })
    expect(orchestrator.board.member('alpha')!.last_nudged_seq).toBe(alphaNudgedBefore)

    emitTurnEnd(alphaHandle, 1)
    emitTurnStart(alphaHandle, 2)
    const alphaUserMsg = createUserMessage({
      content: [{ type: 'text', text: 'follow-up user prompt' }],
      source: { kind: 'user' },
    })
    const alphaTurn2Step = await runPreStep(alphaHandle, {
      turn: 2,
      step: 1,
      messages: [alphaUserMsg],
    })
    expect(alphaTurn2Step.kind).toBe('enter')
    if (alphaTurn2Step.kind !== 'enter') throw new Error('expected enter')
    expect(alphaTurn2Step.messages).toHaveLength(2)
    expect(alphaTurn2Step.messages[0]).toBe(alphaUserMsg)
    expect(alphaTurn2Step.messages[1]?.content).toEqual([
      {
        type: 'text',
        text: `[board] the latest message is #${String(headBeforeWorkers)} (you have read up to #${String(orchestrator.board.member('alpha')!.last_read_seq)}). Read anything you have missed, and wait for messages when you have nothing left to do.`,
      },
    ])
    expect(orchestrator.board.member('alpha')!.last_nudged_seq).toBe(headBeforeWorkers)

    const betaHandle = mock.agents.get(mock.activations[1]!.childId!)!
    const betaNudgedBefore = orchestrator.board.member('beta')!.last_nudged_seq
    expect(betaNudgedBefore).toBeLessThan(headBeforeWorkers)
    const betaUserMsg = createUserMessage({
      content: [{ type: 'text', text: 'direct user prompt before relay' }],
      source: { kind: 'user' },
    })
    emitTurnStart(betaHandle, 1)
    const betaTurn1Step = await runPreStep(betaHandle, {
      turn: 1,
      step: 1,
      messages: [betaUserMsg],
    })
    expect(betaTurn1Step.kind).toBe('enter')
    if (betaTurn1Step.kind !== 'enter') throw new Error('expected enter')
    expect(betaTurn1Step.messages).toHaveLength(2)
    expect(betaTurn1Step.messages[0]).toBe(betaUserMsg)
    expect(betaTurn1Step.messages[1]?.content).toEqual([
      {
        type: 'text',
        text: `[board] the latest message is #${String(headBeforeWorkers)} (you have read up to #${String(orchestrator.board.member('beta')!.last_read_seq)}). Read anything you have missed, and wait for messages when you have nothing left to do.`,
      },
    ])
    expect(orchestrator.board.member('beta')!.last_nudged_seq).toBe(headBeforeWorkers)

    const gammaHandle = mock.agents.get(mock.activations[2]!.childId!)!
    const gammaRelayMsg = createUserMessage({
      content: [{ type: 'text', text: '@gamma gamma slice' }],
      source: {
        kind: 'agent-message',
        form: 'relay',
        senderSessionId: rootHandle.agent.id,
      },
    })
    const gammaExtraUserMsg = createUserMessage({
      content: [{ type: 'text', text: 'extra user prompt coalesced into turn 1' }],
      source: { kind: 'user' },
    })
    emitTurnStart(gammaHandle, 1)
    const gammaCoalescedStep = await runPreStep(gammaHandle, {
      turn: 1,
      step: 1,
      messages: [gammaRelayMsg, gammaExtraUserMsg],
    })
    expect(gammaCoalescedStep.kind).toBe('enter')
    if (gammaCoalescedStep.kind !== 'enter') throw new Error('expected enter')
    expect(gammaCoalescedStep.messages).toHaveLength(3)
    expect(gammaCoalescedStep.messages[2]?.content).toEqual([
      {
        type: 'text',
        text: `[board] the latest message is #${String(headBeforeWorkers)} (you have read up to #${String(orchestrator.board.member('gamma')!.last_read_seq)}). Read anything you have missed, and wait for messages when you have nothing left to do.`,
      },
    ])
    expect(orchestrator.board.member('gamma')!.last_nudged_seq).toBe(headBeforeWorkers)

    const deltaHandle = mock.agents.get(mock.activations[3]!.childId!)!
    emitTurnStart(deltaHandle, 1)
    emitTurnEnd(deltaHandle, 1)
    emitTurnStart(deltaHandle, 2)
    const deltaUserMsg = createUserMessage({
      content: [{ type: 'text', text: 'user prompt after skipped turn 1 pre-step' }],
      source: { kind: 'user' },
    })
    const deltaTurn2Step = await runPreStep(deltaHandle, {
      turn: 2,
      step: 1,
      messages: [deltaUserMsg],
    })
    expect(deltaTurn2Step.kind).toBe('enter')
    if (deltaTurn2Step.kind !== 'enter') throw new Error('expected enter')
    expect(deltaTurn2Step.messages).toHaveLength(2)
    expect(deltaTurn2Step.messages[1]?.content).toEqual([
      {
        type: 'text',
        text: `[board] the latest message is #${String(headBeforeWorkers)} (you have read up to #${String(orchestrator.board.member('delta')!.last_read_seq)}). Read anything you have missed, and wait for messages when you have nothing left to do.`,
      },
    ])
    expect(orchestrator.board.member('delta')!.last_nudged_seq).toBe(headBeforeWorkers)
  })

  it('parks without prompting the worker again after an intentional board-only post', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-unaddressed-hook-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-unaddressed-hook')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-unaddressed-hook' as never,
      agent: rootHandle.agent,
      rawInput: 'verify unaddressed post steer reason',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-unaddressed-hook')!
    emitTurnStart(rootHandle, 1)
    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'alpha', brief: 'answer the question' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    emitTurnStart(alphaHandle, 1)

    await alphaHandle.tools
      .get('read_board')!
      .execute({ since: 0 }, makeExecCtx(alphaHandle.agent).execCtx)
    const postRes = await alphaHandle.tools
      .get('post_message')!
      .execute(
        { to: [], text: 'Historical decision recorded without mention' },
        makeExecCtx(alphaHandle.agent).execCtx,
      )
    expect(postRes).toMatchObject({ ok: true, warnings: [] })
    await emitTurnStopping(alphaHandle, 1)
    expect(alphaHandle.steered).toHaveLength(0)
    expect(orchestrator.board.member('alpha')?.status).toBe('waiting')
  })

  it('delivers a one-shot non-board recovery notice after restart across step 1, finish, and reopen', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-recovery-hook-step1-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx1 = new Context()
    const mock1 = setupHookHarness(ctx1, ws)
    await ctx1.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx1.plugin(toolsPlugin)
    await ctx1.plugin(commandsPlugin)

    const root1 = mock1.createMockAgent('root-recovery-step1')
    await mock1.commands.get('swarmit')!.handler({
      commandId: 'cmd-rec-1' as never,
      agent: root1.agent,
      rawInput: 'build modules',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    emitTurnStart(root1, 1)
    const exec1 = makeExecCtx(root1.agent).execCtx
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-int', brief: 'stay working' }, exec1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-wait', brief: 'park waiting' }, exec1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-pause', brief: 'pause quota' }, exec1)
    await emitTurnStopping(root1, 1)
    emitTurnEnd(root1, 1)

    const orch1 = ctx1.agySwarm.getSwarm('root-recovery-step1')!
    const workerInt = mock1.agents.get(orch1.board.member('worker-int')!.dsh_session_id!)!
    emitTurnStart(workerInt, 1)

    const workerWait = mock1.agents.get(orch1.board.member('worker-wait')!.dsh_session_id!)!
    emitTurnStart(workerWait, 1)
    await workerWait.tools
      .get('read_board')!
      .execute({ since: 0 }, makeExecCtx(workerWait.agent).execCtx)
    await workerWait.tools
      .get('swarm_wait')!
      .execute({ since: orch1.board.head }, makeExecCtx(workerWait.agent).execCtx)
    await emitTurnStopping(workerWait, 1)
    emitTurnEnd(workerWait, 1)

    const workerPause = mock1.agents.get(orch1.board.member('worker-pause')!.dsh_session_id!)!
    emitTurnStart(workerPause, 1)
    for (const errListener of workerPause.requestErrorListeners) {
      await errListener(
        {
          agent: workerPause.agent,
          turn: 1,
          step: 1,
          provider: 'mock',
          failure: {
            code: 'RESOURCE_EXHAUSTED',
            status: 429,
            message: 'quota exhausted',
          } as unknown as LlmFailure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        async () => ({ kind: 'abort' }),
      )
    }
    expect(orch1.board.member('worker-pause')?.paused).toBe(true)

    const headBeforeRestart = orch1.board.head
    await ctx1.fiber.dispose()

    const ctx2 = new Context()
    contexts.push(ctx2)
    const mock2 = setupHookHarness(ctx2, ws)
    await ctx2.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx2.plugin(toolsPlugin)
    await ctx2.plugin(commandsPlugin)

    await ctx2.agents.resume({ resumeSessionId: 'root-recovery-step1' as SessionId })
    const root2 = mock2.agents.get('root-recovery-step1')!
    const orch2 = ctx2.agySwarm.getSwarm('root-recovery-step1')!
    expect(orch2.board.head).toBe(headBeforeRestart)

    emitTurnStart(root2, 2)
    const userMsg = createUserMessage({
      content: [{ type: 'text', text: 'check status' }],
      source: { kind: 'user' },
    })
    const step1 = await runPreStep(root2, { turn: 2, step: 1, messages: [userMsg] })
    expect(step1.kind).toBe('enter')
    if (step1.kind !== 'enter') throw new Error('expected enter')
    expect(step1.messages).toHaveLength(3)
    const noticeBlock = step1.messages[2]?.content[0]
    expect(noticeBlock).toMatchObject({ type: 'text' })
    const noticeText = noticeBlock?.type === 'text' ? noticeBlock.text : ''
    expect(noticeText).toContain('@worker-int')
    expect(noticeText).toContain('@worker-pause')
    expect(noticeText).toContain('@worker-wait')
    expect(step1.messages[2]?.source.kind).toBe('agy-swarm/head-hook')
    expect(orch2.board.head).toBe(headBeforeRestart)

    const step2 = await runPreStep(root2, { turn: 2, step: 2, messages: [] })
    expect(step2).toEqual({ kind: 'enter', messages: [] })

    await root2.tools.get('read_board')!.execute({ since: 0 }, makeExecCtx(root2.agent).execCtx)
    await root2.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] round 1 closed' }, makeExecCtx(root2.agent).execCtx)
    emitTurnEnd(root2, 2)

    await mock2.commands.get('swarmit')!.handler({
      commandId: 'cmd-rec-reopen' as never,
      agent: root2.agent,
      rawInput: 'round 2',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    emitTurnStart(root2, 3)
    const reopenedStep = await runPreStep(root2, { turn: 3, step: 1, messages: [userMsg] })
    expect(reopenedStep.kind).toBe('enter')
    if (reopenedStep.kind !== 'enter') throw new Error('expected enter')
    expect(reopenedStep.messages).toHaveLength(2)
  })

  it('delivers the one-shot recovery notice on mid-turn step > 1 unless pre-step is rejected', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-recovery-hook-midturn-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx1 = new Context()
    const mock1 = setupHookHarness(ctx1, ws)
    await ctx1.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx1.plugin(toolsPlugin)
    await ctx1.plugin(commandsPlugin)

    const root1 = mock1.createMockAgent('root-recovery-midturn')
    await mock1.commands.get('swarmit')!.handler({
      commandId: 'cmd-mid-1' as never,
      agent: root1.agent,
      rawInput: 'build midturn',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    emitTurnStart(root1, 1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'qa', brief: 'run qa' }, makeExecCtx(root1.agent).execCtx)
    await ctx1.fiber.dispose()

    const ctx2 = new Context()
    contexts.push(ctx2)
    const mock2 = setupHookHarness(ctx2, ws)
    await ctx2.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx2.plugin(toolsPlugin)
    await ctx2.plugin(commandsPlugin)

    const root2 = mock2.createMockAgent('root-recovery-midturn')
    root2.setStatus('running')
    await mock2.commands.get('swarmit')!.handler({
      commandId: 'cmd-mid-2' as never,
      agent: root2.agent,
      rawInput: 'continue',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rejectedMid = await runPreStep(root2, {
      turn: 9,
      step: 2,
      messages: [],
      downstream: { kind: 'reject' },
    })
    expect(rejectedMid).toEqual({ kind: 'reject' })

    const step2Empty = await runPreStep(root2, { turn: 9, step: 2, messages: [] })
    expect(step2Empty.kind).toBe('enter')
    if (step2Empty.kind !== 'enter') throw new Error('expected enter')
    expect(step2Empty.messages).toHaveLength(1)
    expect(step2Empty.messages[0]?.source.kind).toBe('agy-swarm/head-hook')
    const midBlock = step2Empty.messages[0]?.content[0]
    expect(midBlock?.type === 'text' ? midBlock.text : '').toContain('@qa')

    const step3Followup = await runPreStep(root2, {
      turn: 9,
      step: 3,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text: 'next step' }],
          source: { kind: 'user' },
        }),
      ],
    })
    expect(step3Followup.kind).toBe('enter')
    if (step3Followup.kind !== 'enter') throw new Error('expected enter')
    expect(step3Followup.messages).toHaveLength(1)
  })

  it('parks a working worker on turn/end interrupted and updates swarm projection state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-turn-interrupted-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-turn-interrupted')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-int-1' as never,
      agent: rootHandle.agent,
      rawInput: 'verify interrupted turn end',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-turn-interrupted')!
    emitTurnStart(rootHandle, 1)
    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'qa', brief: 'run suite' },
        makeExecCtx(rootHandle.agent).execCtx,
      )

    const qaHandle = mock.agents.get(mock.activations[0]!.childId!)!
    emitTurnStart(qaHandle, 1)
    expect(orchestrator.board.member('qa')?.status).toBe('working')

    const statesBefore = rootHandle.agent.session.snapshotEvents().length
    emitTurnEnd(qaHandle, 1, { kind: 'interrupted' })

    expect(orchestrator.board.member('qa')).toMatchObject({
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
    })
    expect(
      orchestrator.board.projectionSummary().members.find((m) => m.name === 'qa'),
    ).toMatchObject({
      state: 'waiting',
      status: 'waiting',
    })
    expect(rootHandle.agent.session.snapshotEvents().length).toBe(statesBefore)
  })

  it('ignores pre-swarm turn events when /swarmit activates on a running fresh root session', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-pre-swarm-running-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-pre-swarm-running')
    rootHandle.setStatus('running')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-pre-running' as never,
      agent: rootHandle.agent,
      rawInput: 'review README',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-pre-swarm-running')!
    expect(orchestrator.board.member('coordinator')).toMatchObject({
      status: 'waiting',
      boardToolsUnlocked: false,
    })
    expect(rootHandle.tools.has('post_message')).toBe(false)
    expect(rootHandle.tools.has('read_board')).toBe(false)
    expect(rootHandle.tools.has('swarm_wait')).toBe(false)

    emitStreamText(rootHandle, 1, 1, 'Ready.')
    for (const listener of rootHandle.sessionEventListeners) {
      listener(rootHandle.agent.session, {
        type: 'assistant/message',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'Ready.' }],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
        },
      })
    }

    const preSwarmMsg = createUserMessage({
      content: [{ type: 'text', text: 'Ready for a read-only review?' }],
      source: { kind: 'user' },
    })
    const preSwarmStep = await runPreStep(rootHandle, {
      turn: 1,
      step: 1,
      messages: [preSwarmMsg],
    })
    expect(preSwarmStep).toEqual({ kind: 'enter', messages: [preSwarmMsg] })

    await emitTurnStopping(rootHandle, 1)

    const downstreamOutcome = { kind: 'pass' }
    const nextMock = vi.fn(async () => downstreamOutcome)
    for (const errListener of rootHandle.requestErrorListeners) {
      const outcome = await errListener(
        {
          agent: rootHandle.agent,
          turn: 1,
          step: 1,
          provider: 'mock',
          failure: {
            code: 'RESOURCE_EXHAUSTED',
            status: 429,
            message: 'quota exhausted',
          } as unknown as LlmFailure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        nextMock,
      )
      expect(outcome).toBe(downstreamOutcome)
    }
    expect(nextMock).toHaveBeenCalledTimes(rootHandle.requestErrorListeners.length)

    emitTurnEnd(rootHandle, 1)

    expect(orchestrator.board.member('coordinator')?.status).toBe('waiting')
    expect(orchestrator.board.member('coordinator')?.paused).toBe(false)
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)
    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).not.toBe(true)
    expect(rootHandle.tools.has('post_message')).toBe(false)
    expect(rootHandle.tools.has('read_board')).toBe(false)
    expect(rootHandle.tools.has('swarm_wait')).toBe(false)

    emitTurnStart(rootHandle, 2)
    expect(orchestrator.board.member('coordinator')?.status).toBe('working')
    expect(rootHandle.tools.has('post_message')).toBe(false)
    expect(rootHandle.tools.has('read_board')).toBe(false)
    expect(rootHandle.tools.has('swarm_wait')).toBe(false)

    await emitTurnStopping(rootHandle, 2)
    emitTurnEnd(rootHandle, 2)

    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    expect(rootHandle.tools.has('post_message')).toBe(true)
    expect(rootHandle.tools.has('read_board')).toBe(true)
    expect(rootHandle.tools.has('swarm_wait')).toBe(true)
  })

  it('ignores a late pre-swarm turn/end on a fresh idle root session until the first swarm turn starts and ends', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-pre-swarm-idle-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-pre-swarm-idle')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-pre-idle' as never,
      agent: rootHandle.agent,
      rawInput: 'review README',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-pre-swarm-idle')!
    for (const listener of rootHandle.sessionEventListeners) {
      listener(rootHandle.agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'error', error: { code: 'LATE', message: 'pre-swarm' } } },
      })
    }
    emitTurnEnd(rootHandle, 1)
    await new Promise((resolve) => setTimeout(resolve, 15))

    expect(orchestrator.board.member('coordinator')?.status).toBe('waiting')
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)
    expect(rootHandle.tools.has('post_message')).toBe(false)

    emitTurnStart(rootHandle, 2)
    expect(orchestrator.board.member('coordinator')?.status).toBe('working')
    expect(rootHandle.tools.has('post_message')).toBe(false)

    await emitTurnStopping(rootHandle, 2)
    emitTurnEnd(rootHandle, 2)

    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    expect(rootHandle.tools.has('post_message')).toBe(true)
    expect(rootHandle.tools.has('read_board')).toBe(true)
    expect(rootHandle.tools.has('swarm_wait')).toBe(true)
  })

  it('stages coordinator suggest_prompt across Deferred Park and projects it when turn-stopping settles to parked', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-defer-suggest-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-defer-suggest')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-defer-suggest' as never,
      agent: rootHandle.agent,
      rawInput: 'work on slice',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-defer-suggest')!
    emitTurnStart(rootHandle, 1)
    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'alpha', brief: 'work' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)

    emitTurnStart(rootHandle, 2)
    await runPreStep(rootHandle, {
      turn: 2,
      step: 1,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text: 'Status?' }],
          source: { kind: 'user' },
        }),
      ],
    })

    const deferredCtx = makeExecCtx(rootHandle.agent)
    const deferredRes = await rootHandle.tools.get('swarm_wait')!.execute(
      {
        since: orchestrator.board.head,
        mentions_only: true,
        suggest_prompt: 'Ask @alpha to share benchmark numbers',
      },
      deferredCtx.execCtx,
    )
    expect(deferredRes).toMatchObject({ ok: true, parked: false, deferred: true })
    expect(orchestrator.board.projectionSummary().prompt_suggestion).toBeUndefined()

    emitStreamText(rootHandle, 2, 2, 'Alpha is running benchmarks now.')
    await emitTurnStopping(rootHandle, 2)
    emitTurnEnd(rootHandle, 2)

    expect(orchestrator.board.member('coordinator')?.status).toBe('waiting')
    expect(orchestrator.board.projectionSummary().prompt_suggestion).toMatchObject({
      text: 'Ask @alpha to share benchmark numbers',
      seq: orchestrator.board.head,
    })
    expect(typeof orchestrator.board.projectionSummary().prompt_suggestion?.updatedAt).toBe(
      'string',
    )

    const events = rootHandle.agent.session.snapshotEvents() as ReadonlyArray<{
      readonly type: string
    }>
    expect(events.filter((e) => e.type === 'plugin:agy-swarm/state')).toEqual([])
  })

  it('stamps wait_since, clears stale suggestions across turns, clears deferredSuggestPrompt on later explicit prompt, and guards settleTurn post-await', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-turn-suggest-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-turn-suggest')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-turn-suggest' as never,
      agent: rootHandle.agent,
      rawInput: 'harden turn suggestions',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-turn-suggest')!
    emitTurnStart(rootHandle, 1)
    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'alpha', brief: 'work' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!

    emitTurnStart(rootHandle, 2)
    await rootHandle.tools
      .get('read_board')!
      .execute({ since: 0 }, makeExecCtx(rootHandle.agent).execCtx)
    const readThroughSeq = orchestrator.board.member('coordinator')!.last_read_seq

    await alphaHandle.tools
      .get('post_message')!
      .execute(
        { to: [], text: 'FYI passive note without mention' },
        makeExecCtx(alphaHandle.agent).execCtx,
      )
    expect(orchestrator.board.head).toBeGreaterThan(readThroughSeq)

    const waitStampCtx = makeExecCtx(rootHandle.agent)
    const parkWithExplicit = await rootHandle.tools.get('swarm_wait')!.execute(
      {
        since: readThroughSeq,
        mentions_only: true,
        suggest_prompt: 'Inspect @alpha passive note',
      },
      waitStampCtx.execCtx,
    )
    expect(parkWithExplicit).toMatchObject({ ok: true, parked: true, since: readThroughSeq })
    expect(orchestrator.board.projectionSummary().prompt_suggestion).toMatchObject({
      text: 'Inspect @alpha passive note',
      seq: readThroughSeq,
    })

    await emitTurnStopping(rootHandle, 2)
    expect(orchestrator.board.projectionSummary().prompt_suggestion).toMatchObject({
      text: 'Inspect @alpha passive note',
      seq: readThroughSeq,
    })
    emitTurnEnd(rootHandle, 2)

    emitTurnStart(rootHandle, 3)
    await runPreStep(rootHandle, {
      turn: 3,
      step: 1,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text: 'Any updates?' }],
          source: { kind: 'user' },
        }),
      ],
    })
    await rootHandle.tools
      .get('read_board')!
      .execute({ since: readThroughSeq }, makeExecCtx(rootHandle.agent).execCtx)
    emitStreamText(rootHandle, 3, 1, 'Alpha is still running.')
    await emitTurnStopping(rootHandle, 3)
    emitTurnEnd(rootHandle, 3)
    expect(orchestrator.board.projectionSummary().prompt_suggestion).toBeUndefined()

    emitTurnStart(rootHandle, 4)
    await runPreStep(rootHandle, {
      turn: 4,
      step: 1,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text: 'Check again' }],
          source: { kind: 'user' },
        }),
      ],
    })
    await rootHandle.tools.get('swarm_wait')!.execute(
      {
        since: orchestrator.board.head,
        mentions_only: true,
        suggest_prompt: 'Old deferred prompt',
      },
      makeExecCtx(rootHandle.agent).execCtx,
    )
    emitStreamText(rootHandle, 4, 2, 'Sending update now.')
    await rootHandle.tools.get('swarm_wait')!.execute(
      {
        since: orchestrator.board.head,
        mentions_only: true,
        suggest_prompt: 'Fresh explicit prompt',
      },
      makeExecCtx(rootHandle.agent).execCtx,
    )
    await emitTurnStopping(rootHandle, 4)
    emitTurnEnd(rootHandle, 4)
    expect(orchestrator.board.projectionSummary().prompt_suggestion?.text).toBe(
      'Fresh explicit prompt',
    )

    emitTurnStart(rootHandle, 5)
    await rootHandle.tools
      .get('swarm_wait')!
      .execute(
        { since: orchestrator.board.head, mentions_only: true },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 5)
    emitTurnEnd(rootHandle, 5)
    expect(orchestrator.board.projectionSummary().prompt_suggestion).toBeUndefined()

    emitTurnStart(rootHandle, 6)
    await rootHandle.tools
      .get('post_message')!
      .execute(
        { to: [], text: '[done] Complete', suggest_prompt: 'Follow up after done' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    const settleAfterDone = await orchestrator.settleAfterTurn('coordinator')
    expect(settleAfterDone).toEqual({ action: 'none' })
    expect(orchestrator.board.projectionSummary().prompt_suggestion?.text).toBe(
      'Follow up after done',
    )
  })

  it('clears stale deferredSuggestPrompt when park_guard steers into a newer post without a new suggest_prompt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-stale-defer-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = setupHookHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootHandle = mock.createMockAgent('root-stale-defer')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-stale-defer' as never,
      agent: rootHandle.agent,
      rawInput: 'check deploy target',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-stale-defer')!
    emitTurnStart(rootHandle, 1)
    await rootHandle.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'alpha', brief: 'post blocker' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    await emitTurnStopping(rootHandle, 1)
    emitTurnEnd(rootHandle, 1)

    emitTurnStart(rootHandle, 2)
    await runPreStep(rootHandle, {
      turn: 2,
      step: 1,
      messages: [
        createUserMessage({
          content: [{ type: 'text', text: 'check deploy target' }],
          source: { kind: 'user' },
        }),
      ],
    })
    const deferSeq = orchestrator.board.head
    const deferredWait = await rootHandle.tools.get('swarm_wait')!.execute(
      {
        since: deferSeq,
        mentions_only: true,
        suggest_prompt: 'Check @alpha status',
      },
      makeExecCtx(rootHandle.agent).execCtx,
    )
    expect(deferredWait).toMatchObject({ ok: true, parked: false, deferred: true })

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    await alphaHandle.tools
      .get('post_message')!
      .execute(
        { to: ['@coordinator'], text: '@coordinator [blocked] Need deploy target approval' },
        makeExecCtx(alphaHandle.agent).execCtx,
      )

    emitStreamText(rootHandle, 2, 2, 'Waiting for alpha.')
    await emitTurnStopping(rootHandle, 2)
    expect(rootHandle.steered.length).toBeGreaterThan(0)

    await rootHandle.tools
      .get('read_board')!
      .execute({ since: deferSeq }, makeExecCtx(rootHandle.agent).execCtx)
    await rootHandle.tools
      .get('post_message')!
      .execute(
        { to: [], text: '[blocked] Waiting for user deploy target choice' },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    const parkAfterBlocker = await rootHandle.tools
      .get('swarm_wait')!
      .execute(
        { since: orchestrator.board.head, mentions_only: true },
        makeExecCtx(rootHandle.agent).execCtx,
      )
    expect(parkAfterBlocker).toMatchObject({ ok: true, parked: true })
    await emitTurnStopping(rootHandle, 2)
    emitTurnEnd(rootHandle, 2)

    expect(orchestrator.board.projectionSummary().prompt_suggestion).toBeUndefined()
  })
})
