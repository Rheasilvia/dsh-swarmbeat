import { Context } from '@deepseek-ai/cordis'
import type {
  Agent,
  AgentOptions,
  ModelSelection,
  TurnBoundaryProjection,
} from '@deepseek-ai/dsh-agent'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { CommandDefinition } from '@deepseek-ai/dsh-commands'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type {
  Session as SessionInterface,
  SessionEvent,
  SessionHeader,
  SessionId,
  SessionSeq,
} from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition, ToolRestriction } from '@deepseek-ai/dsh-tools'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { provideDsh03Runtime, provideDsh04Runtime } from '@fixtures/dsh-runtime'
import { mockLlm } from '@fixtures/llm'
import * as hostPlugin from '@host'
import type { Dsh03CreateAgentOptions } from '@host/adapter/dsh-03'
import { hasPersistedBoardData } from '@host/persistence'

type WaterfallCaller = (
  event: string,
  request: unknown,
  inner: () => Promise<readonly unknown[]>,
) => Promise<readonly unknown[]>

type ParallelCaller = (event: string, request: unknown) => Promise<void>

interface Deferred {
  readonly promise: Promise<void>
  readonly resolve: () => void
}

function createDeferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

interface MockAgentHandle {
  readonly agent: Agent
  readonly cancel: ReturnType<typeof vi.fn>
  readonly tools: Map<string, ToolDefinition>
  readonly setStatus: (status: 'idle' | 'running') => void
  readonly followups: UserMessage[]
  readonly stopListeners: Array<
    (payload: { agent: Agent; turn: number; signal: AbortSignal }) => Promise<void> | void
  >
  readonly sessionEventListeners: Array<
    (session: Agent['session'], event: { readonly type: string; readonly data?: unknown }) => void
  >
}

