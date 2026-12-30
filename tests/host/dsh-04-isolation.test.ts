import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  SessionLogOffset,
  SessionSeq,
  type Session,
  type SessionEvent,
  type SessionHeaderMeta,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { DshAgentAdapter, type DshAdapterRuntime } from '@host/adapter'
import type {
  DshAllowedExecHost,
  DshSessionDataCreateOptions,
  DshWritableSessionData,
  DshWorkingDirectoryHost,
} from '@host/adapter/dsh-04'
import { createDsh03RuntimeProvider, createDsh04RuntimeProvider } from '@fixtures/dsh-runtime'
import { SwarmOrchestrator, type CreateMemberSpec } from '@host/swarm'
import { WorkspaceManager } from '@host/workspace'
import type { SwarmMemberRecord, SwarmWorkspaceMode, WorkspaceDescriptor } from '@shared'
import { runCleanGit } from './swarm/scripted/git.ts'

function createRepoScratchDir(prefix: string): string {
  const scratchParent = resolve(process.cwd(), '.scratch')
  mkdirSync(scratchParent, { recursive: true })
  const dir = realpathSync.native(mkdtempSync(join(scratchParent, prefix)))
  const canonTmp = realpathSync.native(tmpdir())
  const relTmp = relative(canonTmp, dir)
  if (relTmp === '' || (!relTmp.startsWith('..') && relTmp !== '..')) {
    throw new Error(`isolation test fixture must live outside os.tmpdir(): ${dir}`)
  }
  const canonSlashTmp = existsSync('/tmp') ? realpathSync.native('/tmp') : '/tmp'
  const relSlashTmp = relative(canonSlashTmp, dir)
  if (relSlashTmp === '' || (!relSlashTmp.startsWith('..') && relSlashTmp !== '..')) {
    throw new Error(`isolation test fixture must live outside /tmp: ${dir}`)
  }
  return dir
}

type PreStepListener = (
  payload: {
    readonly agent: Agent
    readonly messages: UserMessage[]
    readonly turn: number
    readonly step: number
    readonly signal: AbortSignal
    readonly modelSelection: Readonly<ModelSelection>
  },
  next: () => Promise<PreStepDecision>,
) => Promise<PreStepDecision>

type WdAccessListener = (
  request: {
    readonly agent: Agent
    readonly path: string | null
    readonly signal: AbortSignal
    readonly host?: DshWorkingDirectoryHost | null
  },
  next: () => Promise<string>,
) => Promise<string>

interface Isolation04Harness {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly agents: Map<string, Agent>
  readonly preStepListenersBySession?: never
  readonly preStepListenerCount: () => number
  readonly wdAccessListeners: WdAccessListener[]
  readonly createdListeners: Array<
    (payload: {
      readonly agent: Agent
      readonly source: 'startup' | 'resume'
    }) => Promise<void> | void
  >
  readonly resumeCalls: string[]
  readonly sessionDataCreateCalls: number
  readonly agentCreateCalls: number
  readonly createFromDataCalls: number
  readonly registeredWritableRoots: Array<{
    readonly sessionId: string
    readonly directory: string
    disposed: boolean
  }>
  readonly cwdBySession: Map<string, string>
  readonly wdHostBySession: Map<string, DshWorkingDirectoryHost | undefined>
  readonly allowedHostsBySession: Map<string, readonly DshAllowedExecHost[]>
  readonly setSandboxMode: (sessionId: string, mode: string) => void
  readonly ensureWorkingDirectory: (agent: Agent) => Promise<string>
  readonly setWorkingDirectory: (
    agent: Agent,
    path: string,
    host?: DshWorkingDirectoryHost | null,
  ) => Promise<string>
  readonly setWorkingDirectoryHost: (
    agent: Agent,
    host: DshWorkingDirectoryHost | null,
  ) => Promise<void>
  readonly runPreStep: (
    agent: Agent,
    step: number,
    messages?: UserMessage[],
  ) => Promise<PreStepDecision>
  readonly installSessionEnvironment: (envDirs: readonly string[]) => () => void
  readonly seedPersistedSession: (
    id: string,
    meta: SessionHeaderMeta,
    persistedCwd: string,
    events?: readonly SessionEvent[],
  ) => void
}

