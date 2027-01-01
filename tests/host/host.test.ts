import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { Dsh03CreateAgentOptions as CreateAgentOptions } from '@host/adapter/dsh-03'
import {
  CommandId,
  parseCommand,
  type CommandDefinition,
  type CommandInvocation,
} from '@deepseek-ai/dsh-commands'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import LlmRuntime, {
  createAssistantMessage,
  createUserMessage,
  LlmAdapter,
  ReasoningEffortId,
  type LlmFailure,
  type ToolCallId,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  checkSessionLog,
  SessionSeq,
  TOOL_NOT_STARTED,
  TOOL_OUTCOME_UNKNOWN,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { pluginRecordOf, Session } from '@deepseek-ai/dsh-session-store'
import { SubagentError, type SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition, ToolRestriction, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  createDsh03RuntimeProvider,
  provideDsh03Runtime,
  provideDsh03RuntimeProvider,
  provideDsh04Runtime,
} from '@fixtures/dsh-runtime'
import legacySession from '@fixtures/legacy-swarm/session.json'
import { mockLlm } from '@fixtures/llm'
import {
  SWARM_ACTION_NAMES,
  SWARM_CHANNEL_OPS,
  SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
  SWARM_TOOL_NAMES,
  SWARM_WORKSPACE_MODES,
  type StageSnapshot,
  type SwarmPromptVariant,
  type SwarmWorkspaceMode,
} from '@shared'
import * as commandsPlugin from '@host/commands'
import { DshAgentAdapter } from '@host/adapter'
import { Board } from '@host/board'
import * as hostPlugin from '@host'
import { SwarmOrchestrator, type SwarmAgentAdapter } from '@host/swarm'
import * as toolsPlugin from '@host/tools'

vi.mock(import('node:fs'), async (original) => {
  const fs = await original()
  return { ...fs, appendFileSync: vi.fn(fs.appendFileSync) }
})

const FIBER_STATE_ACTIVE = 2
const FIBER_STATE_DISPOSED = 4

function commitVolatileConfig(
  fork: {
    readonly ctx: {
      readonly fiber: { resolveConfig(raw: unknown): unknown; readonly effectiveConfig: unknown }
    }
  },
  next: hostPlugin.SwarmPluginConfigInput,
): void {
  const writeSymbol = Symbol.for('cosmokit.volatile.write')
  const candidate = fork.ctx.fiber.resolveConfig(next) as Record<
    string,
    { readonly get: () => unknown }
  >
  const current = fork.ctx.fiber.effectiveConfig as Record<
    string,
    Record<symbol, (value: unknown) => void>
  >
  for (const key of Object.keys(current)) {
    const writer = current[key]?.[writeSymbol]
    const nextRef = candidate[key]
    expect(typeof writer).toBe('function')
    expect(nextRef).toBeDefined()
    writer!(nextRef!.get())
  }
}

const HOST_GIT_ENV_OVERRIDES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
] as const

function readRuntimePromptText(
  agents: ReadonlyMap<string, MockAgentHandle>,
  sessionId: string | undefined,
): string {
  const raw =
    sessionId !== undefined
      ? agents.get(sessionId)?.promptSections.get('agy-swarm:runtime')?.text
      : undefined
  return typeof raw === 'string' ? raw : ''
}

async function runMockTurn(
  handle: MockAgentHandle,
  turn = 1,
  work?: () => Promise<unknown>,
): Promise<void> {
  for (const listener of handle.sessionEventListeners) {
    listener(handle.agent.session, { type: 'turn/start', data: { turn } })
  }
  if (work !== undefined) {
    await work()
  }
  for (const listener of handle.stopListeners) {
    await listener({ agent: handle.agent, turn, signal: new AbortController().signal })
  }
  for (const listener of handle.sessionEventListeners) {
    listener(handle.agent.session, {
      type: 'turn/end',
      data: { turn, reason: { kind: 'completed' } },
    })
  }
}

function expectAllocatedRoots(orchestrator: SwarmOrchestrator, names: readonly string[]): void {
  const root = orchestrator.workspaces.worktreeRoot
  const ids = names.map((name) => {
    const workspace = orchestrator.board.member(name)!.workspace!
    expect(workspace.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(workspace.path).toBe(join(root, workspace.id!))
    return workspace.id!
  })
  expect(existsSync(root) ? readdirSync(root).sort() : []).toEqual(ids.sort())
}

function initGitWorkspace(dir: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of HOST_GIT_ENV_OVERRIDES) {
    Reflect.deleteProperty(env, key)
  }
  const run = (args: readonly string[]) =>
    spawnSync('git', [...args], { cwd: dir, env, encoding: 'utf8' }).status
  expect(run(['init'])).toBe(0)
  expect(run(['config', 'user.email', 'test@example.com'])).toBe(0)
  expect(run(['config', 'user.name', 'Test User'])).toBe(0)
  writeFileSync(join(dir, 'tracked.txt'), 'v1\n', 'utf8')
  expect(run(['add', 'tracked.txt'])).toBe(0)
  expect(run(['commit', '-m', 'init'])).toBe(0)
}

function createInMemorySession(
  id: string,
  cwd: string,
  init: {
    readonly meta?: CreateAgentOptions['meta']
    readonly seed?: readonly SessionEvent[]
    readonly inheritedEventCount?: number
  } = {},
): Session {
  const events: SessionEvent[] = init.seed !== undefined ? [...init.seed] : []
  const header = Object.freeze({
    version: 4 as const,
    id: id as SessionId,
    createdAt: Date.now(),
    cwd: init.meta?.cwd ?? cwd,
    ...(init.meta?.parentSession !== undefined ? { parentSession: init.meta.parentSession } : {}),
    ...(init.meta?.isSeeded !== undefined ? { isSeeded: init.meta.isSeeded } : {}),
    ...(init.meta?.origin !== undefined ? { origin: init.meta.origin } : {}),
    ...(init.meta?.delegationDepth !== undefined
      ? { delegationDepth: init.meta.delegationDepth }
      : {}),
    ...(init.meta?.agentPreset !== undefined ? { agentPreset: init.meta.agentPreset } : {}),
  }) as SessionHeader

  const data = {
    header,
    inheritedEventCount: (init.inheritedEventCount ?? 0) as never,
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
  readonly setStatus: (status: 'idle' | 'running') => void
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

function createMockHarness(
  ctx: Context,
  workspaceDir: string,
  hooks: {
    runtimeLine?: '0.3' | '0.4'
    onListProviders?: () => void
    onAgentCreate?: (opts: CreateAgentOptions) => void
    onAgentResume?: (opts: {
      readonly resumeSessionId: string
      readonly setup?: (childCtx: Context, childAgent: Agent) => Promise<void> | void
    }) => Promise<void> | void
  } = {},
) {
  if (hooks.runtimeLine === '0.4') provideDsh04Runtime(ctx)
  else provideDsh03Runtime(ctx)
  const agents = new Map<string, MockAgentHandle>()
  const persistedHeaders = new Map<string, CreateAgentOptions['meta']>()
  const createdListeners: Array<
    (payload: { agent: Agent; source: 'startup' | 'resume' }) => Promise<void> | void
  > = []
  const disposedListeners: Array<(payload: { agent: Agent }) => void> = []
  const routes = new Map<string, ConnectionFetchRoute>()
  const commands = new Map<string, CommandDefinition>()
  const projections = new Map<string, ProjectionDefinition<'agySwarm', unknown>>()
  const activations: SubagentActivationSpec[] = []
  const agentCreates: CreateAgentOptions[] = []
  const agentResumes: Array<{ readonly resumeSessionId: string; readonly hasSetup: boolean }> = []
  const workingDirCalls: Array<{ sessionId: string; path: string }> = []
  const writableRoots: Array<{ sessionId: string; directory: string; disposed: boolean }> = []

  function createMockAgent(
    sessionId: string,
    options: AgentOptions = { provider: 'mock', model: 'mock-fast' },
    sessionInit: {
      readonly meta?: CreateAgentOptions['meta']
      readonly seed?: readonly SessionEvent[]
      readonly inheritedEventCount?: number
    } = {},
  ): MockAgentHandle {
    if (sessionInit.meta !== undefined) {
      persistedHeaders.set(sessionId, sessionInit.meta)
    }
    const session = createInMemorySession(sessionId, workspaceDir, sessionInit)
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
    let currentStatus: 'idle' | 'running' = 'idle'
    let currentSelection: ModelSelection = {
      provider: options.provider ?? 'mock',
      model: options.model ?? 'mock-fast',
      ...(options.reasoningEffort !== undefined
        ? { reasoningEffort: options.reasoningEffort }
        : {}),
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
        guard: vi.fn(() => () => undefined),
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
      get status() {
        return currentStatus
      },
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
      setStatus: (status) => {
        currentStatus = status
      },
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

  const workingDirectoryOf = (session: Session) =>
    workingDirCalls.findLast((call) => call.sessionId === session.id)?.path ??
    session.header.cwd ??
    workspaceDir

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
    ...(ctx.get('llm') === undefined ? { llm: mockLlm(hooks.onListProviders) } : {}),
    workingDirectory: {
      get: workingDirectoryOf,
      set: async (agent: Agent, path: string) => {
        workingDirCalls.push({ sessionId: agent.id, path })
        return path
      },
    },
    sandboxPolicy: {
      resolve: ({ session }: { session: Session }) => ({
        mode: 'workspace-write',
        workspaceRoot: workingDirectoryOf(session),
        additionalWritableRoots: writableRoots
          .filter((entry) => entry.sessionId === session.id && !entry.disposed)
          .map((entry) => entry.directory),
      }),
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
      list: () => [...agents.values()].map((handle) => handle.agent),
      create: async (opts: CreateAgentOptions) => {
        agentCreates.push(opts)
        hooks.onAgentCreate?.(opts)
        const handle = createMockAgent(
          opts.sessionId,
          opts.agentOptions ?? { provider: 'mock', model: 'mock-fast' },
          {
            ...(opts.meta !== undefined ? { meta: opts.meta } : {}),
            ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
            ...(opts.inheritedEventCount !== undefined
              ? { inheritedEventCount: Number(opts.inheritedEventCount) }
              : {}),
          },
        )
        try {
          await opts.setup?.(handle.agent.ctx, handle.agent)
          for (const listener of createdListeners) {
            await listener({ agent: handle.agent, source: 'startup' })
          }
        } catch (error) {
          agents.delete(opts.sessionId)
          throw error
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
        agentResumes.push({
          resumeSessionId: opts.resumeSessionId,
          hasSetup: typeof opts.setup === 'function',
        })
        await hooks.onAgentResume?.(opts)
        const existing = agents.get(opts.resumeSessionId)
        if (existing !== undefined) {
          return {
            agent: existing.agent,
            dispose: async () => {
              agents.delete(opts.resumeSessionId)
            },
          }
        }
        const header = persistedHeaders.get(opts.resumeSessionId)
        const handle = createMockAgent(
          opts.resumeSessionId,
          undefined,
          header !== undefined ? { meta: header } : {},
        )
        try {
          await opts.setup?.(handle.agent.ctx, handle.agent)
          for (const listener of createdListeners) {
            await listener({ agent: handle.agent, source: 'resume' })
          }
        } catch (error) {
          agents.delete(opts.resumeSessionId)
          throw error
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
        const parentDepth = Math.max(
          spec.parent.session.header.delegationDepth ?? 0,
          (spec.parent.options as { readonly subagentDepth?: number }).subagentDepth ?? 0,
        )
        const childDepth = parentDepth + 1
        const agentPresetsSvc = ctx.reflect.get('agentPresets') as
          | {
              readonly composedPreset?: (c: Context) => string | undefined
              readonly mount?: (c: Context, id?: string) => Promise<unknown>
              readonly composeFrom?: (c: Context, p: Context) => string | undefined
            }
          | undefined
        const resolvedPreset =
          spec.agentPreset ?? agentPresetsSvc?.composedPreset?.(spec.parent.ctx)
        const handle = createMockAgent(
          id,
          { ...spec.agentOptions, subagentDepth: childDepth } as AgentOptions,
          {
            meta: {
              parentSession: spec.parent.id,
              isSeeded: spec.provider === 'fork',
              origin: 'subagent',
              delegationDepth: childDepth,
              ...(resolvedPreset !== undefined ? { agentPreset: resolvedPreset } : {}),
            },
          },
        )
        if (agentPresetsSvc !== undefined) {
          if (spec.agentPreset !== undefined && typeof agentPresetsSvc.mount === 'function') {
            await agentPresetsSvc.mount(handle.agent.ctx, spec.agentPreset)
          } else if (typeof agentPresetsSvc.composeFrom === 'function') {
            agentPresetsSvc.composeFrom(handle.agent.ctx, spec.parent.ctx)
          }
        }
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
      const fn = listener as (typeof createdListeners)[number]
      createdListeners.push(fn)
      return () => {
        const idx = createdListeners.indexOf(fn)
        if (idx >= 0) createdListeners.splice(idx, 1)
      }
    }
    if (event === 'agent/disposed') {
      const fn = listener as (typeof disposedListeners)[number]
      disposedListeners.push(fn)
      return () => {
        const idx = disposedListeners.indexOf(fn)
        if (idx >= 0) disposedListeners.splice(idx, 1)
      }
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
    agentResumes,
    persistedHeaders,
    workingDirCalls,
    writableRoots,
    createMockAgent,
    emitAgentCreated: async (agent: Agent, source: 'startup' | 'resume') => {
      for (const listener of [...createdListeners]) {
        await listener({ agent, source })
      }
    },
    emitAgentDisposed: (agent: Agent) => {
      for (const listener of [...disposedListeners]) {
        listener({ agent })
      }
    },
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

  describe('provider-scoped model selection', () => {
    const gateway = 'magpie-gateway'
    const responses = 'magpie-responses'
    const active = {
      provider: gateway,
      model: 'group/cli-pool',
      reasoningEffort: ReasoningEffortId('high'),
    }
    const other = { provider: responses, model: 'opencode-go/muse-ember-1.1' }
    const shared = 'shared/alpha'

    async function setupRoutes(
      options: { collision?: boolean; allowed?: () => readonly ModelSelection[] | undefined } = {},
    ) {
      const root = mkdtempSync(join(tmpdir(), 'swarmbeat-routes-'))
      dirs.push(root)
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(LlmRuntime)
      const catalog = new Map([
        [
          gateway,
          [active.model, 'workbuddy/glm-5.4', 'vendor/team/large', 'group/special', shared],
        ],
        [responses, [other.model, shared]],
      ])
      if (options.collision) catalog.set('group', ['cli-pool', 'special'])
      const list = vi.fn(async (provider: string) =>
        (catalog.get(provider) ?? []).map((id) => ({ provider, id, name: id })),
      )
      const resolve = vi.fn(async (provider: string, id: string) => {
        if (!catalog.get(provider)?.includes(id)) throw new Error('unavailable route')
        return {
          provider,
          id,
          name: id,
          reasoning: { efforts: [{ id: active.reasoningEffort, name: 'High' }] },
        }
      })
      class TestAdapter extends LlmAdapter {
        override listModels = list
        override resolveModel = resolve
        override stream(): never {
          throw new Error('model discovery must not start a request')
        }
      }
      ctx.llm.registerAdapter([...catalog.keys()], new TestAdapter())
      if (options.allowed) ctx.provide('subagentModelSelection', { allowedRoutes: options.allowed })
      const mock = createMockHarness(ctx, root)
      const profileDir = join(root, 'profiles', 'default')
      mkdirSync(profileDir, { recursive: true })
      ctx.provide('profileContext', { home: root, dir: profileDir })
      ctx.provide('sessions', { flush: async () => true })
      ctx.provide('sessionPersistence', {
        open: async (id: string) => ({
          header: { id, createdAt: mock.agents.get(id)?.agent.session.header.createdAt ?? 0 },
          close: async () => undefined,
        }),
      })
      const cfg = {
        enabled: true,
        dataDir: join(root, 'data'),
        defaultWorkspaceMode: 'inherit' as const,
        maxLiveWorkers: 12,
      }
      await ctx.plugin(hostPlugin, cfg)
      await ctx.plugin(toolsPlugin)
      await ctx.plugin(commandsPlugin)
      const caller = mock.createMockAgent('route-root', active)
      const setExecutor = async (patch: {
        readonly executorProvider?: string
        readonly executorModel?: string
        readonly executorEffort?: string
      }) => {
        const route = mock.routes.get('/api/agy-swarm/executor')!
        const cur = (await (
          await route.fetch(
            new Request('http://localhost/api/agy-swarm/executor?sessionId=route-root'),
          )
        ).json()) as {
          readonly provider: string
          readonly model: string
          readonly effort: string
          readonly rev: number
          readonly createdAt: number
        }
        return route.fetch(
          new Request('http://localhost/api/agy-swarm/executor', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: 'route-root',
              provider: patch.executorProvider ?? cur.provider,
              model: patch.executorModel ?? cur.model,
              effort: patch.executorEffort ?? cur.effort,
              createdAt: cur.createdAt,
              rev: cur.rev,
            }),
          }),
        )
      }
      const signal = new AbortController().signal
      const start = await mock.commands.get('swarmit')!.handler({
        commandId: CommandId('route-start'),
        agent: caller.agent,
        rawInput: 'check model routing',
        signal,
        attachments: [],
      } as CommandInvocation)
      expect(start.kind).toBe('success')
      const board = ctx.agySwarm.getSwarm(caller.agent.id)!.board
      const run = (input: Record<string, unknown>, handle = caller) =>
        handle.tools.get('swarm')!.execute(input, {
          agent: handle.agent,
          signal,
          concludeTurn: vi.fn(),
        } as unknown as ToolRunContext)
      const add = (name: string, input: Record<string, unknown> = {}, handle = caller) =>
        run({ action: 'add', name, brief: 'check the route', ...input }, handle)
      return { caller, mock, board, list, resolve, run, add, setExecutor }
    }

    it('passes raw IDs and effort intact for implicit adds and rejects provider or model arguments on add', async () => {
      const { add, mock, list, board, caller } = await setupRoutes()
      expect(await add('inherit')).toMatchObject({ ok: true })
      expect(mock.activations.at(-1)).toMatchObject({ provider: 'spawn', agentOptions: active })
      expect(board.member('inherit')?.model).toBe(active.model)
      expect(list).not.toHaveBeenCalled()
      for (const input of [
        { model: active.model },
        { provider: gateway, model: active.model },
        { model: gateway + '/' + active.model },
        { provider: gateway },
      ]) {
        expect(await add('rejected', input)).toMatchObject({ ok: false, code: 'invalid_request' })
      }
      expect(mock.activations).toHaveLength(1)
      expect(board.member('rejected')).toBeNull()
      expect(caller.tools.get('swarm')?.parameters).toHaveProperty('properties.provider')
    })

    it('preserves same-ID providers and rejects ambiguous, partial and invalid model switch input', async () => {
      const { run, add, mock, board, setExecutor } = await setupRoutes({ collision: true })
      expect(await run({ action: 'models' })).toHaveProperty(
        'models',
        expect.arrayContaining([
          expect.objectContaining({ id: shared, provider: gateway }),
          expect.objectContaining({ id: shared, provider: responses }),
          expect.objectContaining({ id: other.model, provider: responses }),
        ]),
      )
      expect(await add('peer')).toMatchObject({ ok: true })
      const peer = mock.agents.get(mock.activations[0]!.childId!)!
      await runMockTurn(peer)
      for (const input of [
        { model: shared },
        { model: 'group/special' },
        { model: 'workbuddy' },
        { model: 'cli-pool-suffix' },
        { model: 'team/large' },
        { provider: gateway },
        { provider: ' ', model: active.model },
        { provider: 'absent', model: active.model },
        { provider: gateway, model: other.model },
      ]) {
        await expect(run({ action: 'model', name: 'peer', ...input })).rejects.toThrow()
      }
      expect(peer.agent.model.current()).toEqual(active)
      for (const [input, selection] of [
        [
          { provider: responses, model: shared },
          { provider: responses, model: shared },
        ],
        [{ model: 'vendor/team/large' }, { provider: gateway, model: 'vendor/team/large' }],
        [{ model: responses + '/' + other.model }, other],
        [
          { provider: 'group', model: 'cli-pool' },
          { provider: 'group', model: 'cli-pool' },
        ],
      ] as const) {
        expect(await run({ action: 'model', name: 'peer', ...input })).toMatchObject({ ok: true })
        expect(peer.agent.model.current()).toEqual(selection)
      }
      expect(
        (await setExecutor({ executorProvider: 'group', executorModel: 'cli-pool' })).status,
      ).toBe(200)
      expect(await add('group-added')).toMatchObject({ ok: true })
      expect(mock.activations.at(-1)?.agentOptions).toEqual({
        provider: 'group',
        model: 'cli-pool',
      })
      expect(board.member('group-added')?.model).toBe('cli-pool')
    })

    it('follows the live Root across stale Board values and snapshots a batch before the first await', async () => {
      const { caller, add, mock, board, resolve } = await setupRoutes()
      caller.agent.model.select(other)
      expect(board.member('coordinator')?.model).toBe(active.model)
      resolve.mockImplementationOnce(async (provider, id) => {
        caller.agent.model.select({ ...other, reasoningEffort: active.reasoningEffort })
        return {
          provider,
          id,
          name: id,
          reasoning: { efforts: [{ id: active.reasoningEffort, name: 'High' }] },
        }
      })
      expect(await add('pool', { n: 2 })).toMatchObject({ ok: true })
      expect(mock.activations.map((entry) => entry.agentOptions)).toStrictEqual([
        { ...other, reasoningEffort: undefined },
        { ...other, reasoningEffort: undefined },
      ])
      const member = mock.agents.get(mock.activations[0]!.childId!)!
      caller.agent.model.select(active)
      expect(await add('helper', {}, member)).toMatchObject({ ok: true })
      expect(mock.activations.at(-1)?.agentOptions).toEqual(active)
    })

    it('selects the Root or configured Executor provider on a fork without rewriting the inherited header', async () => {
      const { add, mock, caller, board, setExecutor } = await setupRoutes()
      const source = caller.agent.session
      source.append('request/header', { header: { config: active }, reason: 'initial' })
      source.append('turn/start', { turn: 1 })
      source.append(
        'user/message',
        createUserMessage({ content: [{ type: 'text', text: 'check' }], source: { kind: 'user' } }),
        { surfaceOp: 'append' },
      )
      source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const history = source.snapshotEvents()
      for (const [name, cfgPatch, expected] of [
        ['inherited', { executorProvider: '', executorModel: '' }, active],
        ['alternate', { executorProvider: other.provider, executorModel: other.model }, other],
      ] as const) {
        expect((await setExecutor(cfgPatch)).status).toBe(200)
        expect(await add(name, { fork: 'coordinator' })).toMatchObject({ ok: true })
        const create = mock.agentCreates.at(-1)!
        const child = mock.agents.get(create.sessionId)!
        expect(create.agentOptions).toMatchObject(expected)
        expect(create.seed).toEqual(history)
        expect(child.modelSelections).toEqual([expected])
        expect(child.agent.model.current()).toEqual(expected)
        expect(board.member(name)?.model).toBe(expected.model)
      }
      expect(mock.activations).toHaveLength(0)
      expect(caller.agent.model.current()).toEqual(active)
      expect(caller.modelSelections).toHaveLength(0)
      expect(source.snapshotEvents().slice(0, history.length)).toEqual(history)
    })

    it('isolates discovery errors, validates routes before posting and never invents a provider', async () => {
      const { add, run, mock, board, caller, list, resolve, setExecutor } = await setupRoutes()
      expect(
        (await setExecutor({ executorProvider: responses, executorModel: other.model })).status,
      ).toBe(200)
      list.mockImplementation(async (provider) => {
        if (provider === responses) throw new Error('catalog offline')
        return [{ provider, id: 'workbuddy/glm-5.4', name: 'Work' }]
      })
      expect(await run({ action: 'models' })).toMatchObject({
        models: [
          { id: 'workbuddy/glm-5.4', provider: gateway, display_name: 'Work' },
          { id: active.model, provider: gateway },
        ],
        unavailable_providers: [responses],
      })
      expect(await add('offline')).toMatchObject({
        ok: false,
        code: 'invalid_request',
      })
      expect(
        (await setExecutor({ executorProvider: responses, executorModel: other.model })).status,
      ).toBe(503)
      expect((await setExecutor({ executorProvider: '', executorModel: '' })).status).toBe(200)
      resolve.mockRejectedValueOnce(new Error('route offline'))
      expect(await add('invalid')).toMatchObject({ ok: false, code: 'invalid_request' })
      const missing = vi.spyOn(caller.agent.model, 'current').mockReturnValue(undefined)
      expect(await add('missing')).toMatchObject({ ok: false, code: 'invalid_request' })
      missing.mockRestore()
      expect(mock.activations).toHaveLength(0)
      expect(board.head).toBe(0)
      list.mockClear()
      expect(
        (await setExecutor({ executorProvider: gateway, executorModel: 'workbuddy/glm-5.4' }))
          .status,
      ).toBe(200)
      list.mockClear()
      expect(await add('available')).toMatchObject({ ok: true })
      expect(list.mock.calls).toEqual([[gateway]])
      expect((await setExecutor({ executorProvider: '', executorModel: '' })).status).toBe(200)
      expect(await add('inherited')).toMatchObject({ ok: true })
      expect(mock.activations.at(-1)?.agentOptions).toEqual(active)
    })

    it('honours live host restrictions for model-facing routes and active allowlists without blocking inheritance or disabled-policy settings', async () => {
      const allowed = vi.fn<() => ModelSelection[] | undefined>(() => [other])
      const { run, add, mock, setExecutor } = await setupRoutes({ allowed })
      expect(await run({ action: 'models' })).toMatchObject({
        models: [
          { provider: responses, id: other.model },
          { provider: gateway, id: active.model },
        ],
      })
      expect(
        (await setExecutor({ executorProvider: other.provider, executorModel: other.model }))
          .status,
      ).toBe(200)
      expect(await add('allowed')).toMatchObject({ ok: true })
      allowed.mockReturnValue([])
      expect(await add('denied-empty')).toMatchObject({ ok: false, code: 'invalid_request' })
      allowed.mockReturnValue(undefined)
      expect(await run({ action: 'models' })).toMatchObject({
        models: [{ provider: gateway, id: active.model }],
      })
      expect(await add('settings-ok')).toMatchObject({ ok: true })
      expect((await setExecutor({ executorProvider: '', executorModel: '' })).status).toBe(200)
      expect(await add('inherited')).toMatchObject({ ok: true })
      expect(mock.activations.at(-1)?.agentOptions).toEqual(active)
      const inherited = mock.agents.get(mock.activations.at(-1)!.childId!)!
      await runMockTurn(inherited)
      await expect(run({ action: 'model', name: 'inherited', ...other })).rejects.toThrow(
        /Unknown model/,
      )
    })

    it('fails closed on unreadable child settings while allowing inheritance and coordinator self-selection', async () => {
      let failAllowed = false
      const { run, add, list, mock, caller, board, setExecutor } = await setupRoutes({
        allowed: () => {
          if (failAllowed) throw new Error('invalid settings')
          return [other]
        },
      })
      expect(
        (await setExecutor({ executorProvider: other.provider, executorModel: other.model }))
          .status,
      ).toBe(200)
      failAllowed = true
      list.mockClear()
      expect(
        (await setExecutor({ executorProvider: other.provider, executorModel: other.model }))
          .status,
      ).toBe(503)
      const blocked = (await add('blocked')) as {
        readonly ok: boolean
        readonly code?: string
        readonly reason?: string
      }
      expect(blocked).toMatchObject({ ok: false, code: 'invalid_request' })
      expect(blocked.reason).not.toContain('invalid settings')
      expect(board.head).toBe(0)
      expect((await setExecutor({ executorProvider: '', executorModel: '' })).status).toBe(200)
      expect(await add('peer')).toMatchObject({ ok: true })
      const peer = mock.agents.get(mock.activations[0]!.childId!)!
      await runMockTurn(peer)
      await expect(run({ action: 'model', name: 'peer', ...other })).rejects.toThrow(
        'invalid settings',
      )
      expect(peer.agent.model.current()).toEqual(active)
      expect(list).not.toHaveBeenCalled()
      expect(await run({ action: 'model', ...other })).toMatchObject({ ok: true })
      expect(caller.agent.model.current()).toEqual(other)
      expect(list.mock.calls).toEqual([[responses]])
    })

    it('keeps a worker on its original model if it starts a turn during discovery', async () => {
      const { run, add, mock, board, list } = await setupRoutes()
      expect(await add('peer')).toMatchObject({ ok: true })
      const peer = mock.agents.get(mock.activations[0]!.childId!)!
      await runMockTurn(peer)
      const notices = peer.followups.length
      list.mockImplementationOnce(async (provider) => {
        board.transitionMember('peer', { type: 'start_turn' })
        return [{ provider, id: other.model, name: 'Other' }]
      })
      await expect(run({ action: 'model', name: 'peer', ...other })).rejects.toThrow(/mid-turn/)
      expect(peer.agent.model.current()).toEqual(active)
      expect(board.member('peer')).toMatchObject({ model: active.model, status: 'working' })
      expect(peer.followups).toHaveLength(notices)
    })

    it('switches the target to the caller route, retaining the caller effort and publishing only applied choices', async () => {
      const { run, add, mock, caller, board, setExecutor } = await setupRoutes()
      expect(
        (await setExecutor({ executorProvider: other.provider, executorModel: other.model }))
          .status,
      ).toBe(200)
      expect(await add('peer')).toMatchObject({ ok: true })
      expect((await setExecutor({ executorProvider: '', executorModel: '' })).status).toBe(200)
      const peer = mock.agents.get(mock.activations[0]!.childId!)!
      await runMockTurn(peer)
      expect(await run({ action: 'model', name: 'peer' })).toMatchObject({
        ok: true,
        model: active.model,
      })
      expect(peer.agent.model.current()).toEqual(active)
      expect(await run({ action: 'model', ...other })).toMatchObject({
        ok: true,
        model: other.model,
      })
      expect(caller.agent.model.current()).toEqual(other)
      const notices = caller.injected.length
      const fail = vi.spyOn(caller.agent.model, 'select')
      fail.mockImplementation(() => {
        throw new Error('write failed')
      })
      await expect(run({ action: 'model', model: active.model })).rejects.toThrow('write failed')
      fail.mockImplementation(() => {})
      await expect(run({ action: 'model', model: active.model })).rejects.toThrow(/not applied/)
      expect(board.member('coordinator')).toMatchObject({
        model: other.model,
        desired_model: other.model,
        applied_model: other.model,
      })
      expect(caller.injected).toHaveLength(notices)
      fail.mockRestore()
    })
  })

  it('validates volatile plugin config through Schemastery, unwraps volatile and plain configs, and mounts cleanly on Cordis', async () => {
    expectTypeOf<hostPlugin.SwarmPluginConfig>().toEqualTypeOf<{
      readonly enabled: boolean
      readonly dataDir: string
      readonly maxLiveWorkers: number
      readonly defaultWorkspaceMode: SwarmWorkspaceMode
      readonly channels: boolean
      readonly variant: SwarmPromptVariant
    }>()

    const dict = hostPlugin.Config.dict ?? {}
    for (const key of [
      'enabled',
      'dataDir',
      'maxLiveWorkers',
      'defaultWorkspaceMode',
      'channels',
      'variant',
    ] as const) {
      const field = dict[key]
      expect(field, `missing schema field ${key}`).toBeDefined()
      expect(field?.meta.volatile, `${key} should be volatile`).toBe(true)
      expect(
        typeof field?.meta.description === 'string' && field.meta.description.trim().length > 0,
        `${key} should have an English description`,
      ).toBe(true)
    }
    expect(dict['maxLiveWorkers']?.meta.min).toBe(1)
    expect(dict['maxLiveWorkers']?.meta.max).toBe(32)
    expect(dict['maxLiveWorkers']?.meta.default).toBe(8)

    const resolved = hostPlugin.Config({})
    expect(resolved.enabled.get()).toBe(true)
    expect(resolved.dataDir.get()).toBe('.swarm-data')
    expect(resolved.maxLiveWorkers.get()).toBe(8)
    expect(resolved.defaultWorkspaceMode.get()).toBe('inherit')
    expect(resolved.channels.get()).toBe(true)
    expect(resolved.variant.get()).toBe('base')

    const plainResolved = hostPlugin.readSwarmPluginConfig(resolved)
    expect(plainResolved).toEqual({
      enabled: true,
      dataDir: '.swarm-data',
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })
    expect(hostPlugin.readSwarmPluginConfig(plainResolved)).toEqual(plainResolved)
    expect(hostPlugin.Config({ channels: false }).channels.get()).toBe(false)
    expect(hostPlugin.Config({ variant: 'coordination' }).variant.get()).toBe('coordination')
    expect(hostPlugin.Config({ variant: 'sizing' }).variant.get()).toBe('sizing')
    expect(() => hostPlugin.Config({ maxLiveWorkers: 0 })).toThrow()
    expect(() => hostPlugin.Config({ maxLiveWorkers: 33 })).toThrow()
    expect(() => hostPlugin.Config({ maxLiveWorkers: 3.5 })).toThrow()
    expect(() => hostPlugin.Config({ variant: 'invalid' as never })).toThrow()

    const ctx = new Context()
    contexts.push(ctx)
    provideDsh03Runtime(ctx)
    const fork = await ctx.plugin(hostPlugin, plainResolved)
    expect(fork.state).toBe(FIBER_STATE_ACTIVE)
    await fork.dispose()
    expect(fork.state).toBe(FIBER_STATE_DISPOSED)

    const directRoot = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-direct-plain-'))
    dirs.push(directRoot)
    const directCtx = new Context()
    contexts.push(directCtx)
    const directMock = createMockHarness(directCtx, directRoot)
    provideDsh03RuntimeProvider(directCtx)
    const directService = new hostPlugin.AgySwarmService(directCtx, {
      enabled: true,
      dataDir: join(directRoot, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'share',
      channels: false,
      variant: 'coordination',
    })
    const directSession = directMock.createMockAgent('sess-direct-plain')
    const activated = await directService.activateForAgent(directSession.agent, 'run direct')
    expect(activated.orchestrator.maxLiveWorkers).toBe(4)
    expect(activated.orchestrator.defaultWorkspaceMode).toBe('share')
    expect(activated.orchestrator.channelsEnabled).toBe(false)
    expect(activated.orchestrator.variant).toBe('coordination')
    expect(
      hostPlugin.resolveSwarmRootDir(
        {
          enabled: true,
          dataDir: join(directRoot, 'custom-dir'),
          maxLiveWorkers: 8,
          defaultWorkspaceMode: 'inherit',
          channels: true,
          variant: 'base',
        },
        'sess-direct-plain',
      ),
    ).toBe(join(directRoot, 'custom-dir', 'sess-direct-plain'))
    expect(hostPlugin.resolveSwarmRootDir(resolved, 'sess-direct-plain')).toBe(
      hostPlugin.resolveSwarmRootDir(plainResolved, 'sess-direct-plain'),
    )
  })

  it('excludes rate-limiter flags and bypass options from SwarmPluginConfigSchema', () => {
    const schemaKeys = Object.keys(hostPlugin.Config.dict ?? {})
    expect(schemaKeys.some((key) => /rate|throttle|bypass/i.test(key))).toBe(false)

    const resolved = hostPlugin.Config({})
    expect(Object.keys(resolved).some((key) => /rate|throttle|bypass/i.test(key))).toBe(false)

    type ForbiddenRateConfigKey = Extract<
      keyof hostPlugin.SwarmPluginConfig,
      'rateLimiter' | 'rateLimit' | 'ratePerSecond' | 'rateCapacity' | 'disableRateLimiter'
    >
    expectTypeOf<ForbiddenRateConfigKey>().toBeNever()
  })

  it('declares inject contracts for tools and commands plugins', () => {
    expect(toolsPlugin.name).toBe('swarmbeat-tools')
    expect(toolsPlugin.inject).toEqual(['tools'])
    expect(commandsPlugin.name).toBe('swarmbeat-commands')
    expect(commandsPlugin.inject).toEqual(['commands'])
  })

  it('keeps non-swarm sessions isolated, registers only /swarmit, and leaves /beat unregistered', async () => {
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

    expect([...mock.commands.keys()]).toEqual(['swarmit', 'tell'])
    expect(mock.commands.get('swarmit')?.description).toBe(
      'Start or reopen SwarmBeat in the root session',
    )
    expect(mock.commands.get('swarmit')?.input).toEqual({ hint: '[goal | settings]' })
    for (const line of [
      'explain /swarmit flow',
      '/swarmit-v2',
      '/swarmits',
      '/beat',
      '/beat ship feature cleanly',
      'explain /beat flow',
      '/beatles',
      '/beat-v2',
      '/agy-swarm',
    ]) {
      expect(mock.commands.has(parseCommand(line)?.name ?? '')).toBe(false)
    }

    const bareSession = mock.createMockAgent('bare-root')
    for (const emptyInput of ['', '  '] as const) {
      const bareResult = await mock.commands.get('swarmit')!.handler({
        commandId: 'cmd-empty-swarmit' as never,
        agent: bareSession.agent,
        rawInput: emptyInput,
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)
      expect(bareResult.kind).toBe('success')
      expect(bareResult.text).toContain('/swarmit [goal]')
      expect(bareResult.text).not.toMatch(/deprecated/i)
      expect(bareResult.text).not.toContain('/beat')
      expect(bareSession.followups).toHaveLength(0)
    }

    const input = parseCommand('/swarmit ship feature cleanly ')!
    const cmd = mock.commands.get(input.name)
    expect(cmd).toBeDefined()
    const cmdResult = await cmd!.handler({
      commandId: 'cmd-1' as never,
      agent: rootSession.agent,
      rawInput: input.rawInput,
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(cmdResult.kind).toBe('success')
    expect(rootSession.followups).toMatchObject([
      {
        source: { kind: 'user' },
        content: [{ type: 'text', text: '/swarmit ship feature cleanly' }],
      },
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
    expect(records.some((r) => r?.type === 'plugin:agy-swarm/state')).toBe(false)

    const agyProjection = mock.projections.get('agySwarm')
    const activationProjection = mock.projections.get('agySwarmActivation')
    expect(agyProjection).toBeDefined()
    expect(activationProjection).toBeDefined()
    expect(agyProjection?.wire?.summary).toBe(false)
    expect(activationProjection?.wire?.summary).not.toBe(false)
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
    expect(swarmTool.parameters).not.toHaveProperty('properties.summary')
    expect(swarmTool.parameters).not.toHaveProperty(
      'properties.action.enum',
      expect.arrayContaining(['finish']),
    )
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
    expect(statusPayload['note']).toBeUndefined()
    const addPayload = (await swarmTool.execute(
      {
        action: 'add',
        name: 'worker_1',
        brief: 'Implement slice 1',
        paths: ['.'],
        workspace: 'share',
      },
      execCtx,
    )) as Record<string, unknown>
    expect(addPayload['open_board']).toBe('')
    const lockedStatusPayload = (await swarmTool.execute({ action: 'status' }, execCtx)) as Record<
      string,
      unknown
    >
    expect(lockedStatusPayload['note']).toEqual(
      expect.stringMatching(
        /not available until your next turn.*planned.*add.*assign.*end this turn/i,
      ),
    )

    expect(addPayload['note']).toContain(lockedStatusPayload['note'])
    expect(lockedStatusPayload['text']).toContain(lockedStatusPayload['note'])
    expect(mock.activations).toHaveLength(1)
    expect(mock.activations[0]?.provider).toBe('spawn')
    expect(mock.activations[0]?.delivery).toBe('caller')
    expect(mock.activations[0]?.name).toBe('worker-1')

    const workerId = mock.activations[0]!.childId!
    const workerHandle = mock.agents.get(workerId)!
    expect(workerHandle.tools.has('swarm')).toBe(true)
    const workerSwarm = workerHandle.tools.get('swarm')!
    expect(workerSwarm.parameters).toHaveProperty('properties.action.enum', [
      'status',
      'models',
      'add',
      'model',
      'kill',
      'channel',
    ])
    expect(JSON.stringify([workerSwarm.description, workerSwarm.parameters])).not.toMatch(
      /\b(stop|interrupt|resume|retire|monitor|title)\b/,
    )
    expect(swarmTool.description).toMatch(/stop.*offline.*post_message.*interrupt.*resume/i)
    expect(workerSwarm.parameters).not.toHaveProperty('properties.instruction')
    expect(swarmTool.parameters).toHaveProperty('properties.instruction')
    for (const field of ['thread_id', 'task_id']) {
      expect(swarmTool.parameters).toHaveProperty(
        `properties.${field}.description`,
        expect.stringMatching(/add.*ref/i),
      )
    }
    expect(swarmTool.parameters).toHaveProperty(
      'properties.action.description',
      expect.stringMatching(/track tasks.*before add.*reopen.*status.*reuse owners.*never poll/i),
    )
    for (const handle of [rootSession, workerHandle]) {
      expect(handle.promptSections.get('agy-swarm:protocol')?.text).not.toMatch(/\bto\s*:\s*\[/)
    }
    expect(rootSession.promptSections.get('agy-swarm:protocol')?.text).toMatch(
      /swarm_thread[\s\S]*swarm_task/i,
    )
    expect(workerSwarm.parameters).toHaveProperty('properties.paths.items.type', 'string')
    expect(workerHandle.tools.get('post_message')!.parameters).toHaveProperty(
      'required',
      expect.arrayContaining(['to', 'text']),
    )
    expect(workerHandle.tools.get('post_message')!.parameters).toHaveProperty(
      'properties.to.description',
      expect.stringMatching(/@name.*exact/i),
    )
    expect(swarmTool.parameters).toHaveProperty(
      'properties.action.description',
      expect.not.stringContaining('/beat'),
    )
    expect(workerSwarm.parameters).toHaveProperty(
      'properties.action.description',
      expect.stringMatching(/kill.*own helper.*user confirmation/i),
    )
    expect(workerSwarm.parameters).not.toHaveProperty('properties.summary')
    expect(workerSwarm.parameters).not.toHaveProperty(
      'properties.action.enum',
      expect.arrayContaining(['finish']),
    )
    expect(workerHandle.tools.has('post_message')).toBe(true)
    expect(workerHandle.tools.has('read_board')).toBe(true)
    expect(workerHandle.tools.has('swarm_wait')).toBe(true)
    expect(workerHandle.tools.get('swarm_wait')!.parameters).toHaveProperty(
      'properties.mentions_only.description',
      expect.stringMatching(/addressed only.*false.*all/i),
    )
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
    await mock.commands.get('swarmit')!.handler({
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
    for (const listener of peerForkHandle.statusListeners) {
      listener({ agent: peerForkHandle.agent, status: 'running' })
    }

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
    await seedPost.execute(
      { to: ['@peerfork'], text: '@peerfork please check this unread mention' },
      seedExec,
    )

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
    expect(
      seedHandle.followups.some(
        (m) =>
          m.source.kind === 'agy-swarm/board-wake' &&
          (m.source as { readonly reason?: string }).reason === 'model_switch',
      ),
    ).toBe(true)
    expect(
      seedHandle.injected.some(
        (m) => (m.source as { readonly reason?: string }).reason === 'model_switch',
      ),
    ).toBe(false)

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

    const stageRoute = mock.routes.get('/api/agy-swarm/stage')!
    expect(stageRoute).toBeDefined()
    const stageResp = await stageRoute.fetch(new Request('http://localhost/api/agy-swarm/stage'))
    expect(stageResp.status).toBe(200)
    const stagePostResp = await stageRoute.fetch(
      new Request('http://localhost/api/agy-swarm/stage', { method: 'POST', body: '{}' }),
    )
    expect(stagePostResp.status).toBe(405)
    expect(stagePostResp.headers.get('Allow')).toBe('GET, HEAD')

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

  it('serves read-only /api/agy-swarm/stage and streams event: stage without coordinator wakeups', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-http-stage-'))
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

    const rootSession = mock.createMockAgent('root-http-stage')
    const swarmitCommand = mock.commands.get('swarmit')!
    const rootResult = await swarmitCommand.handler({
      commandId: 'cmd-http-stage' as never,
      agent: rootSession.agent,
      rawInput: 'verify stage HTTP and SSE',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(rootResult.kind).toBe('success')

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'builder', brief: 'stage app preview' }, rootExec)

    const sseAbort = new AbortController()
    const sseResp = await mock.routes.get('/api/agy-swarm/events')!.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=root-http-stage', {
        signal: sseAbort.signal,
      }),
    )
    expect(sseResp.status).toBe(200)
    const reader = sseResp.body!.getReader()
    const decoder = new TextDecoder()
    const initialChunk = decoder.decode((await reader.read()).value)
    expect(initialChunk).toContain('event: snapshot')

    const builderHandle = mock.agents.get(mock.activations[0]!.childId!)!
    const followupsBefore = rootSession.followups.length
    const stageResult = await builderHandle.tools
      .get('stage_artifact')!
      .execute({ url: 'http://localhost:4173', title: 'Live Preview' }, {
        agent: builderHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)
    expect(stageResult).toMatchObject({
      ok: true,
      revision: 1,
      hotReload: false,
    })
    expect(typeof (stageResult as { readonly note?: unknown }).note).toBe('string')

    const stageChunk = decoder.decode((await reader.read()).value)
    expect(stageChunk).toContain('event: stage')
    expect(stageChunk).toContain('Live Preview')
    expect(stageChunk).not.toContain('event: message')
    expect(rootSession.followups).toHaveLength(followupsBefore)

    const stageHttp = await mock.routes
      .get('/api/agy-swarm/stage')!
      .fetch(new Request('http://localhost/api/agy-swarm/stage?swarmId=root-http-stage'))
    expect(stageHttp.status).toBe(200)
    const stageJson = (await stageHttp.json()) as StageSnapshot
    expect(stageJson.artifacts).toHaveLength(1)
    expect(stageJson.stageVersion).toBe(1)
    expect(stageJson.artifacts[0]?.title).toBe('Live Preview')
    expect(stageJson.artifacts[0]?.revision).toBe(1)

    const liveBoard = ctx.agySwarm.getSwarm('root-http-stage')!.board
    const tempPath = join(ws, 'temp-shot.png')
    writeFileSync(tempPath, 'png')
    const tempArt = liveBoard.upsertStageArtifact({
      member: 'builder',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:temp-shot.png',
      target: 'temp-shot.png',
      kind: 'image',
    })
    expect(liveBoard.stageSnapshot().stageVersion).toBe(2)
    rmSync(tempPath)
    expect(liveBoard.handleStageTargetMissing(tempArt.artifact.dedupeKey)).toBe(true)
    expect(liveBoard.stageSnapshot().stageVersion).toBe(3)

    const emptyRoot = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-empty-sse-'))
    dirs.push(emptyRoot)
    const emptyWs = join(emptyRoot, 'ws')
    mkdirSync(emptyWs, { recursive: true })
    const emptyCtx = new Context()
    contexts.push(emptyCtx)
    const emptyMock = createMockHarness(emptyCtx, emptyWs)
    await emptyCtx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(emptyRoot, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await emptyCtx.plugin(toolsPlugin)
    await emptyCtx.plugin(commandsPlugin)
    const emptyAgent = emptyMock.createMockAgent('root-empty-sse')
    await emptyMock.commands.get('swarmit')!.handler({
      commandId: 'cmd-empty-sse' as never,
      agent: emptyAgent.agent,
      rawInput: 'empty stage sse test',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const emptyBoard = emptyCtx.agySwarm.getSwarm('root-empty-sse')!.board
    const added = emptyBoard.upsertStageArtifact({
      member: 'coordinator',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:gone.png',
      target: 'gone.png',
      kind: 'image',
    })
    expect(emptyBoard.handleStageTargetMissing(added.artifact.dedupeKey)).toBe(true)
    expect(emptyBoard.stageSnapshot().artifacts).toEqual([])
    expect(emptyBoard.stageSnapshot().stageVersion).toBe(2)
    const emptySseAbort = new AbortController()
    const emptySseResp = await emptyMock.routes.get('/api/agy-swarm/events')!.fetch(
      new Request('http://localhost/api/agy-swarm/events?swarmId=root-empty-sse', {
        signal: emptySseAbort.signal,
      }),
    )
    const emptyReader = emptySseResp.body!.getReader()
    let emptyCombined = ''
    while (!emptyCombined.includes('event: stage')) {
      const next = await emptyReader.read()
      if (next.done) break
      emptyCombined += decoder.decode(next.value)
    }
    expect(emptyCombined).toContain('event: stage')
    expect(emptyCombined).toContain('"stageVersion":2')
    expect(emptyCombined).toContain('"artifacts":[]')
    emptySseAbort.abort()
    await emptyReader.cancel()

    const missingResp = await mock.routes
      .get('/api/agy-swarm/stage')!
      .fetch(new Request('http://localhost/api/agy-swarm/stage?swarmId=does-not-exist'))
    expect(missingResp.status).toBe(404)

    sseAbort.abort()
    await reader.cancel()
  })

  it('streams /api/agy-swarm/stage/content with 200, 206 Range, 416, 304 ETag, HEAD, 405, sibling assets, and strict MIME/CSP headers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-stage-content-'))
    const ws = join(root, 'ws')
    mkdirSync(join(ws, 'dist', 'assets'), { recursive: true })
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

    const rootSession = mock.createMockAgent('root-stage-stream')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-stage-stream' as never,
      agent: rootSession.agent,
      rawInput: 'verify stage content streaming',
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
      .execute({ action: 'add', name: 'media', brief: 'stage media outputs' }, rootExec)

    const mediaHandle = mock.agents.get(mock.activations[0]!.childId!)!
    const mediaExec = {
      agent: mediaHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    const audioBytes = Uint8Array.from({ length: 64 }, (_, i) => i)
    writeFileSync(join(ws, 'dist', 'clip.mp3'), audioBytes)
    writeFileSync(join(ws, 'dist', 'index.html'), '<html><body><h1>Hi</h1></body></html>')
    writeFileSync(join(ws, 'dist', 'assets', 'app.mjs'), 'export const ok = true;\n')
    writeFileSync(join(ws, 'dist', 'assets', 'empty.css'), '')
    writeFileSync(join(ws, 'dist', 'assets', 'empty.txt'), '')
    writeFileSync(join(ws, 'dist', 'assets', 'shader.wgsl'), '@fragment fn main() {}')
    writeFileSync(join(ws, 'dist', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    writeFileSync(join(ws, 'dist', 'scene.glb'), Uint8Array.from([0x67, 0x6c, 0x54, 0x46]))

    const audioStage = (await mediaHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/clip.mp3', title: 'Clip' }, mediaExec)) as {
      readonly artifactId: string
    }
    const htmlStage = (await mediaHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/index.html', title: 'Page' }, mediaExec)) as {
      readonly artifactId: string
    }
    const svgStage = (await mediaHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/icon.svg', title: 'Icon' }, mediaExec)) as {
      readonly artifactId: string
    }
    const glbStage = (await mediaHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/scene.glb', title: 'Model' }, mediaExec)) as {
      readonly artifactId: string
    }
    const loopbackStage = (await mediaHandle.tools
      .get('stage_artifact')!
      .execute({ url: 'http://localhost:4175', title: 'Localhost' }, mediaExec)) as {
      readonly artifactId: string
    }

    const contentRoute = mock.routes.get('/api/agy-swarm/stage/content')!
    expect(contentRoute).toBeDefined()

    const postResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
        { method: 'POST', body: '{}' },
      ),
    )
    expect(postResp.status).toBe(405)
    expect(postResp.headers.get('Allow')).toBe('GET, HEAD')

    const missingIdResp = await contentRoute.fetch(
      new Request('http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream'),
    )
    expect(missingIdResp.status).toBe(404)

    const localhostResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${loopbackStage.artifactId}`,
      ),
    )
    expect(localhostResp.status).toBe(404)

    const fullAudioResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
      ),
    )
    expect(fullAudioResp.status).toBe(200)
    expect(fullAudioResp.headers.get('Content-Type')).toBe('audio/mpeg')
    expect(fullAudioResp.headers.get('Content-Length')).toBe('64')
    expect(fullAudioResp.headers.get('Accept-Ranges')).toBe('bytes')
    expect(fullAudioResp.headers.get('Cache-Control')).toBe('no-cache')
    expect(fullAudioResp.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(fullAudioResp.headers.get('Content-Security-Policy')).toBeNull()
    const etag = fullAudioResp.headers.get('ETag')
    expect(etag).toMatch(/^"1-64-\d+"$/)
    expect(new Uint8Array(await fullAudioResp.arrayBuffer())).toEqual(audioBytes)

    const headAudioResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
        { method: 'HEAD' },
      ),
    )
    expect(headAudioResp.status).toBe(200)
    expect(headAudioResp.headers.get('Content-Length')).toBe('64')
    expect(headAudioResp.headers.get('ETag')).toBe(etag)
    expect(headAudioResp.body).toBeNull()

    const notModifiedResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
        { headers: { 'If-None-Match': etag! } },
      ),
    )
    expect(notModifiedResp.status).toBe(304)
    expect(notModifiedResp.headers.get('ETag')).toBe(etag)
    expect(notModifiedResp.body).toBeNull()

    const rangeResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
        { headers: { Range: 'bytes=10-19' } },
      ),
    )
    expect(rangeResp.status).toBe(206)
    expect(rangeResp.headers.get('Content-Range')).toBe('bytes 10-19/64')
    expect(rangeResp.headers.get('Content-Length')).toBe('10')
    expect(rangeResp.headers.get('Accept-Ranges')).toBe('bytes')
    expect(new Uint8Array(await rangeResp.arrayBuffer())).toEqual(audioBytes.slice(10, 20))

    const openRangeResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
        { headers: { Range: 'bytes=60-' } },
      ),
    )
    expect(openRangeResp.status).toBe(206)
    expect(openRangeResp.headers.get('Content-Range')).toBe('bytes 60-63/64')
    expect(new Uint8Array(await openRangeResp.arrayBuffer())).toEqual(audioBytes.slice(60))

    const suffixRangeResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
        { headers: { Range: 'bytes=-4' } },
      ),
    )
    expect(suffixRangeResp.status).toBe(206)
    expect(suffixRangeResp.headers.get('Content-Range')).toBe('bytes 60-63/64')
    expect(new Uint8Array(await suffixRangeResp.arrayBuffer())).toEqual(audioBytes.slice(60))

    const headRangeResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
        { method: 'HEAD', headers: { Range: 'bytes=0-3' } },
      ),
    )
    expect(headRangeResp.status).toBe(206)
    expect(headRangeResp.headers.get('Content-Range')).toBe('bytes 0-3/64')
    expect(headRangeResp.headers.get('Content-Length')).toBe('4')
    expect(headRangeResp.body).toBeNull()

    for (const badRange of ['bytes=64-70', 'bytes=20-10', 'bytes=-']) {
      const badResp = await contentRoute.fetch(
        new Request(
          `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
          { headers: { Range: badRange } },
        ),
      )
      expect(badResp.status, badRange).toBe(416)
      expect(badResp.headers.get('Content-Range')).toBe('bytes */64')
    }

    for (const fallbackRange of ['bytes=0-1,2-3', 'items=0-5']) {
      const fallbackResp = await contentRoute.fetch(
        new Request(
          `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${audioStage.artifactId}`,
          { headers: { Range: fallbackRange } },
        ),
      )
      expect(fallbackResp.status, fallbackRange).toBe(200)
      expect(new Uint8Array(await fallbackResp.arrayBuffer())).toEqual(audioBytes)
    }

    const emptyAssetRangeResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${htmlStage.artifactId}&asset=assets/empty.css`,
        { headers: { Range: 'bytes=0-0' } },
      ),
    )
    expect(emptyAssetRangeResp.status).toBe(416)
    expect(emptyAssetRangeResp.headers.get('Content-Range')).toBe('bytes */0')

    const disallowedAssetExtResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${htmlStage.artifactId}&asset=assets/empty.txt`,
      ),
    )
    expect(disallowedAssetExtResp.status).toBe(403)

    const htmlResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${htmlStage.artifactId}`,
      ),
    )
    expect(htmlResp.status).toBe(200)
    expect(htmlResp.headers.get('Content-Type')).toContain('text/html')
    expect(htmlResp.headers.get('Content-Security-Policy')).toBe('sandbox allow-scripts')
    expect(await htmlResp.text()).toContain('<h1>Hi</h1>')

    const svgResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${svgStage.artifactId}`,
      ),
    )
    expect(svgResp.status).toBe(200)
    expect(svgResp.headers.get('Content-Type')).toContain('image/svg+xml')
    expect(svgResp.headers.get('Content-Security-Policy')).toBe('sandbox')
    await svgResp.text()

    const siblingJsResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${htmlStage.artifactId}&asset=./assets/app.mjs`,
      ),
    )
    expect(siblingJsResp.status).toBe(200)
    expect(siblingJsResp.headers.get('Content-Type')).toContain('javascript')
    expect(siblingJsResp.headers.get('Content-Security-Policy')).toBeNull()
    expect(await siblingJsResp.text()).toContain('export const ok = true')

    const siblingShaderResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${htmlStage.artifactId}&asset=assets/shader.wgsl`,
      ),
    )
    expect(siblingShaderResp.status).toBe(200)
    expect(siblingShaderResp.headers.get('Content-Type')).toContain('text/plain')
    await siblingShaderResp.text()

    const glbResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-stream&artifactId=${glbStage.artifactId}`,
      ),
    )
    expect(glbResp.status).toBe(200)
    expect(glbResp.headers.get('Content-Type')).toBe('model/gltf-binary')
    await glbResp.arrayBuffer()
  })

  it('blocks traversal, symlinks, and disallowed MIME types with 403, and rejects unrelated root files on kill or missing private workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-stage-sec-'))
    const ws = join(root, 'ws')
    const outside = join(root, 'outside')
    mkdirSync(ws, { recursive: true })
    mkdirSync(outside, { recursive: true })
    dirs.push(root)
    writeFileSync(join(outside, 'secret.txt'), 'top-secret')
    writeFileSync(join(outside, 'secret.png'), 'png-secret')

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'share',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-stage-sec')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-stage-sec' as never,
      agent: rootSession.agent,
      rawInput: 'verify stage content containment and kill fallback',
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
      .execute(
        { action: 'add', name: 'isolated', paths: ['.'], brief: 'build in share workspace' },
        rootExec,
      )

    const workerHandle = mock.agents.get(mock.activations[0]!.childId!)!
    const workerExec = {
      agent: workerHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const workerWs = ctx.agySwarm.getSwarm('root-stage-sec')!.board.member('isolated')!.workspace!
      .path
    mkdirSync(join(workerWs, 'dist'), { recursive: true })
    writeFileSync(join(workerWs, 'dist', 'page.html'), '<p>from share</p>')
    writeFileSync(join(workerWs, 'dist', 'merged.png'), 'share-png')
    writeFileSync(join(workerWs, 'dist', 'unmerged.png'), 'only-in-share')
    writeFileSync(join(workerWs, 'dist', 'secret.env'), 'TOKEN=123')
    symlinkSync(join(outside, 'secret.png'), join(workerWs, 'dist', 'escape.png'))
    symlinkSync(join(outside, 'missing-target.png'), join(workerWs, 'dist', 'dangling.png'))
    symlinkSync(outside, join(workerWs, 'dist', 'linkdir'))

    const htmlStage = (await workerHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/page.html', title: 'Page' }, workerExec)) as {
      readonly artifactId: string
    }
    const mergedStage = (await workerHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/merged.png', title: 'Merged' }, workerExec)) as {
      readonly artifactId: string
    }
    const unmergedStage = (await workerHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/unmerged.png', title: 'Unmerged' }, workerExec)) as {
      readonly artifactId: string
    }

    const contentRoute = mock.routes.get('/api/agy-swarm/stage/content')!

    const liveHtmlResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${htmlStage.artifactId}`,
      ),
    )
    expect(liveHtmlResp.status).toBe(200)
    expect(await liveHtmlResp.text()).toBe('<p>from share</p>')

    for (const badAsset of [
      '../outside/secret.txt',
      'sub/../../secret.txt',
      '/etc/passwd',
      'C:\\secret.txt',
      'https://evil.example.com/a.js',
      'file:///etc/passwd',
      'escape.png',
      'dangling.png',
      'linkdir/secret.png',
      'linkdir/absent.png',
      'a\0b.png',
      'secret.env',
      'missing.ts',
      'missing.sh',
    ]) {
      const resp = await contentRoute.fetch(
        new Request(
          `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${htmlStage.artifactId}&asset=${encodeURIComponent(badAsset)}`,
        ),
      )
      expect(resp.status, badAsset).toBe(403)
    }

    const missingAllowedResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${htmlStage.artifactId}&asset=does-not-exist.png`,
      ),
    )
    expect(missingAllowedResp.status).toBe(404)

    mkdirSync(join(ws, 'dist'), { recursive: true })
    writeFileSync(join(ws, 'dist', 'merged.png'), 'root-merged-png')
    writeFileSync(join(ws, 'dist', 'page.html'), '<p>merged page</p>')

    ctx.agySwarm.getSwarm('root-stage-sec')!.acceptUserInput('user-kill', 'confirm kill @isolated')
    await rootSession.tools.get('swarm')!.execute({ action: 'kill', name: 'isolated' }, rootExec)

    const mergedFallbackResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${mergedStage.artifactId}`,
      ),
    )
    expect(mergedFallbackResp.status).toBe(404)
    expect(await mergedFallbackResp.text()).not.toContain('root-merged-png')

    const mergedMissingAssetResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${htmlStage.artifactId}&asset=absent.png`,
      ),
    )
    expect(mergedMissingAssetResp.status).toBe(404)

    const unmergedGoneResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${unmergedStage.artifactId}`,
      ),
    )
    expect(unmergedGoneResp.status).toBe(404)

    const stageSnapResp = await mock.routes
      .get('/api/agy-swarm/stage')!
      .fetch(new Request('http://localhost/api/agy-swarm/stage?swarmId=root-stage-sec'))
    const stageSnap = (await stageSnapResp.json()) as StageSnapshot
    expect(stageSnap.artifacts.find((a) => a.id === mergedStage.artifactId)).toBeUndefined()
    expect(stageSnap.artifacts.find((a) => a.id === unmergedStage.artifactId)).toBeUndefined()

    await rootSession.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'vanished', paths: ['.'], brief: 'share dir vanishes before kill' },
        rootExec,
      )
    const vanishedHandle = mock.agents.get(mock.activations[1]!.childId!)!
    const vanishedExec = {
      agent: vanishedHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const vanishedWs = ctx.agySwarm.getSwarm('root-stage-sec')!.board.member('vanished')!.workspace!
      .path
    mkdirSync(join(vanishedWs, 'dist'), { recursive: true })
    writeFileSync(join(vanishedWs, 'dist', 'vanished.png'), 'gone-soon')
    const vanishedStage = (await vanishedHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/vanished.png', title: 'Vanished' }, vanishedExec)) as {
      readonly artifactId: string
    }
    rmSync(vanishedWs, { recursive: true, force: true })
    writeFileSync(join(ws, 'dist', 'vanished.png'), 'root-vanished-fallback')
    const vanishedFallbackResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${vanishedStage.artifactId}`,
      ),
    )
    expect(vanishedFallbackResp.status).toBe(404)
    expect(await vanishedFallbackResp.text()).not.toContain('root-vanished-fallback')

    await rootSession.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'docmaker', workspace: 'inherit', brief: 'stage docs and models' },
        rootExec,
      )
    const docHandle = mock.agents.get(mock.activations[2]!.childId!)!
    const docExec = {
      agent: docHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    writeFileSync(join(ws, 'dist', 'report.pdf'), '%PDF-1.4\n%%EOF\n')
    writeFileSync(join(ws, 'dist', 'guide.md'), '# Guide\n')
    writeFileSync(join(ws, 'dist', 'data.tsv'), 'col1\tcol2\n1\t2\n')
    writeFileSync(join(ws, 'dist', 'arch.mmd'), 'graph LR\nA-->B\n')
    writeFileSync(join(ws, 'dist', 'part.stl'), 'solid p\nendsolid p\n')

    const pdfStage = (await docHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/report.pdf', title: 'PDF Report' }, docExec)) as {
      readonly artifactId: string
    }
    const mdStage = (await docHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/guide.md', title: 'Guide' }, docExec)) as {
      readonly artifactId: string
    }
    const tsvStage = (await docHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/data.tsv', title: 'TSV' }, docExec)) as {
      readonly artifactId: string
    }
    const stlStage = (await docHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'dist/part.stl', title: 'STL' }, docExec)) as {
      readonly artifactId: string
    }

    const pdfResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${pdfStage.artifactId}`,
      ),
    )
    expect(pdfResp.status).toBe(200)
    expect(pdfResp.headers.get('content-type')).toBe('application/pdf')
    expect(pdfResp.headers.get('content-disposition')).toBe('inline')
    expect(pdfResp.headers.get('content-security-policy')).toBe(
      "default-src 'none'; object-src 'self'; frame-ancestors 'self'",
    )

    const mdResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${mdStage.artifactId}`,
      ),
    )
    expect(mdResp.status).toBe(200)
    expect(mdResp.headers.get('content-type')).toBe('text/markdown; charset=utf-8')

    const tsvResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${tsvStage.artifactId}`,
      ),
    )
    expect(tsvResp.status).toBe(200)
    expect(tsvResp.headers.get('content-type')).toBe('text/tab-separated-values; charset=utf-8')

    const stlResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-stage-sec&artifactId=${stlStage.artifactId}`,
      ),
    )
    expect(stlResp.status).toBe(200)
    expect(stlResp.headers.get('content-type')).toBe('model/stl')
  })

  it('serves cold-start stage content after host restart when process.cwd differs from workspaceRoot (including legacy runtime.json)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-cold-stage-'))
    const ws = join(root, 'project-ws')
    const otherCwd = join(root, 'other-ws')
    const dataDir = join(root, 'data')
    mkdirSync(join(ws, 'preview'), { recursive: true })
    mkdirSync(otherCwd, { recursive: true })
    dirs.push(root)

    const ctx1 = new Context()
    contexts.push(ctx1)
    const mock1 = createMockHarness(ctx1, ws)
    await ctx1.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx1.plugin(toolsPlugin)
    await ctx1.plugin(commandsPlugin)

    const rootSession = mock1.createMockAgent('root-cold-stage')
    await mock1.commands.get('swarmit')!.handler({
      commandId: 'cmd-cold-stage' as never,
      agent: rootSession.agent,
      rawInput: 'build cold stage visuals',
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
      .execute(
        { action: 'add', name: 'designer', brief: 'stage inherit asset', workspace: 'inherit' },
        rootExec,
      )
    await rootSession.tools.get('swarm')!.execute(
      {
        action: 'add',
        name: 'webgl',
        brief: 'stage share asset',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )

    const designerHandle = mock1.agents.get(mock1.activations[0]!.childId!)!
    const designerExec = {
      agent: designerHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    writeFileSync(
      join(ws, 'preview', 'hero.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>',
      'utf8',
    )
    const heroStage = (await designerHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'preview/hero.svg', title: 'Hero' }, designerExec)) as {
      readonly artifactId: string
    }

    const webglHandle = mock1.agents.get(mock1.activations[1]!.childId!)!
    const webglExec = {
      agent: webglHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const webglWs = ctx1.agySwarm.getSwarm('root-cold-stage')!.board.member('webgl')!.workspace!
      .path
    mkdirSync(join(webglWs, 'preview'), { recursive: true })
    writeFileSync(join(webglWs, 'preview', 'merged.html'), '<h1>Merged Live</h1>', 'utf8')
    writeFileSync(join(webglWs, 'preview', 'unmerged.html'), '<h1>Unmerged</h1>', 'utf8')
    const mergedStage = (await webglHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'preview/merged.html', title: 'Merged' }, webglExec)) as {
      readonly artifactId: string
    }
    const unmergedStage = (await webglHandle.tools
      .get('stage_artifact')!
      .execute({ path: 'preview/unmerged.html', title: 'Unmerged' }, webglExec)) as {
      readonly artifactId: string
    }

    writeFileSync(join(ws, 'preview', 'merged.html'), '<h1>Merged Root</h1>', 'utf8')
    ctx1.agySwarm.getSwarm('root-cold-stage')!.acceptUserInput('user-kill', 'confirm kill @webgl')
    await rootSession.tools.get('swarm')!.execute({ action: 'kill', name: 'webgl' }, rootExec)

    await ctx1.fiber.dispose()

    const stageJsonPath = join(dataDir, 'root-cold-stage', 'stage.json')
    const rawStageJson = JSON.parse(readFileSync(stageJsonPath, 'utf8')) as {
      readonly version: number
      readonly artifacts: Array<Record<string, unknown>>
    }
    const forcedStaleStage = JSON.stringify(
      {
        version: rawStageJson.version,
        artifacts: rawStageJson.artifacts.map((item) => ({ ...item, workspaceReleased: false })),
      },
      null,
      2,
    )
    writeFileSync(stageJsonPath, forcedStaleStage, 'utf8')

    const runtimeJsonPath = join(dataDir, 'root-cold-stage', 'runtime.json')
    const rawRuntime = JSON.parse(readFileSync(runtimeJsonPath, 'utf8')) as Record<string, unknown>
    const { workspace_root: _omitted, ...legacyRuntime } = rawRuntime
    void _omitted
    writeFileSync(runtimeJsonPath, JSON.stringify(legacyRuntime, null, 2), 'utf8')

    const ctx2 = new Context()
    contexts.push(ctx2)
    const mock2 = createMockHarness(ctx2, otherCwd)
    await ctx2.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx2.plugin(commandsPlugin)

    const stageRoute = mock2.routes.get('/api/agy-swarm/stage')!
    const contentRoute = mock2.routes.get('/api/agy-swarm/stage/content')!

    const coldStageResp = await stageRoute.fetch(
      new Request('http://localhost/api/agy-swarm/stage?swarmId=root-cold-stage'),
    )
    expect(coldStageResp.status).toBe(200)
    const coldStageJson = (await coldStageResp.json()) as StageSnapshot
    expect(
      coldStageJson.artifacts.find((a) => a.id === heroStage.artifactId)?.workspaceReleased,
    ).toBe(false)
    expect(coldStageJson.artifacts.find((a) => a.id === mergedStage.artifactId)).toBeUndefined()
    expect(coldStageJson.artifacts.find((a) => a.id === unmergedStage.artifactId)).toBeUndefined()

    const coldHeroResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-cold-stage&artifactId=${heroStage.artifactId}`,
      ),
    )
    expect(coldHeroResp.status).toBe(200)
    expect(await coldHeroResp.text()).toContain('<svg')

    const coldMergedResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-cold-stage&artifactId=${mergedStage.artifactId}`,
      ),
    )
    expect(coldMergedResp.status).toBe(404)
    expect(await coldMergedResp.text()).not.toContain('Merged Root')

    const coldUnmergedResp = await contentRoute.fetch(
      new Request(
        `http://localhost/api/agy-swarm/stage/content?swarmId=root-cold-stage&artifactId=${unmergedStage.artifactId}`,
      ),
    )
    expect(coldUnmergedResp.status).toBe(404)
    expect(readFileSync(stageJsonPath, 'utf8')).toBe(forcedStaleStage)
  })

  describe.each(['0.3', '0.4'] as const)('activation service on DSH %s', (runtimeLine) => {
    async function setup() {
      const root = mkdtempSync(join(tmpdir(), 'swarmbeat-activation-'))
      dirs.push(root)
      const ctx = new Context()
      contexts.push(ctx)
      const mock = createMockHarness(ctx, root, { runtimeLine })
      await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })
      return { service: ctx.agySwarm, mock, caller: mock.createMockAgent('root') }
    }

    it.each(['parentSession', 'registration'])(
      'rejects settings and activation for a child identified only by %s',
      async (evidence) => {
        const { service, mock, caller } = await setup()
        const { orchestrator } = await service.activateForAgent(caller.agent)
        if (evidence === 'registration') {
          expect(
            await orchestrator.executeTool('coordinator', 'swarm', {
              action: 'add',
              name: 'worker',
              brief: 'Work on the task',
            }),
          ).toMatchObject({ ok: true })
        }
        const child =
          evidence === 'registration'
            ? mock.createMockAgent(mock.activations[0]!.childId!)
            : mock.createMockAgent('child', undefined, { meta: { parentSession: caller.agent.id } })
        expect(child.agent.session.header.origin).toBeUndefined()
        expect(child.agent.session.header.parentSession).toBe(
          evidence === 'registration' ? undefined : caller.agent.id,
        )
        expect(() => service.assertRootSessionForSettings(child.agent)).toThrow(
          /settings.*root session/,
        )
        await expect(service.activateForAgent(child.agent, 'nested')).rejects.toThrow(
          /activated from a root session/,
        )
        expect(service.getSwarm(child.agent.id)).toBeNull()
        expect(child.followups).toEqual([])
      },
    )

    it('queues no user message for a blank coordinator goal', async () => {
      const { service, caller } = await setup()
      await service.activateForAgent(caller.agent, '  \t\n ')
      expect(caller.followups).toEqual([])
    })

    it('queues exactly one trimmed coordinator goal as a user message', async () => {
      const { service, caller } = await setup()
      await service.activateForAgent(caller.agent, '  build  this  \n')
      expect(caller.followups).toMatchObject([
        {
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: '/swarmit build  this' }],
        },
      ])
    })
  })

  it('rejects /swarmit from spawned worker sessions and re-attaches tools on cold resume', async () => {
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
    const swarmitCommand = mock.commands.get('swarmit')!
    const rootResult = await swarmitCommand.handler({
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
    const workerCmdResult = await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-worker-swarmit' as never,
      agent: initialWorkerHandle.agent,
      rawInput: 'nested swarm attempt',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(workerCmdResult.kind).toBe('error')
    expect(workerCmdResult.text).toMatch(/\/swarmit.*root/)
    expect(workerCmdResult.text).not.toContain('/beat')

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
      .execute({ to: ['@worker-1'], text: '@worker-1 please wake on cold resume' }, rootExec)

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

  it('binds the primary workspace and grants only the additional workspace and narrator view dir across cold resume', async () => {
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
    const swarmitCommand = mock.commands.get('swarmit')!
    await swarmitCommand.handler({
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
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )
    const workerId = mock.activations[0]!.childId!
    const initialWorkerGrants = mock.writableRoots.filter((entry) => entry.sessionId === workerId)
    const orchestrator = ctx.agySwarm.getSwarm('root-session-sandbox')!
    const primary = orchestrator.board.member('worker-1')!.workspace!
    expect(initialWorkerGrants).toHaveLength(0)
    expect(mock.workingDirCalls).toContainEqual({ sessionId: workerId, path: primary.path })
    const extra = await orchestrator.workspaces.create({
      memberName: 'extra',
      paths: ['.'],
      kind: 'share',
    })
    orchestrator.board.updateMemberMetadata('worker-1', { workspaces: [primary, extra] })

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
      .execute({ to: ['@worker-1'], text: '@worker-1 resume with writable root' }, rootExec)
    await vi.waitFor(() => {
      expect(mock.agents.get(workerId)?.followups.length).toBeGreaterThan(0)
    })
    expect(mock.writableRoots.filter((entry) => entry.sessionId === workerId)).toEqual([
      { sessionId: workerId, directory: realpathSync.native(extra.path), disposed: false },
    ])
  })

  it('keeps denied builtin tools blocked after an earlier agent restriction is lifted', async () => {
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
    Object.assign(tools, {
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
    expect(session.restrictions).toHaveLength(1)
    expect(session.restrictions[0]?.deny).toEqual(
      expect.arrayContaining(['send_message', 'subagent', 'subagent_fork']),
    )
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
    const invokeSwarmit = (rawInput: string) =>
      mock.commands.get('swarmit')!.handler({
        commandId: CommandId('cmd-retry'),
        agent: session.agent,
        rawInput,
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)
    if (mode === 'in memory') {
      expect(await invokeSwarmit('')).toMatchObject({ kind: 'success' })
      const exec = {
        agent: session.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext
      await session.tools
        .get('swarm')!
        .execute({ action: 'add', name: 'reviewer', brief: 'Verify the reopened goal' }, exec)
      await session.tools
        .get('post_message')!
        .execute({ to: [], text: '[done] completed again' }, exec)
    }
    const board = () => ctx.agySwarm.getBoard('persisted-root')!
    return { session, invokeSwarmit, board }
  }

  it.each(['after restart', 'in memory'])(
    'reopens only once for concurrent /swarmit goals %s',
    async (mode) => {
      const { invokeSwarmit, board, session } = await finishedSession(mode)
      const head = board().head
      expect(await Promise.all([invokeSwarmit('first'), invokeSwarmit('second')])).toMatchObject([
        { kind: 'success' },
        { kind: 'success' },
      ])
      expect(session.restrictions).toHaveLength(1)
      expect(session.followups).toMatchObject([
        { content: [{ text: '/swarmit first' }] },
        { content: [{ text: '/swarmit second' }] },
      ])
      expect(board().head).toBe(head + 1)
    },
  )

  it.each(['after restart', 'in memory'])(
    'preserves a finished board %s when /swarmit cannot append and allows a single retry',
    async (mode) => {
      const { invokeSwarmit, board, session } = await finishedSession(mode)
      const head = board().head
      const tools = [...session.tools.keys()]
      const prompts = [...session.promptSections.keys()]
      vi.mocked(appendFileSync).mockImplementationOnce(() => {
        throw new Error('ENOSPC: board.jsonl')
      })
      expect(await invokeSwarmit('dropped')).toMatchObject({
        kind: 'error',
        text: 'ENOSPC: board.jsonl',
      })
      expect(session.restrictions).toHaveLength(0)
      expect([...session.tools.keys()]).toEqual(tools)
      expect([...session.promptSections.keys()]).toEqual(prompts)
      expect(session.followups).toHaveLength(0)
      expect(board().finished).toBe(true)
      expect(board().coordinator()?.finished).toBe(true)
      expect(board().head).toBe(head)
      expect(await invokeSwarmit('retry')).toMatchObject({ kind: 'success' })
      expect(session.restrictions).toHaveLength(1)
      expect(session.followups).toMatchObject([{ content: [{ text: '/swarmit retry' }] }])
      expect(board().finished).toBe(false)
      expect(board().posts().slice(-1)).toMatchObject([
        { seq: head + 2, text: '[reopened] Starting a new swarm round on this board.' },
      ])
    },
  )

  it('reopens a finished pre-rename board after restart via /swarmit, preserving its projection and sequence while rejecting /beat', async () => {
    const commandName = 'swarmit'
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
    expect(mock.commands.get('beat')).toBeUndefined()
    const session = mock.createMockAgent('persisted-root')
    await expect(
      ctx.agySwarm.activateForAgent(session.agent, 'blocked beat reopen', 'beat' as never),
    ).rejects.toThrow(/Unsupported SwarmBeat command/)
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
    const result = await mock.commands.get(commandName)!.handler({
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
    expect(session.followups).toMatchObject([{ content: [{ text: `/${commandName} continue` }] }])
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
    await mock1.commands.get('swarmit')!.handler({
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
      .execute({ to: [], text: 'hello before restart [done]' }, rootExec)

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

  it('recovers unfinished boards across host restart, unlocks coordinator when workers exist, and revives stopped workers on @mention via agents.resume', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-restart-revive-'))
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
    await ctx1.plugin(toolsPlugin)
    await ctx1.plugin(commandsPlugin)

    const root1 = mock1.createMockAgent('root-restart-revive')
    await mock1.commands.get('swarmit')!.handler({
      commandId: 'cmd-rr-1' as never,
      agent: root1.agent,
      rawInput: 'start unfinished work',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const exec1 = {
      agent: root1.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-1', brief: 'work before restart' }, exec1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-paused', brief: 'paused before restart' }, exec1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-killed', brief: 'killed before restart' }, exec1)
    ctx1.agySwarm
      .getSwarm('root-restart-revive')!
      .acceptUserInput('user-kill', 'confirm kill @worker-killed')
    await root1.tools.get('swarm')!.execute({ action: 'kill', name: 'worker-killed' }, exec1)

    const worker1Id = mock1.activations.find((a) => a.name === 'worker-1')!.childId!
    const worker1Handle = mock1.agents.get(worker1Id)!
    for (const listener of worker1Handle.statusListeners) {
      listener({ agent: worker1Handle.agent, status: 'running' })
    }
    const workerPausedId = mock1.activations.find((a) => a.name === 'worker-paused')!.childId!
    const workerPausedHandle = mock1.agents.get(workerPausedId)!
    for (const listener of workerPausedHandle.statusListeners) {
      listener({ agent: workerPausedHandle.agent, status: 'running' })
    }
    for (const errListener of workerPausedHandle.requestErrorListeners) {
      await errListener(
        {
          agent: workerPausedHandle.agent,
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
    const orch1 = ctx1.agySwarm.getSwarm('root-restart-revive')!
    expect(orch1.board.member('worker-1')?.status).toBe('working')
    expect(orch1.board.member('worker-paused')?.paused).toBe(true)
    expect(orch1.board.member('coordinator')?.boardToolsUnlocked).toBe(false)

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
    await ctx2.plugin(toolsPlugin)
    await ctx2.plugin(commandsPlugin)

    const readOnlyBoard = ctx2.agySwarm.getBoard('root-restart-revive')
    expect(readOnlyBoard?.member('worker-1')?.status).toBe('working')
    expect(readOnlyBoard?.member('worker-paused')?.paused).toBe(true)

    const root2 = mock2.createMockAgent('root-restart-revive')
    await mock2.commands.get('swarmit')!.handler({
      commandId: 'cmd-rr-2' as never,
      agent: root2.agent,
      rawInput: 'continue after restart',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orch2 = ctx2.agySwarm.getSwarm('root-restart-revive')!
    expect(orch2.board.member('worker-1')).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
      wake_mode: 'mentions',
      wait_since: 0,
      paused: false,
    })
    expect(orch2.board.member('worker-paused')).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
      wake_mode: 'mentions',
      wait_since: 0,
      paused: false,
    })
    expect(orch2.board.member('worker-killed')).toMatchObject({
      killed: true,
      phase: 'killed',
      wake_mode: 'working',
      wait_since: 0,
    })
    expect(orch2.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    expect(root2.tools.has('post_message')).toBe(true)
    expect(root2.tools.has('read_board')).toBe(true)
    expect(root2.tools.has('swarm_wait')).toBe(true)

    const inProcessProbe = ctx2.agySwarm.getBoard('root-restart-revive')
    expect(inProcessProbe?.member('worker-1')?.status).toBe('stopped')

    const exec2 = {
      agent: root2.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    for (const listener of root2.statusListeners) {
      listener({ agent: root2.agent, status: 'running' })
    }
    await root2.tools
      .get('post_message')!
      .execute({ to: [], text: 'unaddressed status update after restart' }, exec2)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mock2.agentResumes).toHaveLength(0)
    expect(orch2.board.member('worker-1')?.status).toBe('stopped')

    await root2.tools
      .get('post_message')!
      .execute(
        { to: ['@worker-1', '@worker-killed'], text: '@worker-1 @worker-killed please resume' },
        exec2,
      )

    await vi.waitFor(() => {
      expect(mock2.agentResumes.some((entry) => entry.resumeSessionId === worker1Id)).toBe(true)
      expect(mock2.agents.get(worker1Id)?.followups.length ?? 0).toBeGreaterThan(0)
    })
    const resumedWorker1 = mock2.agents.get(worker1Id)!
    expect(resumedWorker1.tools.has('swarm')).toBe(true)
    expect(resumedWorker1.tools.has('post_message')).toBe(true)
    expect(resumedWorker1.tools.has('read_board')).toBe(true)
    expect(resumedWorker1.tools.has('swarm_wait')).toBe(true)
    expect(orch2.board.member('worker-1')?.status).toBe('working')
    expect(mock2.agentResumes).toHaveLength(1)
  })

  describe('restart recovery auto-rehydration', () => {
    async function seedPersistedSwarm(options: {
      readonly workspaceDir: string
      readonly rootId: string
      readonly dataDir: string
      readonly finish?: boolean
    }): Promise<{ readonly workerId: string }> {
      const ctx1 = new Context()
      const mock1 = createMockHarness(ctx1, options.workspaceDir)
      await ctx1.plugin(hostPlugin, {
        enabled: true,
        dataDir: options.dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx1.plugin(toolsPlugin)
      await ctx1.plugin(commandsPlugin)

      const root1 = mock1.createMockAgent(options.rootId)
      await mock1.commands.get('swarmit')!.handler({
        commandId: `cmd-seed-${options.rootId}` as never,
        agent: root1.agent,
        rawInput: 'work before restart',
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)

      const exec1 = {
        agent: root1.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext
      await root1.tools
        .get('swarm')!
        .execute({ action: 'add', name: 'worker-1', brief: 'work before restart' }, exec1)

      const orch1 = ctx1.agySwarm.getSwarm(options.rootId)!
      const workerId = orch1.board.member('worker-1')!.dsh_session_id!
      if (options.finish === true) {
        for (const listener of root1.statusListeners) {
          listener({ agent: root1.agent, status: 'running' })
        }
        await root1.tools.get('post_message')!.execute({ to: [], text: '[done] all done' }, exec1)
        expect(orch1.board.finished).toBe(true)
      } else {
        expect(orch1.board.finished).toBe(false)
      }

      await ctx1.fiber.dispose()
      return { workerId }
    }

    it.each([
      ['startup', 'unfinished', false, false],
      ['resume', 'unfinished', false, true],
      ['resume', 'finished', false, false],
      ['resume', 'missing', false, false],
      ['resume', 'migration_incomplete', false, false],
      ['resume', 'migration_incomplete', true, true],
      ['resume', 'migration_failed', true, false],
    ] as const)(
      'rehydration input %s with %s and recoverable=%s mounts=%s',
      async (source, status, recoverable, mounts) => {
        const root = mkdtempSync(join(tmpdir(), 'swarmbeat-rehydrate-'))
        dirs.push(root)
        const ctx = new Context()
        contexts.push(ctx)
        const mock = createMockHarness(ctx, root)
        await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })
        const migration = ctx.agySwarmMigration!.migration
        const inspect = vi
          .spyOn(migration, 'inspectBoardStatus')
          .mockReturnValue(
            status === 'migration_incomplete' || status === 'migration_failed'
              ? { status: 'corrupt', diagnostic: { code: status, file: 'migration', hint: 'test' } }
              : { status },
          )
        const recover = vi
          .spyOn(migration, 'canAutoRecoverInterruptedBoard')
          .mockReturnValue(recoverable)
        const { agent } = mock.createMockAgent('resume-root')
        await mock.emitAgentCreated(agent, source)
        expect(ctx.agySwarm.getSwarm(agent.id) !== null).toBe(mounts)
        expect(inspect).toHaveBeenCalledTimes(source === 'startup' ? 0 : 1)
        expect(recover).toHaveBeenCalledTimes(status === 'migration_incomplete' ? 1 : 0)
      },
    )

    it('auto-rehydrates unfinished swarm when root session resumes without a slash command', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-auto-resume-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-auto-resume',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      await ctx2.agents.resume({ resumeSessionId: 'root-auto-resume' as SessionId })

      expect(ctx2.agySwarm.getSwarm('root-auto-resume')).not.toBeNull()
      const root2 = mock2.agents.get('root-auto-resume')!
      expect(root2.tools.has('swarm')).toBe(true)
      expect(root2.tools.has('post_message')).toBe(true)
      expect(root2.tools.has('read_board')).toBe(true)
      expect(root2.tools.has('swarm_wait')).toBe(true)
      expect(root2.restrictions.length).toBeGreaterThan(0)
    })

    it('rehydrates already-live root session when plugin starts after session resume', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-live-on-init-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-live-on-init',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      const root2 = mock2.createMockAgent('root-live-on-init')

      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      await vi.waitFor(() => {
        expect(ctx2.agySwarm.getSwarm('root-live-on-init')).not.toBeNull()
      })
      expect(root2.tools.has('read_board')).toBe(true)
      expect(root2.restrictions.length).toBeGreaterThan(0)
    })

    it('re-composes already-live worker when woken after host restart', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-live-worker-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const { workerId } = await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-live-worker',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      const root2 = mock2.createMockAgent('root-live-worker')
      mock2.persistedHeaders.set(workerId, {
        parentSession: 'root-live-worker' as SessionId,
        origin: 'subagent',
        delegationDepth: 1,
      })
      await ctx2.agents.resume({ resumeSessionId: workerId as SessionId })
      expect(mock2.agents.get(workerId)!.tools.size).toBe(0)

      await mock2.commands.get('swarmit')!.handler({
        commandId: 'cmd-live-worker-reopen' as never,
        agent: root2.agent,
        rawInput: 'continue after restart',
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)

      for (const listener of root2.statusListeners) {
        listener({ agent: root2.agent, status: 'running' })
      }
      const exec2 = {
        agent: root2.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext
      await root2.tools
        .get('post_message')!
        .execute({ to: ['@worker-1'], text: '@worker-1 please continue' }, exec2)

      await vi.waitFor(() => {
        expect(mock2.agents.get(workerId)?.followups.length ?? 0).toBeGreaterThan(0)
      })
      const worker1 = mock2.agents.get(workerId)!
      expect(worker1.tools.has('swarm')).toBe(true)
      expect(worker1.tools.has('post_message')).toBe(true)
      expect(worker1.tools.has('read_board')).toBe(true)
      expect(worker1.tools.has('swarm_wait')).toBe(true)
    })

    it('does not auto-activate a finished swarm when root session resumes', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-finished-resume-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-finished-resume',
        dataDir,
        finish: true,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      await ctx2.agents.resume({ resumeSessionId: 'root-finished-resume' as SessionId })

      expect(ctx2.agySwarm.getSwarm('root-finished-resume')).toBeNull()
      const root2 = mock2.agents.get('root-finished-resume')!
      expect(root2.tools.size).toBe(0)
      expect(root2.restrictions).toHaveLength(0)
    })

    it('does not auto-activate when disabled, ignores startup creation, and creates no swarm dir for unrelated sessions', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-disabled-startup-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-disabled-resume',
        dataDir,
      })

      const ctxDisabled = new Context()
      contexts.push(ctxDisabled)
      const mockDisabled = createMockHarness(ctxDisabled, ws)
      await ctxDisabled.plugin(hostPlugin, {
        enabled: false,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctxDisabled.plugin(toolsPlugin)
      await ctxDisabled.plugin(commandsPlugin)

      await ctxDisabled.agents.resume({ resumeSessionId: 'root-disabled-resume' as SessionId })
      expect(ctxDisabled.agySwarm.getSwarm('root-disabled-resume')).toBeNull()
      expect(mockDisabled.agents.get('root-disabled-resume')!.tools.size).toBe(0)

      const ctxStartup = new Context()
      contexts.push(ctxStartup)
      const mockStartup = createMockHarness(ctxStartup, ws)
      await ctxStartup.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctxStartup.plugin(toolsPlugin)
      await ctxStartup.plugin(commandsPlugin)

      const startupRoot = mockStartup.createMockAgent('root-disabled-resume')
      await mockStartup.emitAgentCreated(startupRoot.agent, 'startup')
      expect(ctxStartup.agySwarm.getSwarm('root-disabled-resume')).toBeNull()

      await ctxStartup.agents.resume({ resumeSessionId: 'unrelated-root-session' as SessionId })
      expect(ctxStartup.agySwarm.getSwarm('unrelated-root-session')).toBeNull()
      expect(existsSync(join(dataDir, 'unrelated-root-session'))).toBe(false)
    })

    it('contains mount errors during agent/created resume without rejecting DSH session recovery', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-resume-err-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-resume-err',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      const warnSpy = vi.spyOn(ctx2.logger, 'warn').mockImplementation(() => {})
      const handle = await ctx2.agents.resume({
        resumeSessionId: 'root-resume-err' as SessionId,
        setup: (_childCtx, childAgent) => {
          vi.spyOn(childAgent.ctx.tools, 'register').mockImplementation(() => {
            throw new Error('simulated registration failure')
          })
        },
      })
      expect(handle.agent.id).toBe('root-resume-err')
      expect(ctx2.agySwarm.getSwarm('root-resume-err')).toBeNull()
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('swarm auto-rehydrate failed for root-resume-err'),
      )
      warnSpy.mockRestore()
    })

    it('keeps already-live running workers in working state and composes them at mount', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-live-running-mount-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const { workerId } = await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-live-running-mount',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      const liveWorker = mock2.createMockAgent(workerId, undefined, {
        meta: {
          parentSession: 'root-live-running-mount' as SessionId,
          origin: 'subagent',
          delegationDepth: 1,
        },
      })
      liveWorker.setStatus('running')
      expect(liveWorker.tools.size).toBe(0)

      await ctx2.agents.resume({ resumeSessionId: 'root-live-running-mount' as SessionId })

      const orch2 = ctx2.agySwarm.getSwarm('root-live-running-mount')!
      expect(orch2).not.toBeNull()
      expect(orch2.board.member('worker-1')?.status).toBe('working')
      expect(orch2.board.member('worker-1')?.phase).toBe('running')
      expect(orch2.board.mountRecovery.live).toEqual(['worker-1'])
      expect(orch2.board.mountRecovery.interrupted).toEqual([])
      expect(liveWorker.tools.has('swarm')).toBe(true)
      expect(liveWorker.tools.has('post_message')).toBe(true)
      expect(liveWorker.tools.has('read_board')).toBe(true)
      expect(liveWorker.tools.has('swarm_wait')).toBe(true)
    })

    it('re-composes a worker inserted live after mount when woken via @mention', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-post-mount-live-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const { workerId } = await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-post-mount-live',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      await ctx2.agents.resume({ resumeSessionId: 'root-post-mount-live' as SessionId })
      const root2 = mock2.agents.get('root-post-mount-live')!

      const postMountWorker = mock2.createMockAgent(workerId, undefined, {
        meta: {
          parentSession: 'root-post-mount-live' as SessionId,
          origin: 'subagent',
          delegationDepth: 1,
        },
      })
      expect(postMountWorker.tools.size).toBe(0)

      for (const listener of root2.statusListeners) {
        listener({ agent: root2.agent, status: 'running' })
      }
      const exec2 = {
        agent: root2.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext
      await root2.tools
        .get('post_message')!
        .execute({ to: ['@worker-1'], text: '@worker-1 wake live' }, exec2)

      await vi.waitFor(() => {
        expect(postMountWorker.followups.length).toBeGreaterThan(0)
      })
      expect(postMountWorker.tools.has('swarm')).toBe(true)
      expect(postMountWorker.tools.has('post_message')).toBe(true)
      expect(postMountWorker.tools.has('read_board')).toBe(true)
      expect(postMountWorker.tools.has('swarm_wait')).toBe(true)
    })

    it('syncs coordinator to working when activated mid-turn on a running root agent', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-midturn-sync-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-midturn-sync',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      const root2 = mock2.createMockAgent('root-midturn-sync')
      root2.setStatus('running')
      await mock2.commands.get('swarmit')!.handler({
        commandId: 'cmd-midturn-sync' as never,
        agent: root2.agent,
        rawInput: 'resume mid-turn',
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)

      const orch2 = ctx2.agySwarm.getSwarm('root-midturn-sync')!
      expect(orch2.board.member('coordinator')?.status).toBe('working')
      expect(orch2.board.member('coordinator')?.phase).toBe('running')
    })

    it('releases SwarmEntry on root agent/disposed, rehydrates on subsequent resume, and ignores stale disposals', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-disposed-root-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-disposed-cycle',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      const firstHandle = await ctx2.agents.resume({
        resumeSessionId: 'root-disposed-cycle' as SessionId,
      })
      const firstOrch = ctx2.agySwarm.getSwarm('root-disposed-cycle')!
      expect(firstOrch).not.toBeNull()

      const eventsRoute = mock2.routes.get('/api/agy-swarm/events')!
      const sseResp = await eventsRoute.fetch(
        new Request('http://localhost/api/agy-swarm/events?swarmId=root-disposed-cycle'),
      )
      const sseReader = sseResp.body!.getReader()
      expect(new TextDecoder().decode((await sseReader.read()).value)).toContain('event: snapshot')

      mock2.emitAgentDisposed(firstHandle.agent)
      await firstHandle.dispose()
      expect(ctx2.agySwarm.getSwarm('root-disposed-cycle')).toBeNull()
      expect(firstOrch.isClosed()).toBe(true)
      expect((await sseReader.read()).done).toBe(true)

      const secondHandle = await ctx2.agents.resume({
        resumeSessionId: 'root-disposed-cycle' as SessionId,
      })
      const secondOrch = ctx2.agySwarm.getSwarm('root-disposed-cycle')!
      expect(secondOrch).not.toBeNull()
      expect(secondOrch).not.toBe(firstOrch)
      expect(secondOrch.isClosed()).toBe(false)

      mock2.emitAgentDisposed(firstHandle.agent)
      expect(ctx2.agySwarm.getSwarm('root-disposed-cycle')).toBe(secondOrch)
      expect(secondOrch.isClosed()).toBe(false)
      expect(mock2.agents.get('root-disposed-cycle')?.tools.has('read_board')).toBe(true)
      expect(secondHandle.agent.id).toBe('root-disposed-cycle')
    })

    it('retries auto-rehydrate for a replacement root session when an in-flight activation is disposed', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-inflight-dispose-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      await seedPersistedSwarm({
        workspaceDir: ws,
        rootId: 'root-inflight-dispose',
        dataDir,
      })

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      let signalEntered!: () => void
      const entered = new Promise<void>((resolve) => {
        signalEntered = resolve
      })
      let releaseFirst!: () => void
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      const reattachSpy = vi
        .spyOn(DshAgentAdapter.prototype, 'reattachLiveMembers')
        .mockImplementationOnce(async () => {
          signalEntered()
          await firstGate
        })

      try {
        const agent1 = mock2.createMockAgent('root-inflight-dispose')
        const firstResume = mock2.emitAgentCreated(agent1.agent, 'resume')
        await entered

        mock2.emitAgentDisposed(agent1.agent)
        const agent2 = mock2.createMockAgent('root-inflight-dispose')
        const secondResume = mock2.emitAgentCreated(agent2.agent, 'resume')

        releaseFirst()
        await Promise.all([firstResume, secondResume])

        const orch2 = ctx2.agySwarm.getSwarm('root-inflight-dispose')
        expect(orch2).not.toBeNull()
        expect(orch2?.isClosed()).toBe(false)
        expect(agent2.tools.has('swarm')).toBe(true)
        expect(agent2.tools.has('read_board')).toBe(true)
      } finally {
        reattachSpy.mockRestore()
      }
    })

    it('contains synchronous root inspection errors during agent/created without rejecting resume', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-corrupt-session-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const ctx2 = new Context()
      contexts.push(ctx2)
      const mock2 = createMockHarness(ctx2, ws)
      await ctx2.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx2.plugin(toolsPlugin)
      await ctx2.plugin(commandsPlugin)

      const warnSpy = vi.spyOn(ctx2.logger, 'warn').mockImplementation(() => {})
      const badAgent = {
        id: 'root-corrupt-session' as SessionId,
        get session(): Agent['session'] {
          throw new Error('corrupt session getter')
        },
      } as unknown as Agent

      await expect(mock2.emitAgentCreated(badAgent, 'resume')).resolves.toBeUndefined()
      expect(ctx2.agySwarm.getSwarm('root-corrupt-session')).toBeNull()
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('swarm auto-rehydrate failed for root-corrupt-session'),
      )
      warnSpy.mockRestore()
    })

    it('disposes reopened swarm and rejects activation if root agent is disposed during reopen', async () => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-reopen-dispose-'))
      const ws = join(root, 'ws')
      const dataDir = join(root, 'data')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const ctx = new Context()
      contexts.push(ctx)
      const mock = createMockHarness(ctx, ws)
      await ctx.plugin(hostPlugin, {
        enabled: true,
        dataDir,
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx.plugin(toolsPlugin)
      await ctx.plugin(commandsPlugin)

      const rootHandle = mock.createMockAgent('root-reopen-dispose')
      await mock.commands.get('swarmit')!.handler({
        commandId: 'cmd-rd-1' as never,
        agent: rootHandle.agent,
        rawInput: 'round 1',
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)
      const exec = {
        agent: rootHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext
      await rootHandle.tools
        .get('swarm')!
        .execute({ action: 'add', name: 'worker-1', brief: 'work round 1' }, exec)
      for (const listener of rootHandle.statusListeners) {
        listener({ agent: rootHandle.agent, status: 'running' })
      }
      await rootHandle.tools
        .get('post_message')!
        .execute({ to: [], text: '[done] round 1 done' }, exec)

      const orch = ctx.agySwarm.getSwarm('root-reopen-dispose')!
      expect(orch.board.finished).toBe(true)

      const origReopen = orch.reopen.bind(orch)
      let signalReopenEntered!: () => void
      const reopenEntered = new Promise<void>((resolve) => {
        signalReopenEntered = resolve
      })
      let releaseReopen!: () => void
      const reopenGate = new Promise<void>((resolve) => {
        releaseReopen = resolve
      })
      const reopenSpy = vi.spyOn(orch, 'reopen').mockImplementationOnce(async (options) => {
        signalReopenEntered()
        await reopenGate
        return origReopen(options)
      })

      try {
        const activationPromise = ctx.agySwarm.activateForAgent(
          rootHandle.agent,
          'round 2',
          'swarmit',
        )
        await reopenEntered
        mock.emitAgentDisposed(rootHandle.agent)
        releaseReopen()

        await expect(activationPromise).rejects.toThrow(
          'SwarmBeat root session is no longer active.',
        )
        expect(ctx.agySwarm.getSwarm('root-reopen-dispose')).toBeNull()
        expect(orch.isClosed()).toBe(true)
      } finally {
        reopenSpy.mockRestore()
      }
    })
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
    await mock.commands.get('swarmit')!.handler({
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
    const expectExecutionToolsUnrestricted = () => {
      for (const name of [
        'read',
        'write',
        'edit',
        'apply_patch',
        'bash',
        'pwsh',
        'terminal_send',
        'workflow',
      ]) {
        expect(rootSession.restrictions[0]?.deny).not.toContain(name)
      }
    }
    expectExecutionToolsUnrestricted()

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
    expect(workerHandle.restrictions[0]?.deny).toEqual(rootSession.restrictions[0]?.deny)

    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ to: ['@worker-lc'], text: '@worker-lc please wake up' }, rootExec)
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(workerHandle.followups.length).toBeGreaterThan(0)
    const wakeMsg = workerHandle.followups[workerHandle.followups.length - 1]!
    expect(wakeMsg.source.kind).toBe('agy-swarm/board-wake')
    expect((wakeMsg.source as { readonly form?: string }).form).toBe('notice')

    await rootSession.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] round 1 complete' }, rootExec)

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
    expect(
      rootSession.agent.session
        .snapshotEvents()
        .map((ev) => pluginRecordOf(ev))
        .filter((record) => record?.type === 'plugin:agy-swarm/state'),
    ).toEqual([])
    const latestSnapshot = ctx.agySwarm.getSwarm('root-lifecycle')!.board.projectionSummary()
    expect(latestSnapshot.latest_post?.preview).toContain('[done] round 1 complete')

    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-lc-2' as never,
      agent: rootSession.agent,
      rawInput: 'build round 2',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    expect(rootSession.restrictions).toHaveLength(1)
    expectExecutionToolsUnrestricted()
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
    await mock.commands.get('swarmit')!.handler({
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

  it('unlocks coordinator board tools in DSH after zero-slice and failed-add Turn 1 completion', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-turn1-unlock-'))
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

    const rootSession = mock.createMockAgent('root-zero-unlock')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-z1' as never,
      agent: rootSession.agent,
      rawInput: 'zero-slice turn 1',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-zero-unlock')!
    for (const listener of rootSession.sessionEventListeners) {
      listener(rootSession.agent.session, { type: 'turn/start', data: { turn: 1 } })
    }
    expect(rootSession.tools.has('post_message')).toBe(false)

    for (const stopListener of rootSession.stopListeners) {
      await stopListener({
        agent: rootSession.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
    }
    expect(rootSession.tools.has('post_message')).toBe(false)
    for (const listener of rootSession.sessionEventListeners) {
      listener(rootSession.agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'completed' } },
      })
    }

    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
    expect(rootSession.tools.has('post_message')).toBe(true)
    expect(rootSession.tools.has('read_board')).toBe(true)
    expect(rootSession.tools.has('swarm_wait')).toBe(true)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    for (const listener of rootSession.sessionEventListeners) {
      listener(rootSession.agent.session, { type: 'turn/start', data: { turn: 2 } })
    }
    const readRes = await rootSession.tools.get('read_board')!.execute({ since: 0 }, rootExec)
    expect(readRes).toMatchObject({ ok: true })

    const failedRoot = mock.createMockAgent('root-failed-add-unlock')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-fa1' as never,
      agent: failedRoot.agent,
      rawInput: 'failed add turn 1',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const failedExec = {
      agent: failedRoot.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    for (const listener of failedRoot.sessionEventListeners) {
      listener(failedRoot.agent.session, { type: 'turn/start', data: { turn: 1 } })
    }
    const invalidAdd = await failedRoot.tools
      .get('swarm')!
      .execute(
        { action: 'add', name: 'bad-missing', fork: 'nonexistent', brief: 'fail' },
        failedExec,
      )
    expect(invalidAdd).toMatchObject({ ok: false, code: 'source_unavailable' })
    expect(failedRoot.tools.has('post_message')).toBe(false)

    for (const stopListener of failedRoot.stopListeners) {
      await stopListener({
        agent: failedRoot.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
    }
    for (const listener of failedRoot.sessionEventListeners) {
      listener(failedRoot.agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'completed' } },
      })
    }
    expect(
      ctx.agySwarm.getSwarm('root-failed-add-unlock')?.board.member('coordinator')
        ?.boardToolsUnlocked,
    ).toBe(true)
    expect(failedRoot.tools.has('post_message')).toBe(true)
    expect(failedRoot.tools.has('read_board')).toBe(true)
    expect(failedRoot.tools.has('swarm_wait')).toBe(true)
  })

  it('prevents DSH subagent name collisions for foo_bar vs foo-bar', async () => {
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
    await mock.commands.get('swarmit')!.handler({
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
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: '2_api', brief: 'numeric prefix' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'lead', brief: 'reserved lead name' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'w_lead', brief: 'collides with normalized lead' }, rootExec)

    expect(mock.activations.map((spec) => spec.name)).toEqual([
      'foo-bar',
      'foo-bar-2',
      'w-2-api',
      'w-lead',
      'w-lead-2',
    ])
    for (const activation of mock.activations) {
      expect(activation.name).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
    }
  })

  it('registers identical static agy-swarm:protocol for sibling workers and runtime overview path for narrator', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-prompts-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)
    initGitWorkspace(ws)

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
    await mock.commands.get('swarmit')!.handler({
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
      { action: 'add', name: 'alpha', brief: 'Own part A', paths: ['.'], workspace: 'share' },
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
    await mock.commands.get('swarmit')!.handler({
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
      .execute({ to: [], text: '[checkpoint] alpha unaddressed update' }, {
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
    await mock.commands.get('swarmit')!.handler({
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
        args: { action: 'add', name: '-bad-worker', brief: 'invalid name' },
        code: 'invalid_request',
      },
      { args: { action: 'add', name: 'alpha', brief: '   ' }, code: 'invalid_request' },
      {
        args: { action: 'add', name: 'alpha', workspace: 'share', brief: 'missing scope' },
        code: 'invalid_request',
      },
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
        args: {
          action: 'add',
          name: 'alpha',
          fork: 'coordinator',
          workspace: 'inherit',
          paths: ['.'],
          brief: 'invalid scope',
        },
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
      { action: 'add', name: 'alpha', brief: 'work slice 1. Ask @<mention> and @coordinator' },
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
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'fork slice 2. Ask @name and @alpha' },
      rootExec,
    )) as Record<string, unknown>
    expect(forkRes).toMatchObject({ ok: true, open_board: '' })
    const briefs = orchestrator.board.posts().filter((post) => post.directed_brief)
    expect(briefs[0]?.text).toContain('Ask @<mention> and @coordinator')
    expect(briefs[1]?.text).toContain('Ask @name and @alpha')
    expect(briefs.map((post) => post.route)).toMatchObject([
      { selectors: ['@alpha'], targets: [{ member: 'alpha' }] },
      { selectors: ['@beta'], targets: [{ member: 'beta' }] },
    ])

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

    const forkProfileDir = join(root, 'profiles', 'default')
    mkdirSync(forkProfileDir, { recursive: true })
    ctx.provide('profileContext', { home: root, dir: forkProfileDir })
    ctx.provide('sessions', { flush: async () => true })
    ctx.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: { id, createdAt: mock.agents.get(id)?.agent.session.header.createdAt ?? 0 },
        close: async () => undefined,
      }),
    })
    const forkCfg = {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit' as const,
    }
    await ctx.plugin(hostPlugin, forkCfg)
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-fork-capture')
    await mock.commands.get('swarmit')!.handler({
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

    const execRoute = mock.routes.get('/api/agy-swarm/executor')!
    const curExec = (await (
      await execRoute.fetch(
        new Request('http://localhost/api/agy-swarm/executor?sessionId=sess-fork-capture'),
      )
    ).json()) as { readonly createdAt: number; readonly rev: number }
    expect(
      (
        await execRoute.fetch(
          new Request('http://localhost/api/agy-swarm/executor', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: 'sess-fork-capture',
              provider: 'mock',
              model: 'mock-backup',
              effort: '',
              createdAt: curExec.createdAt,
              rev: curExec.rev,
            }),
          }),
        )
      ).status,
    ).toBe(200)
    onListProvidersHook = () => {
      alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    }
    const openFirstTurnRes = (await swarmTool.execute(
      {
        action: 'add',
        name: 'beta',
        fork: 'alpha',
        brief: 'fork open first turn',
      },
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
      {
        action: 'add',
        name: 'peer',
        n: 2,
        fork: 'alpha',
        brief: 'inherit turn 1 only',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(batchRes).toMatchObject({ ok: true })
    expect(orchestrator.board.head).toBe(headBeforeBatch + 2)
    expect(mock.agentCreates).toHaveLength(2)

    for (const createCall of mock.agentCreates) {
      expect(createCall.meta?.isSeeded).toBe(true)
      expect(mock.agents.get(createCall.sessionId)?.modelSelections).toEqual([
        { provider: 'mock', model: 'mock-backup' },
      ])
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

  it('routes coordinator, self, and peer explicit forks through SeededAgentSpawnStrategy while reserving subagent spawn for cold starts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-unified-forks-'))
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

    const rootSession = mock.createMockAgent('sess-unified-root')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-unified-forks' as never,
      agent: rootSession.agent,
      rawInput: 'verify unified seeded forks',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootSession.tools.get('swarm')!

    const appendAssistantTurn = (
      handle: MockAgentHandle,
      turn: number,
      factText: string,
      closeTurn: boolean,
    ): void => {
      handle.agent.session.append('turn/start', { turn })
      handle.agent.session.append(
        'user/message',
        createUserMessage({
          content: [{ type: 'text', text: `turn ${String(turn)} prompt` }],
          source: { kind: 'user' },
        }),
        { surfaceOp: 'append' },
      )
      handle.agent.session.append(
        'assistant/message',
        {
          turn,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: factText }],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
        { surfaceOp: 'append' },
      )
      if (closeTurn) {
        handle.agent.session.append('turn/end', { turn, reason: { kind: 'completed' } })
      }
    }

    appendAssistantTurn(rootSession, 1, 'COORD_CLOSED_FACT', true)
    const coordClosedSeq = Number(rootSession.agent.session.seq)
    appendAssistantTurn(rootSession, 2, 'COORD_OPEN_FACT', false)

    await coordSwarm.execute(
      { action: 'add', name: 'worker-a', brief: 'cold worker baseline' },
      rootExec,
    )
    expect(mock.activations).toHaveLength(1)
    expect(mock.activations[0]?.provider).toBe('spawn')
    expect(mock.agentCreates).toHaveLength(0)

    const workerAId = mock.activations[0]!.childId!
    const workerAHandle = mock.agents.get(workerAId)!
    for (const listener of workerAHandle.statusListeners) {
      listener({ agent: workerAHandle.agent, status: 'running' })
    }
    appendAssistantTurn(workerAHandle, 1, 'WORKER_A_CLOSED_FACT', true)
    const workerAClosedSeq = Number(workerAHandle.agent.session.seq)
    appendAssistantTurn(workerAHandle, 2, 'WORKER_A_OPEN_FACT', false)

    const coordForkRes = (await coordSwarm.execute(
      { action: 'add', name: 'coord-fork', fork: 'coordinator', brief: 'branch coordinator' },
      rootExec,
    )) as Record<string, unknown>
    expect(coordForkRes).toMatchObject({ ok: true })
    expect(mock.activations).toHaveLength(1)
    expect(mock.agentCreates).toHaveLength(1)

    const coordCreate = mock.agentCreates[0]!
    expect(coordCreate.meta).toMatchObject({
      isSeeded: true,
      origin: 'subagent',
      delegationDepth: 1,
      parentSession: rootSession.agent.id,
    })
    expect(coordCreate.inheritedEventCount).toBe(coordClosedSeq)
    expect(coordCreate.parentSource).toEqual({
      sessionId: rootSession.agent.id,
      endSeq: coordClosedSeq,
    })
    const coordSeedJson = JSON.stringify(coordCreate.seed)
    expect(coordSeedJson).toContain('COORD_CLOSED_FACT')
    expect(coordSeedJson).not.toContain('COORD_OPEN_FACT')

    const workerASwarm = workerAHandle.tools.get('swarm')!
    const workerAExec = {
      agent: workerAHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const selfForkRes = (await workerASwarm.execute(
      { action: 'add', name: 'self-fork', fork: 'worker-a', brief: 'self fork helper' },
      workerAExec,
    )) as Record<string, unknown>
    expect(selfForkRes).toMatchObject({ ok: true })
    expect(mock.activations).toHaveLength(1)
    expect(mock.agentCreates).toHaveLength(2)

    const selfCreate = mock.agentCreates[1]!
    expect(selfCreate.meta).toMatchObject({
      isSeeded: true,
      origin: 'subagent',
      delegationDepth: 2,
      parentSession: workerAId,
    })
    expect(selfCreate.inheritedEventCount).toBe(workerAClosedSeq)
    expect(selfCreate.parentSource).toEqual({
      sessionId: workerAId,
      endSeq: workerAClosedSeq,
    })
    const selfSeedJson = JSON.stringify(selfCreate.seed)
    expect(selfSeedJson).toContain('WORKER_A_CLOSED_FACT')
    expect(selfSeedJson).not.toContain('WORKER_A_OPEN_FACT')

    const peerForkRes = (await coordSwarm.execute(
      { action: 'add', name: 'peer-fork', fork: 'worker-a', brief: 'peer fork from worker-a' },
      rootExec,
    )) as Record<string, unknown>
    expect(peerForkRes).toMatchObject({ ok: true })
    expect(mock.activations).toHaveLength(1)
    expect(mock.agentCreates).toHaveLength(3)

    const peerCreate = mock.agentCreates[2]!
    expect(peerCreate.meta).toMatchObject({
      isSeeded: true,
      origin: 'subagent',
      delegationDepth: 1,
      parentSession: rootSession.agent.id,
    })
    expect(peerCreate.inheritedEventCount).toBe(workerAClosedSeq)
    expect(peerCreate.parentSource).toEqual({
      sessionId: workerAId,
      endSeq: workerAClosedSeq,
    })
    const peerSeedJson = JSON.stringify(peerCreate.seed)
    expect(peerSeedJson).toContain('WORKER_A_CLOSED_FACT')
    expect(peerSeedJson).not.toContain('WORKER_A_OPEN_FACT')

    const coldControlRes = (await coordSwarm.execute(
      { action: 'add', name: 'cold-control', brief: 'cold control worker' },
      rootExec,
    )) as Record<string, unknown>
    expect(coldControlRes).toMatchObject({ ok: true })
    expect(mock.activations).toHaveLength(2)
    expect(mock.activations[1]?.provider).toBe('spawn')
    expect(mock.agentCreates).toHaveLength(3)
    const coldControlPrompt = JSON.stringify(mock.activations[1]?.prompt)
    expect(coldControlPrompt).not.toContain('COORD_CLOSED_FACT')
    expect(coldControlPrompt).not.toContain('WORKER_A_CLOSED_FACT')
  })

  it('delivers one combined followup without inject after board.append on seeded forks and rolls back DSH child on board.append failure', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-seeded-msg-'))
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

    const rootSession = mock.createMockAgent('sess-seeded-msg')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-seeded-msg' as never,
      agent: rootSession.agent,
      rawInput: 'verify combined followup and rollback',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootSession.tools.get('swarm')!

    await coordSwarm.execute({ action: 'add', name: 'alpha', brief: 'gather context' }, rootExec)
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
          content: [{ type: 'text', text: 'ALPHA_FACT_1' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const orchestrator = ctx.agySwarm.getSwarm('sess-seeded-msg')!
    const originalAppend = orchestrator.board.append.bind(orchestrator.board)
    let failNextAppend = true
    const observedOrder: string[] = []
    vi.spyOn(orchestrator.board, 'append').mockImplementation(async (input) => {
      if (failNextAppend) {
        failNextAppend = false
        throw new Error('ENOSPC: simulated board failure')
      }
      if (input.text.includes('@beta')) {
        observedOrder.push('board.append')
      }
      return originalAppend(input)
    })

    const failAppendRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'beta',
        fork: 'alpha',
        brief: 'retryable seeded brief',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(failAppendRes).sort()).toEqual([
      'code',
      'failed',
      'ok',
      'reason',
      'started',
      'unattempted',
    ])
    expect(failAppendRes['ok']).toBe(false)
    expect(failAppendRes['code']).toBe('partial_failure')
    expect(String(failAppendRes['reason'])).toMatch(/ENOSPC: simulated board failure/)
    expect(failAppendRes['started']).toEqual([])
    expect(failAppendRes['failed']).toEqual(['beta'])
    expect(failAppendRes['unattempted']).toEqual([])

    expect(mock.agentCreates).toHaveLength(1)
    const failedBetaId = mock.agentCreates[0]!.sessionId
    expect(mock.agents.get(failedBetaId)).toBeUndefined()
    expect(orchestrator.board.member('beta')).toBeNull()
    expectAllocatedRoots(orchestrator, [])

    const retryRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'beta',
        fork: 'alpha',
        brief: 'retryable seeded brief',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(retryRes).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(mock.agentCreates).toHaveLength(2)
    const retryBetaId = mock.agentCreates[1]!.sessionId
    const retryBetaHandle = mock.agents.get(retryBetaId)!
    expect(retryBetaHandle).toBeDefined()
    expect(orchestrator.board.member('beta')?.dsh_subagent_name).toBe('beta')
    expect(retryBetaHandle.injected).toHaveLength(0)
    expect(retryBetaHandle.followups).toHaveLength(1)

    const followup = retryBetaHandle.followups[0]!
    expect(followup.source.kind).toBe('agy-swarm/board-wake')
    const block = followup.content[0] as { readonly type: string; readonly text: string }
    expect(block.type).toBe('text')
    const idxOpen = block.text.indexOf('<fork_notice>')
    const idxClose = block.text.indexOf('</fork_notice>')
    const idxPreamble = block.text.indexOf(
      "You are @beta. Everything before this turn is @alpha's memory",
    )
    const idxBrief = block.text.indexOf('@beta retryable seeded brief')
    expect(idxOpen).toBeGreaterThanOrEqual(0)
    expect(idxClose).toBeGreaterThan(idxOpen)
    expect(idxPreamble).toBeGreaterThan(idxClose)
    expect(idxBrief).toBeGreaterThan(idxPreamble)
    expect(observedOrder).toEqual(['board.append'])
  })

  it.each([
    { hostVersion: '0.3.0-rc.1', invokeSetup: true, checkParentSource: true },
    { hostVersion: 'mock-without-setup', invokeSetup: false, checkParentSource: true },
  ])(
    'applies and verifies delegated permissions on seeded forks ($hostVersion)',
    async ({ invokeSetup, checkParentSource }) => {
      const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-perms-ok-'))
      const ws = join(root, 'ws')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const ctx = new Context()
      contexts.push(ctx)
      const mock = createMockHarness(ctx, ws)

      const composedPresets = new WeakMap<object, string>()
      const composeFromCalls: Array<{ childCtx: unknown; parentCtx: unknown }> = []
      const readLastEventData = (
        session: {
          readonly snapshotEvents: () => readonly {
            readonly type: unknown
            readonly data: unknown
          }[]
        },
        eventType: string,
      ): Readonly<Record<string, unknown>> | undefined => {
        const events = session.snapshotEvents()
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const ev = events[i]
          if (ev !== undefined && String(ev.type) === eventType) {
            return ev.data as Readonly<Record<string, unknown>>
          }
        }
        return undefined
      }

      ctx.provide('permissionPresets', {
        current: (session: Session) => {
          const ev = readLastEventData(session, 'permission/preset')
          return typeof ev?.['preset'] === 'string' ? ev['preset'] : 'default'
        },
      })
      const existingSandboxPolicy = ctx.reflect.get('sandboxPolicy') as {
        overrideOf?: (session: Session) => string | undefined
      }
      existingSandboxPolicy.overrideOf = (session: Session) => {
        const ev = readLastEventData(session, 'sandbox/mode')
        return typeof ev?.['mode'] === 'string' ? ev['mode'] : undefined
      }
      ctx.provide('approval', {
        overrideOf: (session: Session) => {
          const ev = readLastEventData(session, 'approval/policy')
          return typeof ev?.['policy'] === 'string' ? ev['policy'] : undefined
        },
      })
      ctx.provide('agentPresets', {
        composedPreset: (targetCtx: object) => composedPresets.get(targetCtx),
        composeFrom: (childCtx: object, parentCtx: object) => {
          composeFromCalls.push({ childCtx, parentCtx })
          const preset = composedPresets.get(parentCtx)
          if (preset !== undefined) {
            composedPresets.set(childCtx, preset)
          }
          return preset
        },
      })

      if (!invokeSetup) {
        const originalAgents = ctx.reflect.get('agents') as {
          create: (opts: CreateAgentOptions) => Promise<unknown>
        }
        const origCreate = originalAgents.create.bind(originalAgents)
        originalAgents.create = (opts: CreateAgentOptions) => {
          const withoutSetup: CreateAgentOptions = { ...opts }
          delete (withoutSetup as { setup?: unknown }).setup
          return origCreate(withoutSetup)
        }
      }

      await ctx.plugin(hostPlugin, {
        enabled: true,
        dataDir: join(root, 'data'),
        maxLiveWorkers: 8,
        defaultWorkspaceMode: 'inherit',
      })
      await ctx.plugin(toolsPlugin)
      await ctx.plugin(commandsPlugin)

      const rootSession = mock.createMockAgent('sess-perms-root')
      composedPresets.set(rootSession.agent.ctx, 'strict-preset')
      ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
        'permission/preset',
        { preset: 'auto' },
      )
      ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
        'sandbox/mode',
        { mode: 'workspace-write', source: 'user' },
      )

      await mock.commands.get('swarmit')!.handler({
        commandId: 'cmd-perms-ok' as never,
        agent: rootSession.agent,
        rawInput: 'verify delegated permissions',
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)

      const rootExec = {
        agent: rootSession.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext
      const coordSwarm = rootSession.tools.get('swarm')!

      rootSession.agent.session.append('turn/start', { turn: 1 })
      rootSession.agent.session.append(
        'assistant/message',
        {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'COORD_FACT' }],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
        { surfaceOp: 'append' },
      )
      rootSession.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const coordEndSeq = Number(rootSession.agent.session.seq)

      const childRes = (await coordSwarm.execute(
        { action: 'add', name: 'perm-child', fork: 'coordinator', brief: 'check permissions' },
        rootExec,
      )) as Record<string, unknown>
      expect(childRes).toMatchObject({ ok: true })
      await Promise.resolve()

      expect(mock.agentCreates).toHaveLength(1)
      const createOpts = mock.agentCreates[0]!
      expect(createOpts.meta).toMatchObject({
        isSeeded: true,
        origin: 'subagent',
        delegationDepth: 1,
        agentPreset: 'strict-preset',
        parentSession: rootSession.agent.id,
      })
      expect(createOpts.inheritedEventCount).toBe(coordEndSeq)
      if (checkParentSource) {
        expect(createOpts.parentSource).toEqual({
          sessionId: rootSession.agent.id,
          endSeq: coordEndSeq,
        })
      }

      const childHandle = mock.agents.get(createOpts.sessionId)!
      expect(childHandle).toBeDefined()
      expect(composedPresets.get(childHandle.agent.ctx)).toBe('strict-preset')
      expect(composeFromCalls).toHaveLength(1)
      expect(readLastEventData(childHandle.agent.session, 'sandbox/mode')).toEqual({
        mode: 'workspace-write',
        source: 'delegation',
      })
      expect(readLastEventData(childHandle.agent.session, 'approval/policy')).toEqual({
        policy: 'never',
        source: 'delegation',
      })
      expect(readLastEventData(childHandle.agent.session, 'permission/preset')).toEqual({
        preset: 'auto',
      })
      expect(childHandle.injected).toHaveLength(0)
      expect(childHandle.followups).toHaveLength(1)

      for (const listener of childHandle.statusListeners) {
        listener({ agent: childHandle.agent, status: 'running' })
      }
      childHandle.agent.session.append('turn/start', { turn: 2 })
      childHandle.agent.session.append(
        'assistant/message',
        {
          turn: 2,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'CHILD_FACT' }],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
        { surfaceOp: 'append' },
      )
      childHandle.agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
      ;(childHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
        'permission/preset',
        { preset: 'danger-full-access' },
      )
      ;(childHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
        'sandbox/mode',
        { mode: 'read-only', source: 'user' },
      )

      const grandchildRes = (await childHandle.tools
        .get('swarm')!
        .execute(
          { action: 'add', name: 'perm-grandchild', fork: 'perm-child', brief: 'depth 2 check' },
          {
            agent: childHandle.agent,
            signal: new AbortController().signal,
            concludeTurn: vi.fn(),
          } as unknown as ToolRunContext,
        )) as Record<string, unknown>
      expect(grandchildRes).toMatchObject({ ok: true })
      const grandchildOpts = mock.agentCreates[1]!
      expect(grandchildOpts.meta).toMatchObject({
        isSeeded: true,
        origin: 'subagent',
        delegationDepth: 2,
        agentPreset: 'strict-preset',
        parentSession: childHandle.agent.id,
      })
      const grandchildHandle = mock.agents.get(grandchildOpts.sessionId)!
      expect(readLastEventData(grandchildHandle.agent.session, 'permission/preset')).toEqual({
        preset: 'danger-full-access',
      })
      expect(readLastEventData(grandchildHandle.agent.session, 'sandbox/mode')).toEqual({
        mode: 'read-only',
        source: 'delegation',
      })
    },
  )

  it('fails closed with fork_boundary_unsupported and rolls back member, workspace, and subagent name on unbridgeable permission or boundary gaps', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-perms-fail-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    let failCreateWithBoundary = false
    const mock = createMockHarness(ctx, ws, {
      onAgentCreate: () => {
        if (failCreateWithBoundary) {
          throw Object.assign(new Error('fork parent prefix not persisted'), {
            code: 'SESSION_FORK_PREFIX_NOT_PERSISTED',
          })
        }
      },
    })

    let failPresetCompose = false
    let failPermissionVerify = false
    let failSandboxVerify = false
    const composedPresets = new WeakMap<object, string>()
    const readLastEventData = (
      session: {
        readonly snapshotEvents: () => readonly {
          readonly type: unknown
          readonly data: unknown
        }[]
      },
      eventType: string,
    ): Readonly<Record<string, unknown>> | undefined => {
      const events = session.snapshotEvents()
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const ev = events[i]
        if (ev !== undefined && (ev.type as string) === eventType) {
          return ev.data as unknown as Readonly<Record<string, unknown>>
        }
      }
      return undefined
    }

    ctx.provide('permissionPresets', {
      current: (session: Session) => {
        if (failPermissionVerify && session.header.origin === 'subagent') {
          return 'default'
        }
        const ev = readLastEventData(session, 'permission/preset')
        return typeof ev?.['preset'] === 'string' ? ev['preset'] : 'default'
      },
    })
    const existingSandboxPolicy = ctx.reflect.get('sandboxPolicy') as {
      overrideOf?: (session: Session) => string | undefined
    }
    existingSandboxPolicy.overrideOf = (session: Session) => {
      if (failSandboxVerify && session.header.origin === 'subagent') {
        return undefined
      }
      const ev = readLastEventData(session, 'sandbox/mode')
      return typeof ev?.['mode'] === 'string' ? ev['mode'] : undefined
    }
    ctx.provide('approval', {
      overrideOf: (session: Session) => {
        const ev = readLastEventData(session, 'approval/policy')
        return typeof ev?.['policy'] === 'string' ? ev['policy'] : undefined
      },
    })
    ctx.provide('agentPresets', {
      composedPreset: (targetCtx: object) => composedPresets.get(targetCtx),
      composeFrom: (childCtx: object, parentCtx: object) => {
        if (failPresetCompose) {
          throw new Error('Parent preset revision is unavailable')
        }
        const preset = composedPresets.get(parentCtx)
        if (preset !== undefined) {
          composedPresets.set(childCtx, preset)
        }
        return preset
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

    const rootSession = mock.createMockAgent('sess-perms-fail')
    composedPresets.set(rootSession.agent.ctx, 'strict-preset')
    ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'auto' },
    )
    ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'workspace-write', source: 'user' },
    )

    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-perms-fail' as never,
      agent: rootSession.agent,
      rawInput: 'verify fail-closed permission gaps',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootSession.tools.get('swarm')!

    rootSession.agent.session.append('turn/start', { turn: 1 })
    rootSession.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'COORD_CLOSED' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const orchestrator = ctx.agySwarm.getSwarm('sess-perms-fail')!
    const assertFailedClosed = async (
      setupFailure: () => void,
      resetFailure: () => void,
    ): Promise<void> => {
      const createsBefore = mock.agentCreates.length
      const headBefore = orchestrator.board.head
      setupFailure()
      const res = (await coordSwarm.execute(
        {
          action: 'add',
          name: 'blocked-fork',
          fork: 'coordinator',
          brief: 'must fail closed',
          paths: ['.'],
          workspace: 'share',
        },
        rootExec,
      )) as Record<string, unknown>
      resetFailure()
      expect(Object.keys(res).sort()).toEqual(['code', 'ok', 'reason'])
      expect(res['ok']).toBe(false)
      expect(res['code']).toBe('fork_boundary_unsupported')
      expect(orchestrator.board.member('blocked-fork')).toBeNull()
      expect(orchestrator.board.head).toBe(headBefore)
      expectAllocatedRoots(orchestrator, [])
      for (const created of mock.agentCreates.slice(createsBefore)) {
        expect(mock.agents.get(created.sessionId)).toBeUndefined()
      }
    }

    await assertFailedClosed(
      () => {
        failPresetCompose = true
      },
      () => {
        failPresetCompose = false
      },
    )
    await assertFailedClosed(
      () => {
        failPermissionVerify = true
      },
      () => {
        failPermissionVerify = false
      },
    )
    await assertFailedClosed(
      () => {
        failSandboxVerify = true
      },
      () => {
        failSandboxVerify = false
      },
    )
    await assertFailedClosed(
      () => {
        failCreateWithBoundary = true
      },
      () => {
        failCreateWithBoundary = false
      },
    )

    const wd = ctx.reflect.get('workingDirectory') as Record<string, unknown>
    for (const method of ['get', 'set']) {
      const original = wd[method]
      await assertFailedClosed(
        () => {
          wd[method] = true
        },
        () => {
          wd[method] = original
        },
      )
    }

    const retryOk = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'blocked-fork',
        fork: 'coordinator',
        brief: 'succeeds cleanly after recovery',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(retryOk).toMatchObject({ ok: true })
    expect(orchestrator.board.member('blocked-fork')?.dsh_subagent_name).toBe('blocked-fork')
  })

  it('rejects malformed fork snapshot payloads via runtime type guard with fork_boundary_unsupported without re-reading live session', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-bad-snapshot-payload-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    const rootSession = mock.createMockAgent('sess-bad-payload')
    rootSession.agent.session.append('turn/start', { turn: 1 })
    rootSession.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'LIVE_TURN_INPUT' }],
        source: { kind: 'user' },
      }),
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'LIVE_VERBATIM_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const liveEndSeq = Number(rootSession.agent.session.seq)
    const snapshotSpy = vi.spyOn(rootSession.agent.session, 'snapshotEvents')

    provideDsh03RuntimeProvider(ctx)
    const adapter = new DshAgentAdapter(ctx, rootSession.agent)
    await expect(
      adapter.createMember({
        name: 'child-from-invalid-payload',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'reject invalid snapshot payload',
        systemPrompt: 'worker prompt',
        workspace: { kind: 'inherit', path: ws, owned: false },
        addedBy: 'coordinator',
        forkFrom: {
          name: 'coordinator',
          conversationId: rootSession.agent.id,
          dshSessionId: rootSession.agent.id,
          forkNotice: '<fork_notice>\n</fork_notice>',
          forkPreamble: 'You are @child-from-invalid-payload.',
          sourceState: 'active',
          snapshot: {
            sourceName: 'coordinator',
            sourceSessionId: rootSession.agent.id,
            endSeq: liveEndSeq,
            inheritedEventCount: liveEndSeq,
            repaired: false,
            sourceState: 'active',
            payload: [{ type: 'turn/start', seq: 'bad-seq', time: 1, data: {} }],
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'fork_boundary_unsupported' })

    await expect(
      adapter.createMember({
        name: 'child-from-non-contiguous-payload',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'reject non-contiguous snapshot payload',
        systemPrompt: 'worker prompt',
        workspace: { kind: 'inherit', path: ws, owned: false },
        addedBy: 'coordinator',
        forkFrom: {
          name: 'coordinator',
          conversationId: rootSession.agent.id,
          dshSessionId: rootSession.agent.id,
          forkNotice: '<fork_notice>\n</fork_notice>',
          forkPreamble: 'You are @child-from-non-contiguous-payload.',
          sourceState: 'active',
          snapshot: {
            sourceName: 'coordinator',
            sourceSessionId: rootSession.agent.id,
            endSeq: liveEndSeq,
            inheritedEventCount: liveEndSeq,
            repaired: false,
            sourceState: 'active',
            payload: [
              { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
              {
                type: 'turn/end',
                seq: 2,
                time: 2,
                data: { turn: 1, reason: { kind: 'completed' } },
              },
            ],
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'fork_boundary_unsupported' })
    expect(snapshotSpy).not.toHaveBeenCalled()
    expect(mock.agents.size).toBe(1)
    snapshotSpy.mockRestore()
    adapter.dispose()
  })

  it('reuses a prepared live fork snapshot in createMember without re-reading or re-flushing, and rejects missing snapshot with fork_boundary_unsupported', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-reuse-snapshot-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    let flushCalls = 0
    const rootSession = mock.createMockAgent('sess-reuse-snapshot')
    ctx.provide('sessions', {
      get: (id: string) => (id === rootSession.agent.id ? rootSession.agent.session : undefined),
      flush: async () => {
        flushCalls += 1
        return true
      },
    })

    rootSession.agent.session.append('turn/start', { turn: 1 })
    rootSession.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'LIVE_REUSE_INPUT' }],
        source: { kind: 'user' },
      }),
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'LIVE_REUSE_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const board = new Board({ dir: join(root, 'board') })
    board.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: rootSession.agent.id,
      dsh_session_id: rootSession.agent.id,
      model: 'mock-fast',
      status: 'working',
      phase: 'running',
      added_by: 'coordinator',
    })
    provideDsh03RuntimeProvider(ctx)
    const adapter = new DshAgentAdapter(ctx, rootSession.agent)
    const coordRecord = board.member('coordinator')!
    const cursor = adapter.captureForkCursor(coordRecord)
    expect(cursor.ok).toBe(true)
    if (!cursor.ok) return
    const prepared = await adapter.prepareForkSnapshot(cursor.value)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.value.repaired).toBe(false)
    expect(prepared.value.endSeq).toBe(4)
    expect(prepared.value.inheritedEventCount).toBe(4)
    expect(flushCalls).toBe(1)

    const snapshotSpy = vi.spyOn(rootSession.agent.session, 'snapshotEvents')
    flushCalls = 0
    const fromPrepared = await adapter.createMember({
      name: 'child-reused',
      role: 'worker',
      selection: { provider: 'mock', model: 'mock-fast' },
      brief: 'reuse prepared snapshot',
      systemPrompt: 'worker prompt',
      workspace: { kind: 'inherit', path: ws, owned: false },
      addedBy: 'coordinator',
      forkFrom: {
        name: 'coordinator',
        conversationId: rootSession.agent.id,
        dshSessionId: rootSession.agent.id,
        forkNotice: '<fork_notice>\n</fork_notice>',
        forkPreamble: 'You are @child-reused.',
        sourceState: 'active',
        snapshot: prepared.value,
      },
    })
    expect(snapshotSpy).not.toHaveBeenCalled()
    expect(flushCalls).toBe(0)
    expect(
      JSON.stringify(mock.agents.get(fromPrepared.dshSessionId!)!.agent.session.snapshotEvents()),
    ).toContain('LIVE_REUSE_FACT')

    await expect(
      adapter.createMember({
        name: 'child-missing-snapshot',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'reject missing prepared snapshot',
        systemPrompt: 'worker prompt',
        workspace: { kind: 'inherit', path: ws, owned: false },
        addedBy: 'coordinator',
        forkFrom: {
          name: 'coordinator',
          conversationId: rootSession.agent.id,
          dshSessionId: rootSession.agent.id,
          forkNotice: '<fork_notice>\n</fork_notice>',
          forkPreamble: 'You are @child-missing-snapshot.',
          sourceState: 'active',
        },
      }),
    ).rejects.toMatchObject({ code: 'fork_boundary_unsupported' })
    expect(snapshotSpy).not.toHaveBeenCalled()
    expect(flushCalls).toBe(0)

    snapshotSpy.mockRestore()
    adapter.dispose()
    board.close()
  })

  it('downgrades elevated peer permissions to caller deployment mode and fails closed on unbridgeable preset elevation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-peer-perms-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    const readLastEventData = (
      session: {
        readonly snapshotEvents: () => readonly {
          readonly type: unknown
          readonly data: unknown
        }[]
      },
      eventType: string,
    ): Readonly<Record<string, unknown>> | undefined => {
      const events = session.snapshotEvents()
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const ev = events[i]
        if (ev !== undefined && (ev.type as string) === eventType) {
          return ev.data as Readonly<Record<string, unknown>>
        }
      }
      return undefined
    }

    ctx.provide('permissionPresets', {
      current: (session: Session) => {
        const ev = readLastEventData(session, 'permission/preset')
        return typeof ev?.['preset'] === 'string' ? ev['preset'] : 'default'
      },
    })
    const existingSandboxPolicy = ctx.reflect.get('sandboxPolicy') as {
      defaultMode?: string
      overrideOf?: (session: Session) => string | undefined
      resolve?: (request?: { readonly session?: Session }) => { readonly mode?: string }
    }
    existingSandboxPolicy.defaultMode = 'workspace-write'
    existingSandboxPolicy.overrideOf = (session: Session) => {
      const ev = readLastEventData(session, 'sandbox/mode')
      return typeof ev?.['mode'] === 'string' ? ev['mode'] : undefined
    }
    const resolveSandbox = existingSandboxPolicy.resolve!
    existingSandboxPolicy.resolve = (request?: { readonly session?: Session }) => ({
      ...(request?.session ? resolveSandbox(request) : {}),
      mode:
        (request?.session !== undefined
          ? existingSandboxPolicy.overrideOf?.(request.session)
          : undefined) ?? 'workspace-write',
    })
    ctx.provide('approval', {
      overrideOf: (session: Session) => {
        const ev = readLastEventData(session, 'approval/policy')
        return typeof ev?.['policy'] === 'string' ? ev['policy'] : undefined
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

    const rootSession = mock.createMockAgent('sess-peer-perms')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-peer-perms' as never,
      agent: rootSession.agent,
      rawInput: 'verify peer permission downgrade',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('sess-peer-perms')!

    await coordSwarm.execute({ action: 'add', name: 'peer-high', brief: 'elevated peer' }, rootExec)
    const peerId = mock.activations[0]!.childId!
    const peerHandle = mock.agents.get(peerId)!
    for (const listener of peerHandle.statusListeners) {
      listener({ agent: peerHandle.agent, status: 'running' })
    }
    ;(peerHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'danger-full-access', source: 'user' },
    )
    ;(peerHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'auto' },
    )
    peerHandle.agent.session.append('turn/start', { turn: 1 })
    peerHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'ELEVATED_PEER_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    peerHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const headBeforeFail = orchestrator.board.head
    const failDefaultCaller = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'blocked-default',
        fork: 'peer-high',
        brief: 'default caller cannot mask auto preset in non-deriving mock',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(failDefaultCaller).sort()).toEqual(['code', 'ok', 'reason'])
    expect(failDefaultCaller['ok']).toBe(false)
    expect(failDefaultCaller['code']).toBe('fork_boundary_unsupported')
    expect(orchestrator.board.member('blocked-default')).toBeNull()
    expect(orchestrator.board.head).toBe(headBeforeFail)
    expectAllocatedRoots(orchestrator, [])
    const failedCreateId = mock.agentCreates[0]!.sessionId
    expect(mock.agents.get(failedCreateId)).toBeUndefined()

    ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'workspace-write' },
    )
    const okDowngrade = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'blocked-default',
        fork: 'peer-high',
        brief: 'downgrades to deployment default workspace-write',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(okDowngrade).toMatchObject({ ok: true })
    const okHandle = mock.agents.get(mock.agentCreates[1]!.sessionId)!
    expect(readLastEventData(okHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'workspace-write',
      source: 'delegation',
    })
    expect(readLastEventData(okHandle.agent.session, 'approval/policy')).toEqual({
      policy: 'never',
      source: 'delegation',
    })
    expect(readLastEventData(okHandle.agent.session, 'permission/preset')).toEqual({
      preset: 'workspace-write',
    })
  })

  it('allows DSH pinInitialPermission default sandbox mode on unswitched child creation while failing closed on mismatch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-pin-initial-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    const readLastEventData = (
      session: {
        readonly snapshotEvents: () => readonly {
          readonly type: unknown
          readonly data: unknown
        }[]
      },
      eventType: string,
    ): Readonly<Record<string, unknown>> | undefined => {
      const events = session.snapshotEvents()
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const ev = events[i]
        if (ev !== undefined && (ev.type as string) === eventType) {
          return ev.data as Readonly<Record<string, unknown>>
        }
      }
      return undefined
    }

    const existingSandboxPolicy = ctx.reflect.get('sandboxPolicy') as {
      defaultMode?: string
      overrideOf?: (session: Session) => string | undefined
      resolve?: (request?: { readonly session?: Session }) => { readonly mode?: string }
    }
    existingSandboxPolicy.defaultMode = 'workspace-write'
    existingSandboxPolicy.overrideOf = (session: Session) => {
      const ev = readLastEventData(session, 'sandbox/mode')
      return typeof ev?.['mode'] === 'string' ? ev['mode'] : undefined
    }
    const resolveSandbox = existingSandboxPolicy.resolve!
    existingSandboxPolicy.resolve = (request?: { readonly session?: Session }) => ({
      ...(request?.session ? resolveSandbox(request) : {}),
      mode:
        (request?.session !== undefined
          ? existingSandboxPolicy.overrideOf?.(request.session)
          : undefined) ?? 'workspace-write',
    })

    let pinOnCreatedMode: 'workspace-write' | 'danger-full-access' = 'workspace-write'
    ctx.on('agent/created', ({ agent }) => {
      if (agent.session.header.origin === 'subagent') {
        ;(agent.session as unknown as { append(t: string, d: unknown): void }).append(
          'sandbox/mode',
          { mode: pinOnCreatedMode },
        )
      }
    })

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-pin-initial')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-pin-initial' as never,
      agent: rootSession.agent,
      rawInput: 'verify pinInitialPermission default sandbox compatibility',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    rootSession.agent.session.append('turn/start', { turn: 1 })
    rootSession.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'COORD_UNSWITCHED_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const coordSwarm = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('sess-pin-initial')!

    const okRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'child-default-pin',
        fork: 'coordinator',
        brief: 'default mode pinned at agent/created should succeed',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(okRes).toMatchObject({ ok: true })
    const createdHandle = mock.agents.get(mock.agentCreates[0]!.sessionId)!
    expect(readLastEventData(createdHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'workspace-write',
    })

    pinOnCreatedMode = 'danger-full-access'
    const headBeforeFail = orchestrator.board.head
    const badRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'child-bad-pin',
        fork: 'coordinator',
        brief: 'mismatched elevated mode pinned at agent/created must fail closed',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(badRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(badRes['ok']).toBe(false)
    expect(badRes['code']).toBe('fork_boundary_unsupported')
    expect(orchestrator.board.member('child-bad-pin')).toBeNull()
    expect(orchestrator.board.head).toBe(headBeforeFail)
    expect(mock.agents.get(mock.agentCreates[1]!.sessionId)).toBeUndefined()
  })

  it('executes explicit forks cleanly with class-instance permission services without detaching this', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-class-instance-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    interface SnapshotReadableSession {
      readonly snapshotEvents: () => readonly { readonly type: unknown; readonly data: unknown }[]
    }

    class LastEventReader {
      protected readField(
        session: SnapshotReadableSession,
        eventType: string,
        key: string,
      ): string | undefined {
        const events = session.snapshotEvents()
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const ev = events[i]
          if (ev !== undefined && (ev.type as string) === eventType) {
            const val = (ev.data as Readonly<Record<string, unknown>>)[key]
            if (typeof val === 'string') return val
          }
        }
        return undefined
      }
    }

    class ClassPermissionPresets extends LastEventReader {
      private readonly defaultPreset = 'workspace-write'

      current(session: SnapshotReadableSession): string {
        return this.readField(session, 'permission/preset', 'preset') ?? this.defaultPreset
      }
    }

    class ClassSandboxPolicy extends LastEventReader {
      readonly defaultMode = 'workspace-write'

      overrideOf(session: SnapshotReadableSession): string | undefined {
        return this.readField(session, 'sandbox/mode', 'mode')
      }

      resolve(request?: { readonly session?: SnapshotReadableSession }): { readonly mode: string } {
        return {
          mode:
            (request?.session !== undefined ? this.overrideOf(request.session) : undefined) ??
            this.defaultMode,
        }
      }
    }

    class ClassApprovalService extends LastEventReader {
      overrideOf(session: SnapshotReadableSession): string | undefined {
        return this.readField(session, 'approval/policy', 'policy')
      }
    }

    class ClassAgentPresetsService {
      private readonly composed = new WeakMap<object, string>()

      setParentPreset(ctx: object, preset: string): void {
        this.composed.set(ctx, preset)
      }

      composedPreset(targetCtx: object): string | undefined {
        return this.composed.get(targetCtx)
      }

      composeFrom(childCtx: object, parentCtx: object): string | undefined {
        const preset = this.composed.get(parentCtx)
        if (preset !== undefined) {
          this.composed.set(childCtx, preset)
        }
        return preset
      }

      presetForSession(session: Session): string | null {
        return session.header.agentPreset ?? null
      }
    }

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    const permSvc = new ClassPermissionPresets()
    const approvalSvc = new ClassApprovalService()
    const agentPresetsSvc = new ClassAgentPresetsService()
    const existingSandboxPolicy = ctx.reflect.get('sandboxPolicy') as Record<string, unknown>
    Reflect.deleteProperty(existingSandboxPolicy, 'resolve')
    Object.setPrototypeOf(existingSandboxPolicy, ClassSandboxPolicy.prototype)
    existingSandboxPolicy['defaultMode'] = 'workspace-write'
    const sandboxSvc = existingSandboxPolicy as unknown as ClassSandboxPolicy

    ctx.provide('permissionPresets', permSvc)
    ctx.provide('approval', approvalSvc)
    ctx.provide('agentPresets', agentPresetsSvc)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-class-instance')
    agentPresetsSvc.setParentPreset(rootSession.agent.ctx, 'class-preset')
    ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'auto' },
    )
    ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'workspace-write', source: 'user' },
    )

    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-class-inst' as never,
      agent: rootSession.agent,
      rawInput: 'verify class-instance services preserve this',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    rootSession.agent.session.append('turn/start', { turn: 1 })
    rootSession.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'CLASS_INST_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const coordSwarm = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    const autoRes = (await coordSwarm.execute(
      { action: 'add', name: 'child-auto', fork: 'coordinator', brief: 'fork with class services' },
      rootExec,
    )) as Record<string, unknown>
    expect(autoRes).toMatchObject({ ok: true })
    const autoChild = mock.agents.get(mock.agentCreates[0]!.sessionId)!
    expect(sandboxSvc.overrideOf(autoChild.agent.session)).toBe('workspace-write')
    expect(approvalSvc.overrideOf(autoChild.agent.session)).toBe('never')
    expect(permSvc.current(autoChild.agent.session)).toBe('auto')
    expect(agentPresetsSvc.composedPreset(autoChild.agent.ctx)).toBe('class-preset')

    ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'workspace-write' },
    )
    const wsRes = (await coordSwarm.execute(
      { action: 'add', name: 'child-ws', fork: 'coordinator', brief: 'workspace-write fork check' },
      rootExec,
    )) as Record<string, unknown>
    expect(wsRes).toMatchObject({ ok: true })
  })

  it('cleans up DSH child handles, writable roots, subagent names, and knownChildSessions on mid-batch partial_failure while unlocking coordinator tools on next turn', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-partial-host-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    let failSandboxVerify = false
    const existingSandboxPolicy = ctx.reflect.get('sandboxPolicy') as {
      overrideOf?: (session: Session) => string | undefined
    }
    existingSandboxPolicy.overrideOf = (session: Session) => {
      if (failSandboxVerify && session.header.origin === 'subagent') {
        return undefined
      }
      const events = session.snapshotEvents()
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const ev = events[i]
        if (ev !== undefined && String(ev.type) === 'sandbox/mode') {
          const data = ev.data as unknown as { readonly mode?: unknown }
          return typeof data.mode === 'string' ? data.mode : undefined
        }
      }
      return undefined
    }

    const subagentsSvc = ctx.reflect.get('subagents') as {
      startActivation: (spec: SubagentActivationSpec) => Promise<{
        readonly childId: SessionId
        readonly name: string
        readonly messageId: string
        readonly result: Promise<unknown>
        readonly dispose: () => Promise<void>
      }>
    }
    const origStartActivation = subagentsSvc.startActivation.bind(subagentsSvc)
    let failActivationAfterCreatedFor: string | null = 'batch-2'
    subagentsSvc.startActivation = async (spec) => {
      const activation = await origStartActivation(spec)
      if (spec.label === failActivationAfterCreatedFor) {
        failActivationAfterCreatedFor = null
        await activation.dispose()
        throw new Error('simulated startActivation failure after agent/created')
      }
      return activation
    }

    const agentsSvc = ctx.reflect.get('agents') as {
      create: (opts: CreateAgentOptions) => Promise<unknown>
    }
    const origAgentCreate = agentsSvc.create.bind(agentsSvc)
    let stripSetupOnNextCreate = false
    agentsSvc.create = async (opts) => {
      if (stripSetupOnNextCreate) {
        const withoutSetup: CreateAgentOptions = { ...opts }
        delete (withoutSetup as { setup?: unknown }).setup
        return origAgentCreate(withoutSetup)
      }
      return origAgentCreate(opts)
    }

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 12,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-partial-host')
    ;(rootSession.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'workspace-write', source: 'user' },
    )
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-partial-host' as never,
      agent: rootSession.agent,
      rawInput: 'verify host partial failure rollback and unlock',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('sess-partial-host')!

    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    expect(rootSession.tools.has('post_message')).toBe(false)

    const projectionsBefore = rootSession.agent.session
      .snapshotEvents()
      .map((ev) => pluginRecordOf(ev))
      .filter((record) => record?.type === 'plugin:agy-swarm/state').length

    const partialRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'batch',
        n: 3,
        brief: 'run host batch',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>

    expect(Object.keys(partialRes).sort()).toEqual([
      'code',
      'failed',
      'ok',
      'reason',
      'started',
      'unattempted',
    ])
    expect(partialRes['ok']).toBe(false)
    expect(partialRes['code']).toBe('partial_failure')
    expect(String(partialRes['reason'])).toMatch(
      /simulated startActivation failure after agent\/created/,
    )
    expect(partialRes['started']).toEqual(['batch-1'])
    expect(partialRes['failed']).toEqual(['batch-2'])
    expect(partialRes['unattempted']).toEqual(['batch-3'])

    expect(mock.activations).toHaveLength(2)
    const batch1Id = mock.activations[0]!.childId!
    const batch2FailedId = mock.activations[1]!.childId!
    expect(mock.agents.get(batch1Id)).toBeDefined()
    expect(mock.agents.get(batch2FailedId)).toBeUndefined()
    expect(orchestrator.board.member('batch-1')).not.toBeNull()
    expect(orchestrator.board.member('batch-2')).toBeNull()
    expect(orchestrator.board.member('batch-3')).toBeNull()
    expectAllocatedRoots(orchestrator, ['batch-1'])

    const batch1Writable = mock.writableRoots.filter((entry) => entry.sessionId === batch1Id)
    const batch2Writable = mock.writableRoots.filter((entry) => entry.sessionId === batch2FailedId)
    expect(mock.workingDirCalls.filter((call) => call.sessionId === batch1Id)).toHaveLength(1)
    expect(mock.workingDirCalls.filter((call) => call.sessionId === batch2FailedId)).toHaveLength(1)
    expect(batch1Writable).toHaveLength(0)
    expect(batch2Writable).toHaveLength(0)

    const projectionsAfter = rootSession.agent.session
      .snapshotEvents()
      .map((ev) => pluginRecordOf(ev))
      .filter((record) => record?.type === 'plugin:agy-swarm/state')
    expect(projectionsAfter.length).toBe(projectionsBefore)
    expect(projectionsAfter.length).toBe(0)
    const latestProjectionData = orchestrator.board.projectionSummary()
    expect(latestProjectionData.members.map((m) => m.name).sort()).toEqual([
      'batch-1',
      'coordinator',
    ])

    for (const listener of rootSession.stopListeners) {
      await listener({ agent: rootSession.agent, turn: 1, signal: new AbortController().signal })
    }
    expect(rootSession.steered).toHaveLength(0)
    expect(rootSession.tools.has('post_message')).toBe(false)

    for (const listener of rootSession.sessionEventListeners) {
      listener(rootSession.agent.session, { type: 'turn/start' })
    }
    expect(rootSession.tools.has('post_message')).toBe(true)
    expect(rootSession.tools.has('read_board')).toBe(true)
    expect(rootSession.tools.has('swarm_wait')).toBe(true)

    expect(
      await coordSwarm.execute(
        {
          action: 'add',
          name: 'batch-2',
          brief: 'retry batch-2',
          paths: ['.'],
          workspace: 'share',
        },
        rootExec,
      ),
    ).toMatchObject({ ok: true })
    expect(
      await coordSwarm.execute(
        {
          action: 'add',
          name: 'batch-3',
          brief: 'retry batch-3',
          paths: ['.'],
          workspace: 'share',
        },
        rootExec,
      ),
    ).toMatchObject({ ok: true })
    expect(orchestrator.board.member('batch-2')?.dsh_subagent_name).toBe('batch-2')
    expect(orchestrator.board.member('batch-3')?.dsh_subagent_name).toBe('batch-3')
    expect(mock.activations.filter((a) => a.label === 'batch-1')).toHaveLength(1)

    const origAppend = orchestrator.board.append.bind(orchestrator.board)
    let failAppendFor: string | null = 'coldappend-2'
    vi.spyOn(orchestrator.board, 'append').mockImplementation(async (input) => {
      if (failAppendFor !== null && input.text.includes(`@${failAppendFor}`)) {
        failAppendFor = null
        throw new Error('ENOSPC: board append failed on coldappend-2')
      }
      return origAppend(input)
    })
    const coldAppendRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'coldappend',
        n: 3,
        brief: 'fail append on #2',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(coldAppendRes).toMatchObject({
      ok: false,
      code: 'partial_failure',
      started: ['coldappend-1'],
      failed: ['coldappend-2'],
      unattempted: ['coldappend-3'],
    })
    expect(
      mock.activations
        .filter((spec) => spec.label?.startsWith('coldappend'))
        .map((spec) => spec.label),
    ).toEqual(['coldappend-1'])
    expect(orchestrator.board.member('coldappend-2')).toBeNull()
    expectAllocatedRoots(orchestrator, ['batch-1', 'batch-2', 'batch-3', 'coldappend-1'])

    const batch1Handle = mock.agents.get(batch1Id)!
    for (const listener of batch1Handle.statusListeners) {
      listener({ agent: batch1Handle.agent, status: 'running' })
    }
    batch1Handle.agent.session.append('turn/start', { turn: 1 })
    batch1Handle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'BATCH1_SEEDED_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    batch1Handle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    let createIdx = 0
    const origCreateForTasks = agentsSvc.create
    agentsSvc.create = async (opts) => {
      createIdx += 1
      if (createIdx === 2) {
        stripSetupOnNextCreate = true
        failSandboxVerify = true
        try {
          return await origCreateForTasks(opts)
        } finally {
          stripSetupOnNextCreate = false
        }
      }
      return origCreateForTasks(opts)
    }

    const forkBatchRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'forkbatch',
        tasks: ['slice 1', 'slice 2', 'slice 3'],
        fork: 'batch-1',
        brief: 'fork batch partial failure',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )) as Record<string, unknown>
    failSandboxVerify = false
    expect(forkBatchRes).toMatchObject({
      ok: false,
      code: 'partial_failure',
      started: ['forkbatch-1'],
      failed: ['forkbatch-2'],
      unattempted: ['forkbatch-3'],
    })
    expect(mock.agentCreates).toHaveLength(2)
    const fork1Id = mock.agentCreates[0]!.sessionId
    const fork2FailedId = mock.agentCreates[1]!.sessionId
    expect(mock.agents.get(fork1Id)).toBeDefined()
    expect(mock.agents.get(fork2FailedId)).toBeUndefined()
    expect(
      mock.writableRoots
        .filter((entry) => entry.sessionId === fork2FailedId)
        .every((entry) => entry.disposed),
    ).toBe(true)
    expectAllocatedRoots(orchestrator, [
      'batch-1',
      'batch-2',
      'batch-3',
      'coldappend-1',
      'forkbatch-1',
    ])

    await Promise.resolve()
    const fork1FollowupsBeforeRetry = mock.agents.get(fork1Id)!.followups.length
    expect(fork1FollowupsBeforeRetry).toBe(1)

    expect(
      await coordSwarm.execute(
        {
          action: 'add',
          name: 'forkbatch-2',
          fork: 'batch-1',
          brief: 'retry slice 2',
          paths: ['.'],
          workspace: 'share',
        },
        rootExec,
      ),
    ).toMatchObject({ ok: true })
    expect(
      await coordSwarm.execute(
        {
          action: 'add',
          name: 'forkbatch-3',
          fork: 'batch-1',
          brief: 'retry slice 3',
          paths: ['.'],
          workspace: 'share',
        },
        rootExec,
      ),
    ).toMatchObject({ ok: true })
    await Promise.resolve()
    expect(orchestrator.board.member('forkbatch-2')?.dsh_subagent_name).toBe('forkbatch-2')
    expect(orchestrator.board.member('forkbatch-3')?.dsh_subagent_name).toBe('forkbatch-3')
    expect(mock.agents.get(fork1Id)!.followups).toHaveLength(fork1FollowupsBeforeRetry)

    const startedProbe = mock.createMockAgent(batch1Id)
    await expect(ctx.agySwarm.activateForAgent(startedProbe.agent, '')).rejects.toThrow(
      /root session/,
    )
    for (const clearedId of [batch2FailedId, fork2FailedId]) {
      const probe = mock.createMockAgent(clearedId)
      await expect(ctx.agySwarm.activateForAgent(probe.agent, '')).resolves.toMatchObject({
        swarmId: clearedId,
      })
    }
  })

  it('rejects malformed persisted turn boundaries per source while retaining legacy histories', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-invalid-boundary-'))
    dirs.push(dir)
    const ctx = new Context()
    contexts.push(ctx)
    const agent = createMockHarness(ctx, dir).createMockAgent('root').agent
    provideDsh03RuntimeProvider(ctx)
    const adapter = new DshAgentAdapter(ctx, agent)
    ctx.provide('sessionPersistence', {
      open: async () => ({
        read: async () => ({ events: [] }),
        close: async () => {},
      }),
    })
    const invalid = [null, '1', -3, 2.5, false, {}, [1], Number.MAX_SAFE_INTEGER + 1]
    const stopped = { status: 'stopped', dsh_session_id: 'worker' }
    const members = {
      legacy: stopped,
      zero: { ...stopped, dsh_last_turn_end: 0 },
      ...Object.fromEntries(
        invalid.map((value, index) => [
          `bad-${String(index)}`,
          { ...stopped, dsh_last_turn_end: value },
        ]),
      ),
    }
    writeFileSync(join(dir, 'members.json'), JSON.stringify({ title: '', members: {} }))
    writeFileSync(join(dir, 'runtime.json'), JSON.stringify({ members }))
    const board = new Board({ dir })
    for (const index of invalid.keys()) {
      const source = board.member(`bad-${String(index)}`)!
      expect(adapter.captureForkCursor(source)).toMatchObject({
        ok: false,
        code: 'source_unavailable',
      })
    }
    expect(adapter.captureForkCursor(board.member('zero')!)).toMatchObject({
      ok: true,
      value: { requiredTurnEnd: 0 },
    })
    const legacy = adapter.captureForkCursor(board.member('legacy')!)
    expect(legacy.ok).toBe(true)
    if (legacy.ok) {
      expect(await adapter.prepareForkSnapshot(legacy.value)).toMatchObject({
        ok: false,
        code: 'no_ended_turn',
      })
    }
    board.close()
  })

  it('blocks forks during termination and requires the cancelled turn even when persistence lags', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-kill-fork-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, root)
    const flushing = Promise.withResolvers<void>()
    const finishFlush = Promise.withResolvers<void>()
    let persisted: readonly SessionEvent[] = []
    ctx.provide('sessions', {
      get: (id: string) => mock.agents.get(id)?.agent.session,
      flush: async () => {
        flushing.resolve()
        await finishFlush.promise
        return true
      },
    })
    ctx.provide('sessionPersistence', {
      open: async () => ({
        read: async () => ({ events: persisted }),
        close: async () => {},
      }),
    })
    await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)
    const coordinator = mock.createMockAgent('kill-fork')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'kill-fork' as never,
      agent: coordinator.agent,
      rawInput: 'verify cancellation',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const exec = {
      agent: coordinator.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const swarm = coordinator.tools.get('swarm')!
    await swarm.execute({ action: 'add', name: 'alpha', brief: 'investigate' }, exec)
    const agent = mock.agents.get(mock.activations[0]!.childId!)!.agent
    const session = agent.session
    session.append('turn/start', { turn: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    persisted = session.snapshotEvents()
    session.append('turn/start', { turn: 2 })
    vi.spyOn(agent, 'cancel').mockImplementationOnce(() => {
      session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
    })
    const fork = () =>
      swarm.execute({ action: 'add', name: 'next', fork: 'alpha', brief: 'continue' }, exec)
    ctx.agySwarm.getSwarm('kill-fork')!.acceptUserInput('user-kill', 'confirm kill @alpha')
    const kill = swarm.execute({ action: 'kill', name: 'alpha' }, exec)
    await flushing.promise
    const duringStop = await fork()
    finishFlush.resolve()
    await kill
    expect(duringStop).toMatchObject({ ok: false, code: 'source_unavailable' })
    expect(await fork()).toMatchObject({ ok: false, code: 'source_unavailable' })
    expect(mock.agentCreates).toHaveLength(0)
    persisted = session.snapshotEvents()
    expect(await fork()).toMatchObject({ ok: true })
    expect(mock.agentCreates[0]?.seed?.at(-1)).toMatchObject({
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'aborted' } },
    })
  })

  it('flushes persistence on kill and stop and forks killed and stopped sources via read-only persistence without agents.resume', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-persisted-forks-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    const pendingWrites = new Map<string, readonly SessionEvent[]>()
    const durableLogs = new Map<string, readonly SessionEvent[]>()
    const openOps: Array<{
      readonly id: string
      readonly access: string
      readCalls: number
      closeCalls: number
    }> = []
    let sessionsFlushCalls = 0
    let persistenceFlushCalls = 0

    ctx.provide('sessions', {
      get: (id: string) => mock.agents.get(id)?.agent.session,
      flush: async (session: Session) => {
        if (mock.agents.get(session.id)?.agent.session !== session) {
          throw new Error(`session "${session.id}" is not live in this store`)
        }
        sessionsFlushCalls += 1
        pendingWrites.set(session.id, [...session.snapshotEvents()])
        return true
      },
    })

    ctx.provide('sessionPersistence', {
      open: async (id: string, access: string) => {
        const record = { id, access, readCalls: 0, closeCalls: 0 }
        openOps.push(record)
        if (access !== 'read') {
          throw new Error(`expected read access, got ${access}`)
        }
        if (!durableLogs.has(id)) {
          const err = new Error(`session "${id}" not found`)
          err.name = 'SessionPersistenceNotFoundError'
          throw err
        }
        return {
          header: { id },
          read: async (offset = 0) => {
            record.readCalls += 1
            const all = durableLogs.get(id) ?? []
            return { eventState: 'shared-frozen', events: all.slice(offset) }
          },
          close: async () => {
            record.closeCalls += 1
          },
        }
      },
      flush: async () => {
        persistenceFlushCalls += 1
        for (const [id, events] of pendingWrites.entries()) {
          durableLogs.set(id, events)
        }
        pendingWrites.clear()
      },
    })

    const agentsSvc = ctx.reflect.get('agents') as {
      resume: (opts: { resumeSessionId: string }) => Promise<unknown>
    }
    const resumeSpy = vi.spyOn(agentsSvc, 'resume')

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-persisted-root')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-persisted-forks' as never,
      agent: rootSession.agent,
      rawInput: 'verify persisted inactive forks',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootSession.tools.get('swarm')!

    await coordSwarm.execute({ action: 'add', name: 'alpha', brief: 'alpha task' }, rootExec)
    await coordSwarm.execute({ action: 'add', name: 'beta', brief: 'beta task' }, rootExec)
    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    const betaId = mock.activations[1]!.childId!
    const betaHandle = mock.agents.get(betaId)!
    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }
    for (const listener of betaHandle.statusListeners) {
      listener({ agent: betaHandle.agent, status: 'running' })
    }

    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'PERSISTED_KILLED_TURN1' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const alphaTurn1EndSeq = Number(alphaHandle.agent.session.seq)

    alphaHandle.agent.session.append('turn/start', { turn: 2 })
    alphaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 2,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'PERSISTED_KILLED_OPEN_TURN2' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )

    betaHandle.agent.session.append('turn/start', { turn: 1 })
    betaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'PERSISTED_STOPPED_TURN1' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    betaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const betaTurn1EndSeq = Number(betaHandle.agent.session.seq)

    expect(durableLogs.has(alphaId)).toBe(false)
    expect(durableLogs.has(betaId)).toBe(false)

    ctx.agySwarm
      .getSwarm('sess-persisted-root')!
      .acceptUserInput('user-kill', 'confirm kill @alpha')
    await coordSwarm.execute({ action: 'kill', name: 'alpha' }, rootExec)
    expect(sessionsFlushCalls).toBeGreaterThanOrEqual(1)
    expect(persistenceFlushCalls).toBeGreaterThanOrEqual(1)
    expect(durableLogs.has(alphaId)).toBe(true)
    expect(mock.agents.get(alphaId)).toBeUndefined()

    const coordPost = rootSession.tools.get('post_message')!
    await coordPost.execute({ to: [], text: '[done] pausing round' }, rootExec)
    expect(durableLogs.has(betaId)).toBe(true)
    expect(mock.agents.get(betaId)).toBeUndefined()

    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-persisted-reopen' as never,
      agent: rootSession.agent,
      rawInput: 'reopen to fork stopped beta',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('sess-persisted-root')!
    const forkKilledRes = (await coordSwarm.execute(
      { action: 'add', name: 'alpha-next', fork: 'alpha', brief: 'continue from killed alpha' },
      rootExec,
    )) as Record<string, unknown>
    expect(forkKilledRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const forkStoppedRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta-next', fork: 'beta', brief: 'continue from stopped beta' },
      rootExec,
    )) as Record<string, unknown>
    expect(forkStoppedRes).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(resumeSpy).not.toHaveBeenCalled()
    expect(openOps).toHaveLength(2)
    expect(openOps[0]).toEqual({ id: alphaId, access: 'read', readCalls: 1, closeCalls: 1 })
    expect(openOps[1]).toEqual({ id: betaId, access: 'read', readCalls: 1, closeCalls: 1 })

    const alphaNextCreate = mock.agentCreates[0]!
    expect(alphaNextCreate.inheritedEventCount).toBe(alphaTurn1EndSeq)
    expect(alphaNextCreate.seed).toHaveLength(alphaTurn1EndSeq)
    expect(JSON.stringify(alphaNextCreate.seed)).toContain('PERSISTED_KILLED_TURN1')
    expect(JSON.stringify(alphaNextCreate.seed)).not.toContain('PERSISTED_KILLED_OPEN_TURN2')
    const alphaNextHandle = mock.agents.get(alphaNextCreate.sessionId)!
    const alphaNextFollowupText = (
      alphaNextHandle.followups[0]!.content[0] as { readonly text: string }
    ).text
    expect(alphaNextFollowupText).toContain('<fork_notice>')
    expect(alphaNextFollowupText).toContain('@alpha has been terminated and will not continue')
    expect(alphaNextFollowupText).not.toContain('still working')
    expect(alphaNextFollowupText).toContain('@alpha-next continue from killed alpha')

    const alphaRecord = orchestrator.board.member('alpha')!
    expect(alphaRecord.killed).toBe(true)
    expect(alphaRecord.status).toBe('stopped')
    expect(alphaRecord.phase).toBe('killed')
    const reuseKilledRes = (await coordSwarm.execute(
      { action: 'add', name: 'alpha', brief: 'cannot reuse killed name' },
      rootExec,
    )) as Record<string, unknown>
    expect(reuseKilledRes['ok']).toBe(false)
    expect(reuseKilledRes['code']).toBe('invalid_request')

    const betaNextCreate = mock.agentCreates[1]!
    expect(betaNextCreate.inheritedEventCount).toBe(betaTurn1EndSeq)
    expect(betaNextCreate.seed).toHaveLength(betaTurn1EndSeq)
    expect(JSON.stringify(betaNextCreate.seed)).toContain('PERSISTED_STOPPED_TURN1')
    const betaNextHandle = mock.agents.get(betaNextCreate.sessionId)!
    const betaNextFollowupText = (
      betaNextHandle.followups[0]!.content[0] as { readonly text: string }
    ).text
    expect(betaNextFollowupText).toContain('<fork_notice>')
    expect(betaNextFollowupText).toContain('@beta has stopped and will not continue')
    expect(betaNextFollowupText).not.toContain('still working')
    expect(betaNextFollowupText).toContain('@beta-next continue from stopped beta')

    expect(orchestrator.board.member('beta')?.status).toBe('stopped')
    expect(orchestrator.board.member('beta')?.killed).toBe(false)
    expect(mock.agents.get(betaId)).toBeUndefined()
  })

  it('rejects unreadable persistence with source_unavailable, strips synthetic read-time repairs, and closes handles on every path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-persisted-edge-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctxNoPersistence = new Context()
    contexts.push(ctxNoPersistence)
    const mockNoPersistence = createMockHarness(ctxNoPersistence, ws)
    const resumeSpyNoPersistence = vi.spyOn(
      ctxNoPersistence.reflect.get('agents') as {
        resume: (opts: { resumeSessionId: string }) => Promise<unknown>
      },
      'resume',
    )

    await ctxNoPersistence.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data-no-pers'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctxNoPersistence.plugin(toolsPlugin)
    await ctxNoPersistence.plugin(commandsPlugin)

    const rootNoPers = mockNoPersistence.createMockAgent('sess-no-pers')
    await mockNoPersistence.commands.get('swarmit')!.handler({
      commandId: 'cmd-no-pers' as never,
      agent: rootNoPers.agent,
      rawInput: 'verify missing persistence service',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const swarmNoPers = rootNoPers.tools.get('swarm')!
    const execNoPers = {
      agent: rootNoPers.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await swarmNoPers.execute({ action: 'add', name: 'killed-no-pers', brief: 'x' }, execNoPers)
    ctxNoPersistence.agySwarm
      .getSwarm('sess-no-pers')!
      .acceptUserInput('user-kill', 'confirm kill @killed-no-pers')
    await swarmNoPers.execute({ action: 'kill', name: 'killed-no-pers' }, execNoPers)

    const orchNoPers = ctxNoPersistence.agySwarm.getSwarm('sess-no-pers')!
    const headBeforeNoPers = orchNoPers.board.head
    const missingServiceRes = (await swarmNoPers.execute(
      { action: 'add', name: 'successor', fork: 'killed-no-pers', brief: 'needs persistence' },
      execNoPers,
    )) as Record<string, unknown>
    expect(Object.keys(missingServiceRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(missingServiceRes['ok']).toBe(false)
    expect(missingServiceRes['code']).toBe('source_unavailable')
    expect(orchNoPers.board.member('successor')).toBeNull()
    expect(orchNoPers.board.head).toBe(headBeforeNoPers)
    expect(resumeSpyNoPersistence).not.toHaveBeenCalled()

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    type PersistedEntry = {
      readonly headerId?: string
      readonly readError?: Error
      readonly events: readonly Record<string, unknown>[]
    }
    const persisted = new Map<string, PersistedEntry>()
    const handleEvents: Array<{ readonly id: string; closeCalls: number }> = []

    ctx.provide('sessionPersistence', {
      open: async (id: string, access: string) => {
        if (access !== 'read') throw new Error(`unexpected access ${access}`)
        const entry = persisted.get(id)
        if (entry === undefined) {
          const err = new Error(`missing session ${id}`)
          err.name = 'SessionPersistenceNotFoundError'
          throw err
        }
        const tracked = { id, closeCalls: 0 }
        handleEvents.push(tracked)
        return {
          header: { id: entry.headerId ?? id },
          read: async () => {
            if (entry.readError !== undefined) throw entry.readError
            return { eventState: 'shared-frozen', events: entry.events }
          },
          close: async () => {
            tracked.closeCalls += 1
          },
        }
      },
      flush: async () => {},
    })

    const resumeSpy = vi.spyOn(
      ctx.reflect.get('agents') as {
        resume: (opts: { resumeSessionId: string }) => Promise<unknown>
      },
      'resume',
    )

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data-edge'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-persisted-edge')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-persisted-edge' as never,
      agent: rootSession.agent,
      rawInput: 'verify read-only persistence edge cases',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const coordSwarm = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('sess-persisted-edge')!

    const registerStoppedMember = (name: string, sessionId: string, killed: boolean): void => {
      orchestrator.board.addMember({
        name,
        role: 'worker',
        conversation_id: sessionId,
        dsh_session_id: sessionId,
        model: 'mock-fast',
        status: 'stopped',
        phase: killed ? 'killed' : 'stopped',
        killed,
        added_by: 'coordinator',
      })
    }

    registerStoppedMember('missing-log', 'sess-missing', true)
    registerStoppedMember('read-throws', 'sess-read-err', false)
    registerStoppedMember('corrupt-gap', 'sess-corrupt-gap', true)
    registerStoppedMember('header-mismatch', 'sess-hdr-mismatch', false)
    registerStoppedMember('empty-log', 'sess-empty', true)
    registerStoppedMember('meta-only', 'sess-meta', false)
    registerStoppedMember('open-repaired-interrupted', 'sess-open-int', true)
    registerStoppedMember('open-repaired-forked', 'sess-open-forked', false)
    registerStoppedMember('open-repaired-ignorable', 'sess-open-ign', true)
    registerStoppedMember('closed-plus-repaired-tail', 'sess-closed-repaired', true)

    persisted.set('sess-read-err', {
      readError: new Error('EIO: disk read failed'),
      events: [],
    })
    persisted.set('sess-corrupt-gap', {
      events: [
        { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
        {
          type: 'turn/end',
          seq: 2,
          time: 101,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
      ],
    })
    persisted.set('sess-hdr-mismatch', {
      headerId: 'sess-someone-else',
      events: [
        { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
        {
          type: 'turn/end',
          seq: 1,
          time: 101,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
      ],
    })
    persisted.set('sess-empty', { events: [] })
    persisted.set('sess-meta', {
      events: [
        {
          type: 'request/header',
          seq: 0,
          time: 100,
          data: { header: { config: { provider: 'mock', model: 'mock-fast' } }, reason: 'initial' },
        },
      ],
    })
    persisted.set('sess-open-int', {
      events: [
        { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
        {
          type: 'assistant/message',
          seq: 1,
          time: 101,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createAssistantMessage({
              content: [
                {
                  type: 'tool-call',
                  id: 'call-1' as ToolCallId,
                  name: 'read_file',
                  arguments: '{}',
                },
              ],
              source: { provider: 'mock', model: 'mock-fast' },
            }),
            stream: [],
          },
        },
        {
          type: 'tool/result',
          seq: 2,
          time: 101,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: {
              id: 'interrupted-tool-result-call-1-2',
              role: 'tool',
              toolCallId: 'call-1',
              isError: true,
              source: { kind: 'tool', callId: 'call-1' },
              content: [{ type: 'text', text: 'interrupted' }],
            },
            error: { name: 'ToolNotStartedError', code: 'TOOL_NOT_STARTED' },
          },
        },
        { type: 'step/end', seq: 3, time: 101, data: { turn: 1, step: 1 } },
        {
          type: 'turn/end',
          seq: 4,
          time: 101,
          data: { turn: 1, reason: { kind: 'interrupted' } },
        },
      ],
    })
    persisted.set('sess-open-forked', {
      events: [
        { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
        {
          type: 'tool/result',
          seq: 1,
          time: 101,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: {
              id: 'forked-tool-result-call-2-1',
              role: 'tool',
              toolCallId: 'call-2',
              isError: true,
              source: { kind: 'tool', callId: 'call-2' },
              content: [{ type: 'text', text: 'forked' }],
            },
            error: { name: 'ToolOutcomeUnknownError', code: 'TOOL_OUTCOME_UNKNOWN' },
          },
        },
        {
          type: 'turn/end',
          seq: 2,
          time: 101,
          data: { turn: 1, reason: { kind: 'forked' } },
        },
      ],
    })
    persisted.set('sess-open-ign', {
      events: [
        { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
        {
          type: 'session/repair',
          seq: 1,
          time: 101,
          ignorable: true,
          data: { repair: true },
        },
        {
          type: 'turn/end',
          seq: 2,
          time: 101,
          ignorable: true,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
      ],
    })
    persisted.set('sess-closed-repaired', {
      events: [
        { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
        {
          type: 'plugin:agy-swarm/state',
          seq: 1,
          time: 101,
          ignorable: true,
          data: { swarmId: 'sess-persisted-edge' },
        },
        {
          type: 'assistant/message',
          seq: 2,
          time: 102,
          surfaceOp: 'append',
          data: {
            turn: 1,
            step: 1,
            message: createAssistantMessage({
              content: [{ type: 'text', text: 'REAL_TURN1_EVIDENCE' }],
              source: { provider: 'mock', model: 'mock-fast' },
            }),
            stream: [],
          },
        },
        {
          type: 'turn/end',
          seq: 3,
          time: 103,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
        { type: 'turn/start', seq: 4, time: 200, data: { turn: 2 } },
        {
          type: 'assistant/message',
          seq: 5,
          time: 201,
          surfaceOp: 'append',
          data: {
            turn: 2,
            step: 1,
            message: createAssistantMessage({
              content: [{ type: 'text', text: 'INTERRUPTED_TURN2_TAIL' }],
              source: { provider: 'mock', model: 'mock-fast' },
            }),
            stream: [],
          },
        },
        {
          type: 'tool/result',
          seq: 6,
          time: 201,
          surfaceOp: 'append',
          data: {
            turn: 2,
            step: 1,
            message: {
              id: 'interrupted-tool-result-call-9-6',
              role: 'tool',
              toolCallId: 'call-9',
              isError: true,
              source: { kind: 'tool', callId: 'call-9' },
              content: [{ type: 'text', text: 'interrupted' }],
            },
            error: { name: 'ToolOutcomeUnknownError', code: 'TOOL_OUTCOME_UNKNOWN' },
          },
        },
        { type: 'step/end', seq: 7, time: 201, data: { turn: 2, step: 1 } },
        {
          type: 'turn/end',
          seq: 8,
          time: 201,
          data: { turn: 2, reason: { kind: 'interrupted' } },
        },
        {
          type: 'session/repair-note',
          seq: 9,
          time: 201,
          ignorable: true,
          data: { synthetic: true },
        },
      ],
    })

    const headBefore = orchestrator.board.head
    const expectedRejections: ReadonlyArray<
      readonly [string, 'source_unavailable' | 'no_ended_turn']
    > = [
      ['missing-log', 'source_unavailable'],
      ['read-throws', 'source_unavailable'],
      ['corrupt-gap', 'source_unavailable'],
      ['header-mismatch', 'source_unavailable'],
      ['empty-log', 'no_ended_turn'],
      ['meta-only', 'no_ended_turn'],
      ['open-repaired-interrupted', 'no_ended_turn'],
      ['open-repaired-forked', 'no_ended_turn'],
      ['open-repaired-ignorable', 'no_ended_turn'],
    ]

    for (const [idx, [sourceName, expectedCode]] of expectedRejections.entries()) {
      const targetName = `child-${String(idx)}`
      const res = (await coordSwarm.execute(
        {
          action: 'add',
          name: targetName,
          fork: sourceName,
          brief: 'should fail cleanly',
        },
        rootExec,
      )) as Record<string, unknown>
      expect(Object.keys(res).sort()).toEqual(['code', 'ok', 'reason'])
      expect(res['ok']).toBe(false)
      expect(res['code']).toBe(expectedCode)
      expect(orchestrator.board.member(targetName)).toBeNull()
    }
    expect(orchestrator.board.head).toBe(headBefore)
    expect(mock.agentCreates).toHaveLength(0)

    const validForkRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'child-valid',
        fork: 'closed-plus-repaired-tail',
        brief: 'continue from real turn 1',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(validForkRes).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(mock.agentCreates).toHaveLength(1)
    const createOpts = mock.agentCreates[0]!
    expect(createOpts.inheritedEventCount).toBe(4)
    expect(createOpts.seed).toHaveLength(4)
    const seedJson = JSON.stringify(createOpts.seed)
    expect(seedJson).toContain('REAL_TURN1_EVIDENCE')
    expect(seedJson).toContain('plugin:agy-swarm/state')
    expect(seedJson).not.toContain('INTERRUPTED_TURN2_TAIL')
    expect(seedJson).not.toContain('interrupted-tool-result')
    expect(seedJson).not.toContain('session/repair-note')

    const validHandle = mock.agents.get(createOpts.sessionId)!
    const validText = (validHandle.followups[0]!.content[0] as { readonly text: string }).text
    expect(validText).toContain(
      '@closed-plus-repaired-tail has been terminated and will not continue',
    )

    expect(resumeSpy).not.toHaveBeenCalled()
    expect(handleEvents.length).toBeGreaterThanOrEqual(8)
    for (const ev of handleEvents) {
      expect(ev.closeCalls).toBe(1)
    }
  })

  it('inherits failed and cancelled turn-end tails with repaired tool-call pairing and excludes open-turn events via DSH swarm add', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-failed-cancelled-fork-'))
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

    const rootSession = mock.createMockAgent('sess-tail-norm')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-tail-norm' as never,
      agent: rootSession.agent,
      rawInput: 'verify failed and cancelled tail normalization',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootSession.tools.get('swarm')!

    await coordSwarm.execute({ action: 'add', name: 'alpha', brief: 'gather context' }, rootExec)
    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }

    const abortedStartedId = 'call_abort_started' as ToolCallId
    const abortedNotStartedId = 'call_abort_not_started' as ToolCallId
    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append('step/start', { turn: 1, step: 1 })
    alphaHandle.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'ABORTED_TURN_PROMPT' }],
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
          content: [
            { type: 'text', text: 'CANCELLED_TURN_FACT' },
            { type: 'tool-call', id: abortedStartedId, name: 'read_file', arguments: '{}' },
            { type: 'tool-call', id: abortedNotStartedId, name: 'grep', arguments: '{}' },
          ],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: abortedStartedId,
      name: 'read_file',
      arguments: '{}',
    })
    const verbatimAbortPrefixLen = Number(alphaHandle.agent.session.seq)
    alphaHandle.agent.session.append('turn/end', {
      turn: 1,
      reason: { kind: 'aborted', reason: { kind: 'user' } },
    })

    alphaHandle.agent.session.append('turn/start', { turn: 2 })
    alphaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 2,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'OPEN_AFTER_ABORT_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )

    const abortForkRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta-abort', fork: 'alpha', brief: 'continue after cancel' },
      rootExec,
    )) as Record<string, unknown>
    expect(abortForkRes).toMatchObject({ ok: true })
    expect(mock.agentCreates).toHaveLength(1)

    const abortCreate = mock.agentCreates[0]!
    expect(abortCreate.seed).toBeDefined()
    const abortSeed = abortCreate.seed!
    const checkedAbort = checkSessionLog(
      abortCreate.sessionId,
      buildSessionHeader(abortCreate.sessionId, { isSeeded: true }),
      abortSeed,
      abortCreate.inheritedEventCount,
      'snapshot',
    )
    expect(Number(checkedAbort.inheritedEventCount)).toBe(abortSeed.length)
    expect(abortCreate.parentSource).toEqual({
      sessionId: alphaId,
      endSeq: verbatimAbortPrefixLen,
    })
    expect(Number(abortCreate.parentSource?.endSeq)).toBeLessThan(abortSeed.length)
    expect(abortSeed.at(-2)).toMatchObject({ type: 'step/end', data: { turn: 1, step: 1 } })
    expect(abortSeed.at(-1)).toMatchObject({
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'aborted' } },
    })
    const abortSerialized = JSON.stringify(abortSeed)
    expect(abortSerialized).toContain('CANCELLED_TURN_FACT')
    expect(abortSerialized).not.toContain('OPEN_AFTER_ABORT_FACT')
    expect(abortSerialized).toContain(TOOL_OUTCOME_UNKNOWN)
    expect(abortSerialized).toContain(TOOL_NOT_STARTED)

    const betaAbortHandle = mock.agents.get(abortCreate.sessionId)!
    const betaAbortMsgs = betaAbortHandle.agent.session.deriveMessages()
    expect(betaAbortMsgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool'])
    expect(betaAbortMsgs.filter((m) => m.role === 'tool').map((m) => m.toolCallId)).toEqual([
      abortedStartedId,
      abortedNotStartedId,
    ])

    const failedCallId = 'call_failed_err' as ToolCallId
    rootSession.agent.session.append('turn/start', { turn: 1 })
    rootSession.agent.session.append('step/start', { turn: 1, step: 1 })
    rootSession.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'FAILED_TURN_PROMPT' }],
        source: { kind: 'user' },
      }),
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [
            { type: 'text', text: 'FAILED_TURN_FACT' },
            { type: 'tool-call', id: failedCallId, name: 'bash', arguments: '{}' },
          ],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: failedCallId,
      name: 'bash',
      arguments: '{}',
    })
    const verbatimErrorPrefixLen = Number(rootSession.agent.session.seq)
    rootSession.agent.session.append('step/end', { turn: 1, step: 1 })
    rootSession.agent.session.append('turn/end', {
      turn: 1,
      reason: { kind: 'error', error: { message: 'execution error', code: 'TOOL_EXEC_FAIL' } },
    })

    rootSession.agent.session.append('turn/start', { turn: 2 })
    rootSession.agent.session.append(
      'assistant/message',
      {
        turn: 2,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'OPEN_AFTER_ERROR_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )

    const errorForkRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta-error', fork: 'coordinator', brief: 'continue after error' },
      rootExec,
    )) as Record<string, unknown>
    expect(errorForkRes).toMatchObject({ ok: true })
    expect(mock.agentCreates).toHaveLength(2)

    const errorCreate = mock.agentCreates[1]!
    const errorSeed = errorCreate.seed!
    const checkedError = checkSessionLog(
      errorCreate.sessionId,
      buildSessionHeader(errorCreate.sessionId, { isSeeded: true }),
      errorSeed,
      errorCreate.inheritedEventCount,
      'snapshot',
    )
    expect(Number(checkedError.inheritedEventCount)).toBe(errorSeed.length)
    expect(errorCreate.parentSource).toEqual({
      sessionId: rootSession.agent.id,
      endSeq: verbatimErrorPrefixLen,
    })
    expect(errorSeed.at(-2)).toMatchObject({ type: 'step/end', data: { turn: 1, step: 1 } })
    expect(errorSeed.at(-1)).toMatchObject({
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'error' } },
    })
    const errorSerialized = JSON.stringify(errorSeed)
    expect(errorSerialized).toContain('FAILED_TURN_FACT')
    expect(errorSerialized).not.toContain('OPEN_AFTER_ERROR_FACT')
    expect(errorSerialized).toContain(TOOL_OUTCOME_UNKNOWN)

    const betaErrorHandle = mock.agents.get(errorCreate.sessionId)!
    const betaErrorMsgs = betaErrorHandle.agent.session.deriveMessages()
    expect(betaErrorMsgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool'])
  })

  it('fails closed with fork_boundary_unsupported before creating workers or posting to board when boundary log is unrepairable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-unrepairable-fork-'))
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

    const rootSession = mock.createMockAgent('sess-unrepairable')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-unrepairable' as never,
      agent: rootSession.agent,
      rawInput: 'verify unrepairable fork fails closed',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootSession.tools.get('swarm')!
    const orchestrator = ctx.agySwarm.getSwarm('sess-unrepairable')!

    await coordSwarm.execute({ action: 'add', name: 'alpha', brief: 'hold broken log' }, rootExec)
    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }

    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append('step/start', { turn: 1, step: 1 })
    alphaHandle.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'broken orphan tool call' }],
        source: { kind: 'user' },
      }),
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: 'orphan_call_id' as ToolCallId,
      name: 'bash',
      arguments: '{}',
    })
    alphaHandle.agent.session.append('turn/end', {
      turn: 1,
      reason: { kind: 'error', error: { message: 'broken', code: 'BROKEN' } },
    })

    const headBefore = orchestrator.board.head
    const createsBefore = mock.agentCreates.length
    const activationsBefore = mock.activations.length

    const orphanRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta-bad', fork: 'alpha', brief: 'must fail closed' },
      rootExec,
    )) as Record<string, unknown>

    expect(Object.keys(orphanRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(orphanRes['ok']).toBe(false)
    expect(orphanRes['code']).toBe('fork_boundary_unsupported')
    expect(typeof orphanRes['reason']).toBe('string')
    expect((orphanRes['reason'] as string).length).toBeGreaterThan(0)
    expect(mock.agentCreates).toHaveLength(createsBefore)
    expect(mock.activations).toHaveLength(activationsBefore)
    expect(orchestrator.board.head).toBe(headBefore)
    expect(orchestrator.board.member('beta-bad')).toBeNull()

    const corruptedGapEvents: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(2),
        time: 1_700_000_000_002,
        data: createUserMessage({
          content: [{ type: 'text', text: 'non-contiguous seq' }],
          source: { kind: 'user' },
        }),
        surfaceOp: 'append',
      },
      {
        type: 'turn/end',
        seq: SessionSeq(3),
        time: 1_700_000_000_003,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
    ]
    const snapshotSpy = vi
      .spyOn(alphaHandle.agent.session, 'snapshotEvents')
      .mockReturnValueOnce(Object.freeze(corruptedGapEvents))

    const gapRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta-gap', fork: 'alpha', brief: 'must fail closed on gap' },
      rootExec,
    )) as Record<string, unknown>
    snapshotSpy.mockRestore()

    expect(Object.keys(gapRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(gapRes['ok']).toBe(false)
    expect(gapRes['code']).toBe('fork_boundary_unsupported')
    expect(mock.agentCreates).toHaveLength(createsBefore)
    expect(mock.activations).toHaveLength(activationsBefore)
    expect(orchestrator.board.head).toBe(headBefore)
    expect(orchestrator.board.member('beta-gap')).toBeNull()
  })

  it('cold resume binds the session agent preset inside setup via composeFrom or mount with default fallback and fails closed if unbindable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-cold-preset-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const composedPresets = new WeakMap<object, string>()
    const composeFromCalls: Array<{ childCtx: object; parentCtx: object }> = []
    const mountCalls: Array<{ childCtx: object; id: string | undefined }> = []
    let failSpecificMount = false
    let failDefaultMount = false

    const mock = createMockHarness(ctx, ws)
    ctx.provide('agentPresets', {
      composedPreset: (targetCtx: object) => composedPresets.get(targetCtx),
      composeFrom: (childCtx: object, parentCtx: object) => {
        composeFromCalls.push({ childCtx, parentCtx })
        const preset = composedPresets.get(parentCtx)
        if (preset !== undefined) {
          composedPresets.set(childCtx, preset)
        }
        return preset
      },
      presetForSession: (session: Session) => session.header.agentPreset ?? null,
      mount: async (childCtx: object, id?: string) => {
        mountCalls.push({ childCtx, id })
        if (id === 'deleted-custom' && failSpecificMount) {
          throw new Error(`Unknown agent preset: ${id}`)
        }
        if (id === undefined && failDefaultMount) {
          throw new Error('No default agent preset is configured')
        }
        const resolved = id ?? 'standard'
        composedPresets.set(childCtx, resolved)
        return { id: resolved }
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

    const rootSession = mock.createMockAgent('root-cold-preset')
    composedPresets.set(rootSession.agent.ctx, 'ptc')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-cold-preset' as never,
      agent: rootSession.agent,
      rawInput: 'verify cold resume preset composition',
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
      { action: 'add', name: 'worker-1', brief: 'run under ptc then park' },
      rootExec,
    )

    const workerId = mock.activations[0]!.childId!
    const initialWorker = mock.agents.get(workerId)!
    expect(composedPresets.get(initialWorker.agent.ctx)).toBe('ptc')

    let presetSeenOnCreated: string | undefined
    ctx.on('agent/created', ({ agent }) => {
      if (agent.id === workerId) {
        presetSeenOnCreated = composedPresets.get(agent.ctx)
      }
    })

    const parkWorker = async (handle: MockAgentHandle, since: number): Promise<void> => {
      const exec = {
        agent: handle.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext
      await handle.tools.get('read_board')!.execute({ since: Math.max(0, since - 1) }, exec)
      const waitRes = await handle.tools
        .get('swarm_wait')!
        .execute({ since, mentions_only: true }, exec)
      expect(waitRes).toMatchObject({ ok: true, parked: true })
    }

    await parkWorker(initialWorker, 1)
    mock.agents.delete(workerId)

    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ to: ['@worker-1'], text: '@worker-1 wake with same parent preset' }, rootExec)
    await new Promise((resolve) => setTimeout(resolve, 15))

    const resumedSame = mock.agents.get(workerId)!
    expect(resumedSame).toBeDefined()
    expect(composedPresets.get(resumedSame.agent.ctx)).toBe('ptc')
    expect(presetSeenOnCreated).toBe('ptc')
    expect(composeFromCalls.some((call) => call.childCtx === resumedSame.agent.ctx)).toBe(true)
    expect(resumedSame.tools.has('swarm')).toBe(true)
    expect(resumedSame.tools.has('post_message')).toBe(true)
    expect(resumedSame.tools.has('read_board')).toBe(true)
    expect(resumedSame.tools.has('swarm_wait')).toBe(true)

    await parkWorker(resumedSame, 2)
    mock.agents.delete(workerId)
    composedPresets.set(rootSession.agent.ctx, 'standard')

    await rootSession.tools
      .get('post_message')!
      .execute({ to: ['@worker-1'], text: '@worker-1 wake when parent preset differs' }, rootExec)
    await new Promise((resolve) => setTimeout(resolve, 15))

    const resumedMount = mock.agents.get(workerId)!
    expect(resumedMount).toBeDefined()
    expect(composedPresets.get(resumedMount.agent.ctx)).toBe('ptc')
    expect(
      mountCalls.some((call) => call.childCtx === resumedMount.agent.ctx && call.id === 'ptc'),
    ).toBe(true)

    await parkWorker(resumedMount, 3)
    mock.agents.delete(workerId)
    mock.persistedHeaders.set(workerId, {
      ...mock.persistedHeaders.get(workerId),
      agentPreset: 'deleted-custom',
    })
    failSpecificMount = true

    await rootSession.tools
      .get('post_message')!
      .execute(
        { to: ['@worker-1'], text: '@worker-1 wake with deleted preset falls back to default' },
        rootExec,
      )
    await new Promise((resolve) => setTimeout(resolve, 15))

    const resumedFallback = mock.agents.get(workerId)!
    expect(resumedFallback).toBeDefined()
    expect(composedPresets.get(resumedFallback.agent.ctx)).toBe('standard')
    expect(
      mountCalls.some(
        (call) => call.childCtx === resumedFallback.agent.ctx && call.id === undefined,
      ),
    ).toBe(true)

    await parkWorker(resumedFallback, 4)
    mock.agents.delete(workerId)
    failDefaultMount = true

    const orchestrator = ctx.agySwarm.getSwarm('root-cold-preset')!
    const workerRecord = orchestrator.board.member('worker-1')!
    await expect(
      orchestrator.adapter.deliverTurn(workerRecord, {
        kind: 'wake',
        reason: 'mention',
        text: 'must fail closed',
        messages: [],
        triggerSeq: 5,
        seqs: [5],
      }),
    ).rejects.toThrow()
    expect(mock.agents.get(workerId)).toBeUndefined()
  })

  it('deduplicates concurrent cold resume calls for the same parked worker', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-concurrent-resume-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    let releaseResume!: () => void
    const resumeGate = new Promise<void>((resolve) => {
      releaseResume = resolve
    })
    let resumeEntered!: () => void
    const resumeEnteredPromise = new Promise<void>((resolve) => {
      resumeEntered = resolve
    })
    const mock = createMockHarness(ctx, ws, {
      onAgentResume: async () => {
        resumeEntered()
        await resumeGate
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

    const rootSession = mock.createMockAgent('root-concurrent-resume')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-conc-resume' as never,
      agent: rootSession.agent,
      rawInput: 'verify concurrent cold resume deduplication',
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
      .execute({ action: 'add', name: 'worker-1', brief: 'deduplicate resume' }, rootExec)

    const workerId = mock.activations[0]!.childId!
    const initialWorker = mock.agents.get(workerId)!
    await initialWorker.tools.get('swarm_wait')!.execute({ since: 1, mentions_only: true }, {
      agent: initialWorker.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)
    mock.agents.delete(workerId)

    const orchestrator = ctx.agySwarm.getSwarm('root-concurrent-resume')!
    const workerRecord = orchestrator.board.member('worker-1')!
    const deliveryA = orchestrator.adapter.deliverTurn(workerRecord, {
      kind: 'wake',
      reason: 'mention',
      text: 'wake-1',
      messages: [],
      triggerSeq: 2,
      seqs: [2],
    })
    await resumeEnteredPromise
    const deliveryB = orchestrator.adapter.deliverTurn(workerRecord, {
      kind: 'wake',
      reason: 'mention',
      text: 'wake-2',
      messages: [],
      triggerSeq: 3,
      seqs: [3],
    })

    releaseResume()
    await Promise.all([deliveryA, deliveryB])

    expect(mock.agentResumes).toHaveLength(1)
    expect(mock.agents.get(workerId)?.followups).toHaveLength(2)
  })

  it('converges non-quota turn/end errors without blocking request-error retries and deduplicates quota turn/end', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-turn-end-err-'))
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

    const rootSession = mock.createMockAgent('root-turn-end-err')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-turn-end-err' as never,
      agent: rootSession.agent,
      rawInput: 'verify turn/end error handling',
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
      .execute({ action: 'add', name: 'render-dev', brief: 'render frames' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'quota-dev', brief: 'hit quota' }, rootExec)

    const renderId = mock.activations[0]!.childId!
    const quotaId = mock.activations[1]!.childId!
    const renderHandle = mock.agents.get(renderId)!
    const quotaHandle = mock.agents.get(quotaId)!
    const orchestrator = ctx.agySwarm.getSwarm('root-turn-end-err')!

    for (const listener of renderHandle.statusListeners) {
      listener({ agent: renderHandle.agent, status: 'running' })
    }
    const nextRetry = vi.fn(async () => ({ kind: 'retry' as const }))
    const overflowFailure = {
      code: 'CONTEXT_WINDOW_EXCEEDED',
      message: "This model's maximum context length is 1048576 tokens.",
      status: 400,
    } as unknown as LlmFailure

    for (const errListener of renderHandle.requestErrorListeners) {
      const action = await errListener(
        {
          agent: renderHandle.agent,
          turn: 2,
          step: 40,
          provider: 'mock',
          failure: overflowFailure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        nextRetry,
      )
      expect(action).toEqual({ kind: 'retry' })
    }
    expect(nextRetry).toHaveBeenCalledTimes(1)
    expect(orchestrator.board.member('render-dev')?.phase).toBe('running')

    for (const listener of renderHandle.sessionEventListeners) {
      listener(renderHandle.agent.session, {
        type: 'turn/end',
        data: { turn: 2, reason: { kind: 'error', error: overflowFailure } },
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 15))

    const failedRender = orchestrator.board.member('render-dev')!
    expect(failedRender.phase).toBe('failed')
    expect(failedRender.status).toBe('waiting')
    expect(failedRender.wake_mode).toBe('mentions')
    const errorPosts = orchestrator.board
      .posts()
      .filter((p) => p.agent === 'system' && p.text.includes('[error]'))
    expect(errorPosts).toHaveLength(1)
    expect(errorPosts[0]!.text).toContain('@coordinator')
    expect(errorPosts[0]!.text).toContain('render-dev')
    expect(errorPosts[0]!.text).toContain('CONTEXT_WINDOW_EXCEEDED')
    expect(errorPosts[0]!.text).toContain('1048576 tokens')
    expect(errorPosts[0]!.text).not.toContain('[object Object]')

    for (const listener of quotaHandle.statusListeners) {
      listener({ agent: quotaHandle.agent, status: 'running' })
    }
    const quotaFailure = {
      code: 'RESOURCE_EXHAUSTED',
      status: 429,
      message: 'quota exhausted',
    } as unknown as LlmFailure
    for (const errListener of quotaHandle.requestErrorListeners) {
      await errListener(
        {
          agent: quotaHandle.agent,
          turn: 1,
          step: 1,
          provider: 'mock',
          failure: quotaFailure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        async () => undefined,
      )
    }
    for (const listener of quotaHandle.sessionEventListeners) {
      listener(quotaHandle.agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'error', error: quotaFailure } },
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 15))

    const pausedQuota = orchestrator.board.member('quota-dev')!
    expect(pausedQuota.phase).toBe('paused')
    expect(pausedQuota.paused).toBe(true)
    const quotaPosts = orchestrator.board
      .posts()
      .filter((p) => p.agent === 'system' && p.text.includes('[quota]'))
    expect(quotaPosts).toHaveLength(0)
    expect(
      orchestrator.board.posts().filter((p) => p.agent === 'system' && p.text.includes('[error]')),
    ).toHaveLength(1)

    expect(
      quotaHandle.injected.some(
        (msg) =>
          msg.source.kind === 'agy-swarm/board-wake' &&
          msg.content.some(
            (part) =>
              part.type === 'text' &&
              part.text.includes('[quota] model mock-fast is low on quota (0% remaining)'),
          ),
      ),
    ).toBe(true)
    expect(
      rootSession.followups.some(
        (msg) =>
          msg.source.kind === 'agy-swarm/board-wake' &&
          (msg.source as { readonly reason?: string }).reason === 'quota_pause' &&
          msg.content.some((part) => part.type === 'text' && part.text.includes('quota-dev')),
      ),
    ).toBe(true)

    const rootFollowupsBeforeCoordQuota = rootSession.followups.length
    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    for (const errListener of rootSession.requestErrorListeners) {
      await errListener(
        {
          agent: rootSession.agent,
          turn: 2,
          step: 1,
          provider: 'mock',
          failure: quotaFailure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        async () => undefined,
      )
    }
    expect(orchestrator.board.member('coordinator')?.paused).toBe(true)
    expect(
      rootSession.injected.some(
        (msg) =>
          msg.source.kind === 'agy-swarm/board-wake' &&
          msg.content.some(
            (part) =>
              part.type === 'text' &&
              part.text.includes('[quota] model mock-fast is low on quota (0% remaining)'),
          ),
      ),
    ).toBe(true)
    expect(rootSession.followups).toHaveLength(rootFollowupsBeforeCoordQuota)
    expect(
      orchestrator.board.posts().filter((p) => p.agent === 'system' && p.text.includes('[quota]')),
    ).toHaveLength(0)
  })

  it('converges turn/end aborted to waiting without error and preserves stopped or killed members', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-turn-end-abort-'))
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

    const rootSession = mock.createMockAgent('root-turn-end-abort')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-turn-end-abort' as never,
      agent: rootSession.agent,
      rawInput: 'verify turn/end aborted convergence',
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
      .execute({ action: 'add', name: 'worker-a', brief: 'abort active turn' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-k', brief: 'kill then emit abort' }, rootExec)

    const workerAId = mock.activations[0]!.childId!
    const workerKId = mock.activations[1]!.childId!
    const workerA = mock.agents.get(workerAId)!
    const workerK = mock.agents.get(workerKId)!
    const orchestrator = ctx.agySwarm.getSwarm('root-turn-end-abort')!

    for (const listener of workerA.statusListeners) {
      listener({ agent: workerA.agent, status: 'running' })
    }
    expect(orchestrator.board.member('worker-a')?.phase).toBe('running')

    for (const listener of workerA.sessionEventListeners) {
      listener(workerA.agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 15))

    const parkedA = orchestrator.board.member('worker-a')!
    expect(parkedA.status).toBe('waiting')
    expect(parkedA.phase).toBe('waiting')
    expect(parkedA.wake_mode).toBe('mentions')
    expect(
      orchestrator.board.posts().filter((p) => p.agent === 'system' && p.text.includes('[error]')),
    ).toHaveLength(0)

    orchestrator.acceptUserInput('user-kill', 'confirm kill @worker-k')
    await rootSession.tools.get('swarm')!.execute({ action: 'kill', name: 'worker-k' }, rootExec)
    expect(orchestrator.board.member('worker-k')?.killed).toBe(true)

    for (const listener of workerK.sessionEventListeners) {
      listener(workerK.agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      })
    }
    expect(orchestrator.board.member('worker-k')?.killed).toBe(true)
    expect(orchestrator.board.member('worker-k')?.phase).toBe('killed')

    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-p', brief: 'pause then abort' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-f', brief: 'fail then abort' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-s', brief: 'stop then abort' }, rootExec)

    const workerP = mock.agents.get(mock.activations[2]!.childId!)!
    const workerF = mock.agents.get(mock.activations[3]!.childId!)!
    const workerS = mock.agents.get(mock.activations[4]!.childId!)!

    for (const errListener of workerP.requestErrorListeners) {
      await errListener(
        {
          agent: workerP.agent,
          turn: 1,
          step: 1,
          provider: 'mock',
          failure: {
            code: 'RESOURCE_EXHAUSTED',
            status: 429,
            message: 'quota',
          } as unknown as LlmFailure,
          retryPolicy: undefined,
          signal: new AbortController().signal,
        },
        async () => undefined,
      )
    }
    for (const listener of workerP.sessionEventListeners) {
      listener(workerP.agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      })
    }
    expect(orchestrator.board.member('worker-p')?.phase).toBe('paused')
    expect(orchestrator.board.member('worker-p')?.paused).toBe(true)

    for (const listener of workerF.sessionEventListeners) {
      listener(workerF.agent.session, {
        type: 'turn/end',
        data: {
          turn: 1,
          reason: { kind: 'error', error: { code: 'BROKEN', message: 'crash' } },
        },
      })
    }
    await vi.waitFor(() => {
      expect(orchestrator.board.member('worker-f')?.phase).toBe('failed')
    })
    for (const listener of workerF.sessionEventListeners) {
      listener(workerF.agent.session, {
        type: 'turn/end',
        data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      })
    }
    expect(orchestrator.board.member('worker-f')?.phase).toBe('failed')

    orchestrator.board.transitionMember('worker-s', { type: 'stop', waitSince: 1 })
    for (const listener of workerS.sessionEventListeners) {
      listener(workerS.agent.session, {
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      })
    }
    expect(orchestrator.board.member('worker-s')?.status).toBe('stopped')
    expect(orchestrator.board.member('worker-s')?.phase).toBe('stopped')

    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] all checked' }, rootExec)
    expect(orchestrator.board.member('coordinator')?.finished).toBe(true)
    expect(orchestrator.board.member('coordinator')?.phase).toBe('done')

    for (const listener of rootSession.sessionEventListeners) {
      listener(rootSession.agent.session, {
        type: 'turn/end',
        data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      })
      listener(rootSession.agent.session, {
        type: 'turn/end',
        data: {
          turn: 3,
          reason: { kind: 'error', error: { code: 'LATE', message: 'post-done err' } },
        },
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(orchestrator.board.member('coordinator')?.finished).toBe(true)
    expect(orchestrator.board.member('coordinator')?.phase).toBe('done')
  })

  it('disposes resumed handle on post-resume composeMember failure and rejects mismatched preset without mount', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-resume-rollback-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const composedPresets = new WeakMap<object, string>()
    const mock = createMockHarness(ctx, ws)
    ctx.provide('agentPresets', {
      composedPreset: (targetCtx: object) => composedPresets.get(targetCtx),
      composeFrom: (childCtx: object, parentCtx: object) => {
        const preset = composedPresets.get(parentCtx)
        if (preset !== undefined) {
          composedPresets.set(childCtx, preset)
        }
        return preset
      },
      presetForSession: (session: Session) => session.header.agentPreset ?? null,
    })

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-resume-rollback')
    composedPresets.set(rootSession.agent.ctx, 'ptc')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-resume-rollback' as never,
      agent: rootSession.agent,
      rawInput: 'verify post-resume rollback and mismatched preset fail-closed',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await rootSession.tools.get('swarm')!.execute(
      {
        action: 'add',
        name: 'worker-share',
        brief: 'share ws',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )

    const workerId = mock.activations[0]!.childId!
    const initialWorker = mock.agents.get(workerId)!
    const waitExec = {
      agent: initialWorker.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await initialWorker.tools.get('read_board')!.execute({ since: 0 }, waitExec)
    await initialWorker.tools
      .get('swarm_wait')!
      .execute({ since: 1, mentions_only: true }, waitExec)
    mock.agents.delete(workerId)

    const wd = ctx.reflect.get('workingDirectory') as {
      set: (agent: Agent, path: string) => Promise<string>
    }
    const origSet = wd.set
    wd.set = async () => {
      throw new Error('simulated workingDirectory.set failure on resume')
    }

    const orchestrator = ctx.agySwarm.getSwarm('root-resume-rollback')!
    const workerRecord = orchestrator.board.member('worker-share')!
    await expect(
      orchestrator.adapter.deliverTurn(workerRecord, {
        kind: 'wake',
        reason: 'mention',
        text: 'wake fails in composeMember',
        messages: [],
        triggerSeq: 2,
        seqs: [2],
      }),
    ).rejects.toThrow(/workingDirectory\.set failure/)
    expect(mock.agents.get(workerId)).toBeUndefined()

    wd.set = origSet
    composedPresets.set(rootSession.agent.ctx, 'standard')
    await expect(
      orchestrator.adapter.deliverTurn(workerRecord, {
        kind: 'wake',
        reason: 'mention',
        text: 'mismatched preset without mount must fail closed',
        messages: [],
        triggerSeq: 3,
        seqs: [3],
      }),
    ).rejects.toThrow(/cannot bind preset/)
    expect(mock.agents.get(workerId)).toBeUndefined()
  })

  it('resolves optional Cordis services via ctx.get when ctx.reflect is absent across commands and adapter', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-compat-get-only-'))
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

    const registeredGetOnlyCommands = new Map<string, CommandDefinition>()
    const getOnlyCtx = {
      get: (key: string): unknown => ctx.reflect.get(key),
      on: ctx.on.bind(ctx),
      effect: ctx.effect.bind(ctx),
      inject: ctx.inject.bind(ctx),
      commands: {
        register: (def: CommandDefinition) => {
          registeredGetOnlyCommands.set(def.name, def)
          return () => {
            registeredGetOnlyCommands.delete(def.name)
          }
        },
      },
    } as unknown as Context

    commandsPlugin.apply(getOnlyCtx)
    await Promise.resolve()
    const swarmitCmd = registeredGetOnlyCommands.get('swarmit')!
    expect(swarmitCmd).toBeDefined()
    expect(registeredGetOnlyCommands.get('beat')).toBeUndefined()

    const rootSession = mock.createMockAgent('root-get-only')
    const res = await swarmitCmd.handler({
      commandId: 'cmd-get-only' as never,
      agent: rootSession.agent,
      rawInput: 'start via get-only ctx',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(res.kind).toBe('success')

    let flushPersistenceCalls = 0
    ctx.provide('sessionPersistence', {
      flush: async () => {
        flushPersistenceCalls += 1
      },
      open: async () => {
        throw new Error('unused in live fork')
      },
    })

    const adapter = new DshAgentAdapter(getOnlyCtx, rootSession.agent)
    const { models } = await adapter.listModels()
    expect(models.map((m) => m.id)).toContain('mock-fast')

    const created = await adapter.createMember({
      name: 'get-only-worker',
      role: 'worker',
      selection: { provider: 'mock', model: 'mock-fast' },
      brief: 'check get-only adapter path',
      systemPrompt: 'system',
      workspace: { kind: 'inherit', path: ws, owned: false },
      addedBy: 'coordinator',
      forkFrom: null,
    })
    expect(created.dshSessionId).toBeDefined()

    rootSession.agent.session.append('turn/start', { turn: 1 })
    rootSession.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'GET_ONLY_TURN' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    rootSession.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const orchestrator = ctx.agySwarm.getSwarm('root-get-only')!
    const coordRecord = orchestrator.board.member('coordinator')!
    const cursor = adapter.captureForkCursor(coordRecord)
    expect(cursor.ok).toBe(true)
    if (cursor.ok) {
      const snapshot = await adapter.prepareForkSnapshot(cursor.value)
      expect(snapshot.ok).toBe(true)
    }
    await adapter.stopMember({
      ...coordRecord,
      name: 'get-only-worker',
      role: 'worker',
      dsh_session_id: created.dshSessionId!,
      conversation_id: created.conversationId,
    })
    expect(flushPersistenceCalls).toBe(1)

    const registeredReflectOnlyCommands = new Map<string, CommandDefinition>()
    const reflectOnlyCtx = {
      reflect: { get: (key: string): unknown => ctx.reflect.get(key) },
      on: ctx.on.bind(ctx),
      effect: ctx.effect.bind(ctx),
      inject: ctx.inject.bind(ctx),
      commands: {
        register: (def: CommandDefinition) => {
          registeredReflectOnlyCommands.set(def.name, def)
          return () => {
            registeredReflectOnlyCommands.delete(def.name)
          }
        },
      },
    } as unknown as Context
    commandsPlugin.apply(reflectOnlyCtx)
    await Promise.resolve()
    expect(registeredReflectOnlyCommands.get('beat')).toBeUndefined()
    const reflectSwarmit = await registeredReflectOnlyCommands.get('swarmit')!.handler({
      commandId: 'cmd-reflect-only' as never,
      agent: rootSession.agent,
      rawInput: 're-verify via reflect-only ctx',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(reflectSwarmit.kind).toBe('success')

    adapter.dispose()
  })

  it('delegates fork source availability to captureForkCursor so DshSessionRegistry.sessionIdOf fallback resolves null board fields', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-fork-registry-fallback-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    const rootSession = mock.createMockAgent('root-fork-fallback')
    provideDsh03RuntimeProvider(ctx)
    const baseAdapter = new DshAgentAdapter(ctx, rootSession.agent)
    const adapter: SwarmAgentAdapter = {
      createCoordinator: (spec) => baseAdapter.createCoordinator(spec),
      createMember: async (spec) => {
        const binding = await baseAdapter.createMember(spec)
        if (spec.name === 'alpha') {
          return { conversationId: '' }
        }
        return binding
      },
      captureForkCursor: (source) => baseAdapter.captureForkCursor(source),
      prepareForkSnapshot: (cursor) => baseAdapter.prepareForkSnapshot(cursor),
      deliverTurn: (member, delivery) => baseAdapter.deliverTurn(member, delivery),
      injectNotice: (member, notice, options) => baseAdapter.injectNotice(member, notice, options),
      prepareModelSwitch: (member, model, notice, options) =>
        baseAdapter.prepareModelSwitch(member, model, notice, options),
      stopMember: (member) => baseAdapter.stopMember(member),
      cleanupFailedMember: (memberName) => baseAdapter.cleanupFailedMember(memberName),
      currentModel: (member) => baseAdapter.currentModel(member),
      listModels: (query) => baseAdapter.listModels(query),
      validateModel: (selection) => baseAdapter.validateModel(selection),
      onBoardToolsUnlocked: (member) => baseAdapter.onBoardToolsUnlocked(member),
      onStateChanged: (snapshot) => baseAdapter.onStateChanged(snapshot),
      onSwarmFinished: () => baseAdapter.onSwarmFinished(),
      onSwarmReopened: () => baseAdapter.onSwarmReopened(),
    }

    const orchestrator = new SwarmOrchestrator({
      dir: join(root, 'board'),
      swarmId: 'fork-registry-fallback',
      workspaceRoot: ws,
      maxLiveWorkers: 4,
      adapter,
    })
    baseAdapter.bindRuntime({
      resolveMember: (name) => orchestrator.board.member(name),
      assembleMemberPrompt: (target) => orchestrator.assembleMemberPrompt(target),
      recordLastTurnEnd: (memberName, lastTurnEnd) => {
        orchestrator.recordLastTurnEnd(memberName, lastTurnEnd)
      },
      onTurnStart: (memberName) => {
        orchestrator.onTurnStart(memberName)
      },
      onTurnStopping: (memberName, onBlocked) => {
        const guard = orchestrator.checkStop(memberName)
        if (!guard.allow) {
          onBlocked(guard.note)
          return Promise.resolve()
        }
        return orchestrator.settleAfterTurn(memberName).then(() => undefined)
      },
      onTurnError: (memberName, error) => orchestrator.handleTurnError(memberName, error),
      onTurnAborted: (memberName) => {
        orchestrator.handleTurnAborted(memberName)
      },
      executeTool: (memberName, toolName, rawArgs) =>
        orchestrator.executeTool(memberName, toolName, rawArgs),
    })
    orchestrator.ensureCoordinator({
      model: 'mock-fast',
      conversationId: rootSession.agent.id,
      dshSessionId: rootSession.agent.id,
    })
    orchestrator.onTurnStart('coordinator')

    const addAlpha = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'alpha',
      brief: 'produce closed turn history',
    })
    expect(addAlpha).toMatchObject({ ok: true })
    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'REGISTRY_FALLBACK_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    orchestrator.onTurnStart('alpha')
    orchestrator.board.updateMemberMetadata('alpha', { conversation_id: null })

    expect(orchestrator.board.member('alpha')?.conversation_id).toBeNull()
    expect(orchestrator.board.member('alpha')?.dsh_session_id).toBeUndefined()

    const forkRes = await orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'beta',
      fork: 'alpha',
      brief: 'inherit closed turn via registry session fallback',
    })
    expect(forkRes).toMatchObject({ ok: true })
    const betaCreate = mock.agentCreates.find((entry) => entry.parentSource !== undefined)
    expect(betaCreate?.parentSource?.sessionId).toBe(alphaId)
    expect(JSON.stringify(betaCreate?.seed ?? [])).toContain('REGISTRY_FALLBACK_FACT')

    baseAdapter.dispose()
    orchestrator.close()
  })

  it('delivers cold-start initial brief once via subagent startActivation with initialTurnDelivered: true and skips deliverTurn', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-single-delivery-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-single-delivery')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-single-delivery' as never,
      agent: rootSession.agent,
      rawInput: 'verify single initial delivery',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-single-delivery')!
    const deliverSpy = vi.spyOn(orchestrator.adapter, 'deliverTurn')
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    const addRes = await rootSession.tools.get('swarm')!.execute(
      {
        action: 'add',
        name: 'alpha',
        brief: 'deliver once via activation',
      },
      rootExec,
    )
    expect(addRes).toMatchObject({ ok: true })
    expect(mock.activations).toHaveLength(1)
    expect(mock.activations[0]?.prompt).toEqual([
      {
        type: 'text',
        text: '[board] From @coordinator. Reply address for this assignment: post_message.to=["@coordinator"].\n\n@alpha deliver once via activation',
      },
    ])
    expect(orchestrator.board.posts().map((post) => post.text)).toEqual([
      '@alpha deliver once via activation',
    ])
    expect(deliverSpy).not.toHaveBeenCalled()

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    expect(alphaHandle.followups).toHaveLength(0)

    await alphaHandle.tools.get('swarm_wait')!.execute({ since: 1, mentions_only: true }, {
      agent: alphaHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)
    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ to: ['@alpha'], text: '@alpha follow-up wake' }, rootExec)

    await vi.waitFor(() => {
      expect(deliverSpy).toHaveBeenCalledTimes(1)
    })
    expect(alphaHandle.followups).toHaveLength(1)
  })

  it('applies defaultWorkspaceMode to workers while keeping verifier, monitor and narrator on inherit', async () => {
    const shareRoot = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-default-ws-share-'))
    const shareWs = join(shareRoot, 'ws')
    mkdirSync(shareWs, { recursive: true })
    dirs.push(shareRoot)
    writeFileSync(join(shareWs, 'selected.txt'), 'chosen input')
    writeFileSync(join(shareWs, 'unrelated.txt'), 'unrelated input')

    const shareCtx = new Context()
    contexts.push(shareCtx)
    const shareMock = createMockHarness(shareCtx, shareWs)

    await shareCtx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(shareRoot, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'share',
    })
    await shareCtx.plugin(toolsPlugin)
    await shareCtx.plugin(commandsPlugin)

    const shareRootSession = shareMock.createMockAgent('root-ws-share')
    await shareMock.commands.get('swarmit')!.handler({
      commandId: 'cmd-ws-share' as never,
      agent: shareRootSession.agent,
      rawInput: 'verify defaultWorkspaceMode share',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const shareOrch = shareCtx.agySwarm.getSwarm('root-ws-share')!
    expect(shareOrch.defaultWorkspaceMode).toBe('share')

    const shareExec = {
      agent: shareRootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const shareSwarmTool = shareRootSession.tools.get('swarm')!

    const missingScope = await shareSwarmTool.execute(
      { action: 'add', name: 'alpha', brief: 'missing input scope' },
      shareExec,
    )
    expect(missingScope).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(missingScope).toHaveProperty('reason', expect.stringMatching(/paths/))
    expect(shareOrch.board.member('alpha')).toBeNull()
    expect(shareMock.activations).toHaveLength(0)
    const shareAlphaRes = await shareSwarmTool.execute(
      { action: 'add', name: 'alpha', paths: ['selected.txt'], brief: 'omitted share worker' },
      shareExec,
    )
    await shareSwarmTool.execute(
      { action: 'add', name: 'verifier', brief: 'omitted share verifier' },
      shareExec,
    )
    await shareSwarmTool.execute(
      { action: 'add', name: 'monitor', brief: 'omitted share monitor' },
      shareExec,
    )
    await shareSwarmTool.execute(
      { action: 'add', name: 'narrator', brief: 'omitted share narrator' },
      shareExec,
    )
    await shareSwarmTool.execute(
      {
        action: 'add',
        name: 'beta',
        brief: 'explicit inherit under share default',
        workspace: 'inherit',
      },
      shareExec,
    )

    for (const workerName of ['alpha']) {
      const ws = shareOrch.board.member(workerName)?.workspace
      expect(ws?.kind).toBe('share')
      expect(ws?.owned).toBe(true)
      expect(readFileSync(join(ws!.path, 'selected.txt'), 'utf8')).toBe('chosen input')
      expect(existsSync(join(ws!.path, 'unrelated.txt'))).toBe(false)
      const activation = shareMock.activations.find((entry) => entry.name === workerName)
      expect(activation?.cwd).toBe(ws?.path)
      expect(
        shareMock.workingDirCalls.some(
          (call) => call.sessionId === activation?.childId && call.path === ws?.path,
        ),
      ).toBe(true)
      expect(
        shareMock.writableRoots.filter((rootEntry) => rootEntry.sessionId === activation?.childId),
      ).toHaveLength(0)
      const runtimeText = readRuntimePromptText(shareMock.agents, activation?.childId)
      expect(runtimeText).toContain('only in your `share` directory')
      expect(runtimeText).toContain(ws!.path)
    }
    expect(shareAlphaRes).toMatchObject({
      ok: true,
      members: [{ name: 'alpha', workspace: shareOrch.board.member('alpha')?.workspace }],
    })

    for (const inheritName of ['monitor', 'narrator', 'verifier', 'beta']) {
      const ws = shareOrch.board.member(inheritName)?.workspace
      expect(ws).toEqual({ kind: 'inherit', path: shareWs, owned: false })
      const activation = shareMock.activations.find((entry) => entry.name === inheritName)
      expect(activation?.cwd).toBe(shareWs)
      expect(shareMock.workingDirCalls.some((call) => call.sessionId === activation?.childId)).toBe(
        false,
      )
      const runtimeText = readRuntimePromptText(shareMock.agents, activation?.childId)
      expect(runtimeText).not.toContain('## Assigned Workspace')
    }

    const branchRoot = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-default-ws-branch-'))
    const branchWs = join(branchRoot, 'ws')
    mkdirSync(branchWs, { recursive: true })
    initGitWorkspace(branchWs)
    dirs.push(branchRoot)

    const branchCtx = new Context()
    contexts.push(branchCtx)
    const branchMock = createMockHarness(branchCtx, branchWs)

    await branchCtx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(branchRoot, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'branch',
    })
    await branchCtx.plugin(toolsPlugin)
    await branchCtx.plugin(commandsPlugin)

    const branchRootSession = branchMock.createMockAgent('root-ws-branch')
    await branchMock.commands.get('swarmit')!.handler({
      commandId: 'cmd-ws-branch' as never,
      agent: branchRootSession.agent,
      rawInput: 'verify defaultWorkspaceMode branch',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const branchOrch = branchCtx.agySwarm.getSwarm('root-ws-branch')!
    expect(branchOrch.defaultWorkspaceMode).toBe('branch')

    const branchExec = {
      agent: branchRootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const branchSwarmTool = branchRootSession.tools.get('swarm')!

    await branchSwarmTool.execute(
      { action: 'add', name: 'alpha', brief: 'omitted branch worker' },
      branchExec,
    )
    await branchSwarmTool.execute(
      { action: 'add', name: 'verifier', brief: 'omitted branch verifier' },
      branchExec,
    )
    await branchSwarmTool.execute(
      { action: 'add', name: 'monitor', brief: 'omitted branch monitor' },
      branchExec,
    )
    await branchSwarmTool.execute(
      { action: 'add', name: 'narrator', brief: 'omitted branch narrator' },
      branchExec,
    )
    await branchSwarmTool.execute(
      {
        action: 'add',
        name: 'explicit-share',
        brief: 'explicit share under branch default',
        paths: ['.'],
        workspace: 'share',
      },
      branchExec,
    )

    for (const workerName of ['alpha']) {
      const ws = branchOrch.board.member(workerName)?.workspace
      expect(ws?.kind).toBe('branch')
      expect(ws?.owned).toBe(true)
      expect(ws?.worktree).toBe(true)
      expect(existsSync(join(ws!.path, 'tracked.txt'))).toBe(true)
      const activation = branchMock.activations.find((entry) => entry.name === workerName)
      expect(activation?.cwd).toBe(ws?.path)
      const runtimeText = readRuntimePromptText(branchMock.agents, activation?.childId)
      expect(runtimeText).toContain('only in your `branch` directory')
      expect(runtimeText).toContain(ws!.path)
    }
    for (const auxName of ['monitor', 'narrator', 'verifier']) {
      expect(branchOrch.board.member(auxName)?.workspace).toEqual({
        kind: 'inherit',
        path: branchWs,
        owned: false,
      })
    }
    expect(branchOrch.board.member('explicit-share')?.workspace).toMatchObject({
      kind: 'share',
      owned: true,
      worktree: false,
    })

    const inheritRoot = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-default-ws-inherit-'))
    const inheritWs = join(inheritRoot, 'ws')
    mkdirSync(inheritWs, { recursive: true })
    dirs.push(inheritRoot)

    const inheritCtx = new Context()
    contexts.push(inheritCtx)
    const inheritMock = createMockHarness(inheritCtx, inheritWs)

    await inheritCtx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(inheritRoot, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await inheritCtx.plugin(toolsPlugin)
    await inheritCtx.plugin(commandsPlugin)

    const inheritRootSession = inheritMock.createMockAgent('root-ws-inherit')
    await inheritMock.commands.get('swarmit')!.handler({
      commandId: 'cmd-ws-inherit' as never,
      agent: inheritRootSession.agent,
      rawInput: 'verify defaultWorkspaceMode inherit',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const inheritOrch = inheritCtx.agySwarm.getSwarm('root-ws-inherit')!
    expect(inheritOrch.defaultWorkspaceMode).toBe('inherit')
    const inheritExec = {
      agent: inheritRootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const inheritSwarmTool = inheritRootSession.tools.get('swarm')!

    await inheritSwarmTool.execute(
      { action: 'add', name: 'alpha', brief: 'omitted inherit worker' },
      inheritExec,
    )
    await inheritSwarmTool.execute(
      { action: 'add', name: 'verifier', brief: 'omitted inherit verifier' },
      inheritExec,
    )
    await inheritSwarmTool.execute(
      {
        action: 'add',
        name: 'explicit-share',
        brief: 'explicit share under inherit default',
        paths: ['.'],
        workspace: 'share',
      },
      inheritExec,
    )
    expect(inheritOrch.board.member('alpha')?.workspace).toEqual({
      kind: 'inherit',
      path: inheritWs,
      owned: false,
    })
    expect(inheritOrch.board.member('verifier')?.workspace).toEqual({
      kind: 'inherit',
      path: inheritWs,
      owned: false,
    })
    expect(inheritOrch.board.member('explicit-share')?.workspace).toMatchObject({
      kind: 'share',
      owned: true,
    })
  })

  it('derives DSH tool schema enums from canonical shared constants and concludes turn only when parked', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-tool-enums-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-tool-enums')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-tool-enums' as never,
      agent: rootSession.agent,
      rawInput: 'verify tool enum parity',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const swarmTool = rootSession.tools.get('swarm')!
    expect(swarmTool.parameters).toHaveProperty(
      'properties.action.enum',
      SWARM_ACTION_NAMES.filter((action) => action !== 'task'),
    )
    expect(swarmTool.parameters).toHaveProperty('properties.op.enum', [...SWARM_CHANNEL_OPS])
    expect(swarmTool.parameters).toHaveProperty('properties.workspace.enum', [
      ...SWARM_WORKSPACE_MODES,
    ])

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await swarmTool.execute(
      { action: 'add', name: 'alpha', brief: 'check wait conclude' },
      rootExec,
    )
    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    expect([...SWARM_TOOL_NAMES].every((tool) => rootSession.tools.has(tool))).toBe(true)

    const alphaId = mock.activations[0]!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    expect(
      SWARM_TOOL_NAMES.filter((tool) => tool !== 'swarm_thread').every((tool) =>
        alphaHandle.tools.has(tool),
      ),
    ).toBe(true)
    expect(alphaHandle.tools.has('swarm_thread')).toBe(false)

    await rootSession.tools
      .get('post_message')!
      .execute({ to: ['@alpha'], text: '@alpha unread mention' }, rootExec)

    const blockedConclude = vi.fn()
    const blockedRes = await alphaHandle.tools
      .get('swarm_wait')!
      .execute({ since: 2, mentions_only: true }, {
        agent: alphaHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: blockedConclude,
      } as unknown as ToolRunContext)
    expect(blockedRes).toMatchObject({ ok: true, parked: false, blocked: true })
    expect(blockedConclude).not.toHaveBeenCalled()

    await alphaHandle.tools.get('read_board')!.execute({ since: 1 }, {
      agent: alphaHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)
    const parkedConclude = vi.fn()
    const parkedRes = await alphaHandle.tools
      .get('swarm_wait')!
      .execute({ since: 2, mentions_only: true }, {
        agent: alphaHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: parkedConclude,
      } as unknown as ToolRunContext)
    expect(parkedRes).toMatchObject({ ok: true, parked: true })
    expect(parkedConclude).toHaveBeenCalledTimes(1)

    await swarmTool.execute({ action: 'add', name: 'monitor', brief: 'watch swarm' }, rootExec)
    const monitorId = mock.activations[1]!.childId!
    const monitorHandle = mock.agents.get(monitorId)!
    expect(monitorHandle.tools.has('stage_artifact')).toBe(false)

    await swarmTool.execute({ action: 'add', name: 'narrator', brief: 'write overview' }, rootExec)
    const narratorId = mock.activations[2]!.childId!
    const narratorHandle = mock.agents.get(narratorId)!
    expect(narratorHandle.tools.has('stage_artifact')).toBe(false)
  })

  it('operates via narrow DshAdapterRuntime callbacks without attachOrchestrator across standalone stop, cold resume, and narrator overview', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-narrow-runtime-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    const standaloneRoot = mock.createMockAgent('standalone-stop')
    standaloneRoot.agent.session.append('turn/start', { turn: 1 })
    standaloneRoot.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const standaloneAdapter = new DshAgentAdapter(ctx, standaloneRoot.agent, {
      provider: createDsh03RuntimeProvider(),
    })
    expect('attachOrchestrator' in standaloneAdapter).toBe(false)
    await expect(
      standaloneAdapter.stopMember({
        name: 'coordinator',
        role: 'coordinator',
        conversation_id: standaloneRoot.agent.id,
        dsh_session_id: standaloneRoot.agent.id,
        model: 'mock-fast',
        desired_model: 'mock-fast',
        applied_model: 'mock-fast',
        status: 'working',
        phase: 'running',
        wake_mode: 'working',
        wait_since: 0,
        last_read_seq: 0,
        last_nudged_seq: 0,
        last_park_blocked_seq: 0,
        killed: false,
        added_by: null,
        channels: [],
        desired_state: 'working',
        paused: false,
        finished: false,
        fork_of: null,
        workspace: { kind: 'inherit', path: ws, owned: false },
        boardToolsUnlocked: true,
        step_count: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
    ).resolves.toBeUndefined()
    standaloneAdapter.dispose()

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-narrow-runtime')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-narrow-runtime' as never,
      agent: rootSession.agent,
      rawInput: 'verify narrow runtime bridge on cold resume and stop',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-narrow-runtime')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'narrator', brief: 'observe board' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'alpha', brief: 'complete turn then stop' }, rootExec)

    const narratorId = mock.activations.find((a) => a.name === 'narrator')!.childId!
    const alphaId = mock.activations.find((a) => a.name === 'alpha')!.childId!
    const narratorHandle = mock.agents.get(narratorId)!
    const alphaHandle = mock.agents.get(alphaId)!

    const narratorExec = {
      agent: narratorHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await narratorHandle.tools.get('read_board')!.execute({ since: 0 }, narratorExec)
    const waitRes = await narratorHandle.tools
      .get('swarm_wait')!
      .execute({ since: orchestrator.board.head, mentions_only: false }, narratorExec)
    expect(waitRes).toMatchObject({ ok: true, parked: true })
    mock.agents.delete(narratorId)

    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ to: [], text: 'status ping for narrator cold resume' }, rootExec)

    await vi.waitFor(() => {
      expect(mock.agents.get(narratorId)?.followups.length).toBeGreaterThan(0)
    })
    const resumedNarrator = mock.agents.get(narratorId)!
    expect(resumedNarrator.promptSections.get('agy-swarm:runtime')?.text).toContain(
      orchestrator.board.viewFile,
    )
    expect(
      mock.writableRoots.filter((entry) => entry.sessionId === narratorId).length,
    ).toBeGreaterThanOrEqual(2)

    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const expectedTurnEnd = Number(alphaHandle.agent.session.seq) - 1
    orchestrator.acceptUserInput('user-kill', 'confirm kill @alpha')
    await rootSession.tools.get('swarm')!.execute({ action: 'kill', name: 'alpha' }, rootExec)
    expect(orchestrator.board.member('alpha')?.dsh_last_turn_end).toBe(expectedTurnEnd)

    const recordedTurnEnds: Array<{ readonly memberName: string; readonly lastTurnEnd: number }> =
      []
    const killedRoot = mock.createMockAgent('killed-guard-root')
    const killedWorker = mock.createMockAgent('killed-guard-worker')
    mock.agents.delete('killed-guard-worker')
    const coordMember = orchestrator.board.member('coordinator')!
    const guardedMember = {
      ...coordMember,
      name: 'beta',
      role: 'worker' as const,
      killed: false,
      dsh_session_id: killedWorker.agent.id,
      conversation_id: killedWorker.agent.id,
    }
    const runtimeAdapter = new DshAgentAdapter(ctx, killedRoot.agent, {
      runtime: {
        resolveMember: (memberName) =>
          memberName === 'beta' ? { ...guardedMember, killed: true } : null,
        assembleMemberPrompt: (target) => orchestrator.assembleMemberPrompt(target),
        recordLastTurnEnd: (memberName, lastTurnEnd) => {
          recordedTurnEnds.push({ memberName, lastTurnEnd })
        },
        onTurnStart: () => {},
        onTurnStopping: async () => {},
        onTurnError: async () => {},
        onTurnAborted: () => {},
        executeTool: (memberName, toolName, rawArgs) =>
          orchestrator.executeTool(memberName, toolName, rawArgs),
      },
    })
    killedRoot.agent.session.append('turn/start', { turn: 1 })
    killedRoot.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await runtimeAdapter.stopMember({
      ...coordMember,
      name: 'coordinator',
      dsh_session_id: killedRoot.agent.id,
      conversation_id: killedRoot.agent.id,
    })
    expect(recordedTurnEnds).toEqual([{ memberName: 'coordinator', lastTurnEnd: 1 }])

    await expect(
      runtimeAdapter.deliverTurn(guardedMember, {
        kind: 'wake',
        reason: 'mention',
        text: 'should discard resume for killed member',
        messages: [],
        triggerSeq: 9,
        seqs: [9],
      }),
    ).rejects.toThrow(/cannot wake unavailable member/)
    expect(mock.agents.get(killedWorker.agent.id)).toBeUndefined()
    runtimeAdapter.dispose()
  })

  it('forks source share workspaces and multi-workspace writable roots via DSH adapter with DSH fork_notice and inherit fallback', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-fork-ws-host-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    writeFileSync(join(ws, 'base.txt'), 'base\n', 'utf8')
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    const wd = ctx.reflect.get('workingDirectory') as { get: (session: Agent['session']) => string }

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-fork-ws-host')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-fork-ws-host' as never,
      agent: rootSession.agent,
      rawInput: 'verify forked workspaces and DSH fork notice',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootSession.tools.get('swarm')!

    await coordSwarm.execute(
      {
        action: 'add',
        name: 'alpha',
        brief: 'own share workspace',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )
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
          content: [{ type: 'text', text: 'ALPHA_SHARE_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const orchestrator = ctx.agySwarm.getSwarm('sess-fork-ws-host')!
    const alphaWs = orchestrator.board.member('alpha')!.workspace!
    const alphaExtraWs = await orchestrator.workspaces.create({
      memberName: 'alpha-extra',
      paths: ['.'],
      kind: 'share',
    })
    orchestrator.board.updateMemberMetadata('alpha', {
      workspaces: [alphaWs, alphaExtraWs],
    })
    writeFileSync(join(alphaWs.path, 'base.txt'), 'edited-by-alpha\n', 'utf8')
    writeFileSync(join(alphaExtraWs.path, 'extra.txt'), 'extra-by-alpha\n', 'utf8')

    const forkRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'continue from alpha workspaces' },
      rootExec,
    )) as Record<string, unknown>
    expect(forkRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const betaMember = orchestrator.board.member('beta')!
    expect(betaMember.workspaces).toMatchObject([
      { source_id: alphaWs.id, forked_from: alphaWs.path },
      { source_id: alphaExtraWs.id, forked_from: alphaExtraWs.path },
    ])
    const [primary, extra] = betaMember.workspaces!
    expect(betaMember.workspace).toEqual(primary)
    const ids = [alphaWs.id, alphaExtraWs.id, primary!.id, extra!.id]
    expect(new Set(ids).size).toBe(4)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/)
    const betaPrimaryPath = join(root, 'data', 'sess-fork-ws-host', 'workspaces', primary!.id!)
    const betaExtraPath = join(root, 'data', 'sess-fork-ws-host', 'workspaces', extra!.id!)
    expect(primary!.path).toBe(betaPrimaryPath)
    expect(extra!.path).toBe(betaExtraPath)
    expect(readFileSync(join(betaPrimaryPath, 'base.txt'), 'utf8')).toBe('edited-by-alpha\n')
    expect(readFileSync(join(betaExtraPath, 'extra.txt'), 'utf8')).toBe('extra-by-alpha\n')

    const betaId = betaMember.dsh_session_id!
    const betaHandle = mock.agents.get(betaId)!
    expect(betaHandle.agent.session.header.cwd).toBe(ws)
    expect(wd.get(betaHandle.agent.session)).toBe(betaPrimaryPath)
    expect(mock.workingDirCalls).toContainEqual({ sessionId: betaId, path: betaPrimaryPath })
    const betaGrants = mock.writableRoots
      .filter((entry) => entry.sessionId === betaId && !entry.disposed)
      .map((entry) => entry.directory)
    expect(betaGrants).toEqual([realpathSync.native(betaExtraPath)])

    const betaNoticeText = (betaHandle.followups[0]!.content[0] as { readonly text: string }).text
    expect(betaNoticeText).toContain(alphaId)
    expect(betaNoticeText).toContain('ctx.subagents')
    expect(betaNoticeText).toContain('ctx.jobs')
    expect(betaNoticeText).toContain(betaPrimaryPath)
    expect(betaNoticeText).toContain(betaExtraPath)
    expect(betaNoticeText.toLowerCase()).not.toContain('artifact')

    const inheritRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'gamma',
        fork: 'alpha',
        brief: 'inherit root instead',
        workspace: 'inherit',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(inheritRes).toMatchObject({ ok: true })
    const gammaMember = orchestrator.board.member('gamma')!
    expect(gammaMember.workspace).toEqual({ kind: 'inherit', path: ws, owned: false })
    expect(mock.agents.get(gammaMember.dsh_session_id!)!.agent.session.header.cwd).toBe(ws)

    const delegate = betaHandle.tools.get('swarm')!
    const addHelper = (name: string) =>
      delegate.execute(
        {
          action: 'add',
          name,
          paths: ['.'],
          workspace: 'share',
          brief: 'New isolated assignment.',
        },
        { ...rootExec, agent: betaHandle.agent },
      )
    expect(await addHelper('helper')).toMatchObject({ ok: true })
    const helper = orchestrator.board.member('helper')!
    const helperSession = mock.agents.get(helper.dsh_session_id!)!.agent.session
    expect(helperSession.header.parentSession).toBe(betaId)
    expect(helperSession.header.isSeeded).not.toBe(true)
    expect(helperSession.header.cwd).toBe(ws)
    expect(wd.get(helperSession)).toBe(helper.workspace!.path)
    expect(helper.workspace!.path).not.toBe(ws)

    const originalGet = wd.get
    wd.get = (session) => (session.header.parentSession === betaId ? ws : originalGet(session))
    expect(await addHelper('misbound')).toMatchObject({ ok: false })
    expect(orchestrator.board.member('misbound')).toBeNull()
  })

  it('omits channel prompts, tool schemas, and channel actions when plugin config channels is false', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-no-channels-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
      channels: false,
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('root-no-channels')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-no-channels' as never,
      agent: rootSession.agent,
      rawInput: 'verify channels gating',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordPrompt = rootSession.promptSections.get('agy-swarm:protocol')?.text
    expect(typeof coordPrompt).toBe('string')
    expect(coordPrompt).not.toContain('## Swarm Channels')

    const swarmTool = rootSession.tools.get('swarm')!
    expect(swarmTool.parameters).toHaveProperty(
      'properties.action.enum',
      SWARM_ACTION_NAMES.filter((action) => action !== 'task' && action !== 'channel'),
    )
    expect(swarmTool.description).not.toContain('channel')
    expect(swarmTool.parameters).not.toHaveProperty('properties.channels')
    expect(swarmTool.parameters).not.toHaveProperty('properties.op')
    expect(swarmTool.parameters).not.toHaveProperty('properties.channel')
    expect(swarmTool.parameters).not.toHaveProperty('properties.topic')

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    await expect(swarmTool.execute({ action: 'channel', op: 'list' }, rootExec)).rejects.toThrow(
      /must be one of.*title/i,
    )

    const rejectedAdd = (await swarmTool.execute(
      { action: 'add', name: 'bad-ch', brief: 'work', channels: ['api'] },
      rootExec,
    )) as Record<string, unknown>
    expect(rejectedAdd).toMatchObject({ ok: false, code: 'invalid_request' })

    await swarmTool.execute({ action: 'add', name: 'alpha', brief: 'work slice' }, rootExec)
    await swarmTool.execute({ action: 'add', name: 'monitor', brief: 'watch swarm' }, rootExec)

    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }

    const alphaId = mock.activations.find((a) => a.name === 'alpha')!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    const monitorId = mock.activations.find((a) => a.name === 'monitor')!.childId!
    const monitorHandle = mock.agents.get(monitorId)!

    expect(typeof alphaHandle.promptSections.get('agy-swarm:protocol')?.text).toBe('string')
    expect(alphaHandle.promptSections.get('agy-swarm:protocol')?.text).not.toContain(
      '## Swarm Channels',
    )
    expect(typeof monitorHandle.promptSections.get('agy-swarm:protocol')?.text).toBe('string')
    expect(monitorHandle.promptSections.get('agy-swarm:protocol')?.text).not.toContain(
      '## Channel Visibility (Observer)',
    )

    for (const handle of [rootSession, alphaHandle]) {
      const memberSwarm = handle.tools.get('swarm')!
      const postTool = handle.tools.get('post_message')!
      const readTool = handle.tools.get('read_board')!
      expect(memberSwarm.parameters).toHaveProperty(
        'properties.action.enum',
        SWARM_ACTION_NAMES.filter(
          (action) =>
            action !== 'task' &&
            action !== 'channel' &&
            (handle === rootSession ||
              !['stop', 'interrupt', 'resume', 'title', 'monitor', 'retire'].includes(action)),
        ),
      )
      expect(memberSwarm.parameters).not.toHaveProperty('properties.channels')
      expect(memberSwarm.parameters).not.toHaveProperty('properties.op')
      expect(memberSwarm.parameters).not.toHaveProperty('properties.channel')
      expect(memberSwarm.parameters).not.toHaveProperty('properties.topic')
      expect(postTool.parameters).not.toHaveProperty('properties.channel')
      expect(readTool.parameters).not.toHaveProperty('properties.channel')
    }

    await expect(
      rootSession.tools
        .get('post_message')!
        .execute({ to: [], text: 'hello', channel: 'main' }, rootExec),
    ).rejects.toThrow(/channel/i)
    await expect(
      rootSession.tools.get('read_board')!.execute({ channel: 'main' }, rootExec),
    ).rejects.toThrow(/channel/i)

    const validPost = await rootSession.tools
      .get('post_message')!
      .execute({ to: [], text: 'hello main' }, rootExec)
    expect(validPost).toMatchObject({ ok: true })

    const noChannelsStatus = (await swarmTool.execute({ action: 'status' }, rootExec)) as Record<
      string,
      unknown
    >
    const noChannelsRendered = swarmTool.output.render(
      { action: 'status' },
      noChannelsStatus as never,
    )
    expect(noChannelsRendered).toHaveLength(1)
    expect(noChannelsRendered[0]).toMatchObject({ type: 'text' })
    const noChannelsText = (noChannelsRendered[0] as { readonly text: string }).text
    expect(noChannelsText).toContain('swarm status (root-no-channels)')
    expect(noChannelsText).toContain('board: local (root-no-channels)')
    expect(noChannelsText).not.toContain('channels:')

    const fallbackNoChannelsRendered = swarmTool.output.render({ action: 'status' }, {
      ok: true,
      title: 'No Channels',
      swarmId: 'nc-1',
      head: 0,
      finished: false,
      killedCount: 0,
      counts: { members: 1, live: 1, waiting: 1, working: 0, killed: 0 },
      members: [
        {
          name: 'coordinator',
          role: 'coordinator',
          state: 'waiting',
          status: 'waiting',
          paused: false,
          finished: false,
          parked_on: '',
          read: 0,
          last_post: '—',
          model: 'mock-fast',
          channels: ['review'],
          home_channel: 'main',
          workspace: null,
          fork_of: null,
          killed: false,
          conversation_id: null,
        },
      ],
    } as never)
    expect(fallbackNoChannelsRendered).toEqual([
      {
        type: 'text',
        text: [
          'swarm status (No Channels)',
          '1 agent(s), 1 waiting',
          '- **@coordinator** (waiting), last seen —',
          'board: local (nc-1)',
        ].join('\n'),
      },
    ])
  })

  it('renders statusMarkdown and formatMonitorStatus via ToolOutputDefinition.render while keeping JSON for other calls', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-render-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-render')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-render' as never,
      agent: rootSession.agent,
      rawInput: 'verify dual-face rendering',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const swarmTool = rootSession.tools.get('swarm')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    await swarmTool.execute({ action: 'title', title: 'Render Spec' }, rootExec)
    await swarmTool.execute({ action: 'channel', op: 'create', channel: 'review' }, rootExec)
    await swarmTool.execute(
      { action: 'add', name: 'alpha', brief: 'work', channels: ['review'] },
      rootExec,
    )
    await swarmTool.execute({ action: 'add', name: 'beta', brief: 'drop' }, rootExec)
    ctx.agySwarm.getSwarm('sess-render')!.acceptUserInput('user-kill', 'confirm kill @beta')
    await swarmTool.execute({ action: 'kill', name: 'beta' }, rootExec)

    for (const listener of rootSession.stopListeners) {
      await listener({ agent: rootSession.agent, turn: 1, signal: new AbortController().signal })
    }
    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }

    const postTool = rootSession.tools.get('post_message')!
    const readTool = rootSession.tools.get('read_board')!
    const posted = (await postTool.execute(
      { to: ['@alpha'], text: '@alpha review this', channel: 'review' },
      rootExec,
    )) as Record<string, unknown>

    const alphaId = mock.activations.find((a) => a.name === 'alpha')!.childId!
    const alphaHandle = mock.agents.get(alphaId)!
    await alphaHandle.tools
      .get('swarm_wait')!
      .execute({ since: Number(posted['head']), mentions_only: true }, {
        agent: alphaHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)

    const statusValue = (await swarmTool.execute({ action: 'status' }, rootExec)) as Record<
      string,
      unknown
    >
    expect(statusValue).toMatchObject({
      ok: true,
      title: 'Render Spec',
      killedCount: 1,
    })
    expect(typeof statusValue['text']).toBe('string')
    const swarmRendered = swarmTool.output.render({ action: 'status' }, statusValue as never)
    expect(swarmRendered).toEqual([{ type: 'text', text: statusValue['text'] }])
    expect(String(statusValue['text'])).toContain('swarm status (Render Spec)')
    expect(String(statusValue['text'])).toContain('2 agent(s)')
    expect(String(statusValue['text'])).toContain('channels: #main, #review')
    expect(String(statusValue['text'])).toContain('board: local (sess-render)')

    const modelsValue = (await swarmTool.execute({ action: 'models' }, rootExec)) as Record<
      string,
      unknown
    >
    expect(swarmTool.output.render({ action: 'models' }, modelsValue as never)).toEqual([
      { type: 'text', text: JSON.stringify(modelsValue) },
    ])

    const monitorValue = (await readTool.execute({ status: true }, rootExec)) as Record<
      string,
      unknown
    >
    expect(typeof monitorValue['text']).toBe('string')
    const monitorRendered = readTool.output.render({ status: true }, monitorValue as never)
    expect(monitorRendered).toEqual([{ type: 'text', text: monitorValue['text'] }])
    expect(String(monitorValue['text'])).toContain('1 killed omitted')
    expect(String(monitorValue['text'])).toContain(
      '| member | state | parked on | read | last post | park blocked | channels | unread |',
    )
    expect(String(monitorValue['text'])).toContain('| #review | 3 |')

    const pageValue = (await readTool.execute({ since: 0 }, rootExec)) as Record<string, unknown>
    expect(readTool.output.render({ since: 0 }, pageValue as never)).toEqual([
      { type: 'text', text: JSON.stringify(pageValue) },
    ])

    const nodeRendered = readTool.output.render({ status: true }, {
      ok: true,
      status: {
        head: 5,
        tail_from_seq: 5,
        killedCount: 2,
        members: [
          {
            name: 'remote',
            role: 'worker',
            state: 'working',
            status: 'working',
            paused: false,
            finished: false,
            parked_on: '',
            read: 2,
            last_post: '#4 12:00Z',
            last_park_blocked_seq: 5,
            unread: 3,
            node: 'worker-box-2',
            last_seen: '12:01Z',
            model: 'mock-fast',
            channels: ['api'],
            home_channel: 'api',
            workspace: null,
            fork_of: null,
            killed: false,
            conversation_id: null,
          },
        ],
      },
    } as never)
    expect(nodeRendered).toEqual([
      {
        type: 'text',
        text: [
          'swarm status (board #5)',
          'head: #5',
          'tail_from_seq: #5',
          '2 killed omitted',
          '| member | state | parked on | read | last post | park blocked | channels | unread | node | last seen |',
          '|---|---|---|---|---|---|---|---|---|---|',
          '| @remote | working | — | #2 | #4 12:00Z | #5 | #api | 3 | worker-box-2 | 12:01Z |',
        ].join('\n'),
      },
    ])

    const emptyRendered = readTool.output.render({ status: true }, {
      ok: true,
      status: {
        head: 3,
        tail_from_seq: 0,
        killedCount: 1,
        members: [],
      },
    } as never)
    expect(emptyRendered).toEqual([
      {
        type: 'text',
        text: [
          'swarm status (board #3)',
          'head: #3',
          '1 killed omitted',
          '| member | state | parked on | read | last post |',
          '|---|---|---|---|---|',
          'no live members',
        ].join('\n'),
      },
    ])
  })

  it('delivers self model switches via agent.inject, external switches via agent.followup, rejects stopped targets without resuming, and updates Session Projection', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-model-delivery-'))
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

    const rootSession = mock.createMockAgent('root-model-delivery')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-model-delivery' as never,
      agent: rootSession.agent,
      rawInput: 'verify inject vs followup model switch delivery',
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
      .execute({ action: 'add', name: 'idle-w', brief: 'wait for work' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'stopped-w', brief: 'stopped work' }, rootExec)
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'monitor', brief: 'monitor swarm' }, rootExec)

    const orchestrator = ctx.agySwarm.getSwarm('root-model-delivery')!
    const idleId = mock.activations.find((a) => a.name === 'idle-w')!.childId!
    const stoppedId = mock.activations.find((a) => a.name === 'stopped-w')!.childId!
    const monitorId = mock.activations.find((a) => a.name === 'monitor')!.childId!
    const idleHandle = mock.agents.get(idleId)!
    const monitorHandle = mock.agents.get(monitorId)!

    for (const listener of idleHandle.statusListeners) {
      listener({ agent: idleHandle.agent, status: 'running' })
    }
    await idleHandle.tools.get('swarm_wait')!.execute({ since: 0 }, {
      agent: idleHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)

    orchestrator.board.transitionMember('stopped-w', { type: 'stop', waitSince: 0 })
    mock.agents.delete(stoppedId)
    const resumesBefore = mock.agentResumes.length

    await expect(
      rootSession.tools
        .get('swarm')!
        .execute({ action: 'model', name: 'stopped-w', model: 'mock-backup' }, rootExec),
    ).rejects.toThrow(
      '@stopped-w is stopped. Wake via post_message to:["@stopped-w"]. Switch the model when waiting.',
    )
    expect(mock.agentResumes).toHaveLength(resumesBefore)

    for (const listener of monitorHandle.statusListeners) {
      listener({ agent: monitorHandle.agent, status: 'running' })
    }
    for (const errListener of monitorHandle.requestErrorListeners) {
      await errListener(
        {
          agent: monitorHandle.agent,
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
        async () => undefined,
      )
    }

    const monitorFollowupsBefore = monitorHandle.followups.length
    const monitorExec = {
      agent: monitorHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await monitorHandle.tools
      .get('swarm')!
      .execute({ action: 'model', model: 'mock-backup' }, monitorExec)
    expect(monitorHandle.modelSelections.at(-1)?.model).toBe('mock-backup')
    expect(monitorHandle.followups).toHaveLength(monitorFollowupsBefore)
    expect(
      monitorHandle.injected.some(
        (m) =>
          (m.source as { readonly reason?: string }).reason === 'model_switch' &&
          m.content.some(
            (part) =>
              part.type === 'text' &&
              part.text ===
                'You switched to the model mock-backup. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
          ),
      ),
    ).toBe(true)

    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    const rootFollowupsBeforeSelf = rootSession.followups.length
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'model', model: 'mock-backup' }, rootExec)
    expect(rootSession.modelSelections.at(-1)?.model).toBe('mock-backup')
    expect(rootSession.followups).toHaveLength(rootFollowupsBeforeSelf)
    expect(
      rootSession.injected.some(
        (m) =>
          (m.source as { readonly reason?: string }).reason === 'model_switch' &&
          m.content.some(
            (part) =>
              part.type === 'text' &&
              part.text ===
                'You switched to the model mock-backup. Continue coordinating the swarm from where you left off.',
          ),
      ),
    ).toBe(true)

    const idleInjectedBefore = idleHandle.injected.length
    await rootSession.tools
      .get('swarm')!
      .execute({ action: 'model', name: 'idle-w', model: 'mock-backup' }, rootExec)
    expect(idleHandle.modelSelections.at(-1)?.model).toBe('mock-backup')
    expect(idleHandle.injected).toHaveLength(idleInjectedBefore)
    expect(
      idleHandle.followups.some(
        (m) =>
          m.source.kind === 'agy-swarm/board-wake' &&
          (m.source as { readonly reason?: string }).reason === 'model_switch' &&
          m.content.some(
            (part) =>
              part.type === 'text' &&
              part.text ===
                'coordinator switched you to the model mock-backup. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.',
          ),
      ),
    ).toBe(true)

    expect(
      rootSession.agent.session
        .snapshotEvents()
        .map(pluginRecordOf)
        .filter((record): record is NonNullable<typeof record> => record !== undefined),
    ).toEqual([])
    const latestProjection = orchestrator.board.projectionSummary()
    expect(latestProjection.members.find((m) => m.name === 'idle-w')).toMatchObject({
      model: 'mock-backup',
      paused: false,
    })
    expect(latestProjection.members.find((m) => m.name === 'monitor')).toMatchObject({
      model: 'mock-backup',
      paused: false,
    })
    expect(
      orchestrator.board
        .posts()
        .filter(
          (p) =>
            p.agent === 'system' && (/\[quota\]/.test(p.text) || /Model switched:/.test(p.text)),
        ),
    ).toHaveLength(0)
  })

  it('threads variant and worker channel runtime paragraphs across spawn and cold resume in DSH', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-variant-channels-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx1 = new Context()
    const mock1 = createMockHarness(ctx1, ws)

    await ctx1.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 6,
      defaultWorkspaceMode: 'inherit',
      variant: 'coordination',
    })
    await ctx1.plugin(toolsPlugin)
    await ctx1.plugin(commandsPlugin)

    const root1 = mock1.createMockAgent('root-variant-channels')
    await mock1.commands.get('swarmit')!.handler({
      commandId: 'cmd-vc-1' as never,
      agent: root1.agent,
      rawInput: 'build channels',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    expect(root1.promptSections.get('agy-swarm:protocol')?.text).toMatch(
      /breadth-first[\s\S]{0,20}contract/i,
    )

    const exec1 = {
      agent: root1.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await root1.tools
      .get('swarm')!
      .execute({ action: 'channel', op: 'create', channel: 'api', topic: 'API area' }, exec1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'channel', op: 'create', channel: 'web', topic: 'Web area' }, exec1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'alpha', brief: 'work api', channels: ['api', 'web'] }, exec1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'beta', brief: 'work main' }, exec1)

    const alphaId = mock1.activations.find((a) => a.name === 'alpha')!.childId!
    const betaId = mock1.activations.find((a) => a.name === 'beta')!.childId!
    const alphaHandle = mock1.agents.get(alphaId)!
    const betaHandle = mock1.agents.get(betaId)!

    expect(alphaHandle.promptSections.get('agy-swarm:protocol')?.text).toBe(
      betaHandle.promptSections.get('agy-swarm:protocol')?.text,
    )
    expect(alphaHandle.promptSections.get('agy-swarm:protocol')?.text).toContain(
      'overlapping locked builds',
    )
    expect(alphaHandle.promptSections.get('agy-swarm:runtime')?.text).toContain(
      'You are in #api, #web and',
    )
    expect(alphaHandle.promptSections.get('agy-swarm:runtime')?.text).toContain(
      "in #api (post_message's default)",
    )
    expect(alphaHandle.promptSections.get('agy-swarm:runtime')?.text).toMatch(
      /direct requests cross channels/i,
    )
    expect(betaHandle.promptSections.get('agy-swarm:runtime')?.text).not.toContain('Channels:')

    await ctx1.fiber.dispose()

    const ctx2 = new Context()
    contexts.push(ctx2)
    const mock2 = createMockHarness(ctx2, ws)
    await ctx2.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 6,
      defaultWorkspaceMode: 'inherit',
      variant: 'coordination',
    })
    await ctx2.plugin(toolsPlugin)
    await ctx2.plugin(commandsPlugin)

    const root2 = mock2.createMockAgent('root-variant-channels')
    await mock2.commands.get('swarmit')!.handler({
      commandId: 'cmd-vc-2' as never,
      agent: root2.agent,
      rawInput: 'resume',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const exec2 = {
      agent: root2.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    for (const listener of root2.statusListeners) {
      listener({ agent: root2.agent, status: 'running' })
    }
    await root2.tools
      .get('post_message')!
      .execute({ to: ['@alpha'], text: '@alpha please continue' }, exec2)

    await vi.waitFor(() => {
      expect(mock2.agents.get(alphaId)?.followups.length ?? 0).toBeGreaterThan(0)
    })
    const resumedAlpha = mock2.agents.get(alphaId)!
    expect(resumedAlpha.promptSections.get('agy-swarm:runtime')?.text).toContain(
      'You are in #api, #web and',
    )
    expect(resumedAlpha.promptSections.get('agy-swarm:runtime')?.text).toContain(
      "in #api (post_message's default)",
    )
    expect(resumedAlpha.promptSections.get('agy-swarm:runtime')?.text).toMatch(
      /direct requests cross channels/i,
    )
  })

  it('allows zero-worker clean [done] and lifts root restrictions in DSH only under variant sizing', async () => {
    const runZeroWorkerClose = async (variant: 'coordination' | 'sizing') => {
      const root = mkdtempSync(join(tmpdir(), `dsh-swarmbeat-close-${variant}-`))
      const ws = join(root, 'ws')
      mkdirSync(ws, { recursive: true })
      dirs.push(root)

      const ctx = new Context()
      contexts.push(ctx)
      const mock = createMockHarness(ctx, ws)

      await ctx.plugin(hostPlugin, {
        enabled: true,
        dataDir: join(root, 'data'),
        maxLiveWorkers: 4,
        defaultWorkspaceMode: 'inherit',
        variant,
      })
      await ctx.plugin(toolsPlugin)
      await ctx.plugin(commandsPlugin)

      const rootSession = mock.createMockAgent(`root-close-${variant}`)
      await mock.commands.get('swarmit')!.handler({
        commandId: `cmd-close-${variant}` as never,
        agent: rootSession.agent,
        rawInput: 'fix small typo',
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)

      expect(rootSession.restrictions).toHaveLength(1)
      for (const listener of rootSession.sessionEventListeners) {
        listener(rootSession.agent.session, { type: 'turn/start', data: { turn: 1 } })
      }
      for (const listener of rootSession.stopListeners) {
        await listener({ agent: rootSession.agent, turn: 1, signal: new AbortController().signal })
      }
      for (const listener of rootSession.sessionEventListeners) {
        listener(rootSession.agent.session, {
          type: 'turn/end',
          data: { turn: 1, reason: { kind: 'completed' } },
        })
      }

      const orchestrator = ctx.agySwarm.getSwarm(`root-close-${variant}`)!
      expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(true)
      const rootExec = {
        agent: rootSession.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext
      for (const listener of rootSession.sessionEventListeners) {
        listener(rootSession.agent.session, { type: 'turn/start', data: { turn: 2 } })
      }
      return { rootSession, rootExec, orchestrator }
    }

    const coordAttempt = await runZeroWorkerClose('coordination')
    await expect(
      coordAttempt.rootSession.tools
        .get('post_message')!
        .execute({ to: [], text: '[done] Fixed without workers' }, coordAttempt.rootExec),
    ).rejects.toThrow(/task worker/)
    expect(coordAttempt.orchestrator.board.finished).toBe(false)
    expect(coordAttempt.rootSession.restrictions).toHaveLength(1)

    const sizingAttempt = await runZeroWorkerClose('sizing')
    expect(sizingAttempt.rootSession.promptSections.get('agy-swarm:protocol')?.text).toMatch(
      /small, sequential,? or tightly coupled work yourself/i,
    )
    const closed = await sizingAttempt.rootSession.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] Fixed small typo directly' }, sizingAttempt.rootExec)
    expect(closed).toMatchObject({ ok: true })
    expect(sizingAttempt.orchestrator.board.finished).toBe(true)
    expect(sizingAttempt.rootSession.restrictions).toHaveLength(0)
  })

  it('disposes /swarmit registration when the command plugin stops and never registers /beat', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-dispose-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, root)

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })
    const fork = ctx.plugin(commandsPlugin)
    await fork
    expect([...mock.commands.keys()]).toEqual(['swarmit', 'tell'])
    await fork.dispose()
    expect([...mock.commands.keys()]).toEqual([])
  })

  it('rejects /swarmit when SwarmBeat is disabled or core host service is inactive and never registers /beat', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-disabled-'))
    dirs.push(root)

    for (const scenario of [
      { mountHost: true, sessionId: 'sess-disabled', errorPattern: /disabled/i },
      { mountHost: false, sessionId: 'sess-inactive', errorPattern: /not active/i },
    ] as const) {
      const caseCtx = new Context()
      contexts.push(caseCtx)
      const caseMock = createMockHarness(caseCtx, root)
      if (scenario.mountHost) {
        await caseCtx.plugin(hostPlugin, {
          enabled: false,
          dataDir: join(root, 'data'),
          maxLiveWorkers: 4,
          defaultWorkspaceMode: 'inherit',
        })
      }
      await caseCtx.plugin(commandsPlugin)
      expect(caseMock.commands.get('beat')).toBeUndefined()
      if (!scenario.mountHost) {
        expect(caseMock.commands.size).toBe(0)
        continue
      }
      const session = caseMock.createMockAgent(scenario.sessionId)
      const res = await caseMock.commands.get('swarmit')!.handler({
        commandId: `cmd-${scenario.sessionId}-swarmit` as never,
        agent: session.agent,
        rawInput: 'should fail',
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)
      expect(res.kind).toBe('error')
      expect(res.text).toMatch(scenario.errorPattern)
      expect(session.followups).toHaveLength(0)
      expect(caseCtx.agySwarm.getSwarm(scenario.sessionId)).toBeNull()
    }
  })

  it('defaults activateForAgent to /swarmit and rejects /beat alongside other unsupported commands', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-service-cmd-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })

    const defaultSession = mock.createMockAgent('sess-default-cmd')
    await ctx.agySwarm.activateForAgent(defaultSession.agent, 'default goal')
    expect(defaultSession.followups).toMatchObject([
      { content: [{ text: '/swarmit default goal' }] },
    ])

    const invalidSession = mock.createMockAgent('sess-invalid-cmd')
    for (const badCommand of ['beat', 'agy-swarm', 'evil'] as const) {
      await expect(
        ctx.agySwarm.activateForAgent(invalidSession.agent, 'nope', badCommand as never),
      ).rejects.toThrow(/Unsupported SwarmBeat command/)
      expect(ctx.agySwarm.getSwarm('sess-invalid-cmd')).toBeNull()
      expect(invalidSession.followups).toHaveLength(0)
    }
  })

  it('supports /swarmit reopen on the same root session and refuses /beat reopen', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-reopen-only-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 4,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const session = mock.createMockAgent('reopen-swarmit-only')
    const invoke = (commandId: string, rawInput: string) =>
      mock.commands.get('swarmit')!.handler({
        commandId: commandId as never,
        agent: session.agent,
        rawInput,
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)

    expect((await invoke('cmd-first', 'initial task')).kind).toBe('success')

    const exec = {
      agent: session.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await runMockTurn(session, 1, async () => {
      await session.tools
        .get('swarm')!
        .execute({ action: 'add', name: 'worker-1', brief: 'Finish first round' }, exec)
    })
    await runMockTurn(session, 2, async () => {
      await session.tools
        .get('post_message')!
        .execute({ to: [], text: '[done] first round done' }, exec)
    })

    const board = ctx.agySwarm.getBoard(session.agent.id)!
    expect(board.finished).toBe(true)
    const headBefore = board.head

    await expect(
      ctx.agySwarm.activateForAgent(session.agent, 'blocked beat reopen', 'beat' as never),
    ).rejects.toThrow(/Unsupported SwarmBeat command/)
    expect(board.finished).toBe(true)
    expect(board.head).toBe(headBefore)

    expect((await invoke('cmd-second', 'follow up')).kind).toBe('success')
    expect(session.followups.at(-1)).toMatchObject({
      content: [{ text: '/swarmit follow up' }],
    })
    expect(board.finished).toBe(false)
    expect(board.head).toBe(headBefore + 1)
    expect(board.posts().at(-1)).toMatchObject({
      seq: headBefore + 1,
      text: '[reopened] Starting a new swarm round on this board.',
    })
  })

  it('commits in-place volatile config updates without restarting AgySwarmService and applies enabled immediately', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-volatile-enabled-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, root)
    const dataDir = join(root, 'data')

    const serviceEvents: string[] = []
    ctx.on('internal/service', (serviceName) => {
      if (serviceName === 'agySwarm') serviceEvents.push(serviceName)
    })

    const fork = await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const forkUidBefore = fork.uid
    expect(serviceEvents).toEqual(['agySwarm'])
    const liveSession = mock.createMockAgent('sess-live')
    const liveActivated = await ctx.agySwarm.activateForAgent(liveSession.agent, 'stay alive')
    const orchestratorBefore = liveActivated.orchestrator

    commitVolatileConfig(fork, {
      enabled: false,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })

    expect(fork.state).toBe(FIBER_STATE_ACTIVE)
    expect(fork.uid).toBe(forkUidBefore)
    expect(serviceEvents).toEqual(['agySwarm'])
    expect(ctx.agySwarm.getSwarm('sess-live')).toBe(orchestratorBefore)
    expect(orchestratorBefore.isClosed()).toBe(false)

    const blockedSession = mock.createMockAgent('sess-blocked')
    const blocked = await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-blocked-swarmit' as never,
      agent: blockedSession.agent,
      rawInput: 'should block',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(blocked.kind).toBe('error')
    expect(blocked.text).toMatch(/disabled/i)
    expect(blockedSession.followups).toHaveLength(0)

    const snapRes = await mock.routes
      .get('/api/agy-swarm/snapshot')!
      .fetch(new Request('http://localhost/api/agy-swarm/snapshot?swarmId=sess-live'))
    expect(snapRes.status).toBe(200)

    commitVolatileConfig(fork, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })

    const resumedSession = mock.createMockAgent('sess-reenabled')
    const reenabled = await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-reenabled' as never,
      agent: resumedSession.agent,
      rawInput: 'now works',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(reenabled.kind).toBe('success')
    expect(ctx.agySwarm.getSwarm('sess-reenabled')).not.toBeNull()
  })

  it('propagates live maxLiveWorkers and defaultWorkspaceMode updates to active swarms without killing workers or migrating workspaces', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-live-tier-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    const dataDir = join(root, 'data')

    const fork = await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 3,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const session = mock.createMockAgent('sess-live-tier')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-live-tier' as never,
      agent: session.agent,
      rawInput: 'test live-applied settings',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('sess-live-tier')!
    const exec = {
      agent: session.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const swarmTool = session.tools.get('swarm')!

    expect(
      await swarmTool.execute({ action: 'add', name: 'w1', brief: 'first' }, exec),
    ).toMatchObject({
      ok: true,
    })
    expect(
      await swarmTool.execute({ action: 'add', name: 'w2', brief: 'second' }, exec),
    ).toMatchObject({
      ok: true,
    })
    expect(orchestrator.board.member('w1')?.workspace?.kind).toBe('inherit')

    commitVolatileConfig(fork, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 1,
      defaultWorkspaceMode: 'share',
      channels: true,
      variant: 'base',
    })

    expect(orchestrator.maxLiveWorkers).toBe(1)
    expect(orchestrator.defaultWorkspaceMode).toBe('share')
    expect(orchestrator.board.member('w1')?.killed).toBe(false)
    expect(orchestrator.board.member('w2')?.killed).toBe(false)
    expect(orchestrator.board.member('w1')?.workspace?.kind).toBe('inherit')

    const blockedAdd = await swarmTool.execute(
      { action: 'add', name: 'w3', paths: ['.'], brief: 'blocked by lowered cap' },
      exec,
    )
    expect(blockedAdd).toMatchObject({ ok: false, code: 'quota_exceeded' })

    commitVolatileConfig(fork, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 6,
      defaultWorkspaceMode: 'share',
      channels: true,
      variant: 'base',
    })

    expect(
      await swarmTool.execute(
        { action: 'add', name: 'w3', paths: ['.'], brief: 'inherits share' },
        exec,
      ),
    ).toMatchObject({
      ok: true,
    })
    expect(orchestrator.board.member('w3')?.workspace?.kind).toBe('share')
    expect(orchestrator.board.member('w1')?.workspace?.kind).toBe('inherit')

    expect(
      await swarmTool.execute({ action: 'add', name: 'monitor', brief: 'watch' }, exec),
    ).toMatchObject({
      ok: true,
    })
    expect(
      await swarmTool.execute({ action: 'add', name: 'narrator', brief: 'narrate' }, exec),
    ).toMatchObject({
      ok: true,
    })
    expect(orchestrator.board.member('monitor')?.workspace?.kind).toBe('inherit')
    expect(orchestrator.board.member('narrator')?.workspace?.kind).toBe('inherit')
  })

  it('keeps dataDir, channels, and variant fixed for running and in-memory reopened swarms while applying updates to new activations and disk lookups', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-activation-scoped-'))
    const ws = join(root, 'ws')
    const dirA = join(root, 'data-a')
    const dirB = join(root, 'data-b')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)

    const fork = await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: dirA,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const diskOnlyA = new Board({ dir: join(dirA, 'disk-only-a'), swarmId: 'disk-only-a' })
    diskOnlyA.addMember({ name: 'coordinator', role: 'coordinator', model: 'mock-fast' })
    diskOnlyA.close()
    const diskOnlyB = new Board({ dir: join(dirB, 'disk-only-b'), swarmId: 'disk-only-b' })
    diskOnlyB.addMember({ name: 'coordinator', role: 'coordinator', model: 'mock-fast' })
    diskOnlyB.close()

    const sessionA = mock.createMockAgent('sess-scope-a')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-scope-a' as never,
      agent: sessionA.agent,
      rawInput: 'swarm A',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchA = ctx.agySwarm.getSwarm('sess-scope-a')!
    const execA = {
      agent: sessionA.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await runMockTurn(sessionA, 1, () =>
      sessionA.tools
        .get('swarm')!
        .execute({ action: 'add', name: 'worker-a', brief: 'work in A' }, execA),
    )

    commitVolatileConfig(fork, {
      enabled: true,
      dataDir: dirB,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: false,
      variant: 'sizing',
    })

    expect(orchA.dir).toBe(join(dirA, 'sess-scope-a'))
    expect(orchA.channelsEnabled).toBe(true)
    expect(orchA.variant).toBe('base')
    expect(
      await sessionA.tools
        .get('swarm')!
        .execute({ action: 'channel', op: 'create', channel: 'design', topic: 'API' }, execA),
    ).toMatchObject({ ok: true })
    expect(existsSync(join(dirB, 'sess-scope-a'))).toBe(false)

    await sessionA.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] swarm A done' }, execA)
    expect(orchA.board.finished).toBe(true)

    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-scope-a-reopen' as never,
      agent: sessionA.agent,
      rawInput: 'reopen A',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const reopenedOrchA = ctx.agySwarm.getSwarm('sess-scope-a')!
    expect(reopenedOrchA).toBe(orchA)
    expect(reopenedOrchA.dir).toBe(join(dirA, 'sess-scope-a'))
    expect(reopenedOrchA.channelsEnabled).toBe(true)
    expect(reopenedOrchA.variant).toBe('base')
    expect(existsSync(join(dirB, 'sess-scope-a'))).toBe(false)
    await expect(
      sessionA.tools
        .get('post_message')!
        .execute({ to: [], text: '[done] premature reopen close' }, execA),
    ).rejects.toThrow(/Delegate this round to a task worker/)

    expect(ctx.agySwarm.getBoard('disk-only-b')?.swarmId).toBe('disk-only-b')
    expect(ctx.agySwarm.getBoard('disk-only-a')).toBeNull()

    const sessionB = mock.createMockAgent('sess-scope-b')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-scope-b' as never,
      agent: sessionB.agent,
      rawInput: 'swarm B',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchB = ctx.agySwarm.getSwarm('sess-scope-b')!
    expect(orchB.dir).toBe(join(dirB, 'sess-scope-b'))
    expect(orchB.channelsEnabled).toBe(false)
    expect(orchB.variant).toBe('sizing')
    expect(existsSync(join(dirB, 'sess-scope-b', 'members.json'))).toBe(true)
    expect(existsSync(join(dirA, 'sess-scope-b'))).toBe(false)
    expect(sessionB.tools.get('swarm')!.parameters).toHaveProperty(
      'properties.action.enum',
      SWARM_ACTION_NAMES.filter((action) => action !== 'task' && action !== 'channel'),
    )
    const execB = {
      agent: sessionB.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await runMockTurn(sessionB, 1)
    expect(
      await sessionB.tools
        .get('post_message')!
        .execute({ to: [], text: '[done] direct sizing resolution' }, execB),
    ).toMatchObject({ ok: true })
    expect(orchB.board.finished).toBe(true)
  })

  it('handles exact /swarmit settings in root sessions without activating, reopening, or requiring enabled while routing trailing goals normally and leaving /beat unregistered', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-settings-cmd-'))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    const dataDir = join(root, 'data')

    const fork = await ctx.plugin(hostPlugin, {
      enabled: false,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    expect(mock.commands.get('beat')).toBeUndefined()

    const invoke = (agent: Agent, rawInput: string, id = 'cmd-swarmit') =>
      mock.commands.get('swarmit')!.handler({
        commandId: id as never,
        agent,
        rawInput,
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)

    const disabledRoot = mock.createMockAgent('sess-settings-disabled')
    for (const rawInput of ['settings', '  SETTINGS \n']) {
      const res = await invoke(disabledRoot.agent, rawInput)
      expect(res).toEqual({
        kind: 'success',
        text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
      })
      expect(ctx.agySwarm.getSwarm('sess-settings-disabled')).toBeNull()
      expect(disabledRoot.followups).toHaveLength(0)
    }

    const blocked = await invoke(disabledRoot.agent, 'settings page is broken')
    expect(blocked.kind).toBe('error')
    expect(blocked.text).toMatch(/disabled/i)
    expect(ctx.agySwarm.getSwarm('sess-settings-disabled')).toBeNull()
    expect(disabledRoot.followups).toHaveLength(0)

    const childByMeta = mock.createMockAgent(
      'sess-settings-child-meta',
      { provider: 'mock', model: 'mock-fast' },
      { meta: { parentSession: 'sess-settings-disabled' as SessionId, origin: 'subagent' } },
    )
    const childMetaRes = await invoke(childByMeta.agent, 'settings')
    expect(childMetaRes.kind).toBe('error')
    expect(childMetaRes.text).toContain('/swarmit settings')
    expect(childMetaRes.text).toMatch(/root/i)
    expect(childByMeta.followups).toHaveLength(0)

    commitVolatileConfig(fork, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
      channels: true,
      variant: 'base',
    })

    const goalRoot = mock.createMockAgent('sess-settings-trailing')
    const trailingRes = await invoke(goalRoot.agent, 'settings page is broken')
    expect(trailingRes.kind).toBe('success')
    expect(trailingRes.text).not.toBe(SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE)
    expect(ctx.agySwarm.getSwarm('sess-settings-trailing')).not.toBeNull()
    expect(goalRoot.followups).toMatchObject([
      { content: [{ text: '/swarmit settings page is broken' }] },
    ])

    const orch = ctx.agySwarm.getSwarm('sess-settings-trailing')!
    const exec = {
      agent: goalRoot.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await runMockTurn(goalRoot, 1, () =>
      goalRoot.tools
        .get('swarm')!
        .execute({ action: 'add', name: 'worker-1', brief: 'check child settings' }, exec),
    )

    const spawnedWorkerId = mock.activations.find((entry) => entry.name === 'worker-1')?.childId
    expect(spawnedWorkerId).toBeDefined()
    const workerHandle = mock.agents.get(spawnedWorkerId!)!
    const workerRes = await invoke(workerHandle.agent, 'settings')
    expect(workerRes.kind).toBe('error')
    expect(workerRes.text).toContain('/swarmit settings')
    expect(workerHandle.followups).toHaveLength(0)

    await goalRoot.tools.get('post_message')!.execute({ to: [], text: '[done] all finished' }, exec)
    expect(orch.board.finished).toBe(true)
    const headAtFinish = orch.board.head
    const followupsAtFinish = goalRoot.followups.length

    const finishedSettingsRes = await invoke(goalRoot.agent, 'settings')
    expect(finishedSettingsRes).toEqual({
      kind: 'success',
      text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
    })
    expect(orch.board.finished).toBe(true)
    expect(orch.board.head).toBe(headAtFinish)
    expect(goalRoot.followups).toHaveLength(followupsAtFinish)

    expect([...mock.routes.keys()].sort()).toEqual([
      '/api/agy-swarm/events',
      '/api/agy-swarm/executor',
      '/api/agy-swarm/graph',
      '/api/agy-swarm/history',
      '/api/agy-swarm/messages',
      '/api/agy-swarm/messages/delivery',
      '/api/agy-swarm/models',
      '/api/agy-swarm/snapshot',
      '/api/agy-swarm/stage',
      '/api/agy-swarm/stage/content',
      '/api/agy-swarm/tasks',
      '/api/agy-swarm/turns',
      '/api/agy-swarm/view',
    ])
    for (const [path, route] of mock.routes) {
      const method = path === '/api/agy-swarm/executor' ? 'PUT' : 'POST'
      const res = await route.fetch(
        new Request(`http://localhost${path}?swarmId=sess-settings-trailing`, {
          method,
          body: '{}',
        }),
      )
      expect(res.status, `${path} must reject ${method}`).toBe(405)
      if (path === '/api/agy-swarm/executor') {
        expect(res.headers.get('allow')).toBe('GET, POST')
      }
    }

    const inactiveCtx = new Context()
    contexts.push(inactiveCtx)
    const inactiveMock = createMockHarness(inactiveCtx, ws)
    await inactiveCtx.plugin(commandsPlugin)
    expect(inactiveMock.commands.get('swarmit')).toBeUndefined()
    expect(inactiveMock.commands.get('beat')).toBeUndefined()
  })

  it('verifies explicit forks under symlinked workspace roots using canonical equivalence while preserving WorkspaceDescriptor spelling', async () => {
    const base = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-symlink-fork-'))
    const realRoot = join(base, 'real-root')
    const linkRoot = join(base, 'link-root')
    const ws = join(linkRoot, 'ws')
    const dataDir = join(linkRoot, 'data')
    mkdirSync(join(realRoot, 'ws'), { recursive: true })
    mkdirSync(join(realRoot, 'data'), { recursive: true })
    symlinkSync(realRoot, linkRoot)
    writeFileSync(join(ws, 'base.txt'), 'base\n', 'utf8')
    dirs.push(base)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    const canonicalCwds = new Map<string, string>()
    const wd = ctx.reflect.get('workingDirectory') as {
      get: (session: Session) => string
      set: (agent: Agent, path: string) => Promise<string>
    }
    wd.get = (session: Session) =>
      canonicalCwds.get(session.id) ?? realpathSync.native(session.header.cwd ?? ws)
    wd.set = async (agent: Agent, targetPath: string) => {
      mock.workingDirCalls.push({ sessionId: agent.id, path: targetPath })
      const physical = realpathSync.native(targetPath)
      canonicalCwds.set(agent.id, physical)
      return physical
    }

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-symlink-fork')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-symlink-fork' as never,
      agent: rootSession.agent,
      rawInput: 'verify explicit fork under symlinked root',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const coordSwarm = rootSession.tools.get('swarm')!

    await coordSwarm.execute(
      {
        action: 'add',
        name: 'alpha',
        brief: 'own share workspace',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )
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
          content: [{ type: 'text', text: 'SYMLINK_ALPHA_FACT' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    alphaHandle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const forkRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta', fork: 'alpha', brief: 'continue under symlink root' },
      rootExec,
    )) as Record<string, unknown>
    expect(forkRes).toMatchObject({ ok: true })

    const orchestrator = ctx.agySwarm.getSwarm('sess-symlink-fork')!
    const betaMember = orchestrator.board.member('beta')!
    expect(betaMember.workspace?.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(betaMember.workspace?.source_id).toBe(orchestrator.board.member('alpha')!.workspace!.id)
    const expectedSymlinkWorkspace = join(
      dataDir,
      'sess-symlink-fork',
      'workspaces',
      betaMember.workspace!.id!,
    )
    expect(betaMember.workspace?.path).toBe(expectedSymlinkWorkspace)
    expect(mock.workingDirCalls).toContainEqual({
      sessionId: betaMember.dsh_session_id!,
      path: expectedSymlinkWorkspace,
    })
  })

  it('preserves a missing share on cold revive and skips duplicate grants once restored via a symlinked parent', async () => {
    const base = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-skip-primary-'))
    const realRoot = join(base, 'real-root')
    const linkRoot = join(base, 'link-root')
    const ws = join(linkRoot, 'ws')
    const dataDir = join(linkRoot, 'data')
    mkdirSync(join(realRoot, 'ws'), { recursive: true })
    mkdirSync(join(realRoot, 'data'), { recursive: true })
    symlinkSync(realRoot, linkRoot)
    dirs.push(base)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    const canonicalCwds = new Map<string, string>()
    const wd = ctx.reflect.get('workingDirectory') as {
      get: (session: Session) => string
      set: (agent: Agent, path: string) => Promise<string>
    }
    wd.get = (session: Session) =>
      canonicalCwds.get(session.id) ?? realpathSync.native(session.header.cwd ?? ws)
    wd.set = async (agent: Agent, targetPath: string) => {
      mock.workingDirCalls.push({ sessionId: agent.id, path: targetPath })
      const physical = realpathSync.native(targetPath)
      canonicalCwds.set(agent.id, physical)
      return physical
    }

    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-skip-primary')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-skip-primary' as never,
      agent: rootSession.agent,
      rawInput: 'verify primary writable root skip and cold revive',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    await rootSession.tools.get('swarm')!.execute(
      {
        action: 'add',
        name: 'worker-skip',
        brief: 'work in primary share workspace',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )

    const workerId = mock.activations[0]!.childId!
    expect(mock.writableRoots.filter((entry) => entry.sessionId === workerId)).toEqual([])

    const orchestrator = ctx.agySwarm.getSwarm('sess-skip-primary')!
    const workerWsPath = orchestrator.board.member('worker-skip')!.workspace!.path
    expect(existsSync(workerWsPath)).toBe(true)

    const workerHandle = mock.agents.get(workerId)!
    await workerHandle.tools.get('read_board')!.execute({ since: 0 }, {
      agent: workerHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)
    await workerHandle.tools.get('swarm_wait')!.execute({ since: 1, mentions_only: true }, {
      agent: workerHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)

    mock.agents.delete(workerId)
    const savedCopy = join(base, 'offline-copy')
    renameSync(workerWsPath, savedCopy)
    expect(existsSync(workerWsPath)).toBe(false)

    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ to: ['@worker-skip'], text: '@worker-skip revive after dir removal' }, rootExec)
    await vi.waitFor(() => {
      const detail = orchestrator.board.deliveryDetail(orchestrator.board.head)
      const receipt = detail.recipients.find((entry) => entry.recipient === 'worker-skip')
      expect(receipt?.status).toBe('failed')
      expect(receipt?.reason).toMatch(
        /does not exist|unreadable|ENOENT: no such file or directory/i,
      )
    })
    expect(existsSync(workerWsPath)).toBe(false)
    expect(mock.agents.has(workerId)).toBe(false)
    expect(orchestrator.board.member('worker-skip')).toMatchObject({
      dsh_session_id: workerId,
      workspace: { kind: 'share', path: workerWsPath },
    })
    expect(mock.writableRoots.filter((entry) => entry.sessionId === workerId)).toEqual([])

    renameSync(savedCopy, workerWsPath)
    await rootSession.tools
      .get('post_message')!
      .execute({ to: ['@worker-skip'], text: '@worker-skip resume with original copy' }, rootExec)
    await vi.waitFor(() => {
      expect(mock.agents.get(workerId)?.followups.length).toBeGreaterThan(0)
    })

    expect(existsSync(workerWsPath)).toBe(true)
    expect(mock.writableRoots.filter((entry) => entry.sessionId === workerId)).toEqual([])
  })

  it('deduplicates additional physical roots, rolls back grants and rejects unverified isolated working directories', async () => {
    const base = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-dedup-roots-'))
    const realRoot = join(base, 'real-root')
    const linkRoot = join(base, 'link-root')
    const ws = join(linkRoot, 'ws')
    const dataDir = join(linkRoot, 'data')
    mkdirSync(join(realRoot, 'ws'), { recursive: true })
    mkdirSync(join(realRoot, 'data'), { recursive: true })
    symlinkSync(realRoot, linkRoot)
    dirs.push(base)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    const wd = ctx.reflect.get('workingDirectory') as {
      get: (session: Session) => string
      set: (agent: Agent, path: string) => Promise<string>
    }
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootSession = mock.createMockAgent('sess-dedup-roots')
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-dedup-roots' as never,
      agent: rootSession.agent,
      rawInput: 'verify writable root canonicalization and deduplication',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('sess-dedup-roots')!
    const rootExec = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    const extraReal = join(realRoot, 'extra-ws')
    const extraLink = join(linkRoot, 'extra-ws')
    const primary = join(linkRoot, 'primary')
    mkdirSync(primary)
    const secondReal = join(realRoot, 'second-ws')
    const secondLink = join(linkRoot, 'second-ws')
    mkdirSync(extraReal, { recursive: true })
    mkdirSync(secondReal, { recursive: true })

    const dupBinding = await orchestrator.adapter.createMember({
      name: 'dup-worker',
      role: 'worker',
      selection: { provider: 'mock', model: 'mock-fast' },
      brief: 'dedup symlinked workspaces',
      systemPrompt: 'dup worker prompt',
      workspace: { kind: 'share', path: primary, owned: true },
      workspaces: [
        { kind: 'share', path: primary, owned: true },
        { kind: 'share', path: extraLink, owned: true },
        { kind: 'share', path: extraReal, owned: true },
        { kind: 'share', path: secondLink, owned: true },
      ],
      addedBy: 'coordinator',
      forkFrom: null,
    })

    const dupWorkerGrants = mock.writableRoots.filter(
      (entry) => entry.sessionId === dupBinding.dshSessionId,
    )
    expect(dupWorkerGrants.map((entry) => entry.directory)).toEqual([
      realpathSync.native(extraReal),
      realpathSync.native(secondReal),
    ])
    expect(dupWorkerGrants.every((entry) => !entry.disposed)).toBe(true)

    await rootSession.tools.get('swarm')!.execute(
      {
        action: 'add',
        name: 'narrator',
        brief: 'maintain view.json under symlinked dataDir',
      },
      rootExec,
    )
    const narratorId = mock.activations.find((entry) => entry.name === 'narrator')!.childId!
    const narratorGrants = mock.writableRoots.filter((entry) => entry.sessionId === narratorId)
    const expectedOverviewDir = realpathSync.native(join(dataDir, 'sess-dedup-roots', 'swarm_view'))
    expect(narratorGrants.map((entry) => entry.directory)).toEqual([expectedOverviewDir])

    const narratorHandle = mock.agents.get(narratorId)!
    await narratorHandle.tools.get('read_board')!.execute({ since: 0 }, {
      agent: narratorHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)
    await narratorHandle.tools
      .get('swarm_wait')!
      .execute({ since: orchestrator.board.head, mentions_only: false }, {
        agent: narratorHandle.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)

    mock.agents.delete(narratorId)
    rmSync(expectedOverviewDir, { recursive: true, force: true })
    expect(existsSync(expectedOverviewDir)).toBe(false)

    for (const listener of rootSession.statusListeners) {
      listener({ agent: rootSession.agent, status: 'running' })
    }
    await rootSession.tools
      .get('post_message')!
      .execute({ to: [], text: 'status update for narrator cold revive' }, rootExec)
    await vi.waitFor(() => {
      expect(mock.agents.get(narratorId)?.followups.length).toBeGreaterThan(0)
    })

    expect(existsSync(expectedOverviewDir)).toBe(true)
    const narratorGrantsAfterRevive = mock.writableRoots.filter(
      (entry) => entry.sessionId === narratorId && !entry.disposed,
    )
    expect(narratorGrantsAfterRevive.map((entry) => entry.directory)).toEqual([expectedOverviewDir])

    await orchestrator.adapter.stopMember({
      ...orchestrator.board.member('coordinator')!,
      name: 'dup-worker',
      role: 'worker',
      dsh_session_id: dupBinding.dshSessionId!,
      conversation_id: dupBinding.conversationId,
    })
    expect(dupWorkerGrants.every((entry) => entry.disposed)).toBe(true)

    const origRegister = (
      ctx.reflect.get('sandboxPolicy') as {
        registerWritableRoot: (session: Session, directory: string) => () => void
      }
    ).registerWritableRoot
    let regCount = 0
    ;(
      ctx.reflect.get('sandboxPolicy') as {
        registerWritableRoot: (session: Session, directory: string) => () => void
      }
    ).registerWritableRoot = (session, directory) => {
      regCount += 1
      if (regCount === 2) {
        throw new Error('simulated second writable root failure')
      }
      return origRegister(session, directory)
    }

    const writableCountBeforeRollback = mock.writableRoots.length
    await expect(
      orchestrator.adapter.createMember({
        name: 'rollback-worker',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'rollback on writable root error',
        systemPrompt: 'rollback worker prompt',
        workspace: { kind: 'share', path: primary, owned: true },
        workspaces: [
          { kind: 'share', path: primary, owned: true },
          { kind: 'share', path: extraLink, owned: true },
          { kind: 'share', path: secondLink, owned: true },
        ],
        addedBy: 'coordinator',
        forkFrom: null,
      }),
    ).rejects.toThrow(/simulated second writable root failure/)
    const rollbackGrants = mock.writableRoots.slice(writableCountBeforeRollback)
    expect(rollbackGrants).toHaveLength(1)
    expect(rollbackGrants[0]?.disposed).toBe(true)

    wd.get = () => {
      throw new Error('simulated workingDirectory.get failure')
    }
    const invalid = await rootSession.tools.get('swarm')!.execute(
      {
        action: 'add',
        name: 'unverified',
        brief: 'verify directory',
        paths: ['.'],
        workspace: 'share',
      },
      rootExec,
    )
    expect(invalid).toMatchObject({ ok: false })
    expect(orchestrator.board.member('unverified')).toBeNull()
    expect(mock.writableRoots).toHaveLength(writableCountBeforeRollback + 1)

    const noWdCtx = new Context()
    contexts.push(noWdCtx)
    const noWdMock = createMockHarness(noWdCtx, ws)
    const noWdReflectGet = noWdCtx.reflect.get.bind(noWdCtx.reflect) as (key: string) => unknown
    Object.defineProperty(noWdCtx.reflect, 'get', {
      value: (key: string): unknown =>
        key === 'workingDirectory' ? undefined : noWdReflectGet(key),
    })
    await noWdCtx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(linkRoot, 'data-nowd'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await noWdCtx.plugin(toolsPlugin)
    await noWdCtx.plugin(commandsPlugin)
    const noWdRoot = noWdMock.createMockAgent('sess-nowd-roots')
    await noWdMock.commands.get('swarmit')!.handler({
      commandId: 'cmd-nowd-roots' as never,
      agent: noWdRoot.agent,
      rawInput: 'reject isolation without a workingDirectory service',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const noWdExec = {
      agent: noWdRoot.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const noWdResult = await noWdRoot.tools.get('swarm')!.execute(
      {
        action: 'add',
        name: 'worker-nowd',
        brief: 'own share workspace without workingDirectory service',
        paths: ['.'],
        workspace: 'share',
      },
      noWdExec,
    )
    const noWdOrch = noWdCtx.agySwarm.getSwarm('sess-nowd-roots')!
    expect(noWdResult).toMatchObject({ ok: false })
    expect(noWdOrch.board.member('worker-nowd')).toBeNull()
    expect(noWdMock.writableRoots).toHaveLength(0)
  })

  it('exposes optional role-scoped suggest_prompt parameter on swarm_wait and post_message exclusively for coordinator', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-tool-schema-'))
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

    const rootSession = mock.createMockAgent('sess-tool-schema')
    const parsed = parseCommand('/swarmit inspect tool schemas')!
    await mock.commands.get('swarmit')!.handler({
      commandId: 'cmd-tool-schema' as never,
      agent: rootSession.agent,
      rawInput: parsed.rawInput,
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const execCtx = {
      agent: rootSession.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }
    const swarmTool = rootSession.tools.get('swarm')!
    await swarmTool.execute({ action: 'add', name: 'worker-a', brief: 'slice' }, execCtx)
    await swarmTool.execute(
      { action: 'add', name: 'verifier-a', role: 'verifier', brief: 'review slice' },
      execCtx,
    )
    await swarmTool.execute({ action: 'add', name: 'monitor', brief: 'watch stalls' }, execCtx)
    await swarmTool.execute({ action: 'add', name: 'narrator', brief: 'summarize' }, execCtx)

    for (const listener of rootSession.stopListeners) {
      await listener({ agent: rootSession.agent, turn: 1, signal: new AbortController().signal })
    }
    for (const statusListener of rootSession.statusListeners) {
      statusListener({ agent: rootSession.agent, status: 'running' })
    }

    const coordWait = rootSession.tools.get('swarm_wait')!
    const coordPost = rootSession.tools.get('post_message')!
    const coordRead = rootSession.tools.get('read_board')!
    expect(coordWait.parameters).toHaveProperty('properties.suggest_prompt.type', 'string')
    expect(coordPost.parameters).toHaveProperty('properties.suggest_prompt.type', 'string')
    expect(coordWait.parameters?.['required']).not.toContain('suggest_prompt')
    expect(coordPost.parameters?.['required']).not.toContain('suggest_prompt')
    expect(swarmTool.parameters).not.toHaveProperty('properties.suggest_prompt')
    expect(coordRead.parameters).not.toHaveProperty('properties.suggest_prompt')

    const restrictedSwarmParams = [
      'brief',
      'n',
      'tasks',
      'fork',
      'workspace',
      'channels',
      'title',
      'op',
      'channel',
      'topic',
    ] as const
    for (const key of restrictedSwarmParams) {
      expect(swarmTool.parameters, `coordinator:${key}`).toHaveProperty(`properties.${key}`)
    }

    for (const activation of mock.activations) {
      const handle = mock.agents.get(activation.childId!)!
      for (const toolName of ['swarm', 'post_message', 'read_board', 'swarm_wait'] as const) {
        const tool = handle.tools.get(toolName)
        if (tool !== undefined) {
          expect(tool.parameters, `${activation.name}:${toolName}`).not.toHaveProperty(
            'properties.suggest_prompt',
          )
        }
      }
      const childSwarm = handle.tools.get('swarm')!
      expect(childSwarm.parameters, `${activation.name}:title`).not.toHaveProperty(
        'properties.title',
      )
      if (activation.name === 'worker-a') {
        expect(childSwarm.parameters, 'worker-a:brief').toHaveProperty('properties.brief')
        expect(childSwarm.parameters, 'worker-a:op').toHaveProperty('properties.op')
      } else {
        for (const key of restrictedSwarmParams) {
          expect(childSwarm.parameters, `${activation.name}:${key}`).not.toHaveProperty(
            `properties.${key}`,
          )
        }
      }
    }
  })

  it('persists and projects coordinator suggest_prompt across Park, [done], restart, and /swarmit Reopen while rejecting non-coordinator mutations', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-suggest-proj-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx1 = new Context()
    contexts.push(ctx1)
    const mock1 = createMockHarness(ctx1, ws)

    await ctx1.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx1.plugin(toolsPlugin)
    await ctx1.plugin(commandsPlugin)

    const root1 = mock1.createMockAgent('sess-suggest-proj')
    const parsed1 = parseCommand('/swarmit ship feature')!
    await mock1.commands.get('swarmit')!.handler({
      commandId: 'cmd-suggest-1' as never,
      agent: root1.agent,
      rawInput: parsed1.rawInput,
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const execRoot1 = {
      agent: root1.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    for (const listener of root1.statusListeners) {
      listener({ agent: root1.agent, status: 'running' })
    }
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-1', brief: 'implement core' }, execRoot1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'monitor', brief: 'watch stalls' }, execRoot1)

    for (const listener of root1.stopListeners) {
      await listener({ agent: root1.agent, turn: 1, signal: new AbortController().signal })
    }
    for (const listener of root1.statusListeners) {
      listener({ agent: root1.agent, status: 'running' })
    }

    const readFoldedProjection = (session: MockAgentHandle, harness: typeof mock1) => {
      const def = harness.projections.get('agySwarm')!
      let state = def.init(session.agent.session.header, 0 as never)
      for (const event of session.agent.session.snapshotEvents()) {
        state = def.apply(state, event)
      }
      return state as {
        readonly finished?: boolean
        readonly head?: number
        readonly prompt_suggestion?: {
          readonly text: string
          readonly seq: number
          readonly updatedAt?: string
        } | null
      } | null
    }

    expect(readFoldedProjection(root1, mock1)?.prompt_suggestion).toBeUndefined()

    const workerId = mock1.activations[0]!.childId!
    const workerHandle = mock1.agents.get(workerId)!
    const monitorId = mock1.activations[1]!.childId!
    const monitorHandle = mock1.agents.get(monitorId)!
    const execWorker = {
      agent: workerHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const execMonitor = {
      agent: monitorHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    await expect(
      workerHandle.tools
        .get('post_message')!
        .execute({ to: [], text: 'worker attempt', suggest_prompt: 'Hijack composer' }, execWorker),
    ).rejects.toThrow(/coordinator/i)
    await expect(
      monitorHandle.tools
        .get('swarm_wait')!
        .execute({ since: 2, mentions_only: true, suggest_prompt: 'Monitor hijack' }, execMonitor),
    ).rejects.toThrow(/coordinator/i)
    expect(readFoldedProjection(root1, mock1)?.prompt_suggestion).toBeUndefined()

    await root1.tools.get('read_board')!.execute({ since: 0 }, execRoot1)

    await root1.tools.get('swarm_wait')!.execute(
      {
        since: ctx1.agySwarm.getSwarm('sess-suggest-proj')!.board.head,
        mentions_only: true,
        suggest_prompt: '   Check   @worker-1\nprogress   and   coverage   ',
      },
      execRoot1,
    )
    const afterPark = ctx1.agySwarm.getSwarm('sess-suggest-proj')!.board.projectionSummary()
    expect(readFoldedProjection(root1, mock1)).toBeNull()
    expect(afterPark.prompt_suggestion).toMatchObject({
      text: 'Check @worker-1 progress and coverage',
      seq: 2,
    })
    expect(typeof afterPark.prompt_suggestion?.updatedAt).toBe('string')

    const membersDisk = JSON.parse(
      readFileSync(join(dataDir, 'sess-suggest-proj', 'members.json'), 'utf8'),
    ) as { readonly members: Record<string, Record<string, unknown>> }
    expect(Object.keys(membersDisk.members['coordinator'] ?? {})).toHaveLength(15)
    expect(
      ctx1.agySwarm.getBoard('sess-suggest-proj')?.projectionSummary().prompt_suggestion,
    ).toMatchObject({
      text: 'Check @worker-1 progress and coverage',
      seq: 2,
    })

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
    await ctx2.plugin(toolsPlugin)
    await ctx2.plugin(commandsPlugin)

    const readOnlyAfterRestart = ctx2.agySwarm.getBoard('sess-suggest-proj')!
    expect(readOnlyAfterRestart.projectionSummary().prompt_suggestion).toMatchObject({
      text: 'Check @worker-1 progress and coverage',
      seq: 2,
    })

    await ctx2.agents.resume({ resumeSessionId: 'sess-suggest-proj' as SessionId })
    const root2 = mock2.agents.get('sess-suggest-proj')!
    const orch2 = ctx2.agySwarm.getSwarm('sess-suggest-proj')!
    expect(orch2.board.projectionSummary().prompt_suggestion).toMatchObject({
      text: 'Check @worker-1 progress and coverage',
      seq: 2,
    })

    const execRoot2 = {
      agent: root2.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    for (const listener of root2.statusListeners) {
      listener({ agent: root2.agent, status: 'running' })
    }
    await root2.tools.get('post_message')!.execute(
      {
        to: [],
        text: '[done] Feature ready.',
        suggest_prompt: `Verify ${'x'.repeat(260)}`,
      },
      execRoot2,
    )
    const afterDone = orch2.board.projectionSummary()
    expect(readFoldedProjection(root2, mock2)).toBeNull()
    expect(afterDone.finished).toBe(true)
    expect(afterDone.prompt_suggestion).toMatchObject({
      text: `Verify ${'x'.repeat(233)}`,
      seq: 3,
    })
    expect(typeof afterDone.prompt_suggestion?.updatedAt).toBe('string')

    const reopenCmd = parseCommand('/swarmit add follow-up tests')!
    await mock2.commands.get('swarmit')!.handler({
      commandId: 'cmd-suggest-reopen' as never,
      agent: root2.agent,
      rawInput: reopenCmd.rawInput,
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const afterReopen = orch2.board.projectionSummary()
    expect(afterReopen.finished).toBe(false)
    expect(afterReopen.prompt_suggestion).toBeUndefined()

    await root2.tools
      .get('post_message')!
      .execute(
        { to: ['@worker-1'], text: '@worker-1 add regression test', suggest_prompt: '   \n  ' },
        execRoot2,
      )
    expect(orch2.board.projectionSummary().prompt_suggestion).toBeUndefined()

    await vi.waitFor(() => {
      expect(mock2.agents.get(workerId)?.tools.get('read_board')).toBeDefined()
    })
    const worker2 = mock2.agents.get(workerId)!
    await worker2.tools.get('read_board')!.execute({ since: 0 }, {
      agent: worker2.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)

    await root2.tools.get('swarm_wait')!.execute(
      {
        since: orch2.board.head,
        mentions_only: true,
        suggest_prompt: 'Run final check suite',
      },
      execRoot2,
    )
    expect(orch2.board.projectionSummary().prompt_suggestion).toMatchObject({
      text: 'Run final check suite',
      seq: orch2.board.head,
    })

    await root2.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] All tests green.' }, execRoot2)
    const doneWithoutSuggestion = orch2.board.projectionSummary()
    expect(readFoldedProjection(root2, mock2)).toBeNull()
    expect(doneWithoutSuggestion.finished).toBe(true)
    expect(doneWithoutSuggestion.prompt_suggestion).toBeUndefined()
  })

  it('unloads coordinator tools/prompts on [done], restores them on reopen, and blocks external resume for finished and killed members live and after restart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-post-finish-iso-'))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx1 = new Context()
    contexts.push(ctx1)
    const mock1 = createMockHarness(ctx1, ws)
    await ctx1.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx1.plugin(toolsPlugin)
    await ctx1.plugin(commandsPlugin)

    const root1 = mock1.createMockAgent('root-iso-1')
    const execRoot1 = {
      agent: root1.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await mock1.commands.get('swarmit')!.handler({
      commandId: 'cmd-iso-1' as never,
      agent: root1.agent,
      rawInput: 'build feature with worker and narrator',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const orch1 = ctx1.agySwarm.getSwarm('root-iso-1')!
    orch1.onTurnStart('coordinator')
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-a', brief: 'Do slice A' }, execRoot1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'worker-k', brief: 'Will be killed' }, execRoot1)
    await root1.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'narrator', brief: 'Maintain overview' }, execRoot1)
    orch1.onTurnEnd('coordinator')
    orch1.onTurnStart('coordinator')

    const workerAId = orch1.board.member('worker-a')!.dsh_session_id!
    const workerKId = orch1.board.member('worker-k')!.dsh_session_id!
    const narratorId = orch1.board.member('narrator')!.dsh_session_id!

    orch1.acceptUserInput('user-kill', 'confirm kill @worker-k')
    await root1.tools.get('swarm')!.execute({ action: 'kill', name: 'worker-k' }, execRoot1)
    await expect(
      (
        ctx1.reflect.get('agents') as {
          resume: (opts: { resumeSessionId: string }) => Promise<unknown>
        }
      ).resume({ resumeSessionId: workerKId }),
    ).rejects.toThrow(/permanently killed.*\/swarmit/i)

    expect(root1.tools.has('swarm')).toBe(true)
    expect(root1.tools.has('post_message')).toBe(true)
    expect(root1.tools.has('read_board')).toBe(true)
    expect(root1.tools.has('swarm_wait')).toBe(true)
    expect(root1.tools.has('stage_artifact')).toBe(true)
    expect(root1.promptSections.size).toBeGreaterThan(0)

    await root1.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] round 1 finished' }, execRoot1)

    expect(root1.tools.has('swarm')).toBe(false)
    expect(root1.tools.has('post_message')).toBe(false)
    expect(root1.tools.has('read_board')).toBe(false)
    expect(root1.tools.has('swarm_wait')).toBe(false)
    expect(root1.tools.has('stage_artifact')).toBe(false)
    expect(root1.promptSections.size).toBe(0)
    expect(root1.restrictions).toHaveLength(0)

    const workerABefore = orch1.board.member('worker-a')!
    expect(workerABefore.status).toBe('stopped')
    const agents1 = ctx1.reflect.get('agents') as {
      resume: (opts: { resumeSessionId: string }) => Promise<unknown>
    }
    await expect(agents1.resume({ resumeSessionId: workerAId })).rejects.toThrow(
      /finished SwarmBeat board.*\/swarmit.*independent subagent/i,
    )
    expect(orch1.board.member('worker-a')?.status).toBe('stopped')
    expect(mock1.agents.get(workerAId)).toBeUndefined()

    const subagents1 = ctx1.reflect.get('subagents') as {
      startActivation: (spec: SubagentActivationSpec) => Promise<{ childId: SessionId }>
    }
    const freshChild = await subagents1.startActivation({
      provider: 'spawn',
      delivery: 'caller',
      name: 'fresh-helper',
      label: 'fresh-helper',
      parent: root1.agent,
      cwd: ws,
      prompt: [{ type: 'text', text: 'independent task' }],
      agentOptions: { provider: 'mock', model: 'mock-fast' },
      signal: new AbortController().signal,
    } as SubagentActivationSpec)
    expect(freshChild.childId).toBeTruthy()

    const narratorStop = orch1.board.member('narrator')!
    await orch1.adapter.stopMember(narratorStop)
    await expect(agents1.resume({ resumeSessionId: narratorId })).rejects.toThrow(
      /finished SwarmBeat board.*\/swarmit/i,
    )
    await expect(
      orch1.adapter.deliverTurn(narratorStop, {
        kind: 'wake',
        reason: 'board_post',
        text: 'final settle',
        messages: [],
        triggerSeq: orch1.board.head,
        seqs: [orch1.board.head],
      }),
    ).resolves.toBeUndefined()
    expect(mock1.agents.get(narratorId)).toBeDefined()

    await mock1.commands.get('swarmit')!.handler({
      commandId: 'cmd-iso-reopen' as never,
      agent: root1.agent,
      rawInput: 'round 2',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(root1.tools.has('swarm')).toBe(true)
    expect(root1.tools.has('post_message')).toBe(true)
    expect(root1.tools.has('read_board')).toBe(true)
    expect(root1.tools.has('swarm_wait')).toBe(true)
    expect(root1.tools.has('stage_artifact')).toBe(true)
    expect(root1.promptSections.size).toBeGreaterThan(0)
    expect(root1.restrictions).toHaveLength(1)

    await root1.tools
      .get('post_message')!
      .execute({ to: ['@worker-a'], text: '@worker-a round 2 slice' }, execRoot1)
    await vi.waitFor(() => {
      expect(mock1.agents.get(workerAId)?.tools.has('read_board')).toBe(true)
    })
    const revivedWorkerA = mock1.agents.get(workerAId)!
    await revivedWorkerA.tools.get('read_board')!.execute({ since: 0 }, {
      agent: revivedWorkerA.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)
    await root1.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] round 2 finished' }, execRoot1)

    const quotaPassThroughNext = vi.fn(async () => 'passed-through')
    for (const listener of root1.requestErrorListeners) {
      const outcome = await listener(
        {
          agent: root1.agent,
          turn: 9,
          step: 1,
          provider: 'mock',
          failure: { code: 'RATE_LIMIT', message: '429 quota exceeded', retryable: false },
          retryPolicy: undefined,
          signal: new AbortController().signal,
        } as Parameters<(typeof root1.requestErrorListeners)[number]>[0],
        quotaPassThroughNext as unknown as Parameters<
          (typeof root1.requestErrorListeners)[number]
        >[1],
      )
      expect(outcome).toBe('passed-through')
    }
    expect(quotaPassThroughNext).toHaveBeenCalledTimes(root1.requestErrorListeners.length)

    const ctx2 = new Context()
    contexts.push(ctx2)
    const mock2 = createMockHarness(ctx2, ws)
    const subagents2 = ctx2.reflect.get('subagents') as Record<string, unknown>
    subagents2['rootOf'] = () => {
      throw new Error('agent has no active runtime owner')
    }
    ctx2.provide('sessionPersistence', {
      open: async (id: string) => ({
        header: id === workerAId ? { id: workerAId, parentSession: 'root-iso-1' } : { id },
        read: async () => ({ events: [] }),
        close: async () => {},
      }),
    })
    await ctx2.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx2.plugin(toolsPlugin)
    await ctx2.plugin(commandsPlugin)
    mock2.createMockAgent('root-iso-1')
    expect(ctx2.agySwarm.getSwarm('root-iso-1')).toBeNull()

    const agents2 = ctx2.reflect.get('agents') as {
      create: (opts: CreateAgentOptions) => Promise<{ agent: Agent; dispose: () => Promise<void> }>
    }
    await expect(
      agents2.create({
        sessionId: workerAId as SessionId,
        meta: { parentSession: 'root-iso-1' as SessionId, origin: 'subagent' },
      } as CreateAgentOptions),
    ).rejects.toThrow(/finished SwarmBeat board.*\/swarmit/i)

    await expect(
      agents2.create({
        sessionId: workerKId as SessionId,
        meta: { parentSession: 'root-iso-1' as SessionId, origin: 'subagent' },
      } as CreateAgentOptions),
    ).rejects.toThrow(/permanently killed.*\/swarmit/i)

    const boardDir = join(dataDir, 'root-iso-1')
    const membersDisk = JSON.parse(readFileSync(join(boardDir, 'members.json'), 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    membersDisk.members['worker-depth-2'] = {
      ...membersDisk.members['worker-a']!,
      conversation_id: 'helper-depth-2',
      killed: false,
    }
    writeFileSync(join(boardDir, 'members.json'), JSON.stringify(membersDisk), 'utf8')
    const runtimeDisk = JSON.parse(readFileSync(join(boardDir, 'runtime.json'), 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    runtimeDisk.members['worker-depth-2'] = { ...runtimeDisk.members['worker-a']! }
    writeFileSync(join(boardDir, 'runtime.json'), JSON.stringify(runtimeDisk), 'utf8')
    await expect(
      agents2.create({
        sessionId: 'helper-depth-2' as SessionId,
        meta: { parentSession: workerAId as SessionId, origin: 'subagent' },
      } as CreateAgentOptions),
    ).rejects.toThrow(/finished SwarmBeat board.*\/swarmit/i)

    await expect(
      agents2.create({
        sessionId: narratorId as SessionId,
        meta: { parentSession: 'root-iso-1' as SessionId, origin: 'subagent' },
      } as CreateAgentOptions),
    ).rejects.toThrow(/finished SwarmBeat board.*\/swarmit/i)

    const freshAfterRestart = await agents2.create({
      sessionId: 'ordinary-after-restart' as SessionId,
      meta: { parentSession: 'root-iso-1' as SessionId, origin: 'subagent' },
    } as CreateAgentOptions)
    expect(freshAfterRestart.agent.id).toBe('ordinary-after-restart')
    await freshAfterRestart.dispose()
  })

  async function setupFinishLifecycleHarness(options?: { readonly unlockCoordinator?: boolean }) {
    const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-finish-lifecycle-'))
    dirs.push(dir)
    const ws = join(dir, 'ws')
    mkdirSync(ws)
    const dataDir = join(dir, 'data')
    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    await ctx.plugin(hostPlugin, { enabled: true, dataDir })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)
    const root = mock.createMockAgent('lifecycle-root')
    const start = (goal: string) =>
      mock.commands.get('swarmit')!.handler({
        commandId: CommandId('lifecycle-' + goal),
        agent: root.agent,
        rawInput: goal,
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)
    await start('first')
    const orch = ctx.agySwarm.getSwarm(root.agent.id)!
    orch.onTurnStart('coordinator')
    if (options?.unlockCoordinator !== false) {
      for (const name of ['alice', 'bob']) {
        await orch.executeTool('coordinator', 'swarm', {
          action: 'add',
          name,
          brief: 'lifecycle ' + name,
        })
      }
      orch.onTurnEnd('coordinator')
      orch.onTurnStart('coordinator')
    }
    const exec = {
      agent: root.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const finish = () =>
      orch.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] close',
        suggest_prompt: 'Continue?',
      })
    const surface = () => ({
      tools: [...root.tools.keys()].sort(),
      restrictions: root.restrictions.length,
      protocol: root.promptSections.has('agy-swarm:protocol'),
    })
    const activeSurface = {
      tools: [...SWARM_TOOL_NAMES].sort(),
      restrictions: 1,
      protocol: true,
    }
    const closedSurface = { tools: [] as string[], restrictions: 0, protocol: false }
    return {
      ctx,
      ws,
      mock,
      orch,
      root,
      start,
      finish,
      surface,
      activeSurface,
      closedSurface,
      dataDir,
      exec,
    }
  }

  it.each(['stop succeeds', 'stop fails'] as const)(
    'keeps coordinator tools and coalesces concurrent reopen when %s during finish',
    async (mode) => {
      const { orch, root, start, finish, surface, activeSurface, exec } =
        await setupFinishLifecycleHarness()
      expect(surface()).toEqual(activeSurface)
      const headBefore = orch.board.head
      const reached = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const stop = orch.adapter.stopMember.bind(orch.adapter)
      vi.spyOn(orch.adapter, 'stopMember').mockImplementationOnce(async (member) => {
        reached.resolve()
        await release.promise
        if (mode === 'stop fails') {
          throw new Error('stop failed during overlap')
        }
        await stop(member)
      })
      const closing = finish()
      await reached.promise
      const next = start('second')
      const duplicate = start('third')
      await new Promise<void>((resolve) => setImmediate(resolve))
      release.resolve()
      const [closingOutcome, reopened, duplicateResult] = await Promise.allSettled([
        closing,
        next,
        duplicate,
      ])
      if (mode === 'stop succeeds') {
        expect(closingOutcome.status).toBe('fulfilled')
      } else {
        expect(closingOutcome.status).toBe('rejected')
        if (closingOutcome.status === 'rejected') {
          expect(String(closingOutcome.reason)).toMatch(/alice/)
        }
      }
      expect(reopened).toMatchObject({ status: 'fulfilled', value: { kind: 'success' } })
      expect(duplicateResult).toMatchObject({ status: 'fulfilled', value: { kind: 'success' } })
      expect(orch.board.finished).toBe(false)
      expect(surface()).toEqual(activeSurface)
      const reopenedPosts = orch.board
        .posts()
        .slice(headBefore)
        .filter((post) => post.text.startsWith('[reopened]'))
      expect(reopenedPosts).toHaveLength(1)
      await expect(
        root.tools.get('read_board')!.execute({ since: 0 }, exec),
      ).resolves.toMatchObject({ ok: true })
    },
  )

  it('removes coordinator tools on standalone finish and preserves Turn-1 unlock gate on reopen', async () => {
    const unlocked = await setupFinishLifecycleHarness()
    await unlocked.finish()
    expect(unlocked.orch.board.finished).toBe(true)
    expect(unlocked.surface()).toEqual(unlocked.closedSurface)

    const locked = await setupFinishLifecycleHarness({ unlockCoordinator: false })
    expect(locked.orch.board.coordinator()?.boardToolsUnlocked).toBe(false)
    expect(locked.surface()).toEqual({
      tools: ['swarm', 'swarm_task', 'swarm_thread'],
      restrictions: 1,
      protocol: true,
    })
    locked.orch.board.setFinished(true)
    await locked.orch.adapter.onSwarmFinished?.()
    expect(locked.surface()).toEqual(locked.closedSurface)
    await locked.orch.reopen()
    expect(locked.orch.board.finished).toBe(false)
    expect(locked.orch.board.coordinator()?.boardToolsUnlocked).toBe(false)
    expect(locked.surface()).toEqual({
      tools: ['swarm', 'swarm_task', 'swarm_thread'],
      restrictions: 1,
      protocol: true,
    })
  })

  it('attempts stopping all remaining members when the first member stop fails', async () => {
    const { orch, mock, finish } = await setupFinishLifecycleHarness()
    const bobId = orch.board.member('bob')!.dsh_session_id!
    orch.onTurnStart('alice')
    orch.onTurnStart('bob')
    const finishHook = vi.spyOn(orch.adapter, 'onSwarmFinished')
    const stopCalls = vi
      .spyOn(orch.adapter, 'stopMember')
      .mockRejectedValueOnce(new Error('flush failed'))
    await expect(finish()).rejects.toThrow(/alice.*flush failed/)
    expect({
      attempted: stopCalls.mock.calls.map(([member]) => member.name),
      bobResident: mock.agents.has(bobId),
      bobRaw: orch.board.member('bob')?.status,
      bobProjected: orch.board.status().members.find((member) => member.name === 'bob')?.state,
      aliceRaw: orch.board.member('alice')?.status,
      aliceProjected: orch.board.status().members.find((member) => member.name === 'alice')?.state,
      finished: orch.board.finished,
      finishHookCalls: finishHook.mock.calls.length,
    }).toEqual({
      attempted: ['alice', 'bob'],
      bobResident: false,
      bobRaw: 'stopped',
      bobProjected: 'stopped',
      aliceRaw: 'working',
      aliceProjected: 'stopped',
      finished: true,
      finishHookCalls: 1,
    })
    await expect(
      orch.executeTool('bob', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator after failed stop',
      }),
    ).rejects.toThrow(/finished/i)
  })

  it('handles last-member stop failure, multiple stop failures as AggregateError, and skips killed members', async () => {
    const lastFailure = await setupFinishLifecycleHarness()
    const aliceId = lastFailure.orch.board.member('alice')!.dsh_session_id!
    const lastHook = vi.spyOn(lastFailure.orch.adapter, 'onSwarmFinished')
    const realLastStop = lastFailure.orch.adapter.stopMember.bind(lastFailure.orch.adapter)
    vi.spyOn(lastFailure.orch.adapter, 'stopMember').mockImplementation(async (member) => {
      if (member.name === 'bob') throw new Error('bob stop failed')
      await realLastStop(member)
    })
    await expect(lastFailure.finish()).rejects.toThrow('bob stop failed')
    expect(lastFailure.mock.agents.has(aliceId)).toBe(false)
    expect(lastFailure.orch.board.member('alice')?.status).toBe('stopped')
    expect(lastFailure.orch.board.member('bob')?.status).not.toBe('stopped')
    expect(lastHook).toHaveBeenCalledTimes(1)

    const multiFailure = await setupFinishLifecycleHarness()
    const multiHook = vi.spyOn(multiFailure.orch.adapter, 'onSwarmFinished')
    vi.spyOn(multiFailure.orch.adapter, 'stopMember')
      .mockRejectedValueOnce(new Error('first boom'))
      .mockRejectedValueOnce(new Error('second boom'))
    const multiError = await multiFailure.finish().catch((error: unknown) => error)
    expect(multiError).toBeInstanceOf(AggregateError)
    const agg = multiError as AggregateError
    expect(agg.message).toMatch(/@alice/)
    expect(agg.message).toMatch(/@bob/)
    expect(agg.errors).toHaveLength(2)
    expect(multiHook).toHaveBeenCalledTimes(1)

    const skipKilled = await setupFinishLifecycleHarness()
    skipKilled.orch.acceptUserInput('user-kill', 'confirm kill @alice')
    await skipKilled.orch.executeTool('coordinator', 'swarm', { action: 'kill', name: 'alice' })
    const skipStopCalls = vi.spyOn(skipKilled.orch.adapter, 'stopMember')
    await skipKilled.finish()
    expect(skipStopCalls.mock.calls.map(([member]) => member.name)).toEqual(['bob'])
    expect(skipKilled.orch.board.member('bob')?.status).toBe('stopped')
    expect(
      skipKilled.orch.board.status().members.find((member) => member.name === 'bob')?.state,
    ).toBe('stopped')
  })

  it('preserves the closed round in memory and on disk when reopen registration or callback fails', async () => {
    const { orch, start, finish, surface, activeSurface, closedSurface, dataDir } =
      await setupFinishLifecycleHarness()
    await finish()
    const snapshotState = (board: Board) => ({
      head: board.head,
      last: board.posts().at(-1)?.text,
      suggestion: board.promptSuggestion,
      closed: board.finished,
    })
    const expectedClosed = snapshotState(orch.board)
    expect(expectedClosed.suggestion).toMatchObject({ text: 'Continue?' })
    expect(surface()).toEqual(closedSurface)

    vi.spyOn(orch.adapter, 'createCoordinator').mockImplementationOnce(() => {
      throw new Error('register failed')
    })
    expect(await start('second')).toMatchObject({ kind: 'error', text: 'register failed' })
    expect(snapshotState(orch.board)).toEqual(expectedClosed)
    const afterRegFail = new Board({ dir: join(dataDir, 'lifecycle-root'), readOnly: true })
    expect(snapshotState(afterRegFail)).toEqual(expectedClosed)
    expect(surface()).toEqual(closedSurface)

    vi.spyOn(orch.adapter, 'onSwarmReopened').mockImplementationOnce(() => {
      throw new Error('reopen hook failed')
    })
    expect(await start('second')).toMatchObject({ kind: 'error', text: 'reopen hook failed' })
    expect(snapshotState(orch.board)).toEqual(expectedClosed)
    const afterHookFail = new Board({ dir: join(dataDir, 'lifecycle-root'), readOnly: true })
    expect(snapshotState(afterHookFail)).toEqual(expectedClosed)
    expect(surface()).toEqual(closedSurface)

    expect(await start('second')).toMatchObject({ kind: 'success' })
    expect(orch.board.finished).toBe(false)
    expect(orch.board.promptSuggestion).toBeNull()
    expect(orch.board.head).toBe(expectedClosed.head + 1)
    expect(orch.board.posts().at(-1)?.text).toBe(
      '[reopened] Starting a new swarm round on this board.',
    )
    expect(surface()).toEqual(activeSurface)
  })

  it('enforces the closing post boundary for concurrent posts, retries, duplicate closes, and reopen', async () => {
    const lateCase = await setupFinishLifecycleHarness()
    const lateResults = await Promise.allSettled([
      lateCase.finish(),
      lateCase.orch.executeTool('alice', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator late',
      }),
    ])
    expect({
      done: lateCase.orch.board.finished,
      results: lateResults.map((result) => result.status),
      last: lateCase.orch.board.posts().at(-1)?.text,
    }).toEqual({ done: true, results: ['fulfilled', 'rejected'], last: '[done] close' })
    await expect(
      lateCase.orch.board.append({
        agent: 'alice',
        to: ['@coordinator'],
        text: '@coordinator direct append',
      }),
    ).rejects.toThrow(/finished/i)
    const systemNotice = await lateCase.orch.board.postSystem('system notice allowed')
    expect(systemNotice.seq).toBeGreaterThan(0)

    const earlyCase = await setupFinishLifecycleHarness()
    const earlyResults = await Promise.allSettled([
      earlyCase.orch.executeTool('alice', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator early',
      }),
      earlyCase.finish(),
    ])
    expect(earlyResults.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(earlyCase.orch.board.finished).toBe(true)
    expect(
      earlyCase.orch.board
        .posts()
        .slice(-2)
        .map((post) => post.text),
    ).toEqual(['@coordinator early', '[done] close'])

    const retryCase = await setupFinishLifecycleHarness()
    vi.mocked(appendFileSync).mockImplementationOnce(() => {
      throw new Error('ENOSPC: board.jsonl')
    })
    await expect(retryCase.finish()).rejects.toThrow('ENOSPC: board.jsonl')
    expect(retryCase.orch.board.finished).toBe(false)
    await expect(
      retryCase.orch.executeTool('alice', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator still open',
      }),
    ).resolves.toMatchObject({ ok: true })
    const dupClose = await Promise.allSettled([retryCase.finish(), retryCase.finish()])
    expect(dupClose.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(dupClose.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(retryCase.orch.board.finished).toBe(true)
    expect(
      retryCase.orch.board.posts().filter((post) => post.text === '[done] close'),
    ).toHaveLength(1)

    const headBeforeReopen = retryCase.orch.board.head
    await Promise.all([retryCase.orch.reopen(), retryCase.orch.reopen()])
    expect(retryCase.orch.board.head).toBe(headBeforeReopen + 1)
    await expect(
      retryCase.orch.executeTool('alice', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator round 2 first',
      }),
    ).resolves.toMatchObject({ ok: true })

    const disposedCase = await setupFinishLifecycleHarness()
    let releaseStop = (): void => undefined
    const stopGate = new Promise<void>((resolveStop) => {
      releaseStop = resolveStop
    })
    vi.spyOn(disposedCase.orch.adapter, 'stopMember').mockImplementationOnce(async () => {
      await stopGate
    })
    const closingTask = disposedCase.finish()
    await vi.waitFor(() => {
      expect(disposedCase.orch.board.finished).toBe(true)
    })
    const reopenWhileDisposing = disposedCase.orch.reopen()
    disposedCase.orch.close()
    releaseStop()
    await closingTask
    await expect(reopenWhileDisposing).rejects.toThrow('the swarm is already closed')
    expect(disposedCase.orch.board.finished).toBe(true)
    expect(disposedCase.orch.board.posts().some((post) => post.text.startsWith('[reopened]'))).toBe(
      false,
    )
  })

  it('coordinates overlapping reopen with immediate delete-and-close stage reconciliation and resume guard', async () => {
    const { ctx, mock, orch, root, start, finish, ws } = await setupFinishLifecycleHarness()
    const keepPath = join(ws, 'keep.png')
    const dropPath = join(ws, 'drop.png')
    writeFileSync(keepPath, 'keep-bytes')
    writeFileSync(dropPath, 'drop-bytes')
    await orch.executeTool('coordinator', 'stage_artifact', {
      path: 'keep.png',
      title: 'Keep Deliverable',
    })
    await orch.executeTool('coordinator', 'stage_artifact', {
      path: 'drop.png',
      title: 'Drop Deliverable',
    })
    const beforeClose = orch.board.stageSnapshot()
    const keepBefore = beforeClose.artifacts.find((item) => item.target === 'keep.png')!
    expect(beforeClose.artifacts).toHaveLength(2)

    const aliceId = orch.board.member('alice')!.dsh_session_id as SessionId
    const reachedStop = Promise.withResolvers<void>()
    const releaseStop = Promise.withResolvers<void>()
    const origStop = orch.adapter.stopMember.bind(orch.adapter)
    vi.spyOn(orch.adapter, 'stopMember').mockImplementationOnce(async (member) => {
      reachedStop.resolve()
      await releaseStop.promise
      await origStop(member)
    })

    rmSync(dropPath)
    const closing = finish()
    await reachedStop.promise
    const nextRound = start('second')
    await new Promise<void>((resolve) => setImmediate(resolve))
    releaseStop.resolve()
    const [, reopened] = await Promise.all([closing, nextRound])
    expect(reopened).toMatchObject({ kind: 'success' })
    expect(orch.board.finished).toBe(false)

    const afterReopenStage = orch.board.stageSnapshot()
    expect(afterReopenStage.stageVersion).toBe((beforeClose.stageVersion ?? 0) + 1)
    expect(afterReopenStage.artifacts).toHaveLength(1)
    expect(afterReopenStage.artifacts[0]).toMatchObject({
      id: keepBefore.id,
      title: 'Keep Deliverable',
      explicit: true,
      revision: keepBefore.revision,
    })

    expect([...root.tools.keys()].sort()).toEqual([...SWARM_TOOL_NAMES].sort())
    expect(root.promptSections.has('agy-swarm:protocol')).toBe(true)
    expect(root.restrictions).toHaveLength(1)
    const readTool = root.tools.get('read_board')!
    const readOutcome = await readTool.execute({ since: 0 }, {
      agent: root.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext)
    expect(readOutcome).toMatchObject({ ok: true })

    await orch.executeTool('coordinator', 'post_message', {
      to: ['@alice'],
      text: '@alice round 2 slice',
    })
    await orch.executeTool('alice', 'read_board', { since: 0 })
    await orch.executeTool('coordinator', 'post_message', {
      to: [],
      text: '[done] round 2 complete',
    })
    expect(orch.board.finished).toBe(true)
    expect([...root.tools.keys()]).toEqual([])
    expect(root.promptSections.has('agy-swarm:protocol')).toBe(false)
    expect(root.restrictions).toHaveLength(0)

    const agentsSvc = ctx.reflect.get('agents') as {
      resume: (opts: { readonly resumeSessionId: SessionId }) => Promise<unknown>
    }
    let resumeError: unknown
    try {
      await agentsSvc.resume({ resumeSessionId: aliceId })
    } catch (error) {
      resumeError = error
    }
    expect(resumeError).toBeInstanceOf(SubagentError)
    expect((resumeError as SubagentError).code).toBe('NOT_RESUMABLE')
    expect((resumeError as SubagentError).message).toMatch(/finished SwarmBeat board.*\/swarmit/i)

    expect(await start('third')).toMatchObject({ kind: 'success' })
    expect([...root.tools.keys()].sort()).toEqual([...SWARM_TOOL_NAMES].sort())
    expect(root.restrictions).toHaveLength(1)
    expect(mock.agents.get(root.agent.id)?.tools.size).toBe(SWARM_TOOL_NAMES.length)
  })

  it('isolates post-finish teardown and resume guard from concurrent active swarms and ordinary root sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-concurrent-iso-'))
    const ws = join(dir, 'ws')
    const dataDir = join(dir, 'data')
    mkdirSync(ws, { recursive: true })
    dirs.push(dir)

    const ctx = new Context()
    contexts.push(ctx)
    const mock = createMockHarness(ctx, ws)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const rootA = mock.createMockAgent('root-concurrent-a')
    const rootB = mock.createMockAgent('root-concurrent-b')
    const rootC = mock.createMockAgent('root-concurrent-ordinary')

    const makeExec = (handle: MockAgentHandle) =>
      ({
        agent: handle.agent,
        signal: new AbortController().signal,
        concludeTurn: vi.fn(),
      }) as unknown as ToolRunContext
    const emitRunning = (handle: MockAgentHandle) => {
      for (const listener of handle.statusListeners) {
        listener({ agent: handle.agent, status: 'running' })
      }
    }
    const emitTurnEnd = (handle: MockAgentHandle, turn: number) => {
      const event = {
        type: 'turn/end',
        data: { turn, reason: { kind: 'completed' } },
      } as unknown as SessionEvent
      for (const listener of handle.sessionEventListeners) {
        listener(handle.agent.session, event)
      }
    }
    const findChildByParent = (parentId: string, existingIds: ReadonlySet<string>): string => {
      const found = [...mock.agents.entries()].find(
        ([id, handle]) =>
          !existingIds.has(id) && handle.agent.session.header.parentSession === parentId,
      )
      expect(found).toBeDefined()
      return found![0]
    }
    const startSwarm = async (handle: MockAgentHandle, commandId: string, goal: string) => {
      const result = await mock.commands.get('swarmit')!.handler({
        commandId: CommandId(commandId),
        agent: handle.agent,
        rawInput: goal,
        attachments: [],
        signal: new AbortController().signal,
      } as CommandInvocation)
      expect(result).toMatchObject({ kind: 'success' })
    }

    const expectedSwarmTools = [
      'post_message',
      'read_board',
      'stage_artifact',
      'swarm',
      'swarm_task',
      'swarm_thread',
      'swarm_wait',
    ]
    const execA = makeExec(rootA)
    const execB = makeExec(rootB)

    await startSwarm(rootA, 'cmd-conc-a', 'round A')
    await startSwarm(rootB, 'cmd-conc-b', 'round B')

    emitRunning(rootA)
    const idsBeforeAliceA = new Set(mock.agents.keys())
    const addAliceAResult = await rootA.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'alice', brief: 'Slice A' }, execA)
    expect(addAliceAResult).toMatchObject({ ok: true })
    const aliceAId = findChildByParent(rootA.agent.id, idsBeforeAliceA)
    emitTurnEnd(rootA, 1)
    emitRunning(rootA)

    emitRunning(rootB)
    const idsBeforeAliceB = new Set(mock.agents.keys())
    const addAliceBResult = await rootB.tools
      .get('swarm')!
      .execute({ action: 'add', name: 'alice', brief: 'Slice B' }, execB)
    expect(addAliceBResult).toMatchObject({ ok: true })
    const aliceBId = findChildByParent(rootB.agent.id, idsBeforeAliceB)
    emitTurnEnd(rootB, 1)
    emitRunning(rootB)

    expect(aliceAId).not.toBe(aliceBId)

    const agentsSvc = ctx.reflect.get('agents') as {
      resume: (opts: { readonly resumeSessionId: SessionId }) => Promise<{
        readonly agent: Agent
        readonly dispose: () => Promise<void>
      }>
    }
    const subagentsSvc = ctx.reflect.get('subagents') as {
      startActivation: (spec: SubagentActivationSpec) => Promise<{
        readonly childId: SessionId
        readonly dispose: () => Promise<void>
      }>
    }
    const ordinaryChild = await subagentsSvc.startActivation({
      provider: 'spawn',
      delivery: 'caller',
      name: 'c-helper',
      label: 'c-helper',
      parent: rootC.agent,
      cwd: ws,
      prompt: [{ type: 'text', text: 'ordinary task 1' }],
      agentOptions: { provider: 'mock', model: 'mock-fast' },
      signal: new AbortController().signal,
    } as SubagentActivationSpec)
    const ordinaryChildId = ordinaryChild.childId

    for (const rootHandle of [rootA, rootB]) {
      expect([...rootHandle.tools.keys()].sort()).toEqual(expectedSwarmTools)
      expect(rootHandle.restrictions).toHaveLength(1)
      expect(rootHandle.promptSections.has('agy-swarm:protocol')).toBe(true)
    }
    const aliceAHandle = mock.agents.get(aliceAId)!
    const aliceBHandle = mock.agents.get(aliceBId)!
    for (const workerHandle of [aliceAHandle, aliceBHandle]) {
      expect(workerHandle.tools.has('read_board')).toBe(true)
      expect(workerHandle.tools.has('post_message')).toBe(true)
      expect(workerHandle.tools.has('swarm_wait')).toBe(true)
      expect(workerHandle.tools.has('swarm')).toBe(true)
    }
    expect(rootC.tools.size).toBe(0)
    expect(rootC.restrictions).toHaveLength(0)
    expect(rootC.promptSections.size).toBe(0)
    expect(mock.agents.get(ordinaryChildId)?.tools.size).toBe(0)

    const finishAResult = await rootA.tools
      .get('post_message')!
      .execute({ to: [], text: '[done] Swarm A complete' }, execA)
    expect(finishAResult).toMatchObject({ ok: true })

    expect([...rootA.tools.keys()]).toEqual([])
    expect(rootA.restrictions).toHaveLength(0)
    expect(rootA.promptSections.size).toBe(0)
    expect(mock.agents.get(aliceAId)).toBeUndefined()

    let aliceAResumeError: unknown
    try {
      await agentsSvc.resume({ resumeSessionId: aliceAId as SessionId })
    } catch (error) {
      aliceAResumeError = error
    }
    expect(aliceAResumeError).toBeInstanceOf(SubagentError)
    expect((aliceAResumeError as SubagentError).code).toBe('NOT_RESUMABLE')
    expect((aliceAResumeError as SubagentError).message).toMatch(
      /finished SwarmBeat board.*\/swarmit/i,
    )

    const freshUnderA = await subagentsSvc.startActivation({
      provider: 'spawn',
      delivery: 'caller',
      name: 'a-followup-helper',
      label: 'a-followup-helper',
      parent: rootA.agent,
      cwd: ws,
      prompt: [{ type: 'text', text: 'post-finish ordinary helper' }],
      agentOptions: { provider: 'mock', model: 'mock-fast' },
      signal: new AbortController().signal,
    } as SubagentActivationSpec)
    expect(freshUnderA.childId).toBeTruthy()
    expect(mock.agents.get(freshUnderA.childId)?.tools.size).toBe(0)

    expect([...rootB.tools.keys()].sort()).toEqual(expectedSwarmTools)
    expect(rootB.restrictions).toHaveLength(1)
    expect(rootB.promptSections.has('agy-swarm:protocol')).toBe(true)

    const liveAliceB = mock.agents.get(aliceBId)!
    expect(liveAliceB.tools.has('read_board')).toBe(true)
    expect(liveAliceB.tools.has('post_message')).toBe(true)
    expect(liveAliceB.tools.has('swarm_wait')).toBe(true)
    expect(liveAliceB.tools.has('swarm')).toBe(true)
    expect(liveAliceB.restrictions).toHaveLength(1)

    await expect(
      rootB.tools
        .get('post_message')!
        .execute({ to: ['@alice'], text: '@alice deliver slice B' }, execB),
    ).resolves.toMatchObject({ ok: true })
    const execAliceB = makeExec(liveAliceB)
    await expect(
      liveAliceB.tools.get('read_board')!.execute({ since: 0 }, execAliceB),
    ).resolves.toMatchObject({ ok: true })
    await expect(
      liveAliceB.tools
        .get('post_message')!
        .execute({ to: ['@coordinator'], text: '@coordinator Slice B ready' }, execAliceB),
    ).resolves.toMatchObject({ ok: true })

    const idsBeforeBobB = new Set(mock.agents.keys())
    await expect(
      rootB.tools
        .get('swarm')!
        .execute({ action: 'add', name: 'bob', brief: 'Verify slice B' }, execB),
    ).resolves.toMatchObject({ ok: true })
    const bobBId = findChildByParent(rootB.agent.id, idsBeforeBobB)
    expect(mock.agents.get(bobBId)?.tools.has('read_board')).toBe(true)

    await expect(
      rootB.tools.get('post_message')!.execute({ to: [], text: '[done] Swarm B complete' }, execB),
    ).resolves.toMatchObject({ ok: true })
    expect([...rootB.tools.keys()]).toEqual([])
    expect(rootB.restrictions).toHaveLength(0)
    expect(rootB.promptSections.size).toBe(0)

    expect(rootC.tools.size).toBe(0)
    expect(rootC.restrictions).toHaveLength(0)
    expect(rootC.promptSections.size).toBe(0)
    const ordinaryChild2 = await subagentsSvc.startActivation({
      provider: 'spawn',
      delivery: 'caller',
      name: 'c-helper-2',
      label: 'c-helper-2',
      parent: rootC.agent,
      cwd: ws,
      prompt: [{ type: 'text', text: 'ordinary task 2' }],
      agentOptions: { provider: 'mock', model: 'mock-fast' },
      signal: new AbortController().signal,
    } as SubagentActivationSpec)
    expect(ordinaryChild2.childId).toBeTruthy()
    expect(mock.agents.get(ordinaryChild2.childId)?.tools.size).toBe(0)

    await ordinaryChild.dispose()
    expect(mock.agents.get(ordinaryChildId)).toBeUndefined()
    const resumedOrdinary = await agentsSvc.resume({ resumeSessionId: ordinaryChildId })
    expect(resumedOrdinary.agent.id).toBe(ordinaryChildId)
    expect(mock.agents.get(ordinaryChildId)?.tools.size).toBe(0)
    await resumedOrdinary.dispose()
  })
})