function createInMemorySession(
  id: string,
  cwd: string,
  meta?: Dsh03CreateAgentOptions['meta'],
  onReadEvents?: () => Promise<void> | void,
): Session {
  const events: SessionEvent[] = []
  const header = Object.freeze({
    version: 4 as const,
    id: id as SessionId,
    createdAt: Date.now(),
    cwd: meta?.cwd ?? cwd,
    ...(meta?.parentSession !== undefined ? { parentSession: meta.parentSession } : {}),
    ...(meta?.isSeeded !== undefined ? { isSeeded: meta.isSeeded } : {}),
    ...(meta?.origin !== undefined ? { origin: meta.origin } : {}),
    ...(meta?.delegationDepth !== undefined ? { delegationDepth: meta.delegationDepth } : {}),
    ...(meta?.agentPreset !== undefined ? { agentPreset: meta.agentPreset } : {}),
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
      await onReadEvents?.()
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

function createLifecycleHarness(
  ctx: Context,
  workspaceDir: string,
  runtimeLine: '0.3' | '0.4',
  options: {
    readonly onChildDispose?: (
      sessionId: string,
      kind: 'activation' | 'create' | 'resume',
    ) => Promise<void> | void
    readonly onStartActivation?: (spec: SubagentActivationSpec) => Promise<void> | void
    readonly onSessionReadEvents?: (sessionId: string) => Promise<void> | void
    readonly onWorkingDirectorySet?: (sessionId: string, path: string) => Promise<void> | void
    readonly onSessionFlush?: (session: Session) => Promise<void> | void
    readonly forceDirectCreateForParent?: (parentId: string) => boolean
    readonly profileHome?: string
    readonly turnBoundaries?: Map<SessionInterface, TurnBoundaryProjection>
  } = {},
) {
  if (runtimeLine === '0.4') provideDsh04Runtime(ctx, '0.4.0-rc.1', options.profileHome)
  else {
    provideDsh03Runtime(ctx)
    if (options.profileHome !== undefined)
      ctx.provide('profileContext', { home: options.profileHome })
  }

  const agents = new Map<string, MockAgentHandle>()
  const persistedHeaders = new Map<string, Dsh03CreateAgentOptions['meta']>()
  const sessionHeaders = new Map<string, SessionHeader>()
  const routes = new Map<string, ConnectionFetchRoute>()
  const commands = new Map<string, CommandDefinition>()
  const workingDirCalls: Array<{ sessionId: string; path: string }> = []
  const writableRoots: Array<{ sessionId: string; directory: string; disposed: boolean }> = []
  const warnings: string[] = []
  ctx.logger = {
    warn: (message: string) => {
      warnings.push(message)
    },
    error: () => undefined,
    info: () => undefined,
    debug: () => undefined,
  } as unknown as Context['logger']

  function createMockAgent(
    sessionId: string,
    optionsAgent: AgentOptions = { provider: 'mock', model: 'mock-fast' },
    meta?: Dsh03CreateAgentOptions['meta'],
  ): MockAgentHandle {
    if (meta !== undefined) persistedHeaders.set(sessionId, meta)
    const session = createInMemorySession(sessionId, workspaceDir, meta, () =>
      options.onSessionReadEvents?.(sessionId),
    )
    sessionHeaders.set(sessionId, session.header)
    const tools = new Map<string, ToolDefinition>()
    const followups: UserMessage[] = []
    const stopListeners: MockAgentHandle['stopListeners'] = []
    const sessionEventListeners: MockAgentHandle['sessionEventListeners'] = []
    const cancel = vi.fn()
    let currentStatus: 'idle' | 'running' = 'idle'
    let currentSelection: ModelSelection = {
      provider: optionsAgent.provider ?? 'mock',
      model: optionsAgent.model ?? 'mock-fast',
    }

    const agentCtx = {
      effect: (fn: () => (() => void) | void) => fn(),
      on: (event: string, listener: (...args: never[]) => unknown) => {
        if (event === 'agent/turn-stopping') {
          const fn = listener as MockAgentHandle['stopListeners'][number]
          stopListeners.push(fn)
          return () => {
            const idx = stopListeners.indexOf(fn)
            if (idx >= 0) stopListeners.splice(idx, 1)
          }
        }
        if (event === 'session/event') {
          const fn = listener as MockAgentHandle['sessionEventListeners'][number]
          sessionEventListeners.push(fn)
          return () => {
            const idx = sessionEventListeners.indexOf(fn)
            if (idx >= 0) sessionEventListeners.splice(idx, 1)
          }
        }
        return () => undefined
      },
      tools: {
        register: (tool: ToolDefinition) => {
          tools.set(tool.name, tool)
          return () => {
            tools.delete(tool.name)
          }
        },
        guard: vi.fn(() => () => undefined),
        restrict: (_filter: ToolRestriction) => () => undefined,
      },
      systemPrompt: {
        getSectionOrder: () => 600,
        section: () => () => undefined,
      },
    }

    const agent = {
      id: sessionId as SessionId,
      options: optionsAgent,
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
        clear: () => undefined,
        append: () => undefined,
        prepend: () => undefined,
        replace: () => false,
        remove: () => false,
        splice: () => [],
      },
      cancel,
      whenIdle: async () => undefined,
      runMaintenance: async <T>(task: (signal: AbortSignal) => Promise<T>) =>
        task(new AbortController().signal),
      send: () => undefined,
      followup: (msg: UserMessage) => {
        followups.push(msg)
      },
      steer: () => undefined,
      inject: () => undefined,
    } as unknown as Agent

    const handle: MockAgentHandle = {
      agent,
      cancel,
      tools,
      setStatus: (status) => {
        currentStatus = status
      },
      followups,
      stopListeners,
      sessionEventListeners,
    }
    agents.set(sessionId, handle)
    return handle
  }

  const workingDirectoryOf = (session: Session) =>
    workingDirCalls.findLast((call) => call.sessionId === session.id)?.path ??
    session.header.cwd ??
    workspaceDir

  const emitCreated = async (agent: Agent, source: 'startup' | 'resume') => {
    await (
      ctx.parallel.bind(ctx) as (
        event: string,
        payload: { readonly agent: Agent; readonly source: 'startup' | 'resume' },
      ) => Promise<void>
    )('agent/created', { agent, source })
  }

  const services: Record<string, unknown> = {
    tools: {
      register: vi.fn(() => () => undefined),
      restrict: vi.fn(() => () => undefined),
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
      section: vi.fn(() => () => undefined),
    },
    llm: mockLlm(),
    jobs: {
      list: () => [],
    },
    workingDirectory: {
      get: workingDirectoryOf,
      set: async (agent: Agent, path: string) => {
        await options.onWorkingDirectorySet?.(agent.id, path)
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
      register: () =>
        Promise.resolve({
          dispose: async () => undefined,
          stateOf: () => null,
          readerFor: () => () => null,
        }),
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
      ...(options.turnBoundaries !== undefined
        ? {
            turnBoundaryOf: (session: SessionInterface): TurnBoundaryProjection =>
              options.turnBoundaries!.get(session) ?? {
                openTurnStartSeq: null,
                lastStepStartSeq: null,
                lastStepBoundary: null,
                lastTurn: 0,
              },
          }
        : {}),
      create: async (opts: Dsh03CreateAgentOptions) => {
        const handle = createMockAgent(
          opts.sessionId,
          opts.agentOptions ?? { provider: 'mock', model: 'mock-fast' },
          opts.meta,
        )
        await opts.setup?.(handle.agent.ctx, handle.agent)
        await emitCreated(handle.agent, 'startup')
        return {
          agent: handle.agent,
          dispose: async () => {
            await options.onChildDispose?.(opts.sessionId, 'create')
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
              await options.onChildDispose?.(opts.resumeSessionId, 'resume')
              agents.delete(opts.resumeSessionId)
            },
          }
        }
        const handle = createMockAgent(
          opts.resumeSessionId,
          undefined,
          persistedHeaders.get(opts.resumeSessionId),
        )
        await opts.setup?.(handle.agent.ctx, handle.agent)
        await emitCreated(handle.agent, 'resume')
        return {
          agent: handle.agent,
          dispose: async () => {
            await options.onChildDispose?.(opts.resumeSessionId, 'resume')
            agents.delete(opts.resumeSessionId)
          },
        }
      },
    },
    subagents: {
      rootOf: (caller: Agent) => {
        if (options.forceDirectCreateForParent?.(caller.id) === true) {
          throw new Error('direct create requested for test')
        }
        return caller
      },
      startActivation: async (spec: SubagentActivationSpec) => {
        await options.onStartActivation?.(spec)
        const id = spec.childId ?? (`child-${String(agents.size + 1)}` as SessionId)
        const handle = createMockAgent(
          id,
          { ...spec.agentOptions, subagentDepth: 1 } as AgentOptions,
          {
            parentSession: spec.parent.id,
            origin: 'subagent',
            delegationDepth: 1,
          },
        )
        await emitCreated(handle.agent, 'startup')
        return {
          childId: id,
          name: spec.name ?? 'worker-1',
          messageId: 'msg-1',
          result: new Promise(() => undefined),
          dispose: async () => {
            await options.onChildDispose?.(id, 'activation')
            for (let i = workingDirCalls.length - 1; i >= 0; i -= 1) {
              if (workingDirCalls[i]?.sessionId === id) workingDirCalls.splice(i, 1)
            }
            agents.delete(id)
          },
        }
      },
    },
  }

  if (options.profileHome !== undefined) {
    services['sessions'] = {
      flush: async (session: Session) => {
        await options.onSessionFlush?.(session)
        return true
      },
      get: (id: string) => agents.get(id)?.agent.session,
    }
    services['sessionPersistence'] = {
      open: async (id: string) => {
        const header = agents.get(id)?.agent.session.header ?? sessionHeaders.get(id)
        if (header === undefined) throw new Error(`missing session ${id}`)
        return {
          header,
          read: async () => ({ events: [] }),
          close: async () => undefined,
        }
      },
    }
  }

  for (const [serviceName, value] of Object.entries(services)) {
    ctx.provide(serviceName, value)
  }

  const queryActivity = (sessionId: string) =>
    (ctx.waterfall.bind(ctx) as unknown as WaterfallCaller)(
      'workspace/session-activity',
      { sessionId },
      async () => [],
    )

  const dispatchStop = (sessionIds: readonly string[]) =>
    (ctx.parallel.bind(ctx) as unknown as ParallelCaller)(
      'workspace/session-stop',
      runtimeLine === '0.3' ? { sessionId: sessionIds[0] } : { sessionIds },
    )

  const dispatchDeleted = (sessionIds: readonly unknown[]) =>
    (ctx.parallel.bind(ctx) as unknown as ParallelCaller)('workspace/session-deleted', {
      sessionIds,
    })

  return {
    agents,
    warnings,
    writableRoots,
    resetPersistedCwd: (sessionId: string, cwd: string) => {
      for (let i = workingDirCalls.length - 1; i >= 0; i -= 1) {
        if (workingDirCalls[i]?.sessionId === sessionId) workingDirCalls.splice(i, 1)
      }
      const prev = persistedHeaders.get(sessionId)
      persistedHeaders.set(sessionId, { ...prev, cwd })
    },
    createMockAgent,
    emitCreated,
    queryActivity,
    dispatchStop,
    dispatchDeleted,
  }
}

describe.each(['0.3', '0.4'] as const)('workspace session lifecycle on DSH %s', (runtimeLine) => {
  const dirs: string[] = []
  const contexts: Context[] = []

  afterEach(async () => {
    vi.useRealTimers()
    for (const ctx of contexts.splice(0)) {
      await ctx.fiber.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function setupHost(options: Parameters<typeof createLifecycleHarness>[3] = {}) {
    const root = mkdtempSync(join(tmpdir(), `swarmbeat-lifecycle-${runtimeLine}-`))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    const harness = createLifecycleHarness(ctx, root, runtimeLine, options)
    await ctx.plugin(hostPlugin, { enabled: true, dataDir: join(root, 'data') })
    return { ctx, service: ctx.agySwarm, harness, root }
  }

  it('reports activity only for unfinished swarms with working members, pending wakes, or active monitor and chains downstream listeners', async () => {
    const { ctx, service, harness } = await setupHost()
    const downstream = { kind: 'turn', items: [{ id: 'downstream-turn' }] }
    const unsubDownstream = (
      ctx.on.bind(ctx) as (
        event: string,
        listener: (
          req: { readonly sessionId: string },
          next: () => Promise<readonly unknown[]>,
        ) => Promise<readonly unknown[]>,
      ) => () => void
    )('workspace/session-activity', async (_req, next) => [downstream, ...(await next())])

    try {
      expect(await harness.queryActivity('non-swarm-session')).toEqual([downstream])

      const rootHandle = harness.createMockAgent('root-activity')
      const { orchestrator } = await service.activateForAgent(rootHandle.agent)

      expect(await harness.queryActivity('root-activity')).toEqual([downstream])

      orchestrator.onTurnStart('coordinator')
      const withWorkingCoordinator = await harness.queryActivity('root-activity')
      expect(withWorkingCoordinator).toHaveLength(2)
      expect(withWorkingCoordinator[0]).toMatchObject({
        kind: 'subagent',
        items: [{ id: 'root-activity', label: '@coordinator' }],
      })
      expect(withWorkingCoordinator[1]).toEqual(downstream)

      const addResult = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-1',
        brief: 'Implement slice',
      })
      expect(addResult).toMatchObject({ ok: true })
      const workerSessionId = orchestrator.board.member('worker-1')!.dsh_session_id!
      expect(await harness.queryActivity(workerSessionId)).toEqual([downstream])

      await orchestrator.settleAfterTurn('coordinator', { bypassParkGuard: true })
      orchestrator.onTurnEnd('coordinator', 1)
      const withWorkingWorker = await harness.queryActivity('root-activity')
      expect(withWorkingWorker).toHaveLength(2)
      expect(withWorkingWorker[0]).toMatchObject({
        kind: 'subagent',
        items: [{ id: workerSessionId, label: '@worker-1' }],
      })
      expect(withWorkingWorker[1]).toEqual(downstream)

      await orchestrator.executeTool('worker-1', 'post_message', {
        to: ['@coordinator'],
        text: 'Need review',
      })
      await orchestrator.settleAfterTurn('worker-1', { bypassParkGuard: true })
      orchestrator.onTurnEnd('worker-1', 1)
      expect(orchestrator.wake.hasPendingWakes()).toBe(true)
      const withPendingWake = await harness.queryActivity('root-activity')
      expect(withPendingWake).toHaveLength(2)
      expect(withPendingWake[0]).toMatchObject({
        kind: 'subagent',
        items: [{ id: 'root-activity:wake' }],
      })
      expect(withPendingWake[1]).toEqual(downstream)

      orchestrator.wake.clearHandoffs()
      expect(orchestrator.wake.hasPendingWakes()).toBe(false)
      expect(await harness.queryActivity('root-activity')).toEqual([downstream])

      orchestrator.board.transitionMember('worker-1', {
        type: 'pause_quota',
        waitSince: orchestrator.board.head,
      })
      expect(await harness.queryActivity('root-activity')).toEqual([downstream])

      const addMonitor = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'monitor',
        role: 'monitor',
        brief: 'Watch for stalls',
      })
      expect(addMonitor).toMatchObject({ ok: true })
      await orchestrator.settleAfterTurn('monitor', { bypassParkGuard: true })
      orchestrator.onTurnEnd('monitor', 1)
      orchestrator.wake.clearHandoffs()
      const withActiveMonitor = await harness.queryActivity('root-activity')
      expect(withActiveMonitor).toHaveLength(2)
      expect(withActiveMonitor[0]).toMatchObject({
        kind: 'subagent',
        items: [{ id: 'root-activity:monitor' }],
      })
      expect(withActiveMonitor[1]).toEqual(downstream)

      orchestrator.board.transitionMember('monitor', {
        type: 'pause_quota',
        waitSince: orchestrator.board.head,
      })
      expect(await harness.queryActivity('root-activity')).toEqual([downstream])

      orchestrator.board.transitionMember('monitor', { type: 'set_paused', paused: false })
      expect(await harness.queryActivity('root-activity')).toHaveLength(2)

      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'monitor',
        mode: 'passive',
      })
      expect(await harness.queryActivity('root-activity')).toEqual([downstream])

      orchestrator.onTurnStart('coordinator')
      await orchestrator.executeTool('coordinator', 'post_message', {
        to: [],
        text: '[done] All work complete.',
      })
      expect(orchestrator.board.finished).toBe(true)
      expect(await harness.queryActivity('root-activity')).toEqual([downstream])
    } finally {
      unsubDownstream()
    }
  })

  it('disposes managed and direct child handles in parallel on workspace/session-stop without marking Finished and preserves Restart Recovery', async () => {
    const startedDisposals: Array<{ readonly sessionId: string; readonly kind: string }> = []
    const gates = new Map<string, Deferred>()
    let directParentId = ''

    const { service, harness, root } = await setupHost({
      forceDirectCreateForParent: (parentId) => parentId === directParentId,
      onChildDispose: async (sessionId, kind) => {
        startedDisposals.push({ sessionId, kind })
        const gate = gates.get(sessionId)
        if (gate !== undefined) await gate.promise
      },
    })

    const rootHandle = harness.createMockAgent('root-stop')
    const { orchestrator } = await service.activateForAgent(rootHandle.agent)
    orchestrator.onTurnStart('coordinator')

    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-managed',
        brief: 'Managed subagent child',
      }),
    ).toMatchObject({ ok: true })
    const managedId = orchestrator.board.member('worker-managed')!.dsh_session_id!

    directParentId = managedId
    expect(
      await orchestrator.executeTool('worker-managed', 'swarm', {
        action: 'add',
        name: 'worker-direct',
        brief: 'Direct agents.create child',
      }),
    ).toMatchObject({ ok: true })
    const directId = orchestrator.board.member('worker-direct')!.dsh_session_id!
    directParentId = ''

    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'monitor',
        role: 'monitor',
        brief: 'Watch stalls',
      }),
    ).toMatchObject({ ok: true })
    const monitorId = orchestrator.board.member('monitor')!.dsh_session_id!

    await orchestrator.settleAfterTurn('coordinator', { bypassParkGuard: true })
    orchestrator.onTurnEnd('coordinator', 1)
    await orchestrator.executeTool('worker-managed', 'post_message', {
      to: ['@coordinator'],
      text: 'Checkpoint before archive',
    })
    expect(orchestrator.wake.hasPendingWakes()).toBe(true)
    expect(orchestrator.hasActiveMonitor()).toBe(true)

    const managedGate = createDeferred()
    const directGate = createDeferred()
    const monitorGate = createDeferred()
    gates.set(managedId, managedGate)
    gates.set(directId, directGate)
    gates.set(monitorId, monitorGate)

    const managedHandle = harness.agents.get(managedId)!
    const directHandle = harness.agents.get(directId)!
    const monitorHandle = harness.agents.get(monitorId)!

    const stopPromise = harness.dispatchStop(
      runtimeLine === '0.3' ? ['root-stop'] : ['root-stop', managedId, directId, monitorId],
    )

    await vi.waitFor(() => {
      expect(startedDisposals.map((entry) => entry.sessionId).sort()).toEqual(
        [managedId, directId, monitorId].sort(),
      )
    })
    expect(startedDisposals).toEqual(
      expect.arrayContaining([
        { sessionId: managedId, kind: 'activation' },
        { sessionId: directId, kind: 'create' },
        { sessionId: monitorId, kind: 'activation' },
      ]),
    )
    expect(managedHandle.cancel).toHaveBeenCalledWith({ kind: 'user' })
    expect(directHandle.cancel).toHaveBeenCalledWith({ kind: 'user' })
    expect(monitorHandle.cancel).toHaveBeenCalledWith({ kind: 'user' })
    expect(rootHandle.cancel).not.toHaveBeenCalled()

    expect(orchestrator.isClosed()).toBe(true)
    expect(orchestrator.wake.hasPendingWakes()).toBe(false)
    expect(orchestrator.hasActiveMonitor()).toBe(false)
    expect(service.getSwarm('root-stop')).toBeNull()

    managedGate.resolve()
    directGate.resolve()
    monitorGate.resolve()
    await stopPromise

    expect(harness.agents.has(managedId)).toBe(false)
    expect(harness.agents.has(directId)).toBe(false)
    expect(harness.agents.has(monitorId)).toBe(false)
    expect(harness.warnings).toEqual([])
    expect(await harness.queryActivity('root-stop')).toEqual([])

    writeFileSync(join(root, 'post-stop-image.png'), Buffer.from([137, 80, 78, 71]))

    const coldBoard = service.getBoard('root-stop')
    expect(coldBoard).not.toBeNull()
    expect(coldBoard!.finished).toBe(false)
    expect(coldBoard!.posts().some((post) => post.text.includes('Checkpoint before archive'))).toBe(
      true,
    )

    const resumedRoot = harness.createMockAgent('root-stop')
    await harness.emitCreated(resumedRoot.agent, 'resume')

    const recovered = service.getSwarm('root-stop')
    expect(recovered).not.toBeNull()
    expect(recovered!.board.finished).toBe(false)
    expect(recovered!.board.mountRecovery.recovered).toBe(true)
    expect(
      recovered!.board.posts().some((post) => post.text.includes('Checkpoint before archive')),
    ).toBe(true)
    expect(recovered!.board.member('worker-managed')!.status).toBe('stopped')
    expect(recovered!.board.member('worker-direct')!.status).toBe('stopped')
  })

  it('bounds workspace/session-stop release under 3000ms and logs a warning when a child dispose hangs', async () => {
    const hungGate = createDeferred()
    const disposedIds: string[] = []
    let hungSessionId = ''

    const { service, harness } = await setupHost({
      onChildDispose: async (sessionId) => {
        if (sessionId === hungSessionId) {
          await hungGate.promise
        }
        disposedIds.push(sessionId)
      },
    })

    const rootHandle = harness.createMockAgent('root-timeout')
    const { orchestrator } = await service.activateForAgent(rootHandle.agent)
    orchestrator.onTurnStart('coordinator')

    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-hung',
        brief: 'Hangs on dispose',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-fast',
        brief: 'Disposes fast',
      }),
    ).toMatchObject({ ok: true })

    hungSessionId = orchestrator.board.member('worker-hung')!.dsh_session_id!
    const fastSessionId = orchestrator.board.member('worker-fast')!.dsh_session_id!

    vi.useFakeTimers()
    try {
      let resolved = false
      const stopPromise = harness.dispatchStop(['root-timeout']).then(() => {
        resolved = true
      })

      await vi.advanceTimersByTimeAsync(100)
      expect(disposedIds).toEqual([fastSessionId])
      expect(resolved).toBe(false)

      await vi.advanceTimersByTimeAsync(2_400)
      await stopPromise
      expect(resolved).toBe(true)
      expect(service.getSwarm('root-timeout')).toBeNull()
      expect(service.getBoard('root-timeout')?.finished).toBe(false)
      expect(harness.warnings.some((msg) => msg.includes('root-timeout'))).toBe(true)
    } finally {
      hungGate.resolve()
      vi.useRealTimers()
    }
  })

  it('safely ignores unknown session IDs and handles batched multi-session stops on 0.4', async () => {
    const { service, harness } = await setupHost()

    const root1 = harness.createMockAgent('root-batch-1')
    const root2 = harness.createMockAgent('root-batch-2')
    const { orchestrator: orch1 } = await service.activateForAgent(root1.agent)
    const { orchestrator: orch2 } = await service.activateForAgent(root2.agent)
    expect(
      await orch1.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-1',
        brief: 'Slice 1',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orch2.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-2',
        brief: 'Slice 2',
      }),
    ).toMatchObject({ ok: true })

    await expect(harness.dispatchStop(['unknown-session'])).resolves.toBeUndefined()
    expect(service.getSwarm('root-batch-1')).not.toBeNull()
    expect(service.getSwarm('root-batch-2')).not.toBeNull()

    if (runtimeLine === '0.4') {
      await expect(
        harness.dispatchStop([
          'unknown-session',
          'root-batch-1',
          'non-swarm',
          'root-batch-2',
          'root-batch-1',
        ]),
      ).resolves.toBeUndefined()
      expect(service.getSwarm('root-batch-1')).toBeNull()
      expect(service.getSwarm('root-batch-2')).toBeNull()
      expect(orch1.isClosed()).toBe(true)
      expect(orch2.isClosed()).toBe(true)
    } else {
      await expect(harness.dispatchStop(['root-batch-1'])).resolves.toBeUndefined()
      expect(service.getSwarm('root-batch-1')).toBeNull()
      expect(service.getSwarm('root-batch-2')).not.toBeNull()
    }
  })

  it('cancels an in-flight root activation on workspace/session-stop without mounting stale state and still allows later reactivation of the same root agent', async () => {
    let blockChildReadId = ''
    const readStarted = createDeferred()
    const readRelease = createDeferred()

    const { service, harness } = await setupHost({
      onSessionReadEvents: async (sessionId) => {
        if (sessionId === blockChildReadId) {
          readStarted.resolve()
          await readRelease.promise
        }
      },
    })

    const rootHandle = harness.createMockAgent('root-inflight')
    const { orchestrator: firstOrch } = await service.activateForAgent(rootHandle.agent)
    expect(
      await firstOrch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-reattach',
        brief: 'Persisted child',
      }),
    ).toMatchObject({ ok: true })
    const childId = firstOrch.board.member('worker-reattach')!.dsh_session_id!

    await harness.dispatchStop(['root-inflight'])
    expect(service.getSwarm('root-inflight')).toBeNull()

    harness.createMockAgent(childId, undefined, {
      parentSession: 'root-inflight' as SessionId,
      origin: 'subagent',
      delegationDepth: 1,
    })
    blockChildReadId = childId

    const inFlightActivation = service.activateForAgent(rootHandle.agent)
    await readStarted.promise

    const stopPromise = harness.dispatchStop(['root-inflight'])
    readRelease.resolve()

    await expect(inFlightActivation).rejects.toThrow()
    await stopPromise

    expect(service.getSwarm('root-inflight')).toBeNull()
    expect(rootHandle.tools.size).toBe(0)
    expect(await harness.queryActivity('root-inflight')).toEqual([])

    blockChildReadId = ''
    const reactivated = await service.activateForAgent(rootHandle.agent)
    expect(reactivated.swarmId).toBe('root-inflight')
    expect(reactivated.orchestrator.board.finished).toBe(false)
    expect(reactivated.orchestrator.board.member('worker-reattach')).not.toBeNull()
  })

  it('disposes resumed direct child handles and late-resolving in-flight child spawns on workspace/session-stop', async () => {
    const disposed: Array<{ readonly sessionId: string; readonly kind: string }> = []
    let blockSpawnName = ''
    const spawnStarted = createDeferred()
    const spawnRelease = createDeferred()

    const { service, harness } = await setupHost({
      onStartActivation: async (spec) => {
        if (spec.label === blockSpawnName) {
          spawnStarted.resolve()
          await spawnRelease.promise
        }
      },
      onChildDispose: (sessionId, kind) => {
        disposed.push({ sessionId, kind })
      },
    })

    const rootHandle = harness.createMockAgent('root-resumed-and-spawning')
    const { orchestrator: firstOrch } = await service.activateForAgent(rootHandle.agent)
    firstOrch.onTurnStart('coordinator')

    expect(
      await firstOrch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-resume',
        brief: 'Will be stopped and resumed',
      }),
    ).toMatchObject({ ok: true })
    const resumedChildId = firstOrch.board.member('worker-resume')!.dsh_session_id!

    await harness.dispatchStop(['root-resumed-and-spawning'])
    expect(harness.agents.has(resumedChildId)).toBe(false)

    await harness.emitCreated(rootHandle.agent, 'resume')
    const orchestrator = service.getSwarm('root-resumed-and-spawning')!
    expect(orchestrator).not.toBeNull()
    expect(orchestrator.board.member('worker-resume')!.status).toBe('stopped')
    orchestrator.onTurnStart('coordinator')

    disposed.length = 0
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@worker-resume'],
      text: 'Resume and continue',
    })
    await vi.waitFor(() => {
      expect(harness.agents.has(resumedChildId)).toBe(true)
    })

    blockSpawnName = 'worker-inflight'
    const addPromise = orchestrator.executeTool('coordinator', 'swarm', {
      action: 'add',
      name: 'worker-inflight',
      brief: 'Spawning when stop hits',
    })
    await spawnStarted.promise

    const stopPromise = harness.dispatchStop(['root-resumed-and-spawning'])
    spawnRelease.resolve()
    await stopPromise
    await addPromise

    expect(disposed).toEqual(
      expect.arrayContaining([{ sessionId: resumedChildId, kind: 'resume' }]),
    )
    expect(disposed.some((entry) => entry.kind === 'activation')).toBe(true)
    expect(harness.agents.has(resumedChildId)).toBe(false)
    expect([...harness.agents.keys()]).toEqual(['root-resumed-and-spawning'])
  })

  it('reports activity for workers in manual_pause stopping or unconfirmed states while ignoring confirmed paused workers', async () => {
    const { service, harness } = await setupHost()
    const rootHandle = harness.createMockAgent('root-manual-pause')
    const { orchestrator } = await service.activateForAgent(rootHandle.agent)
    orchestrator.onTurnStart('coordinator')

    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-hold',
        brief: 'Long running turn',
      }),
    ).toMatchObject({ ok: true })
    const workerId = orchestrator.board.member('worker-hold')!.dsh_session_id!
    await orchestrator.settleAfterTurn('coordinator', { bypassParkGuard: true })
    orchestrator.onTurnEnd('coordinator', 1)

    orchestrator.board.transitionMember('worker-hold', {
      type: 'hold',
      pause: { session: workerId, turn: 1, id: 'req-1', state: 'stopping', brief: '' },
    })
    expect(await harness.queryActivity('root-manual-pause')).toEqual([
      { kind: 'subagent', items: [{ id: workerId, label: '@worker-hold' }] },
    ])

    orchestrator.board.transitionMember('worker-hold', {
      type: 'hold',
      pause: { session: workerId, turn: 1, id: 'req-1', state: 'unconfirmed', brief: '' },
    })
    expect(await harness.queryActivity('root-manual-pause')).toEqual([
      { kind: 'subagent', items: [{ id: workerId, label: '@worker-hold' }] },
    ])

    orchestrator.board.transitionMember('worker-hold', {
      type: 'hold',
      pause: { session: workerId, turn: 1, id: 'req-1', state: 'paused', brief: '' },
    })
    expect(await harness.queryActivity('root-manual-pause')).toEqual([])
  })

  it('awaits resumed child dispose and leaks zero disposers when workspace/session-stop hits mid-attach during composeMember', async () => {
    const wdStarted = createDeferred()
    const wdRelease = createDeferred()
    const disposeStarted = createDeferred()
    const disposeRelease = createDeferred()
    let blockWdId = ''
    let gateDisposeId = ''
    let disposeFinished = false

    const { service, harness } = await setupHost({
      onWorkingDirectorySet: async (sessionId) => {
        if (sessionId === blockWdId) {
          wdStarted.resolve()
          await wdRelease.promise
        }
      },
      onChildDispose: async (sessionId, kind) => {
        if (sessionId === gateDisposeId && kind === 'resume') {
          disposeStarted.resolve()
          await disposeRelease.promise
          disposeFinished = true
        }
      },
    })

    const rootHandle = harness.createMockAgent('root-mid-attach')
    const { orchestrator: firstOrch } = await service.activateForAgent(rootHandle.agent)
    firstOrch.onTurnStart('coordinator')
    expect(
      await firstOrch.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-attach-race',
        workspace: 'share',
        paths: ['.'],
        brief: 'Resume race worker',
      }),
    ).toMatchObject({ ok: true })
    const workerMember = firstOrch.board.member('worker-attach-race')!
    const workerId = workerMember.dsh_session_id!
    const nestedShareSubdir = join(workerMember.workspace!.path, 'sub')
    mkdirSync(nestedShareSubdir, { recursive: true })

    await harness.dispatchStop(['root-mid-attach'])
    harness.resetPersistedCwd(workerId, nestedShareSubdir)
    await harness.emitCreated(rootHandle.agent, 'resume')
    const orchestrator = service.getSwarm('root-mid-attach')!
    orchestrator.onTurnStart('coordinator')

    blockWdId = workerId
    gateDisposeId = workerId
    await orchestrator.executeTool('coordinator', 'post_message', {
      to: ['@worker-attach-race'],
      text: 'Trigger resume mid-compose',
    })
    await wdStarted.promise

    let stopResolved = false
    const stopPromise = harness.dispatchStop(['root-mid-attach']).then(() => {
      stopResolved = true
    })

    wdRelease.resolve()
    await disposeStarted.promise
    await Promise.resolve()
    await Promise.resolve()
    expect(stopResolved).toBe(false)
    expect(disposeFinished).toBe(false)

    disposeRelease.resolve()
    await stopPromise
    expect(stopResolved).toBe(true)
    expect(disposeFinished).toBe(true)
    expect(harness.agents.has(workerId)).toBe(false)
    expect(harness.writableRoots.filter((entry) => !entry.disposed)).toEqual([])
    expect(harness.warnings).toEqual([])
  })

  it('aborts hung in-flight prepareRoot immediately on workspace/session-stop without hitting release timeout', async () => {
    const flushStarted = createDeferred()
    const flushRelease = createDeferred()
    let blockFlush = false
    const profileHome = mkdtempSync(join(tmpdir(), `swarmbeat-abort-${runtimeLine}-`))
    dirs.push(profileHome)

    const { ctx, service, harness } = await setupHost({
      profileHome,
      onSessionFlush: async () => {
        if (blockFlush) {
          flushStarted.resolve()
          await flushRelease.promise
        }
      },
    })

    try {
      const rootAbort = harness.createMockAgent('root-abort-prepare')
      ;(ctx.emit.bind(ctx) as (event: string, session: SessionInterface) => void)(
        'session/created',
        rootAbort.agent.session,
      )
      blockFlush = true
      void harness.emitCreated(rootAbort.agent, 'startup')
      await flushStarted.promise

      const pendingActivation = service.activateForAgent(
        rootAbort.agent,
        'Goal during hung prepare',
      )
      await Promise.resolve()

      const stopStart = Date.now()
      await harness.dispatchStop(['root-abort-prepare'])
      const elapsedMs = Date.now() - stopStart

      await expect(pendingActivation).rejects.toThrow(/cancelled|no longer active/i)
      expect(elapsedMs).toBeLessThan(1_000)
      expect(rootAbort.followups).toEqual([])
      expect(service.getSwarm('root-abort-prepare')).toBeNull()
      expect(harness.warnings).toEqual([])
    } finally {
      flushRelease.resolve()
    }
  })

  it('rejects activateForAgent without enqueuing a goal when workspace/session-stop fires after activateRoot resolves', async () => {
    const { service, harness } = await setupHost()
    const rootRace = harness.createMockAgent('root-microtask-race')
    const waitStop = createDeferred()
    const stopHooks: Array<Promise<void>> = []
    const unsubWait = service.onBoardActivation('root-microtask-race', () => {
      stopHooks.push(harness.dispatchStop(['root-microtask-race']))
      waitStop.resolve()
    })
    try {
      const racePromise = service.activateForAgent(rootRace.agent, 'Goal that must not enqueue')
      await waitStop.promise
      await Promise.all(stopHooks)
      await expect(racePromise).rejects.toThrow(/cancelled|no longer active/i)
      expect(rootRace.followups).toEqual([])
      expect(service.getSwarm('root-microtask-race')).toBeNull()
    } finally {
      unsubWait()
    }
  })
})