function createIsolation04Harness(options: {
  readonly repoDir: string
  readonly omitSandboxResolve?: boolean
  readonly omitWorkspaceRootInPolicy?: boolean
}): Isolation04Harness {
  const ctx = new Context()
  const agents = new Map<string, Agent>()
  const preStepListeners: Array<{
    readonly targetSessionId: string | null
    readonly listener: PreStepListener
  }> = []
  const wdAccessListeners: WdAccessListener[] = []
  const createdListeners: Isolation04Harness['createdListeners'] = []
  const resumeCalls: string[] = []
  const registeredWritableRoots: Isolation04Harness['registeredWritableRoots'] = []
  const cwdBySession = new Map<string, string>()
  const wdHostBySession = new Map<string, DshWorkingDirectoryHost | undefined>()
  const allowedHostsBySession = new Map<string, readonly DshAllowedExecHost[]>()
  const sandboxModeBySession = new Map<string, string>()
  const persistedSessions = new Map<
    string,
    {
      readonly meta: SessionHeaderMeta
      readonly cwd: string
      readonly events: readonly SessionEvent[]
    }
  >()
  const counters = { sessionDataCreate: 0, agentCreate: 0, createFromData: 0 }

  const removeFrom = <T>(list: T[], item: T) => {
    const idx = list.indexOf(item)
    if (idx >= 0) list.splice(idx, 1)
  }

  const originalOn = ctx.on.bind(ctx)
  ctx.on = ((event: string, listener: (...args: never[]) => unknown) => {
    if (event === 'agent/created') {
      const typed = listener as Isolation04Harness['createdListeners'][number]
      createdListeners.push(typed)
      return () => removeFrom(createdListeners, typed)
    }
    if (event === 'working-directory/access') {
      const typed = listener as WdAccessListener
      wdAccessListeners.push(typed)
      return () => removeFrom(wdAccessListeners, typed)
    }
    if (event === 'agent/pre-step') {
      const entry = { targetSessionId: null, listener: listener as PreStepListener }
      preStepListeners.push(entry)
      return () => removeFrom(preStepListeners, entry)
    }
    return originalOn(event as never, listener as never)
  }) as typeof ctx.on

  const runWdWaterfall = async (
    request: {
      readonly agent: Agent
      readonly path: string | null
      readonly signal: AbortSignal
      readonly host?: DshWorkingDirectoryHost | null
    },
    terminal: () => Promise<string>,
  ): Promise<string> => {
    const snapshot = [...wdAccessListeners]
    const invoke = (idx: number): Promise<string> => {
      const listener = snapshot[idx]
      if (listener === undefined) return terminal()
      return listener(request, () => invoke(idx + 1))
    }
    return invoke(0)
  }

  const wdService = {
    get: (session: Session) =>
      cwdBySession.get(session.id) ?? session.header.cwd ?? options.repoDir,
    host: (session: Session) => wdHostBySession.get(session.id),
    ensure: (agent: Agent, signal = new AbortController().signal): Promise<string> =>
      runWdWaterfall({ agent, path: null, signal }, async () => {
        const current = wdService.get(agent.session)
        if (existsSync(current)) return current
        const fallback = agent.session.header.cwd ?? options.repoDir
        cwdBySession.set(agent.id, fallback)
        return fallback
      }),
    set: (
      agent: Agent,
      path: string,
      signal = new AbortController().signal,
      ...rest: [DshWorkingDirectoryHost | null] | []
    ): Promise<string> => {
      const hasHost = rest.length > 0
      const host = hasHost ? rest[0] : undefined
      return runWdWaterfall(
        host === undefined ? { agent, path, signal } : { agent, path, signal, host },
        async () => {
          const previous = wdService.get(agent.session)
          const nextPath = resolve(previous, path)
          const moved = previous !== nextPath
          cwdBySession.set(agent.id, nextPath)
          if (hasHost) wdHostBySession.set(agent.id, host === null ? undefined : host)
          else if (moved) wdHostBySession.set(agent.id, undefined)
          return nextPath
        },
      )
    },
    setHost: async (
      agent: Agent,
      host: DshWorkingDirectoryHost | null,
      signal = new AbortController().signal,
    ): Promise<void> => {
      await runWdWaterfall({ agent, path: null, signal, host }, async () => {
        wdHostBySession.set(agent.id, host === null ? undefined : host)
        return wdService.get(agent.session)
      })
    },
  }
  ctx.provide('workingDirectory', wdService)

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

  const sandboxPolicyService: Record<string, unknown> = {
    defaultMode: 'workspace-write',
    overrideOf: (session: Session) => sandboxModeBySession.get(session.id),
    registerWritableRoot: (session: Session, directory: string) => {
      const entry = { sessionId: session.id, directory, disposed: false }
      registeredWritableRoots.push(entry)
      return () => {
        entry.disposed = true
      }
    },
  }
  if (!options.omitSandboxResolve) {
    sandboxPolicyService['resolve'] = (req?: { readonly session?: Session }) => {
      const s = req?.session
      const mode =
        (s !== undefined ? sandboxModeBySession.get(s.id) : undefined) ?? 'workspace-write'
      const workspaceRoot =
        s !== undefined
          ? (cwdBySession.get(s.id) ?? s.header.cwd ?? options.repoDir)
          : options.repoDir
      const activeExtra =
        s === undefined
          ? []
          : registeredWritableRoots
              .filter((item) => !item.disposed && item.sessionId === s.id)
              .map((item) => item.directory)
      return {
        mode,
        ...(options.omitWorkspaceRootInPolicy ? {} : { workspaceRoot }),
        ...(activeExtra.length > 0 ? { additionalWritableRoots: activeExtra } : {}),
      }
    }
  }
  ctx.provide('sandboxPolicy', sandboxPolicyService)

  ctx.provide('approval', {
    overrideOf: (session: Session) => {
      const ev = session
        .snapshotEvents()
        .findLast((item) => (item.type as string) === 'approval/policy')
      return (ev?.data as { readonly policy?: string } | undefined)?.policy
    },
  })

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

    const session = {
      id,
      header,
      inheritedEventCount: SessionLogOffset(initialEvents.length),
      get seq() {
        return SessionLogOffset(events.length)
      },
      snapshotEvents: () => Object.freeze([...events]),
      eventAt: (seq: SessionSeq) => events[Number(seq)],
      append: (type: string, data: unknown, appendOptions?: { readonly surfaceOp?: unknown }) => {
        const ev = {
          type,
          seq: events.length,
          time: Date.now(),
          data,
          ...(appendOptions?.surfaceOp !== undefined ? { surfaceOp: appendOptions.surfaceOp } : {}),
        } as unknown as SessionEvent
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
      on: (event: string, listener: (...args: never[]) => unknown) => {
        if (event === 'agent/pre-step') {
          const entry = { targetSessionId: id, listener: listener as PreStepListener }
          preStepListeners.push(entry)
          return () => removeFrom(preStepListeners, entry)
        }
        return ctx.on(event as never, listener as never)
      },
      tools: { register: () => () => undefined, restrict: () => () => undefined },
      systemPrompt: { getSectionOrder: () => 600, section: () => () => undefined },
    }
    return {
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
      inbox: { clear: () => undefined },
      cancel: vi.fn(),
      whenIdle: async () => undefined,
      followup: () => undefined,
      steer: () => undefined,
      inject: () => undefined,
    } as unknown as Agent
  }

  ctx.provide('sessionData', {
    create: async (
      id: SessionId,
      meta?: SessionHeaderMeta,
      createOptions?: DshSessionDataCreateOptions,
    ) => {
      counters.sessionDataCreate += 1
      createOptions?.signal?.throwIfAborted()
      const header = buildSessionHeader(id, meta)
      const events = [...(createOptions?.seed ?? [])]
      return {
        header,
        inheritedEventCount: createOptions?.inheritedEventCount ?? SessionLogOffset(0),
        events,
        close: async () => undefined,
      }
    },
  })

  ctx.provide('agents', {
    get: (id: SessionId) => agents.get(id),
    list: () => [...agents.values()],
    create: async (opts: Record<string, unknown> = {}) => {
      counters.agentCreate += 1
      const id = (opts['sessionId'] as SessionId | undefined) ?? ('gen' as SessionId)
      const meta = opts['meta'] as SessionHeaderMeta | undefined
      const agent = makeAgent(id, meta)
      const setup = opts['setup'] as
        ((childCtx: Context, childAgent: Agent) => Promise<void> | void) | undefined
      await setup?.(agent.ctx, agent)
      agents.set(id, agent)
      try {
        for (const listener of [...createdListeners]) {
          await listener({ agent, source: 'startup' })
        }
      } catch (error) {
        agents.delete(id)
        throw error
      }
      return {
        agent,
        dispose: async () => {
          agents.delete(id)
        },
      }
    },
    createFromData: async (
      data: DshWritableSessionData & { readonly events?: readonly SessionEvent[] },
      opts?: Record<string, unknown>,
    ) => {
      counters.createFromData += 1
      const agent = makeAgent(data.header.id, data.header, data.events ?? [])
      const setup = opts?.['setup'] as
        ((childCtx: Context, childAgent: Agent) => Promise<void> | void) | undefined
      try {
        await setup?.(agent.ctx, agent)
        agents.set(agent.id, agent)
        for (const listener of [...createdListeners]) {
          await listener({ agent, source: 'startup' })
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
    },
    resume: async (opts: {
      readonly resumeSessionId: SessionId
      readonly setup?: (childCtx: Context, childAgent: Agent) => Promise<void> | void
    }) => {
      resumeCalls.push(opts.resumeSessionId)
      const persisted = persistedSessions.get(opts.resumeSessionId)
      if (persisted === undefined) {
        throw new Error(`persisted session ${opts.resumeSessionId} not found`)
      }
      cwdBySession.set(opts.resumeSessionId, persisted.cwd)
      const agent = makeAgent(opts.resumeSessionId, persisted.meta, persisted.events)
      await opts.setup?.(agent.ctx, agent)
      agents.set(opts.resumeSessionId, agent)
      try {
        for (const listener of [...createdListeners]) {
          await listener({ agent, source: 'resume' })
        }
      } catch (error) {
        agents.delete(opts.resumeSessionId)
        throw error
      }
      return {
        agent,
        dispose: async () => {
          agents.delete(opts.resumeSessionId)
        },
      }
    },
  })

  const rootAgent = makeAgent('root-iso' as SessionId, { cwd: options.repoDir })
  agents.set(rootAgent.id, rootAgent)

  const runPreStep = async (
    agent: Agent,
    step: number,
    messages: UserMessage[] = [
      createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }),
    ],
  ): Promise<PreStepDecision> => {
    const signal = new AbortController().signal
    const modelSelection: ModelSelection = { provider: 'mock', model: 'mock-fast' }
    const combined = preStepListeners
      .filter((entry) => entry.targetSessionId === null || entry.targetSessionId === agent.id)
      .map((entry) => entry.listener)
    const invoke = (idx: number): Promise<PreStepDecision> => {
      const listener = combined[idx]
      if (listener === undefined) {
        return Promise.resolve({ kind: 'enter', messages })
      }
      return listener({ agent, messages, turn: 1, step, signal, modelSelection }, () =>
        invoke(idx + 1),
      )
    }
    return invoke(0)
  }

  const installSessionEnvironment = (envDirs: readonly string[]): (() => void) => {
    const refresh = (agent: Agent, turnStart: boolean) => {
      const hasEnv = agent.session
        .snapshotEvents()
        .some((ev) => (ev.type as string) === 'environment/change')
      if (!hasEnv && !turnStart) return
      if (!hasEnv && turnStart) {
        ;(agent.session as unknown as { append(t: string, d: unknown): void }).append(
          'environment/change',
          { id: 'env-test' },
        )
      }
      const headerCwd = agent.session.header.cwd
      const otherDirs = envDirs.filter((dir) => {
        if (headerCwd === undefined) return true
        try {
          return realpathSync.native(dir) !== realpathSync.native(headerCwd)
        } catch {
          return dir !== headerCwd
        }
      })
      const policy = ctx.get('sandboxPolicy') as
        { readonly registerWritableRoot?: (s: Session, d: string) => () => void } | undefined
      for (const dir of otherDirs) {
        policy?.registerWritableRoot?.(agent.session, dir)
      }
    }
    const d1 = ctx.on(
      'agent/created' as never,
      (({ agent }: { readonly agent: Agent }) => {
        refresh(agent, false)
      }) as never,
    )
    const d2 = ctx.on(
      'agent/pre-step' as never,
      (async (
        { agent, step }: { readonly agent: Agent; readonly step: number },
        next: () => Promise<PreStepDecision>,
      ) => {
        refresh(agent, step === 1)
        return await next()
      }) as never,
    )
    return () => {
      d1()
      d2()
    }
  }

  return {
    ctx,
    rootAgent,
    agents,
    preStepListenerCount: () => preStepListeners.length,
    wdAccessListeners,
    createdListeners,
    resumeCalls,
    get sessionDataCreateCalls() {
      return counters.sessionDataCreate
    },
    get agentCreateCalls() {
      return counters.agentCreate
    },
    get createFromDataCalls() {
      return counters.createFromData
    },
    registeredWritableRoots,
    cwdBySession,
    wdHostBySession,
    allowedHostsBySession,
    setSandboxMode: (sessionId, mode) => sandboxModeBySession.set(sessionId, mode),
    ensureWorkingDirectory: (agent) => wdService.ensure(agent),
    setWorkingDirectory: (agent, path, host) =>
      host === undefined ? wdService.set(agent, path) : wdService.set(agent, path, undefined, host),
    setWorkingDirectoryHost: (agent, host) => wdService.setHost(agent, host),
    runPreStep,
    installSessionEnvironment,
    seedPersistedSession: (id, meta, persistedCwd, events = []) => {
      persistedSessions.set(id, { meta, cwd: persistedCwd, events })
    },
  }
}

