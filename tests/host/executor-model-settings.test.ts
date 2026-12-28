import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { Dsh03CreateAgentOptions as CreateAgentOptions } from '@host/adapter/dsh-03'
import {
  CommandId,
  type CommandDefinition,
  type CommandInvocation,
} from '@deepseek-ai/dsh-commands'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import {
  createUserMessage,
  LlmAdapter,
  LlmRuntime,
  ReasoningEffortId,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  SessionLogOffset,
  type SessionEvent,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition, ToolRestriction, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { provideDsh03Runtime } from '@fixtures/dsh-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SwarmModelsApiResponseSchema, type SwarmModelsApiResponse } from '@shared'
import * as commandsPlugin from '@host/commands'
import * as hostPlugin from '@host'
import * as toolsPlugin from '@host/tools'

interface FakeAgentHandle {
  readonly agent: Agent
  readonly tools: Map<string, ToolDefinition>
  readonly followups: UserMessage[]
  readonly injected: UserMessage[]
  readonly modelSelections: ModelSelection[]
  readonly restrictions: ToolRestriction[]
  readonly guards: Array<(execution: unknown) => string | undefined>
  readonly statusListeners: Array<(payload: { agent: Agent; status: 'idle' | 'running' }) => void>
  readonly stopListeners: Array<
    (payload: { agent: Agent; turn: number; signal: AbortSignal }) => Promise<void> | void
  >
  readonly events: SessionEvent[]
}

function makeHarness(
  ctx: Context,
  rootDir: string,
  options: {
    readonly streamRequests?: Array<{
      readonly sessionId?: string
      readonly provider: string
      readonly model: string
      readonly reasoningEffort?: string
    }>
    readonly seededParentThrowsRootOf?: boolean
    readonly hasSandboxPolicy?: boolean
    readonly defaultSandboxMode?: 'read-only' | 'workspace-write'
    readonly denyRunCodeRestrict?: boolean
  } = {},
) {
  provideDsh03Runtime(ctx)
  const agents = new Map<string, FakeAgentHandle>()
  const commands = new Map<string, CommandDefinition>()
  const routes = new Map<string, ConnectionFetchRoute>()
  const activations: SubagentActivationSpec[] = []
  const creates: Array<{
    readonly sessionId: string
    readonly isSeeded: boolean
    readonly seedLength: number
    readonly agentOptions: AgentOptions
  }> = []
  const createdListeners: Array<
    (payload: { agent: Agent; source: string }) => Promise<void> | void
  > = []

  const makeAgent = (
    id: string,
    agentOptions: AgentOptions,
    meta: {
      readonly cwd?: string
      readonly parentSession?: string
      readonly isSeeded?: boolean
    } = {},
    seed: readonly SessionEvent[] = [],
  ): FakeAgentHandle => {
    const tools = new Map<string, ToolDefinition>()
    const followups: UserMessage[] = []
    const injected: UserMessage[] = []
    const modelSelections: ModelSelection[] = []
    const restrictions: ToolRestriction[] = []
    const guards: Array<(execution: unknown) => string | undefined> = []
    const statusListeners: FakeAgentHandle['statusListeners'] = []
    const stopListeners: FakeAgentHandle['stopListeners'] = []
    const header = {
      ...buildSessionHeader(id as SessionId, { isSeeded: meta.isSeeded === true }),
      cwd: meta.cwd ?? rootDir,
      ...(meta.parentSession !== undefined
        ? { parentSession: meta.parentSession as SessionId }
        : {}),
    }
    const events: SessionEvent[] = [...seed]
    const data = {
      header,
      inheritedEventCount: SessionLogOffset(seed.length),
      get seq() {
        return events.length
      },
      get isEmpty() {
        return events.length === 0
      },
      async readEvents(from = 0, to = events.length) {
        return Object.freeze(events.slice(from as number, to as number))
      },
      eventAt(seq: number) {
        return events[seq]
      },
      snapshotEvents(from = 0, to = events.length) {
        return Object.freeze(events.slice(from as number, to as number))
      },
      evaluateState() {
        return undefined
      },
      async fork() {
        throw new Error('not implemented in test')
      },
      append(added: readonly SessionEvent[]) {
        for (const item of added) events.push(item)
      },
      readonlyView() {
        return data
      },
    }
    const session = Session.fromData(data as never, { mode: 'create' })
    let current: ModelSelection | undefined =
      agentOptions.provider && agentOptions.model
        ? {
            provider: agentOptions.provider,
            model: agentOptions.model,
            ...(agentOptions.reasoningEffort !== undefined
              ? { reasoningEffort: agentOptions.reasoningEffort }
              : {}),
          }
        : undefined
    const agentCtx = Object.create(ctx) as Context
    Object.defineProperties(agentCtx, {
      tools: {
        value: {
          register: (def: ToolDefinition) => {
            if (def.name === 'run_code') {
              throw new Error('tool name "run_code" is reserved')
            }
            tools.set(def.name, def)
            return () => tools.delete(def.name)
          },
          get: (name: string) => tools.get(name),
          restrict: (r: ToolRestriction) => {
            if (options.denyRunCodeRestrict && (r.deny ?? []).includes('run_code')) {
              throw new Error('tools.restrict() cannot name reserved PTC program entry "run_code"')
            }
            restrictions.push(r)
            return () => undefined
          },
          guard: (fn: (execution: unknown) => string | undefined) => {
            guards.push(fn)
            return () => undefined
          },
        },
      },
      systemPrompt: { value: { section: () => () => undefined } },
      effect: { value: (fn: () => (() => void) | void) => fn() },
      on: {
        value: (name: string, listener: never) => {
          if (name === 'agent/status') statusListeners.push(listener)
          if (name === 'agent/turn/stopping') stopListeners.push(listener)
          return () => undefined
        },
      },
    })
    const agent = {
      id: id as SessionId,
      ctx: agentCtx,
      session,
      options: agentOptions,
      status: 'idle' as const,
      model: {
        current: () => (current ? { ...current } : undefined),
        select: (next: ModelSelection) => {
          current = { ...next }
          modelSelections.push({ ...next })
        },
      },
      inbox: {
        nextTurn: [],
        nextStep: [],
        clear: () => undefined,
      },
      followup: (msg: UserMessage) => {
        followups.push(msg)
      },
      inject: (msg: UserMessage) => {
        injected.push(msg)
      },
      steer: () => undefined,
      cancel: () => undefined,
    } as unknown as Agent
    const handle: FakeAgentHandle = {
      agent,
      tools,
      followups,
      injected,
      modelSelections,
      restrictions,
      guards,
      statusListeners,
      stopListeners,
      events,
    }
    agents.set(id, handle)
    return handle
  }

  const sandboxModeBySession = new WeakMap<object, string>()
  if (options.hasSandboxPolicy !== false) {
    ctx.provide('sandboxPolicy', {
      defaultMode: options.defaultSandboxMode ?? 'workspace-write',
      overrideOf: (session: { snapshotEvents: () => readonly SessionEvent[] }) => {
        const stored = sandboxModeBySession.get(session)
        if (stored !== undefined) return stored
        const ev = [...session.snapshotEvents()]
          .reverse()
          .find((entry) => String(entry.type) === 'sandbox/mode')
        return (ev?.data as { readonly mode?: string } | undefined)?.mode
      },
      resolve: ({
        session,
      }: {
        readonly session: { snapshotEvents: () => readonly SessionEvent[] }
      }) => {
        const ev = [...session.snapshotEvents()]
          .reverse()
          .find((entry) => String(entry.type) === 'sandbox/mode')
        const mode =
          (ev?.data as { readonly mode?: string } | undefined)?.mode ??
          options.defaultSandboxMode ??
          'workspace-write'
        return { mode }
      },
      registerWritableRoot: () => () => undefined,
    })
  }
  ctx.provide('workingDirectory', {
    get: (session: { readonly header: { readonly cwd?: string } }) => session.header.cwd ?? rootDir,
    set: async (target: Agent, path: string) => {
      ;(target.session.header as { cwd?: string }).cwd = path
      return path
    },
  })
  ctx.provide('commands', {
    register: (def: CommandDefinition) => {
      commands.set(def.name, def)
      return () => commands.delete(def.name)
    },
  })
  ctx.provide('connection', {
    fetch: {
      register: (route: ConnectionFetchRoute) => {
        routes.set(route.path, route)
        return async () => {
          routes.delete(route.path)
        }
      },
    },
  })
  const origOn = ctx.on.bind(ctx)
  vi.spyOn(ctx, 'on').mockImplementation(((name: string, listener: never) => {
    if (name === 'agent/created') {
      createdListeners.push(listener)
      return () => undefined
    }
    return origOn(name as never, listener)
  }) as typeof ctx.on)

  const profileDir = join(rootDir, 'profiles', 'default')
  mkdirSync(profileDir, { recursive: true })
  ctx.provide('profileContext', { home: rootDir, dir: profileDir })
  ctx.provide('sessions', { flush: async () => true })
  ctx.provide('sessionPersistence', {
    open: async (id: string) => {
      const handle = agents.get(id)
      return {
        header: { id, createdAt: handle?.agent.session.header.createdAt ?? 0 },
        close: async () => undefined,
      }
    },
  })
  ctx.provide('agents', {
    get: (id: string) => agents.get(id)?.agent,
    list: () => [...agents.values()].map((h) => h.agent),
    create: async (opts: CreateAgentOptions) => {
      const id = opts.sessionId ?? `sess-${creates.length + 1}`
      const seed = opts.seed ?? []
      creates.push({
        sessionId: id,
        isSeeded: opts.meta?.isSeeded === true,
        seedLength: seed.length,
        agentOptions: opts.agentOptions ?? {},
      })
      const handle = makeAgent(
        id,
        opts.agentOptions ?? {},
        {
          cwd: opts.meta?.cwd ?? rootDir,
          ...(opts.meta?.parentSession ? { parentSession: opts.meta.parentSession } : {}),
          isSeeded: opts.meta?.isSeeded === true,
        },
        seed,
      )
      await opts.setup?.(handle.agent.ctx, handle.agent)
      for (const listener of createdListeners) {
        await listener({ agent: handle.agent, source: 'create' })
      }
      if (options.streamRequests && handle.agent.model.current()) {
        const cur = handle.agent.model.current()!
        const config = {
          provider: cur.provider,
          model: cur.model,
          ...(cur.reasoningEffort !== undefined ? { reasoningEffort: cur.reasoningEffort } : {}),
        }
        handle.agent.session.append('request/header', { header: { config }, reason: 'initial' })
        options.streamRequests.push({ sessionId: id, ...config })
      }
      return {
        agent: handle.agent,
        dispose: async () => {
          agents.delete(id)
        },
      }
    },
    resume: async ({ resumeSessionId }: { readonly resumeSessionId: string }) => {
      const handle = agents.get(resumeSessionId)
      if (!handle) throw new Error(`missing session ${resumeSessionId}`)
      return { agent: handle.agent, dispose: async () => undefined }
    },
  })
  ctx.provide('subagents', {
    rootOf: (caller: Agent) => {
      if (options.seededParentThrowsRootOf && caller.session.header.isSeeded) {
        throw new Error('agent has no active runtime owner')
      }
      return caller
    },
    startActivation: async (spec: SubagentActivationSpec) => {
      if (options.seededParentThrowsRootOf && spec.parent.session.header.isSeeded) {
        throw new Error('agent has no active runtime owner')
      }
      activations.push(spec)
      const id = spec.childId ?? `sub-${activations.length}`
      const handle = makeAgent(id, spec.agentOptions ?? {}, {
        cwd: spec.cwd ?? rootDir,
        parentSession: spec.parent.id,
        isSeeded: false,
      })
      for (const listener of createdListeners) {
        await listener({ agent: handle.agent, source: 'subagent' })
      }
      if (options.streamRequests && handle.agent.model.current()) {
        const cur = handle.agent.model.current()!
        const config = {
          provider: cur.provider,
          model: cur.model,
          ...(cur.reasoningEffort !== undefined ? { reasoningEffort: cur.reasoningEffort } : {}),
        }
        handle.agent.session.append('request/header', { header: { config }, reason: 'initial' })
        options.streamRequests.push({ sessionId: id, ...config })
      }
      return {
        childId: id as SessionId,
        result: Promise.resolve({ status: 'completed', output: [] }),
        dispose: async () => {
          agents.delete(id)
        },
      }
    },
  })

  return { agents, commands, routes, activations, creates, makeAgent }
}

function registerCatalogAdapter(
  ctx: Context,
  options: {
    readonly offlineProviders?: ReadonlySet<string>
    readonly brokenInfo?: ReadonlySet<string>
    readonly failAllProviders?: boolean
  } = {},
) {
  const modelsByProvider = new Map<
    string,
    readonly { id: string; name: string; efforts: readonly string[]; defaultEffort?: string }[]
  >([
    [
      'prov-a',
      [
        { id: 'model-a', name: 'Model A', efforts: ['low', 'high'], defaultEffort: 'low' },
        { id: 'shared/alpha', name: 'Alpha', efforts: ['low', 'high'] },
        { id: 'no-effort', name: 'Plain', efforts: [] },
      ],
    ],
    [
      'prov-b',
      [
        {
          id: 'model-b',
          name: 'Model B',
          efforts: ['low', 'medium', 'high'],
          defaultEffort: 'medium',
        },
        { id: 'model-c', name: 'Model C', efforts: ['high'] },
        { id: 'shared/alpha', name: 'Alpha', efforts: ['high'] },
        { id: 'group/cli-pool', name: 'CLI Pool', efforts: ['low', 'high'] },
      ],
    ],
  ])
  const listModels = vi.fn(async (provider: string) => {
    if (options.offlineProviders?.has(provider)) {
      throw new Error(`secret-token-leak ${provider} offline`)
    }
    return (modelsByProvider.get(provider) ?? []).map((entry) => ({
      provider,
      id: entry.id,
      name: entry.name,
    }))
  })
  const resolveModel = vi.fn(async (provider: string, id: string) => {
    if (options.brokenInfo?.has(`${provider}/${id}`)) {
      throw new Error(`metadata secret ${provider}/${id}`)
    }
    const found = modelsByProvider.get(provider)?.find((entry) => entry.id === id)
    if (!found) throw new Error(`missing model ${provider}/${id}`)
    return {
      provider,
      id: found.id,
      name: found.name,
      ...(found.efforts.length > 0
        ? {
            reasoning: {
              efforts: found.efforts.map((e) => ({ id: ReasoningEffortId(e), name: e })),
              ...(found.defaultEffort
                ? { defaultEffort: ReasoningEffortId(found.defaultEffort) }
                : {}),
            },
          }
        : {}),
    }
  })

  class TestAdapter extends LlmAdapter {
    override listModels = listModels
    override resolveModel = resolveModel
    override stream(): never {
      throw new Error('unexpected stream call')
    }
  }
  ctx.llm.registerAdapter([...modelsByProvider.keys()], new TestAdapter())
  if (options.failAllProviders) {
    vi.spyOn(ctx.llm, 'listProviders').mockImplementation(() => {
      throw new Error('sk-super-secret-key')
    })
  }
  return { listModels, resolveModel }
}

describe('Ticket 05 executor model cascade, catalog API, startup and confinement', () => {
  const dirs: string[] = []
  const contexts: Context[] = []

  afterEach(async () => {
    while (contexts.length > 0) {
      await contexts.pop()?.fiber.dispose()
    }
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('serves /api/agy-swarm/models independently of boards, isolates failures, and enforces read-only HTTP', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-models-api-'))
    dirs.push(root)
    const dataDir = join(root, 'data')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    registerCatalogAdapter(ctx, {
      offlineProviders: new Set(['prov-a']),
      brokenInfo: new Set(['prov-b/model-c']),
    })
    const mock = makeHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir,
      defaultWorkspaceMode: 'inherit',
      maxLiveWorkers: 8,
    })

    const route = mock.routes.get('/api/agy-swarm/models')!
    expect(route).toBeDefined()

    const getRes = await route.fetch(new Request('http://localhost/api/agy-swarm/models'))
    expect(getRes.status).toBe(200)
    const parsed: SwarmModelsApiResponse = SwarmModelsApiResponseSchema.parse(await getRes.json())
    expect(parsed.unavailable_providers).toEqual(['prov-a'])
    expect(parsed.models.find((m) => m.id === 'model-b')).toMatchObject({
      provider: 'prov-b',
      metadata_status: 'ready',
      defaultEffort: 'medium',
      efforts: [
        { id: 'low', name: 'low' },
        { id: 'medium', name: 'medium' },
        { id: 'high', name: 'high' },
      ],
    })
    expect(parsed.models.find((m) => m.id === 'model-c')).toMatchObject({
      provider: 'prov-b',
      metadata_status: 'unavailable',
      efforts: [],
    })

    const headRes = await route.fetch(
      new Request('http://localhost/api/agy-swarm/models', { method: 'HEAD' }),
    )
    expect(headRes.status).toBe(200)
    expect(await headRes.text()).toBe('')

    const postRes = await route.fetch(
      new Request('http://localhost/api/agy-swarm/models', { method: 'POST' }),
    )
    expect(postRes.status).toBe(405)
    expect(postRes.headers.get('Allow')).toBe('GET, HEAD')
    expect(existsSync(dataDir) ? readdirSync(dataDir) : []).toEqual([])
  })

  it('distinguishes empty reasoning metadata, empty allowlists, and credential-free 503 failures', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-models-edge-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    registerCatalogAdapter(ctx)
    const mock = makeHarness(ctx, root)
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      defaultWorkspaceMode: 'inherit',
      maxLiveWorkers: 8,
    })
    const route = mock.routes.get('/api/agy-swarm/models')!

    const resReady = await route.fetch(new Request('http://localhost/api/agy-swarm/models'))
    const bodyReady = SwarmModelsApiResponseSchema.parse(await resReady.json())
    expect(bodyReady.models.find((m) => m.id === 'no-effort')).toMatchObject({
      provider: 'prov-a',
      metadata_status: 'ready',
      efforts: [],
    })

    let allowedRoutesResult:
      readonly { readonly provider: string; readonly model: string }[] | undefined = undefined
    ctx.provide('subagentModelSelection', { allowedRoutes: () => allowedRoutesResult })
    const resDisabledPolicy = await route.fetch(
      new Request('http://localhost/api/agy-swarm/models'),
    )
    expect(resDisabledPolicy.status).toBe(200)
    expect(
      SwarmModelsApiResponseSchema.parse(await resDisabledPolicy.json()).models.length,
    ).toBeGreaterThan(0)

    allowedRoutesResult = []
    const resEmpty = await route.fetch(new Request('http://localhost/api/agy-swarm/models'))
    expect(resEmpty.status).toBe(200)
    expect(SwarmModelsApiResponseSchema.parse(await resEmpty.json()).models).toEqual([])

    vi.spyOn(ctx.llm, 'listProviders').mockImplementation(() => {
      throw new Error('sk-secret-do-not-expose')
    })
    const resErr = await route.fetch(new Request('http://localhost/api/agy-swarm/models'))
    expect(resErr.status).toBe(503)
    const errText = await resErr.text()
    expect(errText).not.toContain('sk-secret')
  })

  it('enforces the session-scoped Executor matrix across batches, two roots, helpers, sanitization, and conflicts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-cascade-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    const { listModels, resolveModel } = registerCatalogAdapter(ctx)
    const streamRequests: Array<{
      readonly sessionId?: string
      readonly provider: string
      readonly model: string
      readonly reasoningEffort?: string
    }> = []
    const mock = makeHarness(ctx, root, { streamRequests })
    const baseCfg = {
      enabled: true,
      dataDir: join(root, 'data'),
      defaultWorkspaceMode: 'inherit' as const,
      maxLiveWorkers: 24,
    }
    await ctx.plugin(hostPlugin, baseCfg)
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const setSessionExecutor = async (
      sessionId: string,
      choice: { readonly provider: string; readonly model: string; readonly effort: string },
    ) => {
      const route = mock.routes.get('/api/agy-swarm/executor')!
      const cur = (await (
        await route.fetch(
          new Request(
            `http://localhost/api/agy-swarm/executor?sessionId=${encodeURIComponent(sessionId)}`,
          ),
        )
      ).json()) as { readonly rev: number; readonly createdAt: number }
      return route.fetch(
        new Request('http://localhost/api/agy-swarm/executor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            ...choice,
            createdAt: cur.createdAt,
            rev: cur.rev,
          }),
        }),
      )
    }

    const rootA = mock.makeAgent('root-a', {
      provider: 'prov-a',
      model: 'model-a',
      reasoningEffort: ReasoningEffortId('high'),
    })
    const rootB = mock.makeAgent('root-b', {
      provider: 'prov-a',
      model: 'model-a',
      reasoningEffort: ReasoningEffortId('low'),
    })
    const signal = new AbortController().signal
    for (const handle of [rootA, rootB]) {
      expect(
        (
          await mock.commands.get('swarmit')!.handler({
            commandId: CommandId(`start-${handle.agent.id}`),
            agent: handle.agent,
            rawInput: 'test cascade',
            signal,
            attachments: [],
          } as CommandInvocation)
        ).kind,
      ).toBe('success')
    }
    const exec = (handle: FakeAgentHandle, input: Record<string, unknown>) =>
      handle.tools.get('swarm')!.execute(input, {
        agent: handle.agent,
        signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)

    expect(
      (await setSessionExecutor('root-a', { provider: 'prov-b', model: 'model-b', effort: 'low' }))
        .status,
    ).toBe(200)
    expect(await exec(rootA, { action: 'add', name: 'parent-b', brief: 'parent' })).toMatchObject({
      ok: true,
    })
    const parentB = mock.agents.get(mock.activations.at(-1)!.childId!)!
    expect(
      (await setSessionExecutor('root-a', { provider: '', model: '', effort: '' })).status,
    ).toBe(200)

    expect(
      await exec(parentB, { action: 'add', name: 'helper-1', brief: 'follow root a' }),
    ).toMatchObject({
      ok: true,
    })
    expect(mock.activations.at(-1)?.agentOptions).toEqual({
      provider: 'prov-a',
      model: 'model-a',
      reasoningEffort: 'high',
    })

    const boardA = ctx.agySwarm.getSwarm('root-a')!.board
    const headBeforeReject = boardA.head
    const activationsBefore = mock.activations.length
    for (const extra of [
      { provider: 'prov-a', model: 'model-a' },
      { model: 'model-b' },
      { provider: 'prov-b' },
    ]) {
      const rej = (await exec(rootA, {
        action: 'add',
        name: 'rejected-name',
        brief: 'no add model',
        ...extra,
      })) as { readonly ok: boolean; readonly code?: string; readonly reason?: string }
      expect(rej).toMatchObject({ ok: false, code: 'invalid_request' })
      expect(rej.reason).toMatch(/\/swarmit settings/)
    }
    expect(boardA.head).toBe(headBeforeReject)
    expect(boardA.member('rejected-name')).toBeNull()
    expect(mock.activations).toHaveLength(activationsBefore)

    expect(
      (await setSessionExecutor('root-a', { provider: 'prov-b', model: 'model-b', effort: 'high' }))
        .status,
    ).toBe(200)

    expect(
      await exec(rootA, { action: 'add', name: 'rejected-name', brief: 'reuse name cleanly' }),
    ).toMatchObject({
      ok: true,
    })
    expect(mock.activations.at(-1)?.agentOptions).toEqual({
      provider: 'prov-b',
      model: 'model-b',
      reasoningEffort: 'high',
    })

    const sameReject = (await exec(rootA, {
      action: 'add',
      name: 'same-model-rejected',
      provider: 'prov-b',
      model: 'model-b',
      brief: 'even matching model rejected on add',
    })) as { readonly ok: boolean; readonly code?: string; readonly reason?: string }
    expect(sameReject).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(sameReject.reason).toMatch(/\/swarmit settings/)
    expect(boardA.member('same-model-rejected')).toBeNull()

    resolveModel.mockImplementationOnce(async (provider, id) => {
      await setSessionExecutor('root-a', { provider: 'prov-b', model: 'model-c', effort: 'high' })
      return {
        provider,
        id,
        name: id,
        reasoning: {
          efforts: [
            { id: ReasoningEffortId('low'), name: 'low' },
            { id: ReasoningEffortId('medium'), name: 'medium' },
            { id: ReasoningEffortId('high'), name: 'high' },
          ],
          defaultEffort: ReasoningEffortId('medium'),
        },
      }
    })
    expect(
      await exec(rootA, { action: 'add', name: 'batch', n: 2, brief: 'snapshot b' }),
    ).toMatchObject({
      ok: true,
    })
    expect(mock.activations.slice(-2).map((a) => a.agentOptions)).toEqual([
      { provider: 'prov-b', model: 'model-b', reasoningEffort: 'high' },
      { provider: 'prov-b', model: 'model-b', reasoningEffort: 'high' },
    ])

    expect(
      await exec(rootB, { action: 'add', name: 'next-b', brief: 'root b stays isolated' }),
    ).toMatchObject({
      ok: true,
    })
    expect(mock.activations.at(-1)?.agentOptions).toEqual({
      provider: 'prov-a',
      model: 'model-a',
      reasoningEffort: 'low',
    })

    expect(parentB.agent.model.current()).toEqual({
      provider: 'prov-b',
      model: 'model-b',
      reasoningEffort: 'low',
    })

    expect(
      (
        await setSessionExecutor('root-a', {
          provider: 'prov-b',
          model: 'group/cli-pool',
          effort: '',
        })
      ).status,
    ).toBe(200)
    expect(
      await exec(rootA, {
        action: 'add',
        name: 'cli-worker',
        brief: 'raw slash id',
      }),
    ).toMatchObject({ ok: true })
    expect(mock.activations.at(-1)?.agentOptions).toEqual({
      provider: 'prov-b',
      model: 'group/cli-pool',
    })

    expect(
      (await setSessionExecutor('root-a', { provider: 'prov-a', model: 'model-a', effort: '' }))
        .status,
    ).toBe(200)
    expect(
      await exec(rootA, { action: 'add', name: 'empty-eff', brief: 'default effort' }),
    ).toMatchObject({
      ok: true,
    })
    expect(mock.activations.at(-1)?.agentOptions).toEqual({
      provider: 'prov-a',
      model: 'model-a',
    })

    expect(
      (await setSessionExecutor('root-a', { provider: '', model: '', effort: 'high' })).status,
    ).toBe(200)
    expect(
      await exec(rootA, { action: 'add', name: 'eff-only-hit', brief: 'eff only' }),
    ).toMatchObject({
      ok: true,
    })
    expect(mock.activations.at(-1)?.agentOptions).toEqual({
      provider: 'prov-a',
      model: 'model-a',
      reasoningEffort: 'high',
    })
    rootA.agent.model.select({ provider: 'prov-a', model: 'no-effort' })
    expect(
      await exec(rootA, { action: 'add', name: 'eff-only-miss', brief: 'unsupported eff' }),
    ).toMatchObject({
      ok: true,
    })
    expect(mock.activations.at(-1)?.agentOptions).toEqual({
      provider: 'prov-a',
      model: 'no-effort',
    })

    resolveModel
      .mockRejectedValueOnce(new Error('https://secret.invalid/token=sk-follow-leak'))
      .mockRejectedValueOnce(new Error('https://secret.invalid/token=sk-follow-leak'))
    const sanitizedFollow = (await exec(rootA, {
      action: 'add',
      name: 'follow-leak',
      brief: 'sanitize follow root error',
    })) as { readonly ok: boolean; readonly code?: string; readonly reason?: string }
    expect(sanitizedFollow).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(sanitizedFollow.reason).not.toContain('sk-follow-leak')
    expect(sanitizedFollow.reason).not.toContain('secret.invalid')

    expect(
      (await setSessionExecutor('root-a', { provider: 'prov-a', model: '', effort: '' })).status,
    ).toBe(422)
    expect(
      (
        await setSessionExecutor('root-a', {
          provider: 'prov-a',
          model: 'model-a',
          effort: 'ultra',
        })
      ).status,
    ).toBe(422)

    expect(
      (await setSessionExecutor('root-a', { provider: 'prov-a', model: 'model-a', effort: '' }))
        .status,
    ).toBe(200)
    listModels.mockRejectedValueOnce(new Error('https://secret.invalid/token=sk-list-leak'))
    const sanitizedFixed = (await exec(rootA, {
      action: 'add',
      name: 'fixed-leak',
      brief: 'sanitize listModels error',
    })) as { readonly ok: boolean; readonly code?: string; readonly reason?: string }
    expect(sanitizedFixed).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(sanitizedFixed.reason).not.toContain('sk-list-leak')
    expect(sanitizedFixed.reason).not.toContain('secret.invalid')

    ctx.provide('subagentModelSelection', {
      allowedRoutes: () => [{ provider: 'prov-b', model: 'model-b' }],
    })
    rootA.agent.model.select({ provider: 'prov-a', model: 'model-a' })
    const disallowedCur = (await exec(rootA, {
      action: 'add',
      name: 'disallowed-cur',
      brief: 'disallowed',
    })) as { readonly ok: boolean; readonly code?: string; readonly reason?: string }
    expect(disallowedCur).toMatchObject({ ok: false, code: 'invalid_request' })
    expect(disallowedCur.reason).toMatch(/\/swarmit settings/)

    expect(streamRequests.length).toBeGreaterThan(0)
    for (const req of streamRequests) {
      const handle = mock.agents.get(req.sessionId!)!
      const header = [...handle.events].reverse().find((ev) => String(ev.type) === 'request/header')
        ?.data as { readonly header?: { readonly config?: Record<string, unknown> } } | undefined
      expect(header?.header?.config).toEqual({
        provider: req.provider,
        model: req.model,
        ...(req.reasoningEffort !== undefined ? { reasoningEffort: req.reasoningEffort } : {}),
      })
    }
  })

  it('starts a fresh helper of a forked parent without runtime-owner failure and enforces Verifier confinement with missing sandboxPolicy', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-fork-helper-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    registerCatalogAdapter(ctx)
    const streamRequests: Array<{
      readonly sessionId?: string
      readonly provider: string
      readonly model: string
      readonly reasoningEffort?: string
    }> = []
    const mock = makeHarness(ctx, root, {
      streamRequests,
      seededParentThrowsRootOf: true,
      hasSandboxPolicy: false,
      denyRunCodeRestrict: true,
    })
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      defaultWorkspaceMode: 'inherit',
      maxLiveWorkers: 8,
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)

    const lead = mock.makeAgent('lead', {
      provider: 'prov-a',
      model: 'model-a',
      reasoningEffort: ReasoningEffortId('high'),
    })
    lead.agent.session.append('request/header', {
      header: {
        config: {
          provider: 'prov-a',
          model: 'model-a',
          reasoningEffort: ReasoningEffortId('high'),
        },
      },
      reason: 'initial',
    })
    lead.agent.session.append('turn/start', { turn: 1 })
    lead.agent.session.append(
      'user/message',
      createUserMessage({ content: [{ type: 'text', text: 'seed' }], source: { kind: 'user' } }),
      { surfaceOp: 'append' },
    )
    lead.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const signal = new AbortController().signal
    await mock.commands.get('swarmit')!.handler({
      commandId: CommandId('fork-start'),
      agent: lead.agent,
      rawInput: 'fork helper test',
      signal,
      attachments: [],
    } as CommandInvocation)
    const exec = (handle: FakeAgentHandle, input: Record<string, unknown>) =>
      handle.tools.get('swarm')!.execute(input, {
        agent: handle.agent,
        signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)

    expect(
      await exec(lead, {
        action: 'add',
        name: 'forked-parent',
        fork: 'coordinator',
        brief: 'parent',
      }),
    ).toMatchObject({ ok: true })
    const forkedCreate = mock.creates.at(-1)!
    expect(forkedCreate.isSeeded).toBe(true)
    const forkedParent = mock.agents.get(forkedCreate.sessionId)!

    const helperRes = await exec(forkedParent, {
      action: 'add',
      name: 'fresh-helper',
      brief: 'run fresh helper',
    })
    expect(helperRes).toMatchObject({ ok: true })
    const helperCreate = mock.creates.at(-1)!
    expect(helperCreate.isSeeded).toBe(false)
    expect(helperCreate.seedLength).toBe(0)
    expect(mock.agents.get(helperCreate.sessionId)?.modelSelections).toEqual([
      { provider: 'prov-a', model: 'model-a', reasoningEffort: 'high' },
    ])
    expect(streamRequests.some((r) => r.sessionId === helperCreate.sessionId)).toBe(true)

    const verifierRes = await exec(lead, {
      action: 'add',
      name: 'qa-verifier',
      role: 'verifier',
      brief: 'check unverified',
    })
    expect(verifierRes).toMatchObject({ ok: true })
    const verifierBoard = ctx.agySwarm.getSwarm('lead')!.board
    expect(verifierBoard.member('qa-verifier')?.confinement).toBe('unverified')
    const verifierAgent = mock.agents.get(mock.activations.at(-1)!.childId!)!
    expect(verifierAgent.restrictions.flatMap((r) => r.deny ?? [])).not.toContain('run_code')
    expect(verifierAgent.guards[0]?.({ tool: 'run_code' })).toMatch(/denied/i)
    expect(() =>
      verifierAgent.agent.ctx.tools.register({
        name: 'run_code',
        description: 'reserved',
        parameters: {},
        execute: async () => 'nope',
      } as unknown as ToolDefinition),
    ).toThrow(/reserved/)

    const execTool = (handle: FakeAgentHandle, toolName: string, input: Record<string, unknown>) =>
      handle.tools.get(toolName)!.execute(input, {
        agent: handle.agent,
        signal,
        concludeTurn: () => undefined,
      } as unknown as ToolRunContext)

    await execTool(lead, 'swarm_thread', {
      action: 'create',
      id: 'th-conf',
      title: 'Conf',
    })
    await execTool(lead, 'swarm_task', {
      action: 'create',
      task_id: 't-conf',
      thread_id: 'th-conf',
      title: 'Review',
      owner: 'fresh-helper',
      reviewer_id: 'qa-verifier',
      acceptance: 'check',
      review_policy: 'independent',
    })
    const helperAgent = mock.agents.get(helperCreate.sessionId)!
    const subRes = (await execTool(helperAgent, 'swarm_task', {
      action: 'submit',
      task_id: 't-conf',
      expected_revision: 1,
      summary: 'done',
      evidence: [{ seq: verifierBoard.head, label: 'echo ok' }],
    })) as { readonly submission?: { readonly id: string } }
    await expect(
      execTool(verifierAgent, 'swarm_task', {
        action: 'verdict',
        task_id: 't-conf',
        submission_id: subRes.submission!.id,
        decision: 'accepted',
        expected_revision: 2,
        assignment_version: 1,
        reason: 'ok',
      }),
    ).rejects.toThrow(/verifier confinement unverified/)
  })

  it('confirms verified read-only Verifier confinement with sandboxPolicy and blocks unauthorized switch on paused peer', async () => {
    const root = mkdtempSync(join(tmpdir(), 'swarmbeat-verified-conf-'))
    dirs.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(LlmRuntime)
    registerCatalogAdapter(ctx)
    const mock = makeHarness(ctx, root, {
      hasSandboxPolicy: true,
      defaultSandboxMode: 'workspace-write',
      denyRunCodeRestrict: true,
    })
    await ctx.plugin(hostPlugin, {
      enabled: true,
      dataDir: join(root, 'data'),
      defaultWorkspaceMode: 'inherit',
      maxLiveWorkers: 8,
    })
    await ctx.plugin(toolsPlugin)
    await ctx.plugin(commandsPlugin)
    const lead = mock.makeAgent('lead-v', {
      provider: 'prov-a',
      model: 'model-a',
      reasoningEffort: ReasoningEffortId('high'),
    })
    const signal = new AbortController().signal
    await mock.commands.get('swarmit')!.handler({
      commandId: CommandId('v-start'),
      agent: lead.agent,
      rawInput: 'verify confinement',
      signal,
      attachments: [],
    } as CommandInvocation)
    const exec = (handle: FakeAgentHandle, input: Record<string, unknown>) =>
      handle.tools.get('swarm')!.execute(input, {
        agent: handle.agent,
        signal,
        concludeTurn: vi.fn(),
      } as unknown as ToolRunContext)

    expect(
      await exec(lead, { action: 'add', name: 'qa-ok', role: 'verifier', brief: 'verify' }),
    ).toMatchObject({ ok: true })
    const board = ctx.agySwarm.getSwarm('lead-v')!.board
    expect(board.member('qa-ok')?.confinement).toBe('verified')

    expect(await exec(lead, { action: 'add', name: 'w1', brief: 'one' })).toMatchObject({
      ok: true,
    })
    expect(await exec(lead, { action: 'add', name: 'w2', brief: 'two' })).toMatchObject({
      ok: true,
    })
    const w1 = mock.agents.get(mock.activations.at(-2)!.childId!)!
    board.transitionMember('w2', { type: 'park', since: Date.now(), mentionsOnly: false })
    board.transitionMember('w2', { type: 'pause_quota', waitSince: Date.now() })
    await expect(
      exec(w1, { action: 'model', name: 'w2', provider: 'prov-b', model: 'model-b' }),
    ).rejects.toThrow(/cannot switch/)
  })
})