function querySqliteTable(
  profileHome: string,
  sql: string,
): ReadonlyArray<Record<string, unknown>> {
  const dbPath = join(profileHome, 'swarmbeat', 'swarmbeat.sqlite')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return db.prepare(sql).all() as ReadonlyArray<Record<string, unknown>>
  } finally {
    db.close()
  }
}

describe('workspace/session-deleted permanent cleanup on DSH 0.4', () => {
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

  async function setupDeletionHost(
    options: {
      readonly withProfile?: boolean
      readonly initGitRepo?: boolean
      readonly onChildDispose?: (
        sessionId: string,
        kind: 'activation' | 'create' | 'resume',
      ) => Promise<void> | void
    } = {},
  ) {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-delete-04-'))
    dirs.push(root)
    const workspaceDir = join(root, 'workspace')
    const dataDir = join(root, 'data')
    const profileHome = options.withProfile === false ? undefined : join(root, 'profile')
    mkdirSync(workspaceDir, { recursive: true })
    if (profileHome !== undefined) mkdirSync(profileHome, { recursive: true })
    writeFileSync(join(workspaceDir, 'app.txt'), 'initial\n', 'utf8')
    if (options.initGitRepo === true) {
      const env = { ...process.env }
      for (const key of Object.keys(env)) {
        if (key.startsWith('GIT_')) Reflect.deleteProperty(env, key)
      }
      const git = (args: readonly string[]) => {
        const res = spawnSync('git', [...args], { cwd: workspaceDir, env, encoding: 'utf8' })
        if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
      }
      git(['init'])
      git(['config', 'user.email', 'test@example.com'])
      git(['config', 'user.name', 'Test User'])
      git(['add', 'app.txt'])
      git(['commit', '-m', 'init'])
    }
    const turnBoundaries = new Map<SessionInterface, TurnBoundaryProjection>()
    const ctx = new Context()
    contexts.push(ctx)
    const harness = createLifecycleHarness(ctx, workspaceDir, '0.4', {
      ...(profileHome !== undefined ? { profileHome } : {}),
      ...(options.onChildDispose !== undefined ? { onChildDispose: options.onChildDispose } : {}),
      turnBoundaries,
    })
    await ctx.plugin(hostPlugin, { enabled: true, dataDir })
    return {
      ctx,
      service: ctx.agySwarm,
      harness,
      root,
      workspaceDir,
      dataDir,
      profileHome,
      turnBoundaries,
    }
  }

  it('stops a live swarm and removes its board directory, cold cache, and SQLite rows while preserving sibling sessions', async () => {
    const { service, harness, dataDir, profileHome, turnBoundaries } = await setupDeletionHost()
    const executor = service.getSessionExecutor()!

    const rootDel = harness.createMockAgent('root-live-del')
    const rootKeep = harness.createMockAgent('root-keep')
    turnBoundaries.set(rootDel.agent.session, {
      openTurnStartSeq: 0 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    })
    turnBoundaries.set(rootKeep.agent.session, {
      openTurnStartSeq: 0 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    })

    const { orchestrator: orchDel } = await service.activateForAgent(rootDel.agent)
    const { orchestrator: orchKeep } = await service.activateForAgent(rootKeep.agent)
    orchDel.onTurnStart('coordinator')
    orchKeep.onTurnStart('coordinator')

    expect(
      await orchDel.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'worker-del',
        brief: 'Work to purge',
      }),
    ).toMatchObject({ ok: true })
    const childId = orchDel.board.member('worker-del')!.dsh_session_id!

    expect(
      await executor.saveForSession({
        sessionId: 'root-live-del',
        rev: 0,
        createdAt: rootDel.agent.session.header.createdAt,
        provider: 'mock',
        model: 'mock-fast',
        effort: '',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await executor.saveForSession({
        sessionId: 'root-keep',
        rev: 0,
        createdAt: rootKeep.agent.session.header.createdAt,
        provider: 'mock',
        model: 'mock-fast',
        effort: '',
      }),
    ).toMatchObject({ ok: true })

    await vi.waitFor(() => {
      const turnRows = querySqliteTable(profileHome!, 'SELECT root_session_id FROM turn_index')
      expect(turnRows.map((row) => row['root_session_id'])).toEqual(
        expect.arrayContaining(['root-live-del', 'root-keep']),
      )
    })

    await harness.dispatchDeleted(['root-live-del', childId])

    expect(orchDel.isClosed()).toBe(true)
    expect(harness.agents.has(childId)).toBe(false)
    expect(service.getSwarm('root-live-del')).toBeNull()
    expect(service.getBoard('root-live-del')).toBeNull()
    expect(existsSync(join(dataDir, 'root-live-del'))).toBe(false)

    expect(service.getSwarm('root-keep')).not.toBeNull()
    expect(existsSync(join(dataDir, 'root-keep'))).toBe(true)

    const execRows = querySqliteTable(profileHome!, 'SELECT id FROM executor_root_preferences')
    expect(execRows.map((row) => (JSON.parse(String(row['id'])) as unknown[])[0])).toEqual([
      'root-keep',
    ])
    const homeDefaults = querySqliteTable(profileHome!, 'SELECT value FROM executor_home_defaults')
    expect(homeDefaults).toHaveLength(1)
    const remainingTurns = querySqliteTable(profileHome!, 'SELECT root_session_id FROM turn_index')
    expect(remainingTurns.map((row) => row['root_session_id'])).toEqual(['root-keep'])
    expect(harness.warnings).toEqual([])
  })

  it('purges a cold-only swarm, evicts its cold cache entry, and removes SQLite or fallback storage without creating missing SQLite', async () => {
    const { service, harness, dataDir, profileHome, turnBoundaries } = await setupDeletionHost()
    const executor = service.getSessionExecutor()!
    const rootCold = harness.createMockAgent('root-cold-del')
    turnBoundaries.set(rootCold.agent.session, {
      openTurnStartSeq: 0 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    })

    const { orchestrator } = await service.activateForAgent(rootCold.agent)
    orchestrator.onTurnStart('coordinator')
    expect(
      await executor.saveForSession({
        sessionId: 'root-cold-del',
        rev: 0,
        createdAt: rootCold.agent.session.header.createdAt,
        provider: 'mock',
        model: 'mock-fast',
        effort: '',
      }),
    ).toMatchObject({ ok: true })
    await vi.waitFor(() => {
      expect(querySqliteTable(profileHome!, 'SELECT root_session_id FROM turn_index')).toHaveLength(
        1,
      )
    })

    await harness.dispatchStop(['root-cold-del'])
    expect(service.getSwarm('root-cold-del')).toBeNull()
    const cachedColdBoard = service.getBoard('root-cold-del')
    expect(cachedColdBoard).not.toBeNull()

    await harness.dispatchDeleted(['root-cold-del'])

    expect(cachedColdBoard!.isClosed).toBe(true)
    expect(service.getBoard('root-cold-del')).toBeNull()
    expect(existsSync(join(dataDir, 'root-cold-del'))).toBe(false)
    expect(querySqliteTable(profileHome!, 'SELECT id FROM executor_root_preferences')).toEqual([])
    expect(querySqliteTable(profileHome!, 'SELECT root_session_id FROM turn_index')).toEqual([])

    const fallback = await setupDeletionHost({ withProfile: false })
    const fbRoot = fallback.harness.createMockAgent('root-fallback-del')
    fallback.turnBoundaries.set(fbRoot.agent.session, {
      openTurnStartSeq: 0 as SessionSeq,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 1,
    })
    const { orchestrator: fbOrch } = await fallback.service.activateForAgent(fbRoot.agent)
    fbOrch.onTurnStart('coordinator')
    await vi.waitFor(() => {
      expect(existsSync(join(fallback.dataDir, 'root-fallback-del', 'turn-index.json'))).toBe(true)
    })
    await fallback.harness.dispatchStop(['root-fallback-del'])
    expect(fallback.service.getBoard('root-fallback-del')).not.toBeNull()

    await fallback.harness.dispatchDeleted(['root-fallback-del'])
    expect(fallback.service.getBoard('root-fallback-del')).toBeNull()
    expect(existsSync(join(fallback.dataDir, 'root-fallback-del'))).toBe(false)
    expect(hasPersistedBoardData(join(fallback.dataDir, 'root-fallback-del'))).toBe(false)
    expect(fallback.harness.warnings).toEqual([])
  })

  it('reclaims clean and verified-handoff branch and share Private roots and removes the board directory', async () => {
    const cleanGit = (cwd: string, args: readonly string[]): string => {
      const env = { ...process.env }
      for (const key of Object.keys(env)) {
        if (key.startsWith('GIT_')) Reflect.deleteProperty(env, key)
      }
      const res = spawnSync('git', [...args], { cwd, env, encoding: 'utf8' })
      if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
      return res.stdout.trim()
    }

    const { service, harness, workspaceDir, dataDir } = await setupDeletionHost({
      initGitRepo: true,
    })

    const rootClean = harness.createMockAgent('root-reclaim-clean')
    const { orchestrator: orchClean } = await service.activateForAgent(rootClean.agent)
    expect(
      await orchClean.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-branch-clean',
        workspace: 'branch',
        brief: 'Clean branch worker',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchClean.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-share-clean',
        workspace: 'share',
        paths: ['.'],
        brief: 'Clean share worker',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchClean.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-killed-branch',
        workspace: 'branch',
        brief: 'Killed clean worker',
      }),
    ).toMatchObject({ ok: true })

    const cleanBranchPath = orchClean.board.member('w-branch-clean')!.workspace!.path
    const cleanSharePath = orchClean.board.member('w-share-clean')!.workspace!.path
    const killedBranchPath = orchClean.board.member('w-killed-branch')!.workspace!.path
    expect(existsSync(cleanBranchPath)).toBe(true)
    expect(existsSync(cleanSharePath)).toBe(true)
    expect(existsSync(killedBranchPath)).toBe(true)

    orchClean.acceptUserInput('user-kill', 'confirm kill @w-killed-branch')
    expect(
      await orchClean.executeTool('coordinator', 'swarm', {
        action: 'kill',
        name: 'w-killed-branch',
      }),
    ).toMatchObject({ ok: true, retained: [] })
    expect(existsSync(killedBranchPath)).toBe(false)

    await harness.dispatchDeleted(['root-reclaim-clean'])

    expect(existsSync(cleanBranchPath)).toBe(false)
    expect(existsSync(cleanSharePath)).toBe(false)
    expect(existsSync(join(dataDir, 'root-reclaim-clean'))).toBe(false)
    expect(cleanGit(workspaceDir, ['worktree', 'list', '--porcelain'])).not.toContain(
      cleanBranchPath,
    )
    expect(harness.warnings).toEqual([])

    const rootHandoff = harness.createMockAgent('root-reclaim-handoff')
    const { orchestrator: orchHandoff } = await service.activateForAgent(rootHandoff.agent)
    expect(
      await orchHandoff.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-branch-merged',
        workspace: 'branch',
        brief: 'Merged branch worker',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchHandoff.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-share-handed',
        workspace: 'share',
        paths: ['app.txt'],
        brief: 'Handed off share worker',
      }),
    ).toMatchObject({ ok: true })

    const mergedBranchPath = orchHandoff.board.member('w-branch-merged')!.workspace!.path
    const handedSharePath = orchHandoff.board.member('w-share-handed')!.workspace!.path

    writeFileSync(join(mergedBranchPath, 'merged.txt'), 'from branch\n', 'utf8')
    cleanGit(mergedBranchPath, ['add', 'merged.txt'])
    cleanGit(mergedBranchPath, ['commit', '-m', 'branch feature'])
    const branchCommit = cleanGit(mergedBranchPath, ['rev-parse', 'HEAD'])
    cleanGit(workspaceDir, ['merge', '--ff-only', branchCommit])

    writeFileSync(join(handedSharePath, 'app.txt'), 'handed off\n', 'utf8')
    writeFileSync(join(workspaceDir, 'app.txt'), 'handed off\n', 'utf8')

    await harness.dispatchStop(['root-reclaim-handoff'])
    expect(service.getSwarm('root-reclaim-handoff')).toBeNull()

    await harness.dispatchDeleted(['root-reclaim-handoff'])

    expect(existsSync(mergedBranchPath)).toBe(false)
    expect(existsSync(handedSharePath)).toBe(false)
    expect(existsSync(join(dataDir, 'root-reclaim-handoff'))).toBe(false)
    expect(cleanGit(workspaceDir, ['worktree', 'list', '--porcelain'])).not.toContain(
      mergedBranchPath,
    )
    expect(harness.warnings).toEqual([])
  })

  it('preserves dirty and unverified Private roots with warning logs while reclaiming clean roots and purging board metadata', async () => {
    const cleanGit = (cwd: string, args: readonly string[]): string => {
      const env = { ...process.env }
      for (const key of Object.keys(env)) {
        if (key.startsWith('GIT_')) Reflect.deleteProperty(env, key)
      }
      const res = spawnSync('git', [...args], { cwd, env, encoding: 'utf8' })
      if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
      return res.stdout.trim()
    }

    const { service, harness, dataDir } = await setupDeletionHost({ initGitRepo: true })

    const rootMixed = harness.createMockAgent('root-mixed-dirty')
    const { orchestrator } = await service.activateForAgent(rootMixed.agent)

    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-clean-branch',
        workspace: 'branch',
        brief: 'Clean branch',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-dirty-branch',
        workspace: 'branch',
        brief: 'Dirty uncommitted branch',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-unmerged-branch',
        workspace: 'branch',
        brief: 'Unmerged commit branch',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-dirty-share',
        workspace: 'share',
        paths: ['app.txt'],
        brief: 'Dirty share copy',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-unverified-share',
        workspace: 'share',
        paths: ['app.txt'],
        brief: 'Unverified baseline share copy',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'w-clean-share',
        workspace: 'share',
        paths: ['app.txt'],
        brief: 'Clean share copy',
      }),
    ).toMatchObject({ ok: true })

    const cleanBranch = orchestrator.board.member('w-clean-branch')!.workspace!
    const dirtyBranch = orchestrator.board.member('w-dirty-branch')!.workspace!
    const unmergedBranch = orchestrator.board.member('w-unmerged-branch')!.workspace!
    const dirtyShare = orchestrator.board.member('w-dirty-share')!.workspace!
    const unverifiedShare = orchestrator.board.member('w-unverified-share')!.workspace!
    const cleanShare = orchestrator.board.member('w-clean-share')!.workspace!

    writeFileSync(join(dirtyBranch.path, 'wip.txt'), 'uncommitted work\n', 'utf8')
    writeFileSync(join(unmergedBranch.path, 'local.txt'), 'unmerged commit\n', 'utf8')
    cleanGit(unmergedBranch.path, ['add', 'local.txt'])
    cleanGit(unmergedBranch.path, ['commit', '-m', 'unmerged local commit'])
    writeFileSync(join(dirtyShare.path, 'app.txt'), 'unmerged share edit\n', 'utf8')

    const boardDir = join(dataDir, 'root-mixed-dirty')
    rmSync(join(boardDir, 'manifests', `${unverifiedShare.id!}.json`), { force: true })

    await harness.dispatchStop(['root-mixed-dirty'])
    expect(service.getBoard('root-mixed-dirty')).not.toBeNull()

    await harness.dispatchDeleted(['root-mixed-dirty'])

    expect(existsSync(cleanBranch.path)).toBe(false)
    expect(existsSync(cleanShare.path)).toBe(false)
    expect(existsSync(join(boardDir, 'manifests', `${cleanBranch.id!}.json`))).toBe(false)
    expect(existsSync(join(boardDir, 'manifests', `${cleanShare.id!}.json`))).toBe(false)

    expect(readFileSync(join(dirtyBranch.path, 'wip.txt'), 'utf8')).toBe('uncommitted work\n')
    expect(readFileSync(join(unmergedBranch.path, 'local.txt'), 'utf8')).toBe('unmerged commit\n')
    expect(readFileSync(join(dirtyShare.path, 'app.txt'), 'utf8')).toBe('unmerged share edit\n')
    expect(existsSync(unverifiedShare.path)).toBe(true)

    expect(hasPersistedBoardData(boardDir)).toBe(false)
    expect(service.getBoard('root-mixed-dirty')).toBeNull()
    expect(existsSync(join(boardDir, 'board.jsonl'))).toBe(false)
    expect(existsSync(join(boardDir, 'members.json'))).toBe(false)
    expect(existsSync(join(boardDir, 'runtime.json'))).toBe(false)

    for (const preservedPath of [
      dirtyBranch.path,
      unmergedBranch.path,
      dirtyShare.path,
      unverifiedShare.path,
    ]) {
      expect(harness.warnings.some((msg) => msg.includes(preservedPath))).toBe(true)
    }
    expect(harness.warnings.some((msg) => msg.includes(cleanBranch.path))).toBe(false)
    expect(harness.warnings.some((msg) => msg.includes(cleanShare.path))).toBe(false)
  })

  it('isolates per-session batch failures, preserves untracked workspace dirs, and ignores unsafe or non-swarm session IDs', async () => {
    const { service, harness, dataDir, profileHome } = await setupDeletionHost()
    const executor = service.getSessionExecutor()!

    const ok1 = harness.createMockAgent('batch-ok-1')
    const ok2 = harness.createMockAgent('batch-ok-2')
    const corrupt = harness.createMockAgent('batch-corrupt-orphan')
    await service.activateForAgent(ok1.agent)
    await service.activateForAgent(ok2.agent)
    await service.activateForAgent(corrupt.agent)
    expect(
      await executor.saveForSession({
        sessionId: 'batch-ok-1',
        rev: 0,
        createdAt: ok1.agent.session.header.createdAt,
        provider: 'mock',
        model: 'mock-fast',
        effort: '',
      }),
    ).toMatchObject({ ok: true })
    expect(
      await executor.saveForSession({
        sessionId: 'batch-ok-2',
        rev: 0,
        createdAt: ok2.agent.session.header.createdAt,
        provider: 'mock',
        model: 'mock-fast',
        effort: '',
      }),
    ).toMatchObject({ ok: true })

    await harness.dispatchStop(['batch-corrupt-orphan'])
    const corruptDir = join(dataDir, 'batch-corrupt-orphan')
    const orphanDir = join(corruptDir, 'workspaces', 'orphan-legacy')
    mkdirSync(orphanDir, { recursive: true })
    writeFileSync(join(orphanDir, 'notes.txt'), 'preserve me\n', 'utf8')
    writeFileSync(join(corruptDir, 'runtime.json'), '{broken-json', 'utf8')

    const nonDirPath = join(dataDir, 'batch-failing-file')
    writeFileSync(nonDirPath, 'not a directory', 'utf8')

    const parentSentinel = join(dataDir, '..', 'escape-sentinel.txt')
    writeFileSync(parentSentinel, 'must stay', 'utf8')

    await harness.dispatchDeleted([
      '../escape-sentinel.txt',
      '',
      'nested/path',
      'CON',
      ' leading-space',
      null,
      42,
      'never-a-swarm',
      'batch-ok-1',
      'batch-failing-file',
      'batch-corrupt-orphan',
      'batch-ok-2',
      'batch-ok-1',
    ])

    expect(existsSync(parentSentinel)).toBe(true)
    expect(existsSync(join(dataDir, 'never-a-swarm'))).toBe(false)
    expect(existsSync(join(dataDir, 'batch-ok-1'))).toBe(false)
    expect(existsSync(join(dataDir, 'batch-ok-2'))).toBe(false)
    expect(service.getSwarm('batch-ok-1')).toBeNull()
    expect(service.getSwarm('batch-ok-2')).toBeNull()

    expect(existsSync(nonDirPath)).toBe(true)
    expect(harness.warnings.some((msg) => msg.includes('batch-failing-file'))).toBe(true)

    expect(readFileSync(join(orphanDir, 'notes.txt'), 'utf8')).toBe('preserve me\n')
    expect(hasPersistedBoardData(corruptDir)).toBe(false)
    expect(harness.warnings.some((msg) => msg.includes(orphanDir))).toBe(true)

    expect(querySqliteTable(profileHome!, 'SELECT id FROM executor_root_preferences')).toEqual([])
  })

  it('does not subscribe to workspace/session-deleted on DSH 0.3 hosts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-delete-03-'))
    dirs.push(root)
    const dataDir = join(root, 'data')
    const ctx = new Context()
    contexts.push(ctx)
    const harness = createLifecycleHarness(ctx, root, '0.3')
    await ctx.plugin(hostPlugin, { enabled: true, dataDir })

    const rootAgent = harness.createMockAgent('root-03-keep')
    await ctx.agySwarm.activateForAgent(rootAgent.agent)
    await harness.dispatchDeleted(['root-03-keep'])

    expect(ctx.agySwarm.getSwarm('root-03-keep')).not.toBeNull()
    expect(existsSync(join(dataDir, 'root-03-keep'))).toBe(true)
  })
})