function makeClosedTurnEvents(withEnvironmentChange = false): SessionEvent[] {
  const base: SessionEvent[] = []
  if (withEnvironmentChange) {
    base.push({
      type: 'environment/change',
      seq: SessionSeq(0),
      time: 1_700_000_000_000,
      data: { id: 'env-multi' },
    } as unknown as SessionEvent)
  }
  const off = base.length
  base.push(
    { type: 'turn/start', seq: SessionSeq(off), time: 1_700_000_000_001, data: { turn: 1 } },
    {
      type: 'step/start',
      seq: SessionSeq(off + 1),
      time: 1_700_000_000_002,
      data: { turn: 1, step: 1 },
    },
    {
      type: 'user/message',
      seq: SessionSeq(off + 2),
      time: 1_700_000_000_003,
      data: createUserMessage({
        content: [{ type: 'text', text: 'work' }],
        source: { kind: 'user' },
      }),
      surfaceOp: 'append',
    },
    {
      type: 'assistant/message',
      seq: SessionSeq(off + 3),
      time: 1_700_000_000_004,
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
    {
      type: 'step/end',
      seq: SessionSeq(off + 4),
      time: 1_700_000_000_005,
      data: { turn: 1, step: 1 },
    },
    {
      type: 'turn/end',
      seq: SessionSeq(off + 5),
      time: 1_700_000_000_006,
      data: { turn: 1, reason: { kind: 'completed' } },
    },
  )
  return base
}

function makeWorkerRecord(
  name: string,
  sessionId: string,
  workspaces: readonly WorkspaceDescriptor[],
): SwarmMemberRecord {
  const now = new Date().toISOString()
  return {
    name,
    conversation_id: sessionId,
    dsh_session_id: sessionId,
    model: 'mock-fast',
    role: 'worker',
    wake_mode: 'mentions',
    wait_since: 0,
    last_read_seq: 0,
    last_nudged_seq: 0,
    last_park_blocked_seq: 0,
    killed: false,
    added_by: 'coordinator',
    channels: [],
    desired_state: 'idle',
    desired_model: 'mock-fast',
    applied_model: 'mock-fast',
    phase: 'waiting',
    status: 'stopped',
    paused: false,
    finished: false,
    fork_of: null,
    workspace: workspaces[0] ?? null,
    ...(workspaces.length > 1 ? { workspaces } : {}),
    boardToolsUnlocked: true,
    step_count: 0,
    created_at: now,
    updated_at: now,
  }
}

describe('DSH 0.4 isolation boundaries, deleted-worktree guards, load-order immunity, and resume (EXP-1..EXP-8)', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('uses native header.cwd + explicit local workingDirectory.set so single-dir session-environment never leaks repo, and supports multi-workspace owned grants (noting Windows windows-acl file-tool-only scope) (EXP-1, EXP-2)', async () => {
    const base = createRepoScratchDir('dsh04-iso-exp12-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const wt1 = join(base, 'wt1')
    const wt2 = join(base, 'wt2')
    for (const d of [repo, wt1, wt2]) mkdirSync(d, { recursive: true })

    const harness = createIsolation04Harness({ repoDir: repo })
    harness.installSessionEnvironment([repo])
    const provider = createDsh04RuntimeProvider()
    const onTurnError = vi.fn(async () => undefined)
    const runtime: DshAdapterRuntime = {
      resolveMember: () => null,
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError,
      onTurnAborted: () => undefined,
      executeTool: async () => {
        throw new Error('unused')
      },
    }
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })
    try {
      const ws1: WorkspaceDescriptor = { kind: 'share', path: wt1, owned: true }
      const ws2: WorkspaceDescriptor = { kind: 'share', path: wt2, owned: true }
      const spec: CreateMemberSpec = {
        name: 'multi-worker',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'isolated multi-workspace work',
        systemPrompt: 'prompt',
        workspace: ws1,
        workspaces: [ws1, ws2],
        addedBy: 'coordinator',
        forkFrom: null,
      }
      const binding = await adapter.createMember(spec)
      const worker = harness.agents.get(binding.dshSessionId!)!
      expect(worker.session.header.cwd).toBe(repo)
      expect(harness.cwdBySession.get(worker.id)).toBe(wt1)
      expect(harness.wdHostBySession.get(worker.id)).toBeUndefined()

      const preStep = await harness.runPreStep(worker, 1)
      expect(preStep.kind).toBe('enter')
      const policy = (
        harness.ctx.get('sandboxPolicy') as {
          readonly resolve: (r: { readonly session: Session }) => {
            readonly workspaceRoot: string
            readonly additionalWritableRoots?: readonly string[]
          }
        }
      ).resolve({ session: worker.session })
      expect(policy.workspaceRoot).toBe(wt1)
      expect(policy.additionalWritableRoots).toEqual([wt2])
      expect(policy.additionalWritableRoots).not.toContain(repo)
      expect(onTurnError).not.toHaveBeenCalled()
    } finally {
      adapter.dispose()
    }
  })

  it('catches multi-dir session-environment sibling grants post-next() in agent/pre-step AND post-create on Fork under BOTH plugin load orders (EXP-3)', async () => {
    for (const loadOrder of ['swarm-before-env', 'swarm-after-env'] as const) {
      const base = createRepoScratchDir(`dsh04-iso-exp3-${loadOrder}-`)
      dirs.push(base)
      const repo = join(base, 'repo')
      const sibling = join(base, 'sibling')
      const wtCold = join(base, 'wt-cold')
      const wtFork = join(base, 'wt-fork')
      for (const d of [repo, sibling, wtCold, wtFork]) mkdirSync(d, { recursive: true })

      const harness = createIsolation04Harness({ repoDir: repo })
      const provider = createDsh04RuntimeProvider()
      const onTurnError = vi.fn(async () => undefined)
      const runtime: DshAdapterRuntime = {
        resolveMember: () => null,
        assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
        recordLastTurnEnd: () => undefined,
        onTurnStart: () => undefined,
        onTurnStopping: async () => undefined,
        onTurnError,
        onTurnAborted: () => undefined,
        executeTool: async () => {
          throw new Error('unused')
        },
      }

      if (loadOrder === 'swarm-after-env') {
        harness.installSessionEnvironment([repo, sibling])
      }
      const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })

      try {
        const coldBinding = await adapter.createMember({
          name: 'cold-worker',
          role: 'worker',
          selection: { provider: 'mock', model: 'mock-fast' },
          brief: 'cold task',
          systemPrompt: 'prompt',
          workspace: { kind: 'share', path: wtCold, owned: true },
          addedBy: 'coordinator',
          forkFrom: null,
        })
        if (loadOrder === 'swarm-before-env') {
          harness.installSessionEnvironment([repo, sibling])
        }
        const coldWorker = harness.agents.get(coldBinding.dshSessionId!)!
        const step1 = await harness.runPreStep(coldWorker, 1)
        expect(step1.kind, loadOrder).toBe('reject')
        expect((step1 as { readonly reason?: string }).reason, loadOrder).toMatch(
          /additionalWritableRoot|outside assigned/i,
        )
        expect(onTurnError, loadOrder).toHaveBeenCalledTimes(1)

        const rootStep1 = await harness.runPreStep(harness.rootAgent, 1)
        expect(rootStep1.kind, `${loadOrder} coordinator unaffected`).toBe('enter')

        const forkEvents = makeClosedTurnEvents(true)
        await expect(
          provider.createMemberSession({
            ctx: harness.ctx,
            rootAgent: harness.rootAgent,
            parentAgent: harness.rootAgent,
            childId: `fork-multi-${loadOrder}` as SessionId,
            dshSubagentName: 'fork-multi',
            spec: {
              name: 'fork-multi',
              role: 'worker',
              selection: { provider: 'mock', model: 'mock-fast' },
              brief: 'fork task',
              systemPrompt: 'prompt',
              workspace: { kind: 'share', path: wtFork, owned: true },
              addedBy: 'coordinator',
              forkFrom: null,
            },
            seed: {
              sourceName: 'coordinator',
              sourceSessionId: harness.rootAgent.id,
              events: forkEvents,
              inheritedEventCount: forkEvents.length,
              parentEndSeq: forkEvents.length,
              repaired: false,
            },
            initialTurnViaSubagent: false,
          }),
        ).rejects.toThrow(/additionalWritableRoot|outside assigned/i)
        expect(harness.agents.has(`fork-multi-${loadOrder}`), loadOrder).toBe(false)
      } finally {
        adapter.dispose()
      }
    }
  })

  it('blocks deleted-worktree fallback to header.cwd, out-of-bounds moves, symlink escapes, danger-full-access, and unprovable boundaries (EXP-4b, EXP-6)', async () => {
    const base = createRepoScratchDir('dsh04-iso-exp46-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const wt = join(base, 'wt')
    const wtLink = join(base, 'wt-link')
    for (const d of [repo, wt]) mkdirSync(d, { recursive: true })
    symlinkSync(repo, wtLink)

    const harness = createIsolation04Harness({ repoDir: repo })
    const provider = createDsh04RuntimeProvider()
    const onTurnError = vi.fn(async () => undefined)
    const runtime: DshAdapterRuntime = {
      resolveMember: () => null,
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError,
      onTurnAborted: () => undefined,
      executeTool: async () => {
        throw new Error('unused')
      },
    }
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })
    try {
      await expect(
        adapter.createMember({
          name: 'symlink-worker',
          role: 'worker',
          selection: { provider: 'mock', model: 'mock-fast' },
          brief: 'symlinked root',
          systemPrompt: 'prompt',
          workspace: { kind: 'share', path: wtLink, owned: true },
          addedBy: 'coordinator',
          forkFrom: null,
        }),
      ).rejects.toThrow(/symbolic link/i)

      const binding = await adapter.createMember({
        name: 'guarded-worker',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'work',
        systemPrompt: 'prompt',
        workspace: { kind: 'share', path: wt, owned: true },
        addedBy: 'coordinator',
        forkFrom: null,
      })
      const worker = harness.agents.get(binding.dshSessionId!)!
      expect(harness.wdAccessListeners).toHaveLength(1)

      await expect(harness.setWorkingDirectory(worker, repo)).rejects.toThrow(
        /outside assigned workspaces/i,
      )
      await expect(harness.setWorkingDirectory(worker, '../repo')).rejects.toThrow(
        /outside assigned workspaces/i,
      )
      await expect(harness.setWorkingDirectory(worker, wtLink)).rejects.toThrow(
        /outside assigned workspaces/i,
      )
      await expect(
        harness.setWorkingDirectoryHost(worker, { id: 'remote-1', cwd: '/remote/app' }),
      ).rejects.toThrow(/remote execution host/i)

      harness.setSandboxMode(worker.id, 'danger-full-access')
      const dfaDecision = await harness.runPreStep(worker, 1)
      expect(dfaDecision.kind).toBe('reject')
      expect((dfaDecision as { readonly reason?: string }).reason).toMatch(/danger-full-access/i)
      harness.setSandboxMode(worker.id, 'workspace-write')

      const escapeLink = join(wt, 'escape-link')
      symlinkSync(repo, escapeLink)
      const disposeBadGrant = (
        harness.ctx.get('sandboxPolicy') as {
          readonly registerWritableRoot: (s: Session, d: string) => () => void
        }
      ).registerWritableRoot(worker.session, escapeLink)
      const symDecision = await harness.runPreStep(worker, 1)
      expect(symDecision.kind).toBe('reject')
      expect((symDecision as { readonly reason?: string }).reason).toMatch(/symbolic link/i)
      disposeBadGrant()

      rmSync(wt, { recursive: true, force: true })
      await expect(harness.ensureWorkingDirectory(worker)).rejects.toThrow(/refusing fallback/i)
      expect(harness.cwdBySession.get(worker.id)).toBe(wt)

      const missingDecision = await harness.runPreStep(worker, 1)
      expect(missingDecision.kind).toBe('reject')
      expect((missingDecision as { readonly reason?: string }).reason).toMatch(
        /does not exist|missing/i,
      )

      symlinkSync(repo, wt)
      const swappedDecision = await harness.runPreStep(worker, 1)
      expect(swappedDecision.kind).toBe('reject')
      expect((swappedDecision as { readonly reason?: string }).reason).toMatch(/symbolic link/i)
    } finally {
      adapter.dispose()
    }
    expect(harness.wdAccessListeners).toHaveLength(0)

    const unprovableWt = join(base, 'wt-unprovable')
    mkdirSync(unprovableWt, { recursive: true })
    const unprovableHarness = createIsolation04Harness({
      repoDir: repo,
      omitSandboxResolve: true,
    })
    await expect(
      provider.createMemberSession({
        ctx: unprovableHarness.ctx,
        rootAgent: unprovableHarness.rootAgent,
        parentAgent: unprovableHarness.rootAgent,
        childId: 'unprovable-child' as SessionId,
        dshSubagentName: 'unprovable',
        spec: {
          name: 'unprovable',
          role: 'worker',
          selection: { provider: 'mock', model: 'mock-fast' },
          brief: 'work',
          systemPrompt: 'prompt',
          workspace: { kind: 'share', path: unprovableWt, owned: true },
          addedBy: 'coordinator',
          forkFrom: null,
        },
        seed: null,
        initialTurnViaSubagent: false,
      }),
    ).rejects.toThrow(/sandboxPolicy\.resolve/i)
  })

  it('resumes existing members via agents.resume without recreating from seed, re-registers runtime-only extra owned roots, and rejects deleted worktrees without resurrecting them (EXP-8)', async () => {
    const base = createRepoScratchDir('dsh04-iso-exp8-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const wt1 = join(base, 'wt1')
    const wt2 = join(base, 'wt2')
    for (const d of [repo, wt1, wt2]) mkdirSync(d, { recursive: true })

    const harness = createIsolation04Harness({ repoDir: repo })
    const provider = createDsh04RuntimeProvider()
    const ws1: WorkspaceDescriptor = { kind: 'share', path: wt1, owned: true }
    const ws2: WorkspaceDescriptor = { kind: 'share', path: wt2, owned: true }
    const member = makeWorkerRecord('alpha', 'legacy-03-session', [ws1, ws2])
    harness.seedPersistedSession(
      'legacy-03-session',
      { cwd: repo, parentSession: harness.rootAgent.id, origin: 'subagent', delegationDepth: 1 },
      wt1,
      makeClosedTurnEvents(false),
    )

    const runtime: DshAdapterRuntime = {
      resolveMember: (name) => (name === 'alpha' ? member : null),
      resolveMemberBySessionId: (id) => (id === 'legacy-03-session' ? member : null),
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError: async () => undefined,
      onTurnAborted: () => undefined,
      executeTool: async () => {
        throw new Error('unused')
      },
    }
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })
    try {
      await adapter.deliverTurn(member, {
        kind: 'wake',
        reason: 'board_post',
        text: 'resume work',
        messages: [],
        triggerSeq: 1,
        seqs: [1],
      })
      expect(harness.resumeCalls).toEqual(['legacy-03-session'])
      expect(harness.sessionDataCreateCalls).toBe(0)
      expect(harness.agentCreateCalls).toBe(0)
      expect(harness.createFromDataCalls).toBe(0)
      expect(harness.wdAccessListeners).toHaveLength(1)

      const activeRoots = harness.registeredWritableRoots
        .filter((r) => !r.disposed && r.sessionId === 'legacy-03-session')
        .map((r) => r.directory)
      expect(activeRoots).toEqual([wt2])

      const resumedAgent = harness.agents.get('legacy-03-session')!
      expect((await harness.runPreStep(resumedAgent, 1)).kind).toBe('enter')
    } finally {
      adapter.dispose()
    }
    expect(harness.wdAccessListeners).toHaveLength(0)

    rmSync(wt1, { recursive: true, force: true })
    await expect(
      provider.resumeMemberSession({
        ctx: harness.ctx,
        rootAgent: harness.rootAgent,
        referenceParent: harness.rootAgent,
        member,
        sessionId: 'legacy-03-session' as SessionId,
      }),
    ).rejects.toThrow(/does not exist|unreadable/i)
    expect(existsSync(wt1)).toBe(false)
  })

  it('rejects external agents.resume of an active isolated worker when its worktree is deleted, symlinked, or unconfined', async () => {
    const base = createRepoScratchDir('dsh04-iso-ext-resume-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const wt = join(base, 'wt')
    for (const d of [repo, wt]) mkdirSync(d, { recursive: true })

    const harness = createIsolation04Harness({ repoDir: repo })
    const provider = createDsh04RuntimeProvider()
    const ws: WorkspaceDescriptor = { kind: 'share', path: wt, owned: true }
    const member = makeWorkerRecord('alpha', 'ext-resume-session', [ws])
    harness.seedPersistedSession(
      'ext-resume-session',
      { cwd: repo, parentSession: harness.rootAgent.id, origin: 'subagent', delegationDepth: 1 },
      wt,
      makeClosedTurnEvents(false),
    )

    const runtime: DshAdapterRuntime = {
      resolveMember: (name) => (name === 'alpha' ? member : null),
      resolveMemberBySessionId: (id) => (id === 'ext-resume-session' ? member : null),
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError: async () => undefined,
      onTurnAborted: () => undefined,
      executeTool: async () => {
        throw new Error('unused')
      },
    }
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })
    const agentsSvc = harness.ctx.get('agents') as {
      readonly resume: (opts: { readonly resumeSessionId: SessionId }) => Promise<unknown>
    }
    try {
      harness.setSandboxMode('ext-resume-session', 'danger-full-access')
      await expect(
        agentsSvc.resume({ resumeSessionId: 'ext-resume-session' as SessionId }),
      ).rejects.toThrow(/danger-full-access/i)
      expect(harness.agents.has('ext-resume-session')).toBe(false)
      harness.setSandboxMode('ext-resume-session', 'workspace-write')

      rmSync(wt, { recursive: true, force: true })
      await expect(
        agentsSvc.resume({ resumeSessionId: 'ext-resume-session' as SessionId }),
      ).rejects.toThrow(/does not exist|unreadable/i)
      expect(harness.agents.has('ext-resume-session')).toBe(false)

      symlinkSync(repo, wt)
      await expect(
        agentsSvc.resume({ resumeSessionId: 'ext-resume-session' as SessionId }),
      ).rejects.toThrow(/symbolic link/i)
      expect(harness.agents.has('ext-resume-session')).toBe(false)
    } finally {
      adapter.dispose()
    }
  })

  it('allows canonical subdirectories inside assigned isolated workspaces while still blocking .., symlink escapes, missing dirs, and out-of-bounds dirs', async () => {
    const base = createRepoScratchDir('dsh04-iso-subdirs-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const repoNested = join(repo, 'nested')
    const wt = join(base, 'wt')
    const subDir = join(wt, 'packages', 'app')
    const siblingDir = join(base, 'wt-sibling')
    for (const d of [repo, repoNested, wt, subDir, siblingDir]) mkdirSync(d, { recursive: true })
    const linkedOutside = join(wt, 'linked-outside')
    symlinkSync(repo, linkedOutside)
    const linkedInside = join(wt, 'linked-app')
    symlinkSync(subDir, linkedInside)

    const harness = createIsolation04Harness({ repoDir: repo })
    const provider = createDsh04RuntimeProvider()
    const runtime: DshAdapterRuntime = {
      resolveMember: () => null,
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError: async () => undefined,
      onTurnAborted: () => undefined,
      executeTool: async () => {
        throw new Error('unused')
      },
    }
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })
    try {
      const binding = await adapter.createMember({
        name: 'subdir-worker',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'work in subdirectory',
        systemPrompt: 'prompt',
        workspace: { kind: 'share', path: wt, owned: true },
        addedBy: 'coordinator',
        forkFrom: null,
      })
      const worker = harness.agents.get(binding.dshSessionId!)!

      await expect(harness.setWorkingDirectory(worker, subDir)).resolves.toBe(subDir)
      await expect(harness.ensureWorkingDirectory(worker)).resolves.toBe(subDir)
      expect((await harness.runPreStep(worker, 1)).kind).toBe('enter')

      await expect(harness.setWorkingDirectory(worker, '..')).resolves.toBe(join(wt, 'packages'))
      await expect(harness.setWorkingDirectory(worker, 'app')).resolves.toBe(subDir)

      await expect(harness.setWorkingDirectory(worker, '../../../repo')).rejects.toThrow(
        /outside assigned workspaces/i,
      )
      await expect(
        harness.setWorkingDirectory(worker, join(linkedOutside, 'nested')),
      ).rejects.toThrow(/outside assigned workspaces/i)
      await expect(harness.setWorkingDirectory(worker, linkedInside)).rejects.toThrow(
        /outside assigned workspaces/i,
      )
      await expect(harness.setWorkingDirectory(worker, join(wt, 'does-not-exist'))).rejects.toThrow(
        /outside assigned workspaces/i,
      )
      await expect(harness.setWorkingDirectory(worker, siblingDir)).rejects.toThrow(
        /outside assigned workspaces/i,
      )
    } finally {
      adapter.dispose()
    }
  })

  async function managedWorker(line: '0.3' | '0.4', omitSandboxResolve = false) {
    const base = createRepoScratchDir('dsh-managed-')
    dirs.push(base)
    const root = join(base, 'repo')
    const baseDir = join(base, 'board')
    mkdirSync(root)
    const manager = new WorkspaceManager({ root, baseDir })
    onTestFinished(() => manager.project.close())
    const workspace = await manager.create({ memberName: 'alpha', kind: 'share', paths: ['.'] })
    const harness = createIsolation04Harness({ repoDir: root, omitSandboxResolve })
    const provider = line === '0.3' ? createDsh03RuntimeProvider() : createDsh04RuntimeProvider()
    const sessionId = 'managed-offline' as SessionId
    const member = makeWorkerRecord('alpha', sessionId, [workspace])
    const runtime: DshAdapterRuntime = {
      workspaceAuthority: { workspaces: manager, members: () => [member] },
      resolveMember: (name) => (name === 'alpha' ? member : null),
      resolveMemberBySessionId: (id) => (id === sessionId ? member : null),
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError: async () => undefined,
      onTurnAborted: () => undefined,
      executeTool: async () => {
        throw new Error('unused')
      },
    }
    harness.seedPersistedSession(
      sessionId,
      { cwd: root, parentSession: harness.rootAgent.id, origin: 'subagent', delegationDepth: 1 },
      workspace.path,
      makeClosedTurnEvents(),
    )
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })
    const replace = () => {
      renameSync(workspace.path, workspace.path + '-saved')
      mkdirSync(workspace.path)
    }
    const spawn = (descriptor: WorkspaceDescriptor = workspace) =>
      adapter.createMember({
        name: 'alpha',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'ensure ownership',
        systemPrompt: 'prompt',
        workspace: descriptor,
        addedBy: 'coordinator',
        forkFrom: null,
      })
    const wake = () =>
      adapter.deliverTurn(member, {
        kind: 'wake',
        reason: 'board_post',
        text: 'resume',
        messages: [],
        triggerSeq: 1,
        seqs: [1],
      })
    return { root, baseDir, workspace, adapter, harness, sessionId, replace, spawn, wake }
  }

  it.each(['0.3', '0.4'] as const)(
    'DSH %s resumes the same private session after another worker writes a project result',
    async (line) => {
      const { root, workspace, adapter, harness, sessionId, wake } = await managedWorker(line)
      try {
        writeFileSync(join(root, 'verdict.json'), '{}')
        await wake()
        expect(harness.resumeCalls).toEqual([sessionId])
        expect(harness.cwdBySession.get(sessionId)).toBe(workspace.path)
        expect(existsSync(join(workspace.path, 'verdict.json'))).toBe(false)
      } finally {
        adapter.dispose()
      }
    },
  )

  it.each(['0.3', '0.4'] as const)(
    'DSH %s refuses to resume after project replacement, missing copy or damaged manifest',
    async (line) => {
      for (const [fault, reason] of [
        ['project', /ownership or baseline has changed/i],
        ['copy', /ENOENT|missing|does not exist/i],
        ['manifest', /baseline does not match/i],
      ] as const) {
        const { root, baseDir, workspace, adapter, harness, wake } = await managedWorker(line)
        try {
          if (fault === 'project') {
            renameSync(root, root + '-saved')
            mkdirSync(root)
          } else if (fault === 'copy') {
            rmSync(workspace.path, { recursive: true })
          } else {
            const manifest = join(baseDir, 'manifests', workspace.id + '.json')
            chmodSync(manifest, 0o600)
            writeFileSync(manifest, '{}')
          }
          await expect(wake()).rejects.toThrow(reason)
          expect(harness.resumeCalls).toEqual([])
          expect(harness.registeredWritableRoots).toEqual([])
          expect(existsSync(workspace.path)).toBe(fault !== 'copy')
        } finally {
          adapter.dispose()
        }
      }
    },
  )

  it.each(['0.3', '0.4'] as const)(
    'DSH %s rejects invalid private workspace credentials before creation',
    async (line) => {
      const { workspace, adapter, spawn, harness } = await managedWorker(line)
      try {
        await expect(spawn({ ...workspace, baseline_id: '0'.repeat(64) })).rejects.toThrow(
          /workspace|baseline/i,
        )
        await expect(spawn({ kind: 'share', path: workspace.path, owned: true })).rejects.toThrow(
          /workspace|ownership/i,
        )
        expect(harness.agents.size).toBe(1)
        expect(harness.registeredWritableRoots).toEqual([])
      } finally {
        adapter.dispose()
      }
    },
  )

  it.each(['0.3', '0.4'] as const)(
    'DSH %s rejects unverified private execution on bind and wake',
    async (line) => {
      const { adapter, harness, spawn, wake } = await managedWorker(line, true)
      try {
        await expect(spawn()).rejects.toThrow(/sandboxPolicy.resolve/i)
        await expect(wake()).rejects.toThrow(/sandboxPolicy.resolve/i)
        expect(harness.agents.size).toBe(1)
      } finally {
        adapter.dispose()
      }
    },
  )

  it.each(['0.3', '0.4'] as const)(
    'DSH %s stops same-path replacement during live work, wake and external resume',
    async (line) => {
      const { adapter, harness, sessionId, replace, spawn, wake } = await managedWorker(line)
      try {
        const binding = await spawn()
        const agent = harness.agents.get(binding.dshSessionId!)!
        expect((await harness.runPreStep(agent, 1)).kind).toBe('enter')
        replace()
        expect((await harness.runPreStep(agent, 2)).kind).toBe('reject')
        await expect(harness.ensureWorkingDirectory(agent)).rejects.toThrow(/changed|unavailable/i)
        await expect(wake()).rejects.toThrow(/ownership|changed/i)
        expect(harness.resumeCalls).toEqual([])
        await expect(harness.ctx.agents.resume({ resumeSessionId: sessionId })).rejects.toThrow(
          /ownership|changed/i,
        )
        expect(harness.agents.has(sessionId)).toBe(false)
      } finally {
        adapter.dispose()
      }
    },
  )

  it.each(['0.3', '0.4'] as const)(
    'DSH %s verifies active write bounds before granting a resumed private session',
    async (line) => {
      const { adapter, harness, sessionId, wake } = await managedWorker(line)
      try {
        harness.setSandboxMode(sessionId, 'unexpected-mode')
        await expect(wake()).rejects.toThrow(/unknown|unverified|unsupported|unprovable/i)
        expect(harness.agents.has(sessionId)).toBe(false)
        harness.setSandboxMode(sessionId, 'workspace-write')
        const grant = {
          sessionId,
          directory: harness.rootAgent.session.header.cwd!,
          disposed: false,
        }
        harness.registeredWritableRoots.push(grant)
        await expect(wake()).rejects.toThrow(/additionalWritableRoot/i)
        expect(harness.agents.has(sessionId)).toBe(false)
        grant.disposed = true
        await wake()
        expect(harness.agents.has(sessionId)).toBe(true)
      } finally {
        adapter.dispose()
      }
    },
  )

  it.each(['0.3', '0.4'] as const)(
    'DSH %s refuses a private resume on a remote host without changing the policy',
    async (line) => {
      const { adapter, harness, sessionId, wake } = await managedWorker(line)
      const remote = { id: 'remote', cwd: '/remote' }
      try {
        harness.wdHostBySession.set(sessionId, remote)
        await expect(wake()).rejects.toThrow(/remote/i)
        expect(harness.wdHostBySession.get(sessionId)).toEqual(remote)
        expect(harness.agents.has(sessionId)).toBe(false)
      } finally {
        adapter.dispose()
      }
    },
  )

  function prepareOfflineWorker(line: '0.3' | '0.4', kind: 'branch' | 'share', worktree = false) {
    const base = createRepoScratchDir('dsh-offline-worker-')
    dirs.push(base)
    const repoDir = join(base, 'repo')
    const primary = join(base, 'primary')
    const secondary = join(base, 'secondary')
    for (const dir of [repoDir, primary, secondary]) mkdirSync(dir)

    const harness = createIsolation04Harness({ repoDir })
    const provider = line === '0.3' ? createDsh03RuntimeProvider() : createDsh04RuntimeProvider()
    const sessionId = 'offline-worker' as SessionId
    const member = makeWorkerRecord('alpha', sessionId, [
      { kind, path: primary, owned: true, worktree },
      { kind, path: secondary, owned: true },
    ])
    harness.seedPersistedSession(
      sessionId,
      {
        cwd: line === '0.3' ? primary : repoDir,
        parentSession: harness.rootAgent.id,
        origin: 'subagent',
        delegationDepth: 1,
      },
      primary,
      makeClosedTurnEvents(),
    )
    const followup = vi.fn()
    harness.createdListeners.push(({ agent }) => {
      vi.spyOn(agent, 'followup').mockImplementation(followup)
    })
    const runtime: DshAdapterRuntime = {
      resolveMember: (name) => (name === member.name ? member : null),
      resolveMemberBySessionId: (id) => (id === sessionId ? member : null),
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError: async () => undefined,
      onTurnAborted: () => undefined,
      executeTool: async () => {
        throw new Error('unused')
      },
    }
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })
    const resume = (trigger: 'external' | 'wake') =>
      trigger === 'external'
        ? harness.ctx.agents.resume({ resumeSessionId: sessionId })
        : adapter.deliverTurn(member, {
            kind: 'wake',
            reason: 'board_post',
            text: 'resume work',
            messages: [],
            triggerSeq: 1,
            seqs: [1],
          })
    const expectNoDelivery = () => {
      expect(followup).not.toHaveBeenCalled()
      expect(harness.agents.has(sessionId)).toBe(false)
      expect(harness.registeredWritableRoots.filter((r) => !r.disposed)).toEqual([])
      expect(harness.wdAccessListeners).toHaveLength(0)
    }
    return { harness, sessionId, repoDir, primary, secondary, resume, expectNoDelivery, adapter }
  }

  it.each([
    ['0.3', 'wake', 'primary'],
    ['0.3', 'wake', 'secondary'],
    ['0.3', 'external', 'primary'],
    ['0.4', 'wake', 'primary'],
    ['0.4', 'wake', 'secondary'],
    ['0.4', 'external', 'primary'],
  ] as const)(
    'DSH %s refuses %s resume with a deleted %s worktree',
    async (line, trigger, missing) => {
      const worker = prepareOfflineWorker(line, 'branch')
      const deleted = worker[missing]
      rmSync(deleted, { recursive: true })
      try {
        await expect(worker.resume(trigger)).rejects.toThrow(/does not exist|unreadable/i)
        if (trigger === 'wake') expect(worker.harness.resumeCalls).toEqual([])
        expect(existsSync(deleted)).toBe(false)
        worker.expectNoDelivery()
      } finally {
        worker.adapter.dispose()
      }
    },
  )

  it.each([
    ['0.3', 'wake'],
    ['0.3', 'external'],
    ['0.4', 'wake'],
    ['0.4', 'external'],
  ] as const)(
    'DSH %s refuses %s of an unlinked Git worktree even if the directory remains',
    async (line, trigger) => {
      const worker = prepareOfflineWorker(line, 'branch', true)
      const link = join(worker.primary, '.git')
      const admin = join(worker.repoDir, '.git', 'worktrees', 'primary')
      const refuses = async () => {
        await expect(worker.resume(trigger)).rejects.toThrow(/git worktree/i)
        worker.expectNoDelivery()
        expect(existsSync(worker.primary)).toBe(true)
      }
      try {
        await refuses()
        writeFileSync(link, `gitdir: ${relative(worker.primary, admin)}\n`)
        await refuses()
        mkdirSync(admin, { recursive: true })
        writeFileSync(join(admin, 'HEAD'), 'a'.repeat(40) + '\n')
        writeFileSync(join(admin, 'commondir'), '../..\n')
        const backLink = join(admin, 'gitdir')
        writeFileSync(backLink, join(worker.secondary, '.git') + '\n')
        await refuses()
        writeFileSync(backLink, relative(admin, link) + '\n')
        await worker.resume(trigger)
        expect(worker.harness.agents.has(worker.sessionId)).toBe(true)
      } finally {
        worker.adapter.dispose()
      }
    },
  )

  it.each([
    ['wake', 'remote-only'],
    ['wake', 'remote-active'],
    ['external', 'remote-only'],
    ['external', 'remote-active'],
  ] as const)(
    'DSH 0.4 refuses %s resume without changing a %s execution policy',
    async (trigger, policy) => {
      const worker = prepareOfflineWorker('0.4', 'share')
      const { harness, sessionId } = worker
      const remote = { id: 'remote-1', cwd: '/remote/app' }
      const allowed: DshAllowedExecHost[] = [{ kind: 'exec-host', ...remote }]
      const current = policy === 'remote-active' ? remote : undefined
      if (current !== undefined) allowed.push({ kind: 'local' })
      harness.wdHostBySession.set(sessionId, current)
      harness.allowedHostsBySession.set(sessionId, allowed)
      try {
        await expect(worker.resume(trigger)).rejects.toThrow(
          /remote execution host|disallows local/i,
        )
        expect(harness.allowedHostsBySession.get(sessionId)).toEqual(allowed)
        expect(harness.wdHostBySession.get(sessionId)).toEqual(current)
        worker.expectNoDelivery()
      } finally {
        worker.adapter.dispose()
      }
    },
  )

  it('rechecks isolated DSH 0.3 workers before each step and refuses working-directory fallback', async () => {
    const base = createRepoScratchDir('dsh03-iso-guard-')
    dirs.push(base)
    const repoDir = join(base, 'repo')
    const worktreeDir = join(base, 'wt-iso')
    const subDir = join(worktreeDir, 'packages', 'app')
    const siblingDir = join(base, 'sibling')
    mkdirSync(repoDir, { recursive: true })
    mkdirSync(subDir, { recursive: true })
    mkdirSync(siblingDir, { recursive: true })

    const harness = createIsolation04Harness({ repoDir })
    const provider = createDsh03RuntimeProvider()
    const runtime: DshAdapterRuntime = {
      resolveMember: () => null,
      assembleMemberPrompt: () => ({ fullText: 'prompt', sections: [] }),
      recordLastTurnEnd: () => undefined,
      onTurnStart: () => undefined,
      onTurnStopping: async () => undefined,
      onTurnError: async () => undefined,
      onTurnAborted: () => undefined,
      executeTool: async () => {
        throw new Error('unused')
      },
    }
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider, runtime })

    try {
      const binding = await adapter.createMember({
        name: 'iso-03',
        role: 'worker',
        selection: { provider: 'mock', model: 'mock-fast' },
        brief: 'stay inside worktree',
        systemPrompt: 'prompt',
        workspace: {
          kind: 'branch',
          path: worktreeDir,
          owned: true,
        },
        addedBy: 'coordinator',
        forkFrom: null,
      })
      const worker = harness.agents.get(binding.dshSessionId!)!

      expect(await harness.ensureWorkingDirectory(worker)).toBe(worktreeDir)
      expect(await harness.setWorkingDirectory(worker, subDir)).toBe(subDir)
      await expect(harness.setWorkingDirectory(worker, siblingDir)).rejects.toThrow(
        /outside assigned workspaces/i,
      )
      expect((await harness.runPreStep(worker, 1)).kind).toBe('enter')
      const revoke = (
        harness.ctx.get('sandboxPolicy') as {
          readonly registerWritableRoot: (s: Session, d: string) => () => void
        }
      ).registerWritableRoot(worker.session, repoDir)
      const widened = await harness.runPreStep(worker, 2)
      expect(widened.kind).toBe('reject')
      expect((widened as { readonly reason?: string }).reason).toMatch(/additionalWritableRoot/i)
      revoke()
      expect((await harness.runPreStep(worker, 3)).kind).toBe('enter')
      harness.setSandboxMode(worker.id, 'danger-full-access')
      const unrestricted = await harness.runPreStep(worker, 4)
      expect(unrestricted.kind).toBe('reject')
      expect((unrestricted as { readonly reason?: string }).reason).toMatch(/danger-full-access/i)
      harness.setSandboxMode(worker.id, 'workspace-write')

      rmSync(worktreeDir, { recursive: true, force: true })
      expect((await harness.runPreStep(worker, 5)).kind).toBe('reject')
      await expect(harness.ensureWorkingDirectory(worker)).rejects.toThrow(
        /assigned workspace .* unavailable|refusing fallback/i,
      )
    } finally {
      adapter.dispose()
    }
  })

  it('rejects branch/share add, batch add, helper add, and isolated fork during DSH 0.4 multi-dir preflight before touching Git or private dirs while keeping inherit and fail-closed confinement intact', async () => {
    const base = createRepoScratchDir('dsh04-multidir-preflight-')
    dirs.push(base)
    const repo = join(base, 'repo')
    const sibling = join(base, 'sibling')
    const boardDir = join(base, 'board')
    mkdirSync(repo, { recursive: true })
    mkdirSync(sibling, { recursive: true })

    runCleanGit(['init'], repo)
    runCleanGit(['config', 'user.email', 'test@example.com'], repo)
    runCleanGit(['config', 'user.name', 'Test User'], repo)
    writeFileSync(join(repo, 'tracked.txt'), 'v1\n', 'utf8')
    runCleanGit(['add', 'tracked.txt'], repo)
    runCleanGit(['commit', '-m', 'init'], repo)

    const harness = createIsolation04Harness({ repoDir: repo })
    harness.ctx.provide('llm', {
      listProviders: () => ['mock'],
      listModels: () => [],
      resolveCallConfig: async () => ({}),
    })
    const appendClosedTurn = (session: Session) => {
      const appender = session as unknown as {
        append: (type: string, data: unknown, opts?: { readonly surfaceOp?: unknown }) => unknown
      }
      for (const event of makeClosedTurnEvents(false)) {
        appender.append(
          event.type,
          event.data,
          event.surfaceOp !== undefined ? { surfaceOp: event.surfaceOp } : undefined,
        )
      }
    }
    appendClosedTurn(harness.rootAgent.session)

    let envResources: Array<{ readonly kind: 'dir'; readonly path: string }> = [
      { kind: 'dir', path: repo },
      { kind: 'dir', path: sibling },
    ]
    const envId = 'env-multidir'
    harness.ctx.provide('workspaceRegistry', {
      environments: {
        get: (id: string) => (id === envId ? { id: envId, resources: envResources } : undefined),
      },
      resolveBySession: (sessionId: SessionId) =>
        sessionId === harness.rootAgent.id ? { defaultEnvironmentId: envId } : undefined,
    })

    let defaultMode: SwarmWorkspaceMode = 'inherit'
    const provider = createDsh04RuntimeProvider()
    const adapter = new DshAgentAdapter(harness.ctx, harness.rootAgent, { provider })
    const orchestrator = new SwarmOrchestrator({
      dir: boardDir,
      swarmId: 'multidir-preflight',
      workspaceRoot: repo,
      adapter,
      getDefaultWorkspaceMode: () => defaultMode,
      channels: true,
    })
    adapter.bindRuntime({
      workspaceAuthority: {
        workspaces: orchestrator.workspaces,
        members: () => orchestrator.board.allMembers(),
      },
      isFinished: () => orchestrator.board.finished,
      resolveMember: (name) => orchestrator.board.member(name),
      resolveMemberBySessionId: (id) =>
        orchestrator.board
          .allMembers()
          .find((m) => m.dsh_session_id === id || m.conversation_id === id) ?? null,
      assembleMemberPrompt: (target) => orchestrator.assembleMemberPrompt(target),
      recordLastTurnEnd: (name, turnEnd) => orchestrator.recordLastTurnEnd(name, turnEnd),
      onTurnStart: (name) => orchestrator.onTurnStart(name),
      onTurnStopping: async () => undefined,
      onTurnError: async () => undefined,
      onTurnAborted: () => undefined,
      onPreStep: (name, context) => orchestrator.onPreStep(name, context),
      executeTool: async () => {
        throw new Error('unused')
      },
    })
    orchestrator.ensureCoordinator({ model: 'mock-fast' })

    const listPrivateDirs = (): string[] => {
      const parent = join(boardDir, 'workspaces')
      return existsSync(parent) ? readdirSync(parent) : []
    }
    const listWorktrees = (): string[] =>
      runCleanGit(['worktree', 'list', '--porcelain'], repo)
        .split('\n')
        .filter((line) => line.startsWith('worktree '))

    try {
      const initialWorktrees = listWorktrees()
      expect(initialWorktrees).toHaveLength(1)
      expect(listPrivateDirs()).toEqual([])

      const branchRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'branch-worker',
        workspace: 'branch',
        brief: 'edit in branch',
      })
      expect(branchRes).toMatchObject({
        ok: false,
        code: 'multi_dir_workspace_unsupported',
      })
      expect((branchRes as { readonly reason: string }).reason).toMatch(
        /2 directories[\s\S]*inherit[\s\S]*single-directory/i,
      )
      expect(listWorktrees()).toEqual(initialWorktrees)
      expect(listPrivateDirs()).toEqual([])
      expect(orchestrator.board.member('branch-worker')).toBeNull()
      expect(orchestrator.board.head).toBe(0)
      expect(harness.agentCreateCalls).toBe(0)

      const shareRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'share-worker',
        workspace: 'share',
        paths: ['.'],
        brief: 'edit in share',
      })
      expect(shareRes).toMatchObject({
        ok: false,
        code: 'multi_dir_workspace_unsupported',
      })
      expect(listPrivateDirs()).toEqual([])
      expect(orchestrator.board.member('share-worker')).toBeNull()

      const batchRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'batch-worker',
        n: 2,
        workspace: 'branch',
        brief: 'batch branch',
      })
      expect(batchRes).toMatchObject({
        ok: false,
        code: 'multi_dir_workspace_unsupported',
      })
      expect(listWorktrees()).toEqual(initialWorktrees)
      expect(listPrivateDirs()).toEqual([])

      const explicitForkRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'fork-branch',
        fork: 'coordinator',
        workspace: 'branch',
        brief: 'fork into branch',
      })
      expect(explicitForkRes).toMatchObject({
        ok: false,
        code: 'multi_dir_workspace_unsupported',
      })
      expect(listWorktrees()).toEqual(initialWorktrees)
      expect(listPrivateDirs()).toEqual([])
      expect(harness.sessionDataCreateCalls).toBe(0)

      const inheritRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'inherit-worker',
        workspace: 'inherit',
        brief: 'work on disjoint paths',
      })
      expect(inheritRes).toMatchObject({ ok: true })
      expect(orchestrator.board.member('inherit-worker')?.workspace?.kind).toBe('inherit')

      const helperBranchRes = await orchestrator.executeTool('inherit-worker', 'swarm', {
        action: 'add',
        name: 'helper-branch',
        workspace: 'branch',
        brief: 'helper in branch',
      })
      expect(helperBranchRes).toMatchObject({
        ok: false,
        code: 'multi_dir_workspace_unsupported',
      })
      expect(listWorktrees()).toEqual(initialWorktrees)
      expect(listPrivateDirs()).toEqual([])

      defaultMode = 'branch'
      const defaultBranchRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'default-branch-worker',
        brief: 'uses default workspace mode',
      })
      expect(defaultBranchRes).toMatchObject({
        ok: false,
        code: 'multi_dir_workspace_unsupported',
      })
      expect(listWorktrees()).toEqual(initialWorktrees)

      const verifierRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'qa-verifier',
        role: 'verifier',
        brief: 'verify read-only',
      })
      expect(verifierRes).toMatchObject({ ok: true })
      expect(orchestrator.board.member('qa-verifier')?.workspace?.kind).toBe('inherit')

      defaultMode = 'inherit'
      const inheritForkRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'fork-inherit',
        fork: 'coordinator',
        workspace: 'inherit',
        brief: 'fork into inherit',
      })
      expect(inheritForkRes).toMatchObject({ ok: true })

      envResources = [{ kind: 'dir', path: repo }]
      const singleDirBranchRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'iso-source',
        workspace: 'branch',
        brief: 'work in branch while single-dir',
      })
      expect(singleDirBranchRes).toMatchObject({ ok: true })
      expect(listWorktrees()).toHaveLength(2)
      expect(listPrivateDirs()).toHaveLength(1)

      const isoSourceMember = orchestrator.board.member('iso-source')!
      const isoSourceAgent = harness.agents.get(isoSourceMember.dsh_session_id!)!
      orchestrator.onTurnStart('iso-source')
      appendClosedTurn(isoSourceAgent.session)
      orchestrator.onTurnEnd('iso-source', 1, false)

      envResources = [
        { kind: 'dir', path: repo },
        { kind: 'dir', path: sibling },
      ]
      const worktreesBeforeCloneFork = listWorktrees()
      const dirsBeforeCloneFork = listPrivateDirs()

      const implicitCloneForkRes = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'iso-clone-fork',
        fork: 'iso-source',
        brief: 'fork cloning branch root',
      })
      expect(implicitCloneForkRes).toMatchObject({
        ok: false,
        code: 'multi_dir_workspace_unsupported',
      })
      expect(listWorktrees()).toEqual(worktreesBeforeCloneFork)
      expect(listPrivateDirs()).toEqual(dirsBeforeCloneFork)

      const explicitInheritFromIsoFork = await orchestrator.executeTool('coordinator', 'swarm', {
        action: 'add',
        name: 'iso-to-inherit-fork',
        fork: 'iso-source',
        workspace: 'inherit',
        brief: 'fork into inherit instead of cloning branch',
      })
      expect(explicitInheritFromIsoFork).toMatchObject({ ok: true })
      expect(listWorktrees()).toEqual(worktreesBeforeCloneFork)

      harness.installSessionEnvironment([repo, sibling])
      const postPreflightStep = await harness.runPreStep(isoSourceAgent, 1)
      expect(postPreflightStep.kind).toBe('reject')
      expect((postPreflightStep as { readonly reason?: string }).reason).toMatch(
        /additionalWritableRoot|outside assigned/i,
      )
    } finally {
      orchestrator.close()
      adapter.dispose()
    }
  })
})
