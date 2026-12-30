import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  SessionLogOffset,
  SessionSeq,
  TOOL_NOT_STARTED,
  type Session,
  type SessionEvent,
  type SessionHeaderMeta,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DshAgentAdapter,
  type DshAdapterRuntime,
  type DshCreateMemberSessionInput,
  type DshMemberSeedInput,
} from '@host/adapter'
import type {
  DshAllowedExecHost,
  DshSessionDataCreateOptions,
  DshWritableSessionData,
  DshWorkingDirectoryHost,
} from '@host/adapter/dsh-04'
import { createDsh04RuntimeProvider } from '@fixtures/dsh-runtime'
import { SwarmAddCodedError, type CreateMemberSpec } from '@host/swarm'
import type { SwarmMemberRecord, WorkspaceDescriptor } from '@shared'

type RequestFinishListener = (
  payload: {
    readonly agent: Agent
    readonly turn: number
    readonly step: number
    readonly reason: { readonly kind: string; readonly failure?: unknown }
    readonly signal: AbortSignal
  },
  next: () => Promise<unknown>,
) => Promise<unknown>

type SessionEventListener = (
  session: Session,
  event: { readonly type: string; readonly data: unknown },
) => void

interface MinimalAgentHarness {
  readonly agent: Agent
  readonly requestFinishListeners: RequestFinishListener[]
  readonly requestErrorListeners: unknown[]
  readonly sessionEventListeners: SessionEventListener[]
}

function createMinimal04Agent(id: string, cwd: string): MinimalAgentHarness {
  const events: SessionEvent[] = []
  const header = buildSessionHeader(id as SessionId, { cwd })
  const requestFinishListeners: RequestFinishListener[] = []
  const requestErrorListeners: unknown[] = []
  const sessionEventListeners: SessionEventListener[] = []
  let currentSelection: ModelSelection = { provider: 'mock', model: 'mock-fast' }

  const session = {
    id: id as SessionId,
    header,
    inheritedEventCount: SessionLogOffset(0),
    get seq() {
      return SessionLogOffset(events.length)
    },
    snapshotEvents: () => Object.freeze([...events]),
    eventAt: (seq: SessionSeq) => events[Number(seq)],
    append: (type: string, data: unknown) => {
      const next = {
        type,
        seq: events.length,
        time: Date.now(),
        data,
      } as unknown as SessionEvent
      events.push(next)
      return next.seq
    },
  } as unknown as Session

  const removeFrom = <T>(list: T[], item: T) => {
    const idx = list.indexOf(item)
    if (idx >= 0) list.splice(idx, 1)
  }

  const agentCtx = {
    on: (event: string, listener: (...args: never[]) => unknown) => {
      if (event === 'agent/request-finish') {
        const typed = listener as RequestFinishListener
        requestFinishListeners.push(typed)
        return () => removeFrom(requestFinishListeners, typed)
      }
      if (event === 'agent/request-error') {
        requestErrorListeners.push(listener)
        return () => removeFrom(requestErrorListeners, listener)
      }
      if (event === 'session/event') {
        const typed = listener as SessionEventListener
        sessionEventListeners.push(typed)
        return () => removeFrom(sessionEventListeners, typed)
      }
      return () => undefined
    },
    tools: {
      register: () => () => undefined,
      restrict: () => () => undefined,
    },
    systemPrompt: {
      getSectionOrder: () => 600,
      section: () => () => undefined,
    },
  }

  const agent = {
    id: id as SessionId,
    status: 'idle' as const,
    session,
    options: { provider: 'mock', model: 'mock-fast' },
    ctx: agentCtx as unknown as Context,
    model: {
      current: () => currentSelection,
      select: (selection: Readonly<ModelSelection>) => {
        currentSelection = { ...selection }
      },
    },
    inbox: {
      clear: () => undefined,
    },
    cancel: vi.fn(),
    whenIdle: async () => undefined,
    followup: () => undefined,
    steer: () => undefined,
    inject: () => undefined,
  } as unknown as Agent

  return { agent, requestFinishListeners, requestErrorListeners, sessionEventListeners }
}

