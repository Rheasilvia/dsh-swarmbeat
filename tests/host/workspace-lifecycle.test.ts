import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { CommandDefinition } from '@deepseek-ai/dsh-commands'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition, ToolRestriction } from '@deepseek-ai/dsh-tools'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { provideDsh03Runtime, provideDsh04Runtime } from '@fixtures/dsh-runtime'
import { mockLlm } from '@fixtures/llm'
import * as hostPlugin from '@host'
import type { Dsh03CreateAgentOptions } from '@host/adapter/dsh-03'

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
    readonly forceDirectCreateForParent?: (parentId: string) => boolean
  } = {},
) {
  if (runtimeLine === '0.4') provideDsh04Runtime(ctx)
  else provideDsh03Runtime(ctx)

  const agents = new Map<string, MockAgentHandle>()
  const persistedHeaders = new Map<string, Dsh03CreateAgentOptions['meta']>()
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
            agents.delete(id)
          },
        }
      },
    },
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

  return { agents, warnings, createMockAgent, emitCreated, queryActivity, dispatchStop }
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
})