function makeMemberRecord(overrides: Partial<SwarmMemberRecord> = {}): SwarmMemberRecord {
  const now = new Date().toISOString()
  return {
    name: 'coordinator',
    conversation_id: 'root-04-req',
    dsh_session_id: 'root-04-req',
    model: 'mock-fast',
    role: 'coordinator',
    wake_mode: 'mentions',
    wait_since: 0,
    last_read_seq: 0,
    last_nudged_seq: 0,
    last_park_blocked_seq: 0,
    killed: false,
    added_by: null,
    channels: [],
    desired_state: 'idle',
    desired_model: 'mock-fast',
    applied_model: 'mock-fast',
    phase: 'waiting',
    status: 'working',
    paused: false,
    finished: false,
    fork_of: null,
    workspace: null,
    boardToolsUnlocked: true,
    step_count: 0,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

describe('DSH 0.4 runtime provider', () => {
  function bindRequestHooks(isFinished: () => boolean) {
    const ctx = new Context()
    const root = createMinimal04Agent('root-04-req', '/fake/repo')
    const onTurnError = vi.fn(async () => undefined)
    const onTurnAborted = vi.fn()
    const onTurnEnd = vi.fn()
    const coordinator = makeMemberRecord()

    const runtime: DshAdapterRuntime = {
      isFinished,
      resolveMember: (name) => (name === 'coordinator' ? coordinator : null),
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError,
      onTurnAborted,
      onTurnEnd,
      executeTool: async () => {
        throw new Error('unused')
      },
    }

    const provider = createDsh04RuntimeProvider()
    expect(provider.line).toBe('0.4')

    const adapter = new DshAgentAdapter(ctx, root.agent, { provider })
    adapter.bindRuntime(runtime, { awaitInitialCoordinatorTurnStart: true })

    expect(root.requestErrorListeners).toHaveLength(0)
    expect(root.requestFinishListeners).toHaveLength(1)
    const listener = root.requestFinishListeners[0]!
    const signal = new AbortController().signal

    return { adapter, root, listener, signal, onTurnError, onTurnAborted, onTurnEnd }
  }

  it('reports repeated quota failures and turn end only once for the same turn', async () => {
    const { adapter, root, listener, signal, onTurnError, onTurnEnd } = bindRequestHooks(
      () => false,
    )
    try {
      const turn = 2
      const failure = { code: 'QUOTA', message: 'limit reached' }
      const next = vi.fn(async () => ({ kind: 'retry' }))
      const event = { agent: root.agent, turn, step: 1, reason: { kind: 'error', failure }, signal }
      for (const notify of root.sessionEventListeners)
        notify(root.agent.session, { type: 'turn/start', data: { turn } })
      await expect(listener(event, next)).resolves.toBeUndefined()
      await expect(listener(event, next)).resolves.toBeUndefined()
      expect(next).not.toHaveBeenCalled()
      expect(onTurnError).toHaveBeenCalledOnce()
      for (const notify of root.sessionEventListeners)
        notify(root.agent.session, {
          type: 'turn/end',
          data: { turn, reason: { kind: 'error', error: failure } },
        })
      expect(onTurnEnd).toHaveBeenCalledWith('coordinator', turn, false)
      expect(onTurnError).toHaveBeenCalledOnce()
    } finally {
      adapter.dispose()
    }
  })

  it('translates 0.4 agent/request-finish failures while delegating successes, cancellations, retry actions, initial-turn, post-finish isolation, single-consume quota, and disposal (EXP-9)', async () => {
    let finished = false
    const { adapter, root, listener, signal, onTurnError, onTurnAborted } = bindRequestHooks(
      () => finished,
    )
    const initialNext = vi.fn(async () => ({ kind: 'retry', beforeResend: async () => undefined }))
    const initialResult = await listener(
      {
        agent: root.agent,
        turn: 1,
        step: 1,
        reason: { kind: 'error', failure: { code: 'QUOTA', message: 'limit reached' } },
        signal,
      },
      initialNext,
    )
    expect(initialNext).toHaveBeenCalledTimes(1)
    expect(initialResult).toMatchObject({ kind: 'retry' })
    expect(onTurnError).not.toHaveBeenCalled()

    for (const evListener of root.sessionEventListeners) {
      evListener(root.agent.session, { type: 'turn/start', data: { turn: 2 } })
    }

    for (const reason of [
      { kind: 'stop' },
      { kind: 'tool-calls' },
      { kind: 'max-tokens' },
      { kind: 'aborted' },
      { kind: 'aborted', failure: { code: 'ABORTED', message: 'user cancelled' } },
      { kind: 'error', failure: { code: 'INTERNAL', message: 'transient backend failure' } },
    ]) {
      const retryAction = { kind: 'retry', beforeResend: async () => undefined }
      const next = vi.fn(async () => retryAction)
      const outcome = await listener({ agent: root.agent, turn: 2, step: 1, reason, signal }, next)
      expect(next).toHaveBeenCalledTimes(1)
      expect(outcome).toBe(retryAction)
    }
    expect(onTurnError).not.toHaveBeenCalled()

    const quotaNext = vi.fn(async () => ({ kind: 'retry' }))
    const quotaOutcome = await listener(
      {
        agent: root.agent,
        turn: 2,
        step: 1,
        reason: { kind: 'error', failure: { code: 'QUOTA', message: 'limit hit' } },
        signal,
      },
      quotaNext,
    )
    expect(quotaOutcome).toBeUndefined()
    expect(quotaNext).not.toHaveBeenCalled()
    expect(onTurnError).toHaveBeenCalledTimes(1)

    for (const evListener of root.sessionEventListeners) {
      evListener(root.agent.session, {
        type: 'turn/end',
        data: {
          turn: 2,
          reason: { kind: 'error', error: { code: 'QUOTA', message: 'limit hit' } },
        },
      })
    }
    expect(onTurnError).toHaveBeenCalledTimes(1)

    for (const evListener of root.sessionEventListeners) {
      evListener(root.agent.session, { type: 'turn/start', data: { turn: 3 } })
    }
    const abortedQuotaNext = vi.fn(async () => ({ kind: 'retry' }))
    const abortedQuotaOutcome = await listener(
      {
        agent: root.agent,
        turn: 3,
        step: 1,
        reason: { kind: 'aborted', failure: { code: 'QUOTA', message: 'aborted on quota' } },
        signal,
      },
      abortedQuotaNext,
    )
    expect(abortedQuotaOutcome).toBeUndefined()
    expect(abortedQuotaNext).not.toHaveBeenCalled()
    expect(onTurnError).toHaveBeenCalledTimes(2)

    for (const evListener of root.sessionEventListeners) {
      evListener(root.agent.session, {
        type: 'turn/end',
        data: { turn: 3, reason: { kind: 'aborted' } },
      })
    }
    expect(onTurnError).toHaveBeenCalledTimes(2)
    expect(onTurnAborted).not.toHaveBeenCalled()

    finished = true
    for (const evListener of root.sessionEventListeners) {
      evListener(root.agent.session, { type: 'turn/start', data: { turn: 4 } })
    }
    const postFinishNext = vi.fn(async () => ({ kind: 'retry' }))
    const postFinishOutcome = await listener(
      {
        agent: root.agent,
        turn: 4,
        step: 1,
        reason: { kind: 'error', failure: { code: 'QUOTA', message: 'post-finish' } },
        signal,
      },
      postFinishNext,
    )
    expect(postFinishNext).toHaveBeenCalledTimes(1)
    expect(postFinishOutcome).toEqual({ kind: 'retry' })
    expect(onTurnError).toHaveBeenCalledTimes(2)

    adapter.dispose()
    expect(root.requestFinishListeners).toHaveLength(0)
  })
})

function createScratchDir(prefix: string): string {
  const scratchParent = resolve(process.cwd(), '.scratch')
  mkdirSync(scratchParent, { recursive: true })
  return realpathSync.native(mkdtempSync(join(scratchParent, prefix)))
}

function makeOrdinarySeed(sourceSessionId: string): DshMemberSeedInput {
  const events: SessionEvent[] = [
    { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
    {
      type: 'step/start',
      seq: SessionSeq(1),
      time: 1_700_000_000_001,
      data: { turn: 1, step: 1 },
    },
    {
      type: 'user/message',
      seq: SessionSeq(2),
      time: 1_700_000_000_002,
      data: createUserMessage({
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'user' },
      }),
      surfaceOp: 'append',
    },
    {
      type: 'assistant/message',
      seq: SessionSeq(3),
      time: 1_700_000_000_003,
      data: {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: 'done' }],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      surfaceOp: 'append',
    },
    { type: 'step/end', seq: SessionSeq(4), time: 1_700_000_000_004, data: { turn: 1, step: 1 } },
    {
      type: 'turn/end',
      seq: SessionSeq(5),
      time: 1_700_000_000_005,
      data: { turn: 1, reason: { kind: 'completed' } },
    },
  ]
  return {
    sourceName: 'coordinator',
    sourceSessionId,
    events,
    inheritedEventCount: events.length,
    parentEndSeq: events.length,
    repaired: false,
  }
}

function makeRepairedSeed(sourceSessionId: string): DshMemberSeedInput {
  const callId = 'call-interrupted' as ToolCallId
  const events: SessionEvent[] = [
    { type: 'turn/start', seq: SessionSeq(0), time: 1_700_000_000_000, data: { turn: 1 } },
    {
      type: 'step/start',
      seq: SessionSeq(1),
      time: 1_700_000_000_001,
      data: { turn: 1, step: 1 },
    },
    {
      type: 'user/message',
      seq: SessionSeq(2),
      time: 1_700_000_000_002,
      data: createUserMessage({
        content: [{ type: 'text', text: 'run tool' }],
        source: { kind: 'user' },
      }),
      surfaceOp: 'append',
    },
    {
      type: 'assistant/message',
      seq: SessionSeq(3),
      time: 1_700_000_000_003,
      data: {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [
            { type: 'text', text: 'running' },
            { type: 'tool-call', id: callId, name: 'read', arguments: '{"path":"a.ts"}' },
          ],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      surfaceOp: 'append',
    },
    {
      type: 'tool/call',
      seq: SessionSeq(4),
      time: 1_700_000_000_004,
      data: { turn: 1, step: 1, callId, name: 'read', arguments: '{"path":"a.ts"}' },
    },
    {
      type: 'tool/result',
      seq: SessionSeq(5),
      time: 1_700_000_000_005,
      data: {
        turn: 1,
        step: 1,
        message: {
          id: 'interrupted-tool-result-1',
          role: 'tool',
          toolCallId: callId,
          toolName: 'read',
          isError: true,
          content: [{ type: 'text', text: 'not started' }],
          time: 1_700_000_000_005,
        },
        error: { code: TOOL_NOT_STARTED, message: 'not started' },
      },
      surfaceOp: 'append',
    } as unknown as SessionEvent,
    { type: 'step/end', seq: SessionSeq(6), time: 1_700_000_000_006, data: { turn: 1, step: 1 } },
    {
      type: 'turn/end',
      seq: SessionSeq(7),
      time: 1_700_000_000_007,
      data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
    },
  ]
  return {
    sourceName: 'coordinator',
    sourceSessionId,
    events,
    inheritedEventCount: events.length,
    parentEndSeq: 5,
    repaired: true,
  }
}

interface Strict04HostHarness {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly agents: Map<string, Agent>
  readonly sessionDataCreates: Array<{
    readonly id: SessionId
    readonly meta: SessionHeaderMeta | undefined
    readonly options: DshSessionDataCreateOptions | undefined
    readonly data: DshWritableSessionData & { closeCalls: number; readonly events: SessionEvent[] }
  }>
  readonly createCalls: Array<Record<string, unknown>>
  readonly createFromDataCalls: Array<{
    readonly data: DshWritableSessionData
    readonly options: Record<string, unknown> | undefined
  }>
  readonly wdSetCalls: Array<{
    readonly sessionId: string
    readonly path: string
    readonly signal: AbortSignal | undefined
    readonly host: DshWorkingDirectoryHost | null | undefined
    readonly hostExplicitlyPassed: boolean
  }>
  readonly activations: Array<Record<string, unknown>>
  readonly allowedHostsBySession: Map<string, readonly DshAllowedExecHost[]>
  readonly wdHostBySession: Map<string, DshWorkingDirectoryHost | undefined>
  readonly cwdBySession: Map<string, string>
  readonly inboxClearedSessions: Set<string>
  readonly setSandboxMode: (sessionId: string, mode: string) => void
  readonly setExtraRoots: (sessionId: string, roots: readonly string[]) => void
}

function createStrict04Host(options: {
  readonly repoDir: string
  readonly omitSubagents?: boolean
  readonly omitCreateFromData?: boolean
  readonly onSessionDataCreated?: (
    data: DshWritableSessionData & { closeCalls: number },
    signal?: AbortSignal,
  ) => void
  readonly failCreateFromData?: Error
  readonly defaultSandboxMode?: string
}): Strict04HostHarness {
  const ctx = new Context()
  const agents = new Map<string, Agent>()
  const sessionDataCreates: Strict04HostHarness['sessionDataCreates'] = []
  const createCalls: Strict04HostHarness['createCalls'] = []
  const createFromDataCalls: Strict04HostHarness['createFromDataCalls'] = []
  const wdSetCalls: Strict04HostHarness['wdSetCalls'] = []
  const activations: Strict04HostHarness['activations'] = []
  const allowedHostsBySession = new Map<string, readonly DshAllowedExecHost[]>()
  const wdHostBySession = new Map<string, DshWorkingDirectoryHost | undefined>()
  const cwdBySession = new Map<string, string>()
  const sandboxModeBySession = new Map<string, string>()
  const registeredRootsBySession = new Map<string, Map<symbol, string>>()
  const envRootsBySession = new Map<string, readonly string[]>()
  const inboxClearedSessions = new Set<string>()
  const createdListeners: Array<(payload: { readonly agent: Agent }) => Promise<void> | void> = []

  const originalOn = ctx.on.bind(ctx)
  ctx.on = ((event: string, listener: (...args: never[]) => unknown) => {
    if (event === 'agent/created') {
      const typed = listener as (payload: { readonly agent: Agent }) => Promise<void> | void
      createdListeners.push(typed)
      return () => {
        const idx = createdListeners.indexOf(typed)
        if (idx >= 0) createdListeners.splice(idx, 1)
      }
    }
    return originalOn(event as never, listener as never)
  }) as typeof ctx.on

  const makeAgent = (
    id: SessionId,
    meta: SessionHeaderMeta | undefined,
    initialEvents: readonly SessionEvent[] = [],
  ): Agent => {
    const events: SessionEvent[] = [...initialEvents]
    const header = buildSessionHeader(id, meta)
    let currentSelection: ModelSelection = { provider: 'mock', model: 'mock-fast' }
    if (header.cwd !== undefined && !cwdBySession.has(id)) {
      cwdBySession.set(id, header.cwd)
    }
    for (const ev of events) {
      if ((ev.type as string) === 'workspace-root/change') {
        const data = ev.data as unknown as {
          readonly cwd?: string
          readonly host?: DshWorkingDirectoryHost
        }
        if (typeof data.cwd === 'string') cwdBySession.set(id, data.cwd)
        wdHostBySession.set(id, data.host)
      }
    }
    const session = {
      id,
      header,
      inheritedEventCount: SessionLogOffset(initialEvents.length),
      get seq() {
        return SessionLogOffset(events.length)
      },
      snapshotEvents: () => Object.freeze([...events]),
      eventAt: (seq: SessionSeq) => events[Number(seq)],
      append: (type: string, data: unknown) => {
        const ev = { type, seq: events.length, time: Date.now(), data } as unknown as SessionEvent
        events.push(ev)
        if (type === 'sandbox/mode') {
          const mode = (data as { readonly mode?: string }).mode
          if (typeof mode === 'string') sandboxModeBySession.set(id, mode)
        }
        return ev.seq
      },
    } as unknown as Session

    const agentCtx = {
      get: (key: string): unknown => ctx.get(key) as unknown,
      reflect: { get: (key: string): unknown => ctx.reflect.get(key) as unknown },
      on: ctx.on.bind(ctx),
      tools: { register: () => () => undefined, restrict: () => () => undefined },
      systemPrompt: { getSectionOrder: () => 600, section: () => () => undefined },
    }
    const agent = {
      id,
      status: 'idle' as const,
      session,
      options: { provider: 'mock', model: 'mock-fast' },
      ctx: agentCtx as unknown as Context,
      model: {
        current: () => currentSelection,
        select: (selection: Readonly<ModelSelection>) => {
          currentSelection = { ...selection }
        },
      },
      inbox: {
        hasPending: initialEvents.length > 0,
        clear: () => {
          inboxClearedSessions.add(id)
          ;(agent.inbox as unknown as { hasPending: boolean }).hasPending = false
        },
      },
      cancel: vi.fn(),
      whenIdle: async () => undefined,
      followup: () => undefined,
      steer: () => undefined,
      inject: () => undefined,
    } as unknown as Agent
    return agent
  }

  ctx.provide('workingDirectory', {
    get: (session: Session) =>
      cwdBySession.get(session.id) ?? session.header.cwd ?? options.repoDir,
    host: (session: Session) => wdHostBySession.get(session.id),
    set: async (
      target: Agent,
      path: string,
      signal?: AbortSignal,
      ...rest: [DshWorkingDirectoryHost | null] | []
    ) => {
      const hostExplicitlyPassed = rest.length > 0
      const host = hostExplicitlyPassed ? rest[0] : undefined
      wdSetCalls.push({
        sessionId: target.id,
        path,
        signal,
        host,
        hostExplicitlyPassed,
      })
      const previous = cwdBySession.get(target.id) ?? target.session.header.cwd ?? options.repoDir
      const moved = previous !== path
      cwdBySession.set(target.id, path)
      if (hostExplicitlyPassed) {
        wdHostBySession.set(target.id, host === null ? undefined : host)
      } else if (moved) {
        wdHostBySession.set(target.id, undefined)
      }
      return path
    },
  })

  ctx.provide('execHostPolicy', {
    currentHost: (session: Session): DshAllowedExecHost => {
      const h = wdHostBySession.get(session.id)
      return h === undefined ? { kind: 'local' } : { kind: 'exec-host', id: h.id, cwd: h.cwd }
    },
    allowedHosts: (session: Session): readonly DshAllowedExecHost[] =>
      allowedHostsBySession.get(session.id) ?? [{ kind: 'local' }],
    setAllowedHosts: (session: Session, hosts: readonly DshAllowedExecHost[]) => {
      allowedHostsBySession.set(session.id, [...hosts])
    },
    canSwitchHosts: (session: Session) => (allowedHostsBySession.get(session.id)?.length ?? 1) > 1,
  })

  ctx.provide('sandboxPolicy', {
    defaultMode: options.defaultSandboxMode ?? 'workspace-write',
    overrideOf: (session: Session) => sandboxModeBySession.get(session.id),
    resolve: (req?: { readonly session?: Session }) => {
      const s = req?.session
      const mode =
        (s !== undefined ? sandboxModeBySession.get(s.id) : undefined) ??
        options.defaultSandboxMode ??
        'workspace-write'
      const workspaceRoot =
        s !== undefined
          ? (cwdBySession.get(s.id) ?? s.header.cwd ?? options.repoDir)
          : options.repoDir
      const extra: string[] = []
      if (s !== undefined) {
        const reg = registeredRootsBySession.get(s.id)
        if (reg !== undefined) extra.push(...reg.values())
        const env = envRootsBySession.get(s.id)
        if (env !== undefined) extra.push(...env)
      }
      return {
        mode,
        workspaceRoot,
        ...(extra.length > 0 ? { additionalWritableRoots: extra } : {}),
      }
    },
    registerWritableRoot: (session: Session, directory: string) => {
      let map = registeredRootsBySession.get(session.id)
      if (map === undefined) {
        map = new Map()
        registeredRootsBySession.set(session.id, map)
      }
      const key = Symbol()
      map.set(key, directory)
      return () => {
        map.delete(key)
      }
    },
  })

  ctx.provide('approval', {
    overrideOf: (session: Session) => {
      const ev = session
        .snapshotEvents()
        .findLast((item) => (item.type as string) === 'approval/policy')
      return (ev?.data as { readonly policy?: string } | undefined)?.policy
    },
  })

  ctx.provide('sessionData', {
    create: async (
      id: SessionId,
      meta?: SessionHeaderMeta,
      createOptions?: DshSessionDataCreateOptions,
    ) => {
      createOptions?.signal?.throwIfAborted()
      const header = buildSessionHeader(id, meta)
      if (
        header.isSeeded &&
        createOptions?.parentSource !== undefined &&
        Number(createOptions.inheritedEventCount) !== Number(createOptions.parentSource.endSeq)
      ) {
        const err = Object.assign(
          new Error(
            `session "${id}": fork inherits ${String(createOptions.inheritedEventCount)} events but shares ${String(createOptions.parentSource.endSeq)} with its parent`,
          ),
          { code: 'SESSION_FORK_INHERITED_COUNT_MISMATCH' },
        )
        throw err
      }
      const events = [...(createOptions?.seed ?? [])]
      const data = {
        header,
        inheritedEventCount: createOptions?.inheritedEventCount ?? SessionLogOffset(0),
        events,
        closeCalls: 0,
        async close() {
          this.closeCalls += 1
        },
      }
      sessionDataCreates.push({ id, meta, options: createOptions, data })
      options.onSessionDataCreated?.(data, createOptions?.signal)
      return data
    },
  })

  const agentService: Record<string, unknown> = {
    get: (id: SessionId) => agents.get(id),
    list: () => [...agents.values()],
    create: async (opts: Record<string, unknown> = {}) => {
      createCalls.push(opts)
      const meta = opts['meta'] as SessionHeaderMeta | undefined
      if (
        meta?.isSeeded === true ||
        opts['parentSource'] !== undefined ||
        opts['inheritedEventCount'] !== undefined ||
        (Array.isArray(opts['seed']) && opts['seed'].length > 0)
      ) {
        throw Object.assign(
          new Error('ctx.agents.create() starts an empty Session. Use ctx.agents.createFromData()'),
          { code: 'AGENT_INVALID_OPTIONS' },
        )
      }
      const id = (opts['sessionId'] as SessionId | undefined) ?? ('generated' as SessionId)
      const agent = makeAgent(id, meta)
      const setup = opts['setup'] as
        ((childCtx: Context, childAgent: Agent) => Promise<void> | void) | undefined
      await setup?.(agent.ctx, agent)
      agents.set(id, agent)
      for (const listener of [...createdListeners]) {
        await listener({ agent })
      }
      return {
        agent,
        dispose: async () => {
          agents.delete(id)
        },
      }
    },
  }

  if (!options.omitCreateFromData) {
    agentService['createFromData'] = async (
      data: DshWritableSessionData & { readonly events?: readonly SessionEvent[] },
      opts?: Record<string, unknown>,
    ) => {
      createFromDataCalls.push({ data, options: opts })
      if (opts !== undefined && 'mode' in opts && opts['mode'] === 'restore') {
        await data.close()
        throw Object.assign(new Error("Replace mode: 'restore' with ctx.agents.resume"), {
          code: 'AGENT_INVALID_OPTIONS',
        })
      }
      if (options.failCreateFromData !== undefined) {
        await data.close()
        throw options.failCreateFromData
      }
      const agent = makeAgent(data.header.id, data.header, data.events ?? [])
      const setup = opts?.['setup'] as
        ((childCtx: Context, childAgent: Agent) => Promise<void> | void) | undefined
      try {
        await setup?.(agent.ctx, agent)
        agents.set(agent.id, agent)
        for (const listener of [...createdListeners]) {
          await listener({ agent })
        }
      } catch (error) {
        agents.delete(agent.id)
        await data.close()
        throw error
      }
      return {
        agent,
        dispose: async () => {
          agents.delete(agent.id)
          await data.close()
        },
      }
    }
  }

  ctx.provide('agents', agentService)

  if (!options.omitSubagents) {
    ctx.provide('subagents', {
      rootOf: (caller: Agent) => caller,
      startActivation: async (spec: Record<string, unknown>) => {
        activations.push(spec)
        const childId = spec['childId'] as SessionId
        const parent = spec['parent'] as Agent
        const cwd = spec['cwd'] as string
        const agent = makeAgent(childId, {
          ...(parent.session.header.cwd !== undefined ? { cwd: parent.session.header.cwd } : {}),
          parentSession: parent.id,
          origin: 'subagent',
          delegationDepth: (parent.session.header.delegationDepth ?? 0) + 1,
        })
        cwdBySession.set(childId, cwd)
        agents.set(childId, agent)
        for (const listener of [...createdListeners]) {
          await listener({ agent })
        }
        return {
          childId,
          name: (spec['name'] as string | undefined) ?? 'agent-1',
          result: new Promise(() => undefined),
          dispose: async () => {
            agents.delete(childId)
          },
        }
      },
    })
  }

  const rootAgent = makeAgent('root-04' as SessionId, { cwd: options.repoDir })
  agents.set(rootAgent.id, rootAgent)

  return {
    ctx,
    rootAgent,
    agents,
    sessionDataCreates,
    createCalls,
    createFromDataCalls,
    wdSetCalls,
    activations,
    allowedHostsBySession,
    wdHostBySession,
    cwdBySession,
    inboxClearedSessions,
    setSandboxMode: (sessionId, mode) => {
      sandboxModeBySession.set(sessionId, mode)
    },
    setExtraRoots: (sessionId, roots) => {
      envRootsBySession.set(sessionId, roots)
    },
  }
}

function makeCreateSpec(
  workspace: WorkspaceDescriptor,
  overrides: Partial<CreateMemberSpec> = {},
): CreateMemberSpec {
  return {
    name: 'worker-a',
    role: 'worker',
    selection: { provider: 'mock', model: 'mock-fast' },
    brief: 'do slice',
    systemPrompt: 'prompt',
    workspace,
    addedBy: 'coordinator',
    forkFrom: null,
    ...overrides,
  }
}

describe('DSH 0.4 member creation, forks, ownership, cancellation, and local Execution Host locking', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  function verifierSession(preset: 'auto' | 'danger-full-access', leaked = false) {
    const repoDir = createScratchDir('dsh04-verifier-')
    dirs.push(repoDir)
    const host = createStrict04Host({ repoDir })
    const { ctx, rootAgent } = host
    host.setSandboxMode(rootAgent.id, 'danger-full-access')
    ctx.provide('permissionPresets', {
      current: (session: Session) => (session === rootAgent.session || leaked ? preset : 'custom'),
    })
    const childId = 'verifier-child' as SessionId
    const create = (seed: DshMemberSeedInput | null = null) =>
      createDsh04RuntimeProvider().createMemberSession({
        ctx,
        rootAgent,
        parentAgent: rootAgent,
        childId,
        dshSubagentName: 'qa',
        spec: makeCreateSpec(
          { kind: 'inherit', path: repoDir, owned: false },
          {
            name: 'qa',
            duty: 'verifier',
            publicRole: 'verifier',
          },
        ),
        seed,
        initialTurnViaSubagent: false,
      })
    return { host, childId, create }
  }

  it('starts a read-only Verifier without copying a dangerous parent preset', async () => {
    const { host, childId, create } = verifierSession('danger-full-access')
    const child = await create()
    try {
      const events = host.agents.get(childId)!.session.snapshotEvents()
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'sandbox/mode',
          data: { mode: 'read-only', source: 'delegation' },
        }),
      )
      expect(events.map((event) => event.type)).not.toContain('permission/preset')
    } finally {
      await child.cleanup()
    }
  })

  it('overrides an inherited auto preset on a seeded Verifier with read-only', async () => {
    const { host, childId, create } = verifierSession('auto')
    const seed = makeOrdinarySeed(host.rootAgent.id)
    const events = [
      {
        type: 'permission/preset',
        seq: SessionSeq(0),
        time: 1_699_999_999_999,
        data: { preset: 'auto' },
      } as unknown as SessionEvent,
      ...seed.events.map((event, index) => ({ ...event, seq: SessionSeq(index + 1) })),
    ]
    const child = await create({
      ...seed,
      events,
      inheritedEventCount: events.length,
      parentEndSeq: events.length,
    })
    try {
      const presets = host.agents
        .get(childId)!
        .session.snapshotEvents()
        .filter((event) => String(event.type) === 'permission/preset')
        .map((event) => event.data)
      expect(presets).toEqual([{ preset: 'auto' }, { preset: 'read-only' }])
    } finally {
      await child.cleanup()
    }
  })

  it.each(['auto', 'danger-full-access'] as const)(
    'disposes a Verifier child that retains the elevated %s preset',
    async (preset) => {
      const { host, childId, create } = verifierSession(preset, true)
      await expect(create()).rejects.toThrow(/inherited elevated permission preset/)
      expect(host.createCalls).toHaveLength(1)
      expect(host.agents.has(childId)).toBe(false)
      expect(host.agents.get(host.rootAgent.id)).toBe(host.rootAgent)
    },
  )

  it('supports cold start through native activation and empty agents.create', async () => {
    const base = createScratchDir('dsh04-slice2-lifecycle-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const wtCold = join(base, 'wt-cold')
    for (const d of [repo, wtCold]) mkdirSync(d, { recursive: true })

    const provider = createDsh04RuntimeProvider()

    const nativeHost = createStrict04Host({ repoDir: repo })
    const coldWs: WorkspaceDescriptor = { kind: 'share', path: wtCold, owned: true }
    const coldSpec = makeCreateSpec(coldWs, { name: 'cold-native' })
    expect(provider.canActivateViaSubagent(nativeHost.ctx, coldSpec, nativeHost.rootAgent)).toBe(
      true,
    )
    const createdNative = await provider.createMemberSession({
      ctx: nativeHost.ctx,
      rootAgent: nativeHost.rootAgent,
      parentAgent: nativeHost.rootAgent,
      childId: 'child-cold-native' as SessionId,
      dshSubagentName: 'cold-native',
      spec: coldSpec,
      seed: null,
      initialTurnViaSubagent: true,
    })
    expect(createdNative.initialTurnDelivered).toBe(true)
    expect(nativeHost.activations).toHaveLength(1)
    expect(nativeHost.createCalls).toHaveLength(0)
    await createdNative.cleanup()

    const emptyHost = createStrict04Host({ repoDir: repo, omitSubagents: true })
    expect(provider.canActivateViaSubagent(emptyHost.ctx, coldSpec, emptyHost.rootAgent)).toBe(
      false,
    )
    const createdEmpty = await provider.createMemberSession({
      ctx: emptyHost.ctx,
      rootAgent: emptyHost.rootAgent,
      parentAgent: emptyHost.rootAgent,
      childId: 'child-cold-empty' as SessionId,
      dshSubagentName: 'cold-empty',
      spec: coldSpec,
      seed: null,
      initialTurnViaSubagent: false,
    })
    expect(emptyHost.createCalls).toHaveLength(1)
    expect(emptyHost.createCalls[0]!['meta']).toMatchObject({
      cwd: repo,
      parentSession: emptyHost.rootAgent.id,
      origin: 'subagent',
      delegationDepth: 1,
    })
    expect('isSeeded' in (emptyHost.createCalls[0]!['meta'] as Record<string, unknown>)).toBe(false)
    expect(emptyHost.createCalls[0]!['seed']).toBeUndefined()
    expect(emptyHost.wdSetCalls[0]).toMatchObject({
      sessionId: 'child-cold-empty',
      path: wtCold,
      host: null,
      hostExplicitlyPassed: true,
    })
    await createdEmpty.cleanup()
  })

  it('distinguishes ordinary and repaired forks by parentSource and inherited event count', async () => {
    const base = createScratchDir('dsh04-fork-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const wtOrd = join(base, 'wt-ord')
    const wtRep = join(base, 'wt-rep')
    for (const d of [repo, wtOrd, wtRep]) mkdirSync(d, { recursive: true })
    const provider = createDsh04RuntimeProvider()
    const emptyHost = createStrict04Host({ repoDir: repo, omitSubagents: true })
    const ordSeed = makeOrdinarySeed(emptyHost.rootAgent.id)
    const ordWs: WorkspaceDescriptor = { kind: 'share', path: wtOrd, owned: true }
    const ordController = new AbortController()
    const createdOrd = await provider.createMemberSession({
      ctx: emptyHost.ctx,
      rootAgent: emptyHost.rootAgent,
      parentAgent: emptyHost.rootAgent,
      childId: 'child-ordinary' as SessionId,
      dshSubagentName: 'ord',
      spec: makeCreateSpec(ordWs, { name: 'ord' }),
      seed: ordSeed,
      initialTurnViaSubagent: false,
      signal: ordController.signal,
    })
    expect(emptyHost.sessionDataCreates).toHaveLength(1)
    expect(emptyHost.sessionDataCreates[0]!.meta).toMatchObject({
      cwd: repo,
      parentSession: emptyHost.rootAgent.id,
      isSeeded: true,
      origin: 'subagent',
      delegationDepth: 1,
    })
    expect(emptyHost.sessionDataCreates[0]!.options).toMatchObject({
      seed: ordSeed.events,
      inheritedEventCount: SessionLogOffset(ordSeed.inheritedEventCount),
      parentSource: {
        sessionId: emptyHost.rootAgent.id,
        endSeq: SessionLogOffset(ordSeed.parentEndSeq),
      },
      signal: ordController.signal,
    })
    expect(emptyHost.createFromDataCalls).toHaveLength(1)
    expect(emptyHost.createFromDataCalls[0]!.options).not.toHaveProperty('mode')
    expect(emptyHost.inboxClearedSessions.has('child-ordinary')).toBe(true)
    await createdOrd.cleanup()

    const repSeed = makeRepairedSeed(emptyHost.rootAgent.id)
    const repWs: WorkspaceDescriptor = { kind: 'share', path: wtRep, owned: true }
    const createdRep = await provider.createMemberSession({
      ctx: emptyHost.ctx,
      rootAgent: emptyHost.rootAgent,
      parentAgent: emptyHost.rootAgent,
      childId: 'child-repaired' as SessionId,
      dshSubagentName: 'rep',
      spec: makeCreateSpec(repWs, { name: 'rep' }),
      seed: repSeed,
      initialTurnViaSubagent: false,
    })
    expect(emptyHost.sessionDataCreates).toHaveLength(2)
    expect(emptyHost.sessionDataCreates[1]!.meta).toMatchObject({
      cwd: repo,
      isSeeded: true,
      origin: 'subagent',
    })
    expect(emptyHost.sessionDataCreates[1]!.options?.parentSource).toBeUndefined()
    expect(emptyHost.sessionDataCreates[1]!.options?.inheritedEventCount).toBe(
      SessionLogOffset(repSeed.inheritedEventCount),
    )
    expect(emptyHost.createFromDataCalls).toHaveLength(2)
    expect(emptyHost.inboxClearedSessions.has('child-repaired')).toBe(true)
    await createdRep.cleanup()
  })

  it('closes writable SessionData on pre-entry failure/cancellation and transfers ownership once agents.createFromData is entered', async () => {
    const base = createScratchDir('dsh04-slice2-ownership-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const wt = join(base, 'wt')
    mkdirSync(repo, { recursive: true })
    mkdirSync(wt, { recursive: true })
    const provider = createDsh04RuntimeProvider()
    const ws: WorkspaceDescriptor = { kind: 'share', path: wt, owned: true }

    const abortController = new AbortController()
    const preAbortHost = createStrict04Host({
      repoDir: repo,
      omitSubagents: true,
      onSessionDataCreated: () => {
        abortController.abort(new Error('cancelled before createFromData'))
      },
    })
    await expect(
      provider.createMemberSession({
        ctx: preAbortHost.ctx,
        rootAgent: preAbortHost.rootAgent,
        parentAgent: preAbortHost.rootAgent,
        childId: 'child-pre-abort' as SessionId,
        dshSubagentName: 'pre-abort',
        spec: makeCreateSpec(ws, { name: 'pre-abort' }),
        seed: makeOrdinarySeed(preAbortHost.rootAgent.id),
        initialTurnViaSubagent: false,
        signal: abortController.signal,
      }),
    ).rejects.toThrow(/cancelled before createFromData/i)
    expect(preAbortHost.sessionDataCreates).toHaveLength(1)
    expect(preAbortHost.sessionDataCreates[0]!.data.closeCalls).toBe(1)
    expect(preAbortHost.createFromDataCalls).toHaveLength(0)

    const missingFnHost = createStrict04Host({
      repoDir: repo,
      omitSubagents: true,
      omitCreateFromData: true,
    })
    await expect(
      provider.createMemberSession({
        ctx: missingFnHost.ctx,
        rootAgent: missingFnHost.rootAgent,
        parentAgent: missingFnHost.rootAgent,
        childId: 'child-no-cfd' as SessionId,
        dshSubagentName: 'no-cfd',
        spec: makeCreateSpec(ws, { name: 'no-cfd' }),
        seed: makeOrdinarySeed(missingFnHost.rootAgent.id),
        initialTurnViaSubagent: false,
      }),
    ).rejects.toThrow(/createFromData/i)
    expect(missingFnHost.sessionDataCreates[0]!.data.closeCalls).toBe(1)

    const postEntryHost = createStrict04Host({
      repoDir: repo,
      omitSubagents: true,
      failCreateFromData: new Error('factory failed after entry'),
    })
    await expect(
      provider.createMemberSession({
        ctx: postEntryHost.ctx,
        rootAgent: postEntryHost.rootAgent,
        parentAgent: postEntryHost.rootAgent,
        childId: 'child-post-entry' as SessionId,
        dshSubagentName: 'post-entry',
        spec: makeCreateSpec(ws, { name: 'post-entry' }),
        seed: makeOrdinarySeed(postEntryHost.rootAgent.id),
        initialTurnViaSubagent: false,
      }),
    ).rejects.toThrow(/factory failed after entry/i)
    expect(postEntryHost.createFromDataCalls).toHaveLength(1)
    expect(postEntryHost.sessionDataCreates[0]!.data.closeCalls).toBe(1)
  })

  it('rejects remote callers synchronously before awaits and locks authorized local children with explicit host=null (EXP-7)', async () => {
    const base = createScratchDir('dsh04-slice2-exechost-')
    dirs.push(base)
    const repo = join(base, 'repo')
    mkdirSync(repo, { recursive: true })
    const provider = createDsh04RuntimeProvider()
    const inheritWs: WorkspaceDescriptor = { kind: 'inherit', path: repo, owned: false }

    const remoteHost = createStrict04Host({ repoDir: repo })
    remoteHost.allowedHostsBySession.set(remoteHost.rootAgent.id, [
      { kind: 'local' },
      { kind: 'exec-host', id: 'remote-1', cwd: '/remote/app' },
    ])
    remoteHost.wdHostBySession.set(remoteHost.rootAgent.id, { id: 'remote-1', cwd: '/remote/app' })
    const beforeActivate = vi.fn(async () => 'brief text')
    const remoteInput: DshCreateMemberSessionInput = {
      ctx: remoteHost.ctx,
      rootAgent: remoteHost.rootAgent,
      parentAgent: remoteHost.rootAgent,
      childId: 'child-remote-reject' as SessionId,
      dshSubagentName: 'remote-reject',
      spec: makeCreateSpec(inheritWs, { name: 'remote-reject', beforeActivate }),
      seed: null,
      initialTurnViaSubagent: true,
    }
    await expect(provider.createMemberSession(remoteInput)).rejects.toThrow(SwarmAddCodedError)
    expect(beforeActivate).not.toHaveBeenCalled()
    expect(remoteHost.activations).toHaveLength(0)

    const localDisallowedHost = createStrict04Host({ repoDir: repo, omitSubagents: true })
    localDisallowedHost.allowedHostsBySession.set(localDisallowedHost.rootAgent.id, [
      { kind: 'exec-host', id: 'remote-only', cwd: '/remote/only' },
    ])
    await expect(
      provider.createMemberSession({
        ctx: localDisallowedHost.ctx,
        rootAgent: localDisallowedHost.rootAgent,
        parentAgent: localDisallowedHost.rootAgent,
        childId: 'child-no-local' as SessionId,
        dshSubagentName: 'no-local',
        spec: makeCreateSpec(inheritWs, { name: 'no-local' }),
        seed: makeOrdinarySeed(localDisallowedHost.rootAgent.id),
        initialTurnViaSubagent: false,
      }),
    ).rejects.toThrow(/local/i)
    expect(localDisallowedHost.sessionDataCreates).toHaveLength(0)

    const samePathHost = createStrict04Host({ repoDir: repo, omitSubagents: true })
    samePathHost.allowedHostsBySession.set(samePathHost.rootAgent.id, [
      { kind: 'local' },
      { kind: 'exec-host', id: 'remote-1', cwd: '/remote/app' },
    ])
    const baseSeed = makeOrdinarySeed(samePathHost.rootAgent.id)
    const seedWithRemoteEvent: DshMemberSeedInput = {
      ...baseSeed,
      events: [
        {
          type: 'workspace-root/change',
          seq: SessionSeq(0),
          time: 1_700_000_000_000,
          data: { cwd: repo, host: { id: 'remote-1', cwd: '/remote/app' } },
        } as unknown as SessionEvent,
        ...baseSeed.events.map((ev, idx) => ({ ...ev, seq: SessionSeq(idx + 1) })),
      ],
      inheritedEventCount: baseSeed.events.length + 1,
      parentEndSeq: baseSeed.events.length + 1,
    }
    const createdLocal = await provider.createMemberSession({
      ctx: samePathHost.ctx,
      rootAgent: samePathHost.rootAgent,
      parentAgent: samePathHost.rootAgent,
      childId: 'child-same-path' as SessionId,
      dshSubagentName: 'same-path',
      spec: makeCreateSpec(inheritWs, { name: 'same-path' }),
      seed: seedWithRemoteEvent,
      initialTurnViaSubagent: false,
    })
    expect(samePathHost.wdSetCalls[0]).toMatchObject({
      sessionId: 'child-same-path',
      path: repo,
      host: null,
      hostExplicitlyPassed: true,
    })
    expect(samePathHost.wdHostBySession.get('child-same-path')).toBeUndefined()
    expect(samePathHost.allowedHostsBySession.get('child-same-path')).toEqual([{ kind: 'local' }])
    expect(existsSync(repo)).toBe(true)
    await createdLocal.cleanup()
  })

  it('rejects isolated branch/share preflight in a multi-directory environment while allowing inherit, single-dir, and missing workspaceRegistry', () => {
    const provider = createDsh04RuntimeProvider()
    expect(typeof provider.checkWorkspacePreflight).toBe('function')

    const root = createMinimal04Agent('root-04-multidir', '/repo/a')
    const helper = createMinimal04Agent('helper-04-multidir', '/repo/a')

    const missingCtx = new Context()
    expect(() =>
      provider.checkWorkspacePreflight!({
        ctx: missingCtx,
        rootAgent: root.agent,
        parentAgent: root.agent,
        workspaceMode: 'branch',
      }),
    ).not.toThrow()

    const createRegistryCtx = (
      resources: readonly { readonly kind: string; readonly path?: string }[],
      accountedSessionId: SessionId | null = root.agent.id,
    ) => {
      const ctx = new Context()
      const envId = 'env-default'
      ctx.provide('workspaceRegistry', {
        environments: {
          get: (id: string) => (id === envId ? { id: envId, resources } : undefined),
        },
        resolveBySession: (sessionId: SessionId) =>
          accountedSessionId !== null && sessionId === accountedSessionId
            ? { defaultEnvironmentId: envId }
            : undefined,
      })
      return ctx
    }

    const singleDirCtx = createRegistryCtx([
      { kind: 'dir', path: '/repo/a' },
      { kind: 'other', path: '/ignored' },
    ])
    for (const workspaceMode of ['branch', 'share', 'inherit'] as const) {
      expect(() =>
        provider.checkWorkspacePreflight!({
          ctx: singleDirCtx,
          rootAgent: root.agent,
          parentAgent: root.agent,
          workspaceMode,
        }),
      ).not.toThrow()
    }

    const unattachedCtx = createRegistryCtx(
      [
        { kind: 'dir', path: '/repo/a' },
        { kind: 'dir', path: '/repo/b' },
      ],
      null,
    )
    expect(() =>
      provider.checkWorkspacePreflight!({
        ctx: unattachedCtx,
        rootAgent: root.agent,
        parentAgent: root.agent,
        workspaceMode: 'branch',
      }),
    ).not.toThrow()

    const multiDirCtx = createRegistryCtx([
      { kind: 'dir', path: '/repo/a' },
      { kind: 'dir', path: '/repo/b' },
      { kind: 'dir', path: '/repo/c' },
    ])

    expect(() =>
      provider.checkWorkspacePreflight!({
        ctx: multiDirCtx,
        rootAgent: root.agent,
        parentAgent: root.agent,
        workspaceMode: 'inherit',
      }),
    ).not.toThrow()

    for (const [parentAgent, workspaceMode] of [
      [root.agent, 'branch'],
      [root.agent, 'share'],
      [helper.agent, 'branch'],
      [helper.agent, 'share'],
    ] as const) {
      let caught: unknown
      try {
        provider.checkWorkspacePreflight!({
          ctx: multiDirCtx,
          rootAgent: root.agent,
          parentAgent,
          workspaceMode,
        })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(SwarmAddCodedError)
      const coded = caught as SwarmAddCodedError
      expect(coded.code).toBe('multi_dir_workspace_unsupported')
      expect(coded.message).toMatch(/3 directories/i)
      expect(coded.message).toMatch(/inherit/i)
      expect(coded.message).toMatch(/single-directory/i)
    }
  })
})
