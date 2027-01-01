import { provideDsh03Runtime, provideDsh04Runtime } from '@fixtures/dsh-runtime'
import { mockLlm } from '@fixtures/llm'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { Dsh03CreateAgentOptions as CreateAgentOptions } from '@host/adapter/dsh-03'
import type { CommandDefinition, CommandInvocation } from '@deepseek-ai/dsh-commands'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import {
  createAssistantMessage,
  createUserMessage,
  type ToolCallId,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import {
  buildSessionHeader,
  checkSessionLog,
  interruptedTurnClosers,
  SessionLogOffset,
  SessionSeq,
  TOOL_NOT_STARTED,
  TOOL_OUTCOME_UNKNOWN,
  type Session as SessionInterface,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { pluginRecordOf, SessionStore, validateSessionLog } from '@deepseek-ai/dsh-session-store'
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent'
import type { ToolDefinition, ToolRestriction, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memberWorkspacesOf } from '@shared'
import type { Board } from '@host/board'
import * as commandsEntry from '@host/commands'
import * as hostEntry from '@host'
import * as toolsEntry from '@host/tools'

function expectOnlyRegisteredRoots(board: Board) {
  const directory = join(board.dir, 'workspaces')
  const allocated = existsSync(directory)
    ? readdirSync(directory).map((entry) => join(directory, entry))
    : []
  const registered = board
    .allMembers()
    .flatMap(memberWorkspacesOf)
    .filter((workspace) => workspace.owned)
    .map((workspace) => workspace.path)
  expect(allocated.sort()).toEqual(registered.sort())
}

function initBranchFixture(cwd: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  )
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, stdio: 'pipe' })
  git('init')
  git(
    '-c',
    'user.email=test@example.com',
    '-c',
    'user.name=Test',
    'commit',
    '--no-gpg-sign',
    '--allow-empty',
    '-m',
    'Fixture',
  )
}

type DshHostVersion = '0.3.0-rc.5' | '0.4.0-rc.1'

interface DshHostProfile {
  readonly hostVersion: DshHostVersion
  readonly line: '0.3' | '0.4'
  readonly validateParentSource: boolean
}

const DSH_HOST_PROFILES: readonly DshHostProfile[] = [
  { hostVersion: '0.3.0-rc.5', line: '0.3', validateParentSource: true },
  { hostVersion: '0.4.0-rc.1', line: '0.4', validateParentSource: true },
]

interface DualHostAgentHandle {
  readonly agent: Agent
  readonly tools: Map<string, ToolDefinition>
  readonly restrictions: ToolRestriction[]
  readonly followups: UserMessage[]
  readonly injected: UserMessage[]
  readonly steered: UserMessage[]
  readonly inboxQueue: UserMessage[]
  inboxClearCalls: number
  clearedDuringSetup: boolean
  readonly modelSelections: ModelSelection[]
  readonly stopListeners: Array<
    (payload: { agent: Agent; turn: number; signal: AbortSignal }) => Promise<void> | void
  >
  readonly statusListeners: Array<(payload: { agent: Agent; status: 'idle' | 'running' }) => void>
  readonly disposeSession: () => void
}

interface PersistenceOpenRecord {
  readonly id: string
  readonly access: string
  readCalls: number
  closeCalls: number
}

interface PersistedFixtureEntry {
  readonly headerId?: string
  readonly readError?: Error
  readonly events: readonly Record<string, unknown>[]
}

interface RecordedCreateCall {
  readonly sessionId: string
  readonly meta: CreateAgentOptions['meta']
  readonly seed?: readonly SessionEvent[]
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: CreateAgentOptions['parentSource']
}

interface DualHostHarnessHooks {
  onListProviders?: () => void
  onAgentCreate?: (opts: CreateAgentOptions) => void
  shouldFailStartActivation?: (spec: SubagentActivationSpec) => string | null
  failNextSessionFlush?: boolean
  failPresetCompose?: boolean
  failPermissionVerify?: boolean
  failSandboxVerify?: boolean
  omitSessionPersistence?: boolean
  defaultSandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  derivePermissionPresets?: boolean
  omitApproval?: boolean
  omitSubagents?: boolean
  leakSubagentSandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access' | undefined
}

function readLastSessionEventData(
  session: SessionInterface,
  eventType: string,
): Readonly<Record<string, unknown>> | undefined {
  const events = session.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]
    if (ev !== undefined && String(ev.type) === eventType) {
      return ev.data as unknown as Readonly<Record<string, unknown>>
    }
  }
  return undefined
}

function createWritableSessionData(
  header: SessionHeader,
  initialEvents: readonly SessionEvent[],
  inheritedEventCount: SessionLogOffset,
) {
  const events: SessionEvent[] = [...initialEvents]
  const data = {
    header,
    inheritedEventCount,
    get seq() {
      return SessionLogOffset(events.length)
    },
    get isEmpty() {
      return events.length === 0
    },
    async readEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(Number(from), Number(to)))
    },
    eventAt(seq: SessionSeq) {
      return events[Number(seq)]
    },
    snapshotEvents(from = 0, to = events.length) {
      return Object.freeze(events.slice(Number(from), Number(to)))
    },
    evaluateState() {
      return undefined as never
    },
    async fork() {
      throw new Error('use explicit seeded fork')
    },
    append(added: readonly SessionEvent[]) {
      for (const item of added) events.push(item)
    },
    readonlyView() {
      return data as never
    },
    async close() {},
  }
  return data
}

async function createDualHostHarness(
  ctx: Context,
  profile: DshHostProfile,
  wsDir: string,
  hooks: DualHostHarnessHooks = {},
) {
  if (profile.line === '0.4') {
    provideDsh04Runtime(ctx, profile.hostVersion)
  } else {
    provideDsh03Runtime(ctx, profile.hostVersion)
  }
  await ctx.plugin(SessionStore)
  const sessionStore = ctx.reflect.get('sessions') as SessionStore

  const agents = new Map<string, DualHostAgentHandle>()
  const agentCreates: RecordedCreateCall[] = []
  const resumeCalls: string[] = []
  const activations: SubagentActivationSpec[] = []
  const commands = new Map<string, CommandDefinition>()
  const routes = new Map<string, ConnectionFetchRoute>()
  const projections = new Map<string, ProjectionDefinition<'agySwarm', unknown>>()
  const writableRoots: Array<{ sessionId: string; directory: string; disposed: boolean }> = []
  const composedPresets = new WeakMap<object, string>()
  const durableLogs = new Map<
    string,
    { readonly header?: { readonly id?: string }; readonly events: readonly SessionEvent[] }
  >()
  const pendingWrites = new Map<string, readonly SessionEvent[]>()
  const rawFixtures = new Map<string, PersistedFixtureEntry>()
  const openOps: PersistenceOpenRecord[] = []
  let sessionsFlushCalls = 0
  let persistenceFlushCalls = 0

  const createdListeners: Array<
    (payload: { agent: Agent; source: 'startup' }) => Promise<void> | void
  > = []

  ctx.on('session/flush', (session) => {
    sessionsFlushCalls += 1
    if (hooks.failNextSessionFlush) {
      hooks.failNextSessionFlush = false
      throw new Error('simulated session flush failure')
    }
    const snapshot = [...session.snapshotEvents()]
    pendingWrites.set(session.id, snapshot)
    durableLogs.set(session.id, { header: session.header, events: snapshot })
  })

  if (!hooks.omitSessionPersistence) {
    ctx.provide('sessionPersistence', {
      open: async (id: string, access: string) => {
        if (access !== 'read') {
          throw new Error(`unexpected persistence access ${access}`)
        }
        const fixture = rawFixtures.get(id)
        const durable = durableLogs.get(id)
        if (fixture === undefined && durable === undefined) {
          const err = new Error(`session "${id}" not found`)
          err.name = 'SessionPersistenceNotFoundError'
          throw err
        }
        const op: PersistenceOpenRecord = { id, access, readCalls: 0, closeCalls: 0 }
        openOps.push(op)
        return {
          header: { id: fixture?.headerId ?? durable?.header?.id ?? id },
          read: async (offset = 0) => {
            op.readCalls += 1
            if (fixture !== undefined) {
              if (fixture.readError !== undefined) throw fixture.readError
              return { eventState: 'shared-frozen', events: fixture.events.slice(offset) }
            }
            return { eventState: 'shared-frozen', events: (durable?.events ?? []).slice(offset) }
          },
          close: async () => {
            op.closeCalls += 1
          },
        }
      },
      flush: async () => {
        persistenceFlushCalls += 1
        for (const [id, events] of pendingWrites.entries()) {
          const existing = durableLogs.get(id)
          durableLogs.set(id, {
            ...(existing?.header !== undefined ? { header: existing.header } : {}),
            events,
          })
        }
        pendingWrites.clear()
      },
    })
  }

  const derivePresetFromSession = (session: SessionInterface): string => {
    const presetEv = readLastSessionEventData(session, 'permission/preset')
    const sandboxEv = readLastSessionEventData(session, 'sandbox/mode')
    const approvalEv = readLastSessionEventData(session, 'approval/policy')
    const preset = typeof presetEv?.['preset'] === 'string' ? presetEv['preset'] : null
    const sandbox =
      typeof sandboxEv?.['mode'] === 'string'
        ? sandboxEv['mode']
        : (hooks.defaultSandboxMode ?? 'workspace-write')
    const approvalPolicy = typeof approvalEv?.['policy'] === 'string' ? approvalEv['policy'] : 'ask'
    if (preset === 'auto' && sandbox === 'danger-full-access' && approvalPolicy === 'never') {
      return 'auto'
    }
    if (sandbox === 'read-only' && approvalPolicy === 'ask') {
      return 'read-only'
    }
    if (sandbox === 'workspace-write' && approvalPolicy === 'ask') {
      return 'workspace-write'
    }
    if (sandbox === 'danger-full-access' && approvalPolicy === 'never') {
      return 'danger-full-access'
    }
    return 'custom'
  }

  ctx.provide('permissionPresets', {
    current: (session: SessionInterface) => {
      if (hooks.failPermissionVerify && session.header.origin === 'subagent') {
        return 'default'
      }
      if (hooks.derivePermissionPresets) {
        return derivePresetFromSession(session)
      }
      const ev = readLastSessionEventData(session, 'permission/preset')
      return typeof ev?.['preset'] === 'string' ? ev['preset'] : 'default'
    },
  })

  const resolveSandboxOverride = (session: SessionInterface): string | undefined => {
    if (hooks.failSandboxVerify && session.header.origin === 'subagent') {
      return undefined
    }
    const ev = readLastSessionEventData(session, 'sandbox/mode')
    return typeof ev?.['mode'] === 'string' ? ev['mode'] : undefined
  }

  const readSessionCwd = (session: SessionInterface): string => {
    const cwd = readLastSessionEventData(session, 'workspace-root/change')?.['cwd']
    return typeof cwd === 'string' ? cwd : (session.header.cwd ?? wsDir)
  }

  const readSessionWdHost = (
    session: SessionInterface,
  ): { readonly id: string; readonly cwd: string } | undefined => {
    const host = readLastSessionEventData(session, 'workspace-root/change')?.['host'] as
      { readonly id?: unknown; readonly cwd?: unknown } | undefined
    if (host !== undefined && typeof host.id === 'string' && typeof host.cwd === 'string') {
      return { id: host.id, cwd: host.cwd }
    }
    return undefined
  }

  ctx.provide('sandboxPolicy', {
    defaultMode: hooks.defaultSandboxMode ?? 'workspace-write',
    resolve: (request?: { readonly session?: SessionInterface }) => {
      const session = request?.session
      const mode =
        (session !== undefined ? resolveSandboxOverride(session) : undefined) ??
        hooks.defaultSandboxMode ??
        'workspace-write'
      const workspaceRoot = session !== undefined ? readSessionCwd(session) : wsDir
      const additionalWritableRoots =
        session === undefined
          ? []
          : writableRoots
              .filter((entry) => !entry.disposed && entry.sessionId === session.id)
              .map((entry) => entry.directory)
      return {
        mode,
        workspaceRoot,
        ...(additionalWritableRoots.length > 0 ? { additionalWritableRoots } : {}),
      }
    },
    overrideOf: resolveSandboxOverride,
    registerWritableRoot: (session: SessionInterface, directory: string) => {
      const entry = { sessionId: session.id, directory, disposed: false }
      writableRoots.push(entry)
      return () => {
        entry.disposed = true
      }
    },
  })

  if (profile.line === '0.4') {
    const allowedHostsBySession = new Map<
      string,
      readonly (
        | { readonly kind: 'local' }
        | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }
      )[]
    >()
    ctx.provide('execHostPolicy', {
      currentHost: (session: SessionInterface) => {
        const host = readSessionWdHost(session)
        return host === undefined
          ? { kind: 'local' }
          : { kind: 'exec-host', id: host.id, cwd: host.cwd }
      },
      allowedHosts: (session: SessionInterface) =>
        allowedHostsBySession.get(session.id) ?? [{ kind: 'local' }],
      setAllowedHosts: (
        session: SessionInterface,
        hosts: readonly (
          | { readonly kind: 'local' }
          | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }
        )[],
      ) => {
        allowedHostsBySession.set(session.id, [...hosts])
      },
      canSwitchHosts: (session: SessionInterface) =>
        (allowedHostsBySession.get(session.id)?.length ?? 1) > 1,
    })
  }

  if (!hooks.omitApproval) {
    ctx.provide('approval', {
      overrideOf: (session: SessionInterface) => {
        const ev = readLastSessionEventData(session, 'approval/policy')
        return typeof ev?.['policy'] === 'string' ? ev['policy'] : undefined
      },
    })
  }

  ctx.provide('agentPresets', {
    composedPreset: (targetCtx: object) => composedPresets.get(targetCtx),
    composeFrom: (childCtx: object, parentCtx: object) => {
      if (hooks.failPresetCompose) {
        throw new Error('Parent preset revision is unavailable')
      }
      const preset = composedPresets.get(parentCtx)
      if (preset !== undefined) {
        composedPresets.set(childCtx, preset)
      }
      return preset
    },
    presetForSession: (session: SessionInterface) => session.header.agentPreset ?? null,
  })

  function buildAgentHandle(
    sessionId: string,
    opts: AgentOptions,
    session: SessionInterface,
    detachSession: () => void,
  ): DualHostAgentHandle {
    const tools = new Map<string, ToolDefinition>()
    const restrictions: ToolRestriction[] = []
    const followups: UserMessage[] = []
    const injected: UserMessage[] = []
    const steered: UserMessage[] = []
    const inboxQueue: UserMessage[] = []
    const modelSelections: ModelSelection[] = []
    const stopListeners: DualHostAgentHandle['stopListeners'] = []
    const statusListeners: DualHostAgentHandle['statusListeners'] = []
    const contextCleanupFns: Array<() => void> = []
    const inboxCounters = { clearCalls: 0, clearedDuringSetup: false }
    let currentSelection: ModelSelection = {
      provider: opts.provider ?? 'mock',
      model: opts.model ?? 'mock-fast',
    }

    const reflectAccessor = ctx.reflect as unknown as {
      readonly get: (key: string) => unknown
    }
    const agentCtx = {
      get: (key: string) => reflectAccessor.get(key),
      reflect: {
        get: (key: string) => reflectAccessor.get(key),
      },
      effect: (fn: () => (() => void) | void) => {
        const cleanup = fn()
        if (typeof cleanup === 'function') contextCleanupFns.push(cleanup)
        return () => {
          if (typeof cleanup === 'function') cleanup()
        }
      },
      on: (event: string, listener: (...args: never[]) => unknown) => {
        if (event === 'agent/turn-stopping') {
          const typed = listener as DualHostAgentHandle['stopListeners'][number]
          stopListeners.push(typed)
          return () => {
            const idx = stopListeners.indexOf(typed)
            if (idx >= 0) stopListeners.splice(idx, 1)
          }
        }
        if (event === 'agent/status') {
          const typed = listener as DualHostAgentHandle['statusListeners'][number]
          statusListeners.push(typed)
          return () => {
            const idx = statusListeners.indexOf(typed)
            if (idx >= 0) statusListeners.splice(idx, 1)
          }
        }
        const unsub = ctx.on(event as never, listener as never)
        contextCleanupFns.push(unsub)
        return unsub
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
          return () => {
            const idx = restrictions.indexOf(filter)
            if (idx >= 0) restrictions.splice(idx, 1)
          }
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
        current: () => currentSelection,
        select: (next: Readonly<ModelSelection>) => {
          currentSelection = { ...next }
          modelSelections.push({ ...next })
        },
      },
      inbox: {
        get nextTurn() {
          return [...inboxQueue]
        },
        nextStep: [],
        clear: () => {
          inboxCounters.clearCalls += 1
          inboxQueue.length = 0
        },
        append: (msg: UserMessage) => {
          inboxQueue.push(msg)
        },
        prepend: (msg: UserMessage) => {
          inboxQueue.unshift(msg)
        },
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

    const disposeSession = (): void => {
      agents.delete(sessionId)
      for (const fn of contextCleanupFns.splice(0)) {
        try {
          fn()
        } catch {
          continue
        }
      }
      detachSession()
    }

    const handle: DualHostAgentHandle = {
      agent,
      tools,
      restrictions,
      followups,
      injected,
      steered,
      inboxQueue,
      get inboxClearCalls() {
        return inboxCounters.clearCalls
      },
      set inboxClearCalls(value: number) {
        inboxCounters.clearCalls = value
      },
      get clearedDuringSetup() {
        return inboxCounters.clearedDuringSetup
      },
      set clearedDuringSetup(value: boolean) {
        inboxCounters.clearedDuringSetup = value
      },
      modelSelections,
      stopListeners,
      statusListeners,
      disposeSession,
    }
    agents.set(sessionId, handle)
    return handle
  }

  function spawnRootAgent(
    sessionId: string,
    opts: AgentOptions = { provider: 'mock', model: 'mock-fast' },
  ): DualHostAgentHandle {
    const header = buildSessionHeader(sessionId as SessionId, { cwd: wsDir, isSeeded: false })
    const data = createWritableSessionData(header, [], SessionLogOffset(0))
    const session = sessionStore.prepare(data as never, { mode: 'create' })
    const detach = sessionStore.enter(session)
    sessionStore.announce(session)
    return buildAgentHandle(sessionId, opts, session, detach)
  }

  ctx.provide('tools', { register: () => () => {}, restrict: () => () => {} })
  ctx.provide('commands', {
    register: (def: CommandDefinition) => {
      commands.set(def.name, def)
      return () => {
        commands.delete(def.name)
      }
    },
  })
  ctx.provide('systemPrompt', { getSectionOrder: () => 600, section: () => () => {} })
  ctx.provide('llm', mockLlm(hooks.onListProviders))
  const changeEvent = 'workspace-root/change'
  const workingDirectory = {
    get: (session: SessionInterface) => readSessionCwd(session),
    host: (session: SessionInterface) => readSessionWdHost(session),
    set: async (
      agent: Agent,
      cwd: string,
      _signal?: AbortSignal,
      ...rest: [{ readonly id: string; readonly cwd: string } | null] | []
    ) => {
      const hasHost = rest.length > 0
      const host = hasHost ? rest[0] : undefined
      const current = readSessionCwd(agent.session)
      const currentHost = readSessionWdHost(agent.session)
      const moved = current !== cwd
      const hostChanged =
        hasHost &&
        ((host === null && currentHost !== undefined) ||
          (host !== null && (currentHost?.id !== host?.id || currentHost?.cwd !== host?.cwd)))
      if (moved || hostChanged) {
        agent.session.append(
          changeEvent,
          host === undefined || host === null ? { cwd } : { cwd, host },
        )
      }
      return cwd
    },
  }
  ctx.provide('workingDirectory', workingDirectory)
  ctx.provide('sessionProjections', {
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

  const validateSeededParentSource = (
    checkedEvents: readonly SessionEvent[],
    inheritedEventCount: SessionLogOffset,
    parentSource: CreateAgentOptions['parentSource'],
  ) => {
    if (parentSource === undefined) {
      if (profile.line === '0.3') {
        throw Object.assign(new Error('seeded session requires parentSource'), {
          code: 'INVALID_BOUNDARY',
          name: 'SessionForkError',
        })
      }
      return
    }
    if (profile.line === '0.4' && Number(inheritedEventCount) !== Number(parentSource.endSeq)) {
      throw Object.assign(
        new Error(
          `fork inherits ${String(inheritedEventCount)} events but shares ${String(parentSource.endSeq)} with its parent`,
        ),
        {
          code: 'SESSION_FORK_INHERITED_COUNT_MISMATCH',
          name: 'HarnessError',
        },
      )
    }
    const persistedParent = durableLogs.get(parentSource.sessionId)
    const endSeq = Number(parentSource.endSeq)
    if (persistedParent === undefined || persistedParent.events.length < endSeq) {
      throw Object.assign(new Error('fork parent prefix not persisted'), {
        code: 'SESSION_FORK_PREFIX_NOT_PERSISTED',
        name: 'SessionForkError',
      })
    }
    if (checkedEvents.length < endSeq) {
      throw Object.assign(new Error('parentSource endSeq exceeds seed length'), {
        code: 'INVALID_BOUNDARY',
        name: 'SessionForkError',
      })
    }
    for (let i = 0; i < endSeq; i += 1) {
      if (JSON.stringify(checkedEvents[i]) !== JSON.stringify(persistedParent.events[i])) {
        throw Object.assign(new Error(`seed mismatch with parent at seq ${String(i)}`), {
          code: 'INVALID_BOUNDARY',
          name: 'SessionForkError',
        })
      }
    }
  }

  const finalizeCreatedAgent = async (
    sessionId: SessionId,
    data: ReturnType<typeof createWritableSessionData>,
    agentOptions: AgentOptions | undefined,
    setup: CreateAgentOptions['setup'],
    inboxSourceId: string | undefined,
  ) => {
    const session = sessionStore.prepare(data as never, { mode: 'create' })
    const detachSession = sessionStore.enter(session)
    sessionStore.announce(session)
    const handle = buildAgentHandle(sessionId, agentOptions ?? {}, session, detachSession)
    if (data.header.isSeeded && inboxSourceId !== undefined) {
      const sourceHandle = agents.get(inboxSourceId)
      if (sourceHandle !== undefined && sourceHandle.inboxQueue.length > 0) {
        handle.inboxQueue.push(...sourceHandle.inboxQueue)
      }
    }
    try {
      await setup?.(handle.agent.ctx, handle.agent)
      handle.clearedDuringSetup = handle.inboxClearCalls > 0 && handle.inboxQueue.length === 0
      if (hooks.derivePermissionPresets) {
        const ev = readLastSessionEventData(handle.agent.session, 'permission/preset')
        if (ev?.['preset'] === 'auto') {
          throw new Error('permission: cannot restore preset "auto" without its active integration')
        }
      }
      if (
        hooks.leakSubagentSandboxMode !== undefined &&
        handle.agent.session.header.origin === 'subagent'
      ) {
        ;(handle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
          'sandbox/mode',
          { mode: hooks.leakSubagentSandboxMode, source: 'user' },
        )
      }
      for (const fn of createdListeners) {
        await fn({ agent: handle.agent, source: 'startup' })
      }
    } catch (error) {
      handle.disposeSession()
      throw error
    }
    return {
      agent: handle.agent,
      dispose: async () => {
        handle.disposeSession()
      },
    }
  }

  if (profile.line === '0.4') {
    const dataSourceMap = new WeakMap<object, string | undefined>()
    ctx.provide('sessionData', {
      create: async (
        id: SessionId,
        meta?: CreateAgentOptions['meta'],
        createOpts?: {
          readonly seed?: readonly SessionEvent[]
          readonly inheritedEventCount?: SessionLogOffset
          readonly parentSource?: CreateAgentOptions['parentSource']
          readonly signal?: AbortSignal
        },
      ) => {
        createOpts?.signal?.throwIfAborted()
        const syntheticOpts = {
          sessionId: id,
          ...(meta !== undefined ? { meta } : {}),
          ...(createOpts?.seed !== undefined ? { seed: createOpts.seed } : {}),
          ...(createOpts?.inheritedEventCount !== undefined
            ? { inheritedEventCount: createOpts.inheritedEventCount }
            : {}),
          ...(createOpts?.parentSource !== undefined
            ? { parentSource: createOpts.parentSource }
            : {}),
        } as CreateAgentOptions
        hooks.onAgentCreate?.(syntheticOpts)
        agentCreates.push({
          sessionId: id,
          meta,
          ...(createOpts?.seed !== undefined ? { seed: createOpts.seed } : {}),
          ...(createOpts?.inheritedEventCount !== undefined
            ? { inheritedEventCount: createOpts.inheritedEventCount }
            : {}),
          ...(createOpts?.parentSource !== undefined
            ? { parentSource: createOpts.parentSource }
            : {}),
        })

        const isSeeded = Boolean(meta?.isSeeded)
        if (isSeeded && createOpts?.seed === undefined) {
          throw new Error('seeded session requires an explicit constructor seed')
        }
        const header = buildSessionHeader(id, meta)
        const checked = checkSessionLog(
          id,
          header,
          createOpts?.seed,
          createOpts?.inheritedEventCount,
          'snapshot',
        )
        validateSessionLog(
          checked.header,
          checked.events,
          checked.inheritedEventCount,
          undefined,
          sessionStore.messageProjections,
        )
        if (profile.validateParentSource && isSeeded) {
          validateSeededParentSource(
            checked.events,
            checked.inheritedEventCount,
            createOpts?.parentSource,
          )
        }
        const writable = createWritableSessionData(
          checked.header,
          checked.events,
          checked.inheritedEventCount,
        )
        dataSourceMap.set(writable, createOpts?.parentSource?.sessionId ?? meta?.parentSession)
        return writable
      },
    })

    ctx.provide('agents', {
      get: (id: string) => agents.get(id)?.agent,
      create: async (opts: CreateAgentOptions) => {
        if (
          opts.meta?.isSeeded === true ||
          opts.parentSource !== undefined ||
          opts.inheritedEventCount !== undefined ||
          (opts.seed !== undefined && opts.seed.length > 0)
        ) {
          throw Object.assign(
            new Error(
              'ctx.agents.create() starts an empty Session. Use ctx.agents.createFromData() to import or fork history.',
            ),
            { code: 'AGENT_INVALID_OPTIONS' },
          )
        }
        hooks.onAgentCreate?.(opts)
        agentCreates.push({ sessionId: opts.sessionId, meta: opts.meta })
        const header = buildSessionHeader(opts.sessionId, opts.meta)
        const writable = createWritableSessionData(header, [], SessionLogOffset(0))
        return finalizeCreatedAgent(
          opts.sessionId,
          writable,
          opts.agentOptions,
          opts.setup,
          undefined,
        )
      },
      createFromData: async (
        data: ReturnType<typeof createWritableSessionData>,
        opts?: {
          readonly mode?: string
          readonly agentOptions?: AgentOptions
          readonly setup?: CreateAgentOptions['setup']
          readonly signal?: AbortSignal
        },
      ) => {
        if (opts?.mode === 'restore') {
          await data.close()
          throw Object.assign(
            new Error("Replace mode: 'restore' with ctx.agents.resume({ resumeSessionId })."),
            { code: 'AGENT_INVALID_OPTIONS' },
          )
        }
        opts?.signal?.throwIfAborted()
        try {
          return await finalizeCreatedAgent(
            data.header.id,
            data,
            opts?.agentOptions,
            opts?.setup,
            dataSourceMap.get(data),
          )
        } catch (error) {
          await data.close().catch(() => undefined)
          throw error
        }
      },
      resume: async (opts: {
        readonly resumeSessionId: string
        readonly setup?: (childCtx: Context, childAgent: Agent) => Promise<void> | void
      }) => {
        resumeCalls.push(opts.resumeSessionId)
        const existing = agents.get(opts.resumeSessionId)
        if (existing !== undefined) {
          await opts.setup?.(existing.agent.ctx, existing.agent)
          return {
            agent: existing.agent,
            dispose: async () => {
              existing.disposeSession()
            },
          }
        }
        const fallback = spawnRootAgent(opts.resumeSessionId)
        await opts.setup?.(fallback.agent.ctx, fallback.agent)
        return {
          agent: fallback.agent,
          dispose: async () => {
            fallback.disposeSession()
          },
        }
      },
    })
  } else {
    ctx.provide('agents', {
      get: (id: string) => agents.get(id)?.agent,
      create: async (opts: CreateAgentOptions) => {
        hooks.onAgentCreate?.(opts)
        agentCreates.push({
          sessionId: opts.sessionId,
          meta: opts.meta,
          ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
          ...(opts.inheritedEventCount !== undefined
            ? { inheritedEventCount: opts.inheritedEventCount }
            : {}),
          ...(opts.parentSource !== undefined ? { parentSource: opts.parentSource } : {}),
        })

        const isSeeded = Boolean(opts.meta?.isSeeded)
        if (isSeeded && opts.seed === undefined) {
          throw new Error('seeded session requires an explicit constructor seed')
        }

        const header = buildSessionHeader(opts.sessionId, opts.meta)
        const checked = checkSessionLog(
          opts.sessionId,
          header,
          opts.seed,
          opts.inheritedEventCount,
          'snapshot',
        )
        validateSessionLog(
          checked.header,
          checked.events,
          checked.inheritedEventCount,
          undefined,
          sessionStore.messageProjections,
        )

        if (profile.validateParentSource && isSeeded) {
          validateSeededParentSource(checked.events, checked.inheritedEventCount, opts.parentSource)
        }

        const data = createWritableSessionData(
          checked.header,
          checked.events,
          checked.inheritedEventCount,
        )
        return finalizeCreatedAgent(
          opts.sessionId,
          data,
          opts.agentOptions,
          opts.setup,
          opts.parentSource?.sessionId,
        )
      },
      resume: async (opts: {
        readonly resumeSessionId: string
        readonly setup?: (childCtx: Context, childAgent: Agent) => Promise<void> | void
      }) => {
        resumeCalls.push(opts.resumeSessionId)
        const existing = agents.get(opts.resumeSessionId)
        if (existing !== undefined) {
          await opts.setup?.(existing.agent.ctx, existing.agent)
          return {
            agent: existing.agent,
            dispose: async () => {
              existing.disposeSession()
            },
          }
        }
        const fallback = spawnRootAgent(opts.resumeSessionId)
        await opts.setup?.(fallback.agent.ctx, fallback.agent)
        return {
          agent: fallback.agent,
          dispose: async () => {
            fallback.disposeSession()
          },
        }
      },
    })
  }

  ctx.provide('subagents', {
    startActivation: async (spec: SubagentActivationSpec) => {
      activations.push(spec)
      const id = spec.childId ?? (`child-${String(activations.length)}` as SessionId)
      const parentHeader = spec.parent.session.header
      const depth = (parentHeader.delegationDepth ?? 0) + 1
      const header = buildSessionHeader(id, {
        cwd: profile.line === '0.4' ? (parentHeader.cwd ?? wsDir) : (spec.cwd ?? wsDir),
        parentSession: spec.parent.id,
        isSeeded: false,
        origin: 'subagent',
        delegationDepth: depth,
      })
      const data = createWritableSessionData(header, [], SessionLogOffset(0))
      const session = sessionStore.prepare(data as never, { mode: 'create' })
      const detachSession = sessionStore.enter(session)
      sessionStore.announce(session)
      const handle = buildAgentHandle(id, spec.agentOptions ?? {}, session, detachSession)
      if (profile.line === '0.4' && spec.cwd !== undefined && spec.cwd !== header.cwd) {
        session.append(changeEvent, { cwd: spec.cwd })
      }
      const promptText = spec.prompt.map((part) => ('text' in part ? part.text : '')).join('\n')
      session.append(
        'user/message',
        createUserMessage({
          content: [{ type: 'text', text: promptText }],
          source: { kind: 'user' },
        }),
        { surfaceOp: 'append' },
      )
      for (const fn of createdListeners) {
        await fn({ agent: handle.agent, source: 'startup' })
      }
      const failReason = hooks.shouldFailStartActivation?.(spec) ?? null
      if (failReason !== null) {
        handle.disposeSession()
        throw new Error(failReason)
      }
      return {
        childId: id,
        name: spec.name ?? 'worker',
        messageId: 'msg-init',
        result: new Promise(() => {}),
        dispose: async () => {
          handle.disposeSession()
        },
      }
    },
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
    sessionStore,
    agents,
    agentCreates,
    resumeCalls,
    activations,
    commands,
    routes,
    projections,
    writableRoots,
    workingDirectory,
    composedPresets,
    durableLogs,
    pendingWrites,
    rawFixtures,
    openOps,
    getSessionsFlushCalls: () => sessionsFlushCalls,
    getPersistenceFlushCalls: () => persistenceFlushCalls,
    spawnRootAgent,
  }
}

function appendCompletedOrOpenTurn(
  session: SessionInterface,
  options: {
    readonly turn: number
    readonly userText: string
    readonly assistantText: string
    readonly closeTurn: boolean
  },
): void {
  session.append('turn/start', { turn: options.turn })
  session.append('step/start', { turn: options.turn, step: 1 })
  session.append(
    'user/message',
    createUserMessage({
      content: [{ type: 'text', text: options.userText }],
      source: { kind: 'user' },
    }),
    { surfaceOp: 'append' },
  )
  session.append(
    'assistant/message',
    {
      turn: options.turn,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: options.assistantText }],
        source: { provider: 'mock', model: 'mock-fast' },
      }),
      stream: [],
    },
    { surfaceOp: 'append' },
  )
  if (options.closeTurn) {
    session.append('step/end', { turn: options.turn, step: 1 })
    session.append('turn/end', { turn: options.turn, reason: { kind: 'completed' } })
  }
}

describe.each(DSH_HOST_PROFILES)('explicit-forks dual-host ($hostVersion)', (profile) => {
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

  async function startSwarm(
    hooks: DualHostHarnessHooks = {},
    root = mkdtempSync(join(tmpdir(), 'dsh-handoff-')),
  ) {
    if (!dirs.includes(root)) dirs.push(root)
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    const ctx = new Context()
    contexts.push(ctx)
    const harness = await createDualHostHarness(ctx, profile, ws, hooks)
    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)
    const coordinator = harness.spawnRootAgent('root-handoff')
    await ctx.agySwarm.activateForAgent(coordinator.agent, 'verify handoff')
    const swarm = ctx.agySwarm.getSwarm(coordinator.agent.id)!
    const add = (name: string, options: Readonly<Record<string, unknown>> = {}) =>
      swarm.executeTool('coordinator', 'swarm', {
        action: 'add',
        name,
        brief: `verify ${name}`,
        ...options,
      })
    const child = (name: string) => harness.agents.get(swarm.board.member(name)!.dsh_session_id!)!
    return { ctx, root, ws, swarm, harness, coordinator, add, child }
  }

  it('keeps a colliding DSH name reserved when a rejected fork is retried', async () => {
    const { swarm, coordinator, add } = await startSwarm()
    appendCompletedOrOpenTurn(coordinator.agent.session, {
      turn: 1,
      userText: 'investigate',
      assistantText: 'share this result',
      closeTurn: true,
    })
    const fork = { fork: 'coordinator' }
    expect(await add('foo_bar', fork)).toMatchObject({ ok: true })
    const log = swarm.board.boardFile
    renameSync(log, `${log}.bak`)
    mkdirSync(log)
    expect(await add('foo-bar', fork)).toMatchObject({ code: 'partial_failure' })
    rmSync(log, { recursive: true })
    renameSync(`${log}.bak`, log)
    expect(await add('foo-bar', fork)).toMatchObject({ ok: true })
    expect(swarm.board.member('foo_bar')?.dsh_subagent_name).toBe('foo-bar')
    expect(swarm.board.member('foo-bar')?.dsh_subagent_name).toBe('foo-bar-2')
  })

  it.each(['inherit', 'share', 'branch'])(
    'writes in the planned %s workspace after replaying a source directory change',
    async (workspace) => {
      const { ws, swarm, coordinator, harness, add, child } = await startSwarm()
      expect(await add('alpha')).toMatchObject({ ok: true })
      const source = child('alpha')
      for (const listener of source.statusListeners) {
        listener({ agent: source.agent, status: 'running' })
      }
      const sourceDir = join(ws, 'source')
      mkdirSync(sourceDir)
      await harness.workingDirectory.set(source.agent, sourceDir)
      appendCompletedOrOpenTurn(source.agent.session, {
        turn: 1,
        userText: 'investigate from subdirectory',
        assistantText: 'handoff',
        closeTurn: true,
      })
      if (workspace === 'branch') initBranchFixture(ws)
      const options = workspace === 'share' ? { workspace, paths: ['.'] } : { workspace }
      expect(await add('writer', { fork: 'alpha', ...options })).toMatchObject({ ok: true })
      expect(swarm.board.member('writer')!.workspace!.kind).toBe(workspace)
      if (workspace === 'branch')
        expect(swarm.board.member('writer')!.workspace!.worktree).toBe(true)
      const session = child('writer').agent.session
      const planned = swarm.board.member('writer')!.workspace!.path
      const actual = harness.workingDirectory.get(session)
      writeFileSync(join(actual, 'result'), 'checked')
      expect(existsSync(join(sourceDir, 'result'))).toBe(false)
      expect(existsSync(join(planned, 'result'))).toBe(true)
      expect(actual).toBe(planned)
      expect(harness.workingDirectory.get(coordinator.agent.session)).toBe(ws)
      expect(harness.workingDirectory.get(source.agent.session)).toBe(sourceDir)
    },
  )

  it('lets a coordinator end the turn after replacing a killed worker unless a real mention is unread', async () => {
    const { swarm, add } = await startSwarm()
    expect(await add('alpha')).toMatchObject({ ok: true })
    swarm.acceptUserInput('user-kill', 'confirm kill @alpha')
    expect(
      await swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: 'alpha' }),
    ).toMatchObject({ ok: true })
    expect(await add('successor')).toMatchObject({ ok: true })
    swarm.onTurnStart('coordinator')
    expect(swarm.checkStop('coordinator')).toEqual({ allow: true })
    swarm.onTurnStart('successor')
    expect(
      await swarm.executeTool('successor', 'post_message', {
        to: ['@coordinator'],
        text: '@coordinator need help',
      }),
    ).toMatchObject({ ok: true })
    expect(swarm.checkStop('coordinator')).toMatchObject({
      allow: false,
      unread: [{ agent: 'successor' }],
    })
  })

  it('reports an unavailable initial recipient instead of resuming it to deliver an assignment', async () => {
    const { ctx, coordinator, harness, swarm, add, child } = await startSwarm()
    appendCompletedOrOpenTurn(coordinator.agent.session, {
      turn: 1,
      userText: 'investigate',
      assistantText: 'evidence',
      closeTurn: true,
    })
    let lost = false
    ctx.on('agent/created', ({ agent }) => {
      if (lost) return
      lost = true
      harness.agents.get(agent.id)!.disposeSession()
    })
    const fork = { fork: 'coordinator' }
    expect(await add('reader', fork)).toMatchObject({
      ok: false,
      code: 'partial_failure',
      failed: ['reader'],
      started: [],
    })
    expect(harness.resumeCalls).toHaveLength(0)
    expect(swarm.board.member('reader')).toBeNull()
    expect(await add('reader', fork)).toMatchObject({ ok: true })
    expect(child('reader').followups).toHaveLength(1)
  })

  it('never resumes a source killed while the first child of a fork batch is being created', async () => {
    const { ctx, swarm, harness, add, child } = await startSwarm()
    expect(await add('alpha')).toMatchObject({ ok: true })
    const source = child('alpha')
    for (const listener of source.statusListeners) {
      listener({ agent: source.agent, status: 'running' })
    }
    appendCompletedOrOpenTurn(source.agent.session, {
      turn: 1,
      userText: 'investigate',
      assistantText: 'fixed evidence',
      closeTurn: true,
    })
    const prefix = source.agent.session.snapshotEvents()
    ctx.on('agent/created', async () => {
      if (swarm.board.member('alpha')?.killed) return
      swarm.acceptUserInput('user-kill', 'confirm kill @alpha')
      expect(
        await swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: 'alpha' }),
      ).toMatchObject({ ok: true })
    })
    expect(await add('pair', { fork: 'alpha', n: 2 })).toMatchObject({ ok: true })
    expect(swarm.board.member('alpha')?.killed).toBe(true)
    expect(harness.agents.has(source.agent.id)).toBe(false)
    expect(harness.resumeCalls).not.toContain(source.agent.id)
    for (const name of ['pair-1', 'pair-2']) {
      const worker = child(name)
      const session = worker.agent.session
      expect(session.snapshotEvents(0 as SessionLogOffset, session.inheritedEventCount)).toEqual(
        prefix,
      )
      expect(JSON.stringify(worker.followups)).toContain(
        '@alpha has been terminated and will not continue',
      )
    }
  })

  it.each(['kill', 'stop'])(
    'rejects a contiguous stale log after %s until the last ended turn is durable, even after reload',
    async (action) => {
      const hooks: DualHostHarnessHooks = {}
      const { ctx, root, swarm, harness, add, child } = await startSwarm(hooks)
      expect(await add('alpha')).toMatchObject({ ok: true })
      const source = child('alpha').agent
      swarm.onTurnStart('alpha')
      appendCompletedOrOpenTurn(source.session, {
        turn: 1,
        userText: 'investigate',
        assistantText: 'first result',
        closeTurn: true,
      })
      await harness.sessionStore.flush(source.session)
      const previous = harness.durableLogs.get(source.id)!
      appendCompletedOrOpenTurn(source.session, {
        turn: 2,
        userText: 'revise',
        assistantText: 'last result',
        closeTurn: true,
      })
      const latest = source.session.snapshotEvents()
      hooks.failNextSessionFlush = true
      if (action === 'kill') {
        swarm.acceptUserInput('user-kill', 'confirm kill @alpha')
        expect(
          await swarm.executeTool('coordinator', 'swarm', { action: 'kill', name: 'alpha' }),
        ).toMatchObject({ ok: true })
      } else {
        swarm.onTurnStart('coordinator')
        expect(
          await swarm.executeTool('coordinator', 'post_message', {
            to: [],
            text: '[done] checked',
          }),
        ).toMatchObject({ ok: true })
        await swarm.reopen()
      }
      const fork = { fork: 'alpha' }
      const head = swarm.board.head
      expect(hooks.failNextSessionFlush).toBe(false)
      expect(await add('reader', fork)).toMatchObject({ ok: false, code: 'source_unavailable' })
      expect(swarm.board.head).toBe(head)
      expect(swarm.board.member('reader')).toBeNull()
      expect(harness.openOps.at(-1)?.closeCalls).toBe(1)
      await ctx.fiber.dispose()
      const reloaded = await startSwarm({}, root)
      reloaded.harness.durableLogs.set(source.id, previous)
      expect(await reloaded.add('reader', fork)).toMatchObject({
        ok: false,
        code: 'source_unavailable',
      })
      reloaded.harness.durableLogs.set(source.id, { events: latest })
      expect(await reloaded.add('reader', fork)).toMatchObject({ ok: true })
      const session = reloaded.child('reader').agent.session
      expect(session.snapshotEvents(SessionLogOffset(0), session.inheritedEventCount)).toEqual(
        latest,
      )
      expect(reloaded.harness.resumeCalls).toHaveLength(0)
    },
  )

  it('inherits exact closed-turn boundaries for coordinator, self, and peer forks vs cold start', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    const dataDir = join(root, 'data')
    mkdirSync(ws, { recursive: true })
    writeFileSync(join(ws, 'app.ts'), 'export const retryLimit = 2\n', 'utf8')
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const harness = await createDualHostHarness(ctx, profile, ws)

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir,
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-forks')
    const swarmitRes = await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-swarmit' as never,
      agent: rootHandle.agent,
      rawInput: 'investigate and branch cleanly',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    expect(swarmitRes.kind).toBe('success')

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    appendCompletedOrOpenTurn(rootHandle.agent.session, {
      turn: 1,
      userText: 'Analyze baseline retry limit: 5',
      assistantText: 'COORD_PRIVATE_FACT_A_CLOSED_T1 old retry limit: 5',
      closeTurn: true,
    })
    const coordEndSeq = Number(rootHandle.agent.session.seq)

    appendCompletedOrOpenTurn(rootHandle.agent.session, {
      turn: 2,
      userText: 'Current open turn correction: retry limit: 2',
      assistantText: 'COORD_PRIVATE_FACT_B_OPEN_T2',
      closeTurn: false,
    })

    const alphaRes = (await coordSwarm.execute(
      { action: 'add', name: 'alpha', brief: 'gather peer investigation' },
      rootExec,
    )) as Record<string, unknown>
    expect(alphaRes).toMatchObject({ ok: true })
    expect(harness.activations).toHaveLength(1)
    expect(harness.activations[0]?.provider).toBe('spawn')

    const alphaId = harness.activations[0]!.childId!
    const alphaHandle = harness.agents.get(alphaId)!
    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }
    appendCompletedOrOpenTurn(alphaHandle.agent.session, {
      turn: 1,
      userText: 'Peer Turn 1 prompt',
      assistantText: 'PEER_PRIVATE_FACT_A_CLOSED_T1',
      closeTurn: true,
    })
    const alphaEndSeq = Number(alphaHandle.agent.session.seq)
    appendCompletedOrOpenTurn(alphaHandle.agent.session, {
      turn: 2,
      userText: 'Peer Turn 2 prompt',
      assistantText: 'PEER_PRIVATE_FACT_B_OPEN_T2',
      closeTurn: false,
    })

    const coordForkRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'coord-child',
        fork: 'coordinator',
        brief: 'Implement fix using retry limit: 2',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(coordForkRes).toMatchObject({ ok: true })

    const alphaSwarm = alphaHandle.tools.get('swarm')!
    const alphaExec = {
      agent: alphaHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const selfForkRes = (await alphaSwarm.execute(
      { action: 'add', name: 'self-child', fork: 'alpha', brief: 'Delegate self sub-slice' },
      alphaExec,
    )) as Record<string, unknown>
    expect(selfForkRes).toMatchObject({ ok: true })

    const peerForkRes = (await coordSwarm.execute(
      { action: 'add', name: 'peer-child', fork: 'alpha', brief: 'Peer continuation slice' },
      rootExec,
    )) as Record<string, unknown>
    expect(peerForkRes).toMatchObject({ ok: true })

    const coldCtrlRes = (await coordSwarm.execute(
      { action: 'add', name: 'cold-ctrl', brief: 'Fresh independent verification' },
      rootExec,
    )) as Record<string, unknown>
    expect(coldCtrlRes).toMatchObject({ ok: true })

    await Promise.resolve()

    expect(harness.agentCreates).toHaveLength(3)
    expect(harness.activations).toHaveLength(2)
    expect(harness.activations[1]?.provider).toBe('spawn')

    const orchestrator = ctx.agySwarm.getSwarm('root-forks')!
    const boardJson = JSON.stringify(orchestrator.board.posts())
    expect(boardJson).not.toContain('COORD_PRIVATE_FACT_A_CLOSED_T1')
    expect(boardJson).not.toContain('COORD_PRIVATE_FACT_B_OPEN_T2')
    expect(boardJson).not.toContain('PEER_PRIVATE_FACT_A_CLOSED_T1')
    expect(boardJson).not.toContain('PEER_PRIVATE_FACT_B_OPEN_T2')

    const forkExpectations = [
      {
        createCall: harness.agentCreates[0]!,
        childName: 'coord-child',
        sourceName: 'coordinator',
        sourceSession: rootHandle.agent.session,
        expectedEndSeq: coordEndSeq,
        expectedFact: 'COORD_PRIVATE_FACT_A_CLOSED_T1',
        excludedFact: 'COORD_PRIVATE_FACT_B_OPEN_T2',
        expectedBrief: '@coord-child Implement fix using retry limit: 2',
      },
      {
        createCall: harness.agentCreates[1]!,
        childName: 'self-child',
        sourceName: 'alpha',
        sourceSession: alphaHandle.agent.session,
        expectedEndSeq: alphaEndSeq,
        expectedFact: 'PEER_PRIVATE_FACT_A_CLOSED_T1',
        excludedFact: 'PEER_PRIVATE_FACT_B_OPEN_T2',
        expectedBrief: '@self-child Delegate self sub-slice',
      },
      {
        createCall: harness.agentCreates[2]!,
        childName: 'peer-child',
        sourceName: 'alpha',
        sourceSession: alphaHandle.agent.session,
        expectedEndSeq: alphaEndSeq,
        expectedFact: 'PEER_PRIVATE_FACT_A_CLOSED_T1',
        excludedFact: 'PEER_PRIVATE_FACT_B_OPEN_T2',
        expectedBrief: '@peer-child Peer continuation slice',
      },
    ] as const

    for (const item of forkExpectations) {
      expect(item.createCall.meta?.isSeeded).toBe(true)
      expect(item.createCall.meta?.origin).toBe('subagent')
      expect(Number(item.createCall.inheritedEventCount)).toBe(item.expectedEndSeq)
      if (profile.validateParentSource) {
        expect(item.createCall.parentSource).toEqual({
          sessionId: item.sourceSession.id,
          endSeq: item.expectedEndSeq,
        })
      }

      const childHandle = harness.agents.get(item.createCall.sessionId)!
      expect(childHandle).toBeDefined()
      expect(Number(childHandle.agent.session.inheritedEventCount)).toBe(item.expectedEndSeq)

      const inheritedSlice = childHandle.agent.session.snapshotEvents(
        SessionLogOffset(0),
        SessionLogOffset(item.expectedEndSeq),
      )
      const expectedSourcePrefix = item.sourceSession.snapshotEvents(
        SessionLogOffset(0),
        SessionLogOffset(item.expectedEndSeq),
      )
      expect(inheritedSlice).toEqual(expectedSourcePrefix)

      const checked = checkSessionLog(
        childHandle.agent.id,
        childHandle.agent.session.header,
        childHandle.agent.session.snapshotEvents(),
        childHandle.agent.session.inheritedEventCount,
        'snapshot',
      )
      validateSessionLog(
        checked.header,
        checked.events,
        checked.inheritedEventCount,
        undefined,
        harness.sessionStore.messageProjections,
      )

      const derivedJson = JSON.stringify(childHandle.agent.session.deriveMessages())
      expect(derivedJson).toContain(item.expectedFact)
      expect(derivedJson).not.toContain(item.excludedFact)

      expect(childHandle.injected).toHaveLength(0)
      expect(childHandle.followups).toHaveLength(1)
      const followup = childHandle.followups[0]!
      expect(followup.source.kind).toBe('agy-swarm/board-wake')
      const block = followup.content[0] as { readonly type: string; readonly text: string }
      expect(block.type).toBe('text')

      const idxNoticeOpen = block.text.indexOf('<fork_notice>')
      const idxNoticeClose = block.text.indexOf('</fork_notice>')
      const idxPreamble = block.text.indexOf(
        `You are @${item.childName}. Everything before this turn is @${item.sourceName}'s memory, copied when you were started, and @${item.sourceName} is still working with its own copy`,
      )
      const idxBrief = block.text.indexOf(item.expectedBrief)
      expect(idxNoticeOpen).toBeGreaterThanOrEqual(0)
      expect(idxNoticeClose).toBeGreaterThan(idxNoticeOpen)
      expect(idxPreamble).toBeGreaterThan(idxNoticeClose)
      expect(idxBrief).toBeGreaterThan(idxPreamble)
    }

    const coldChildId = harness.activations[1]!.childId!
    const coldChildHandle = harness.agents.get(coldChildId)!
    expect(coldChildHandle.agent.session.header.isSeeded).toBe(false)
    expect(Number(coldChildHandle.agent.session.inheritedEventCount)).toBe(0)
    const coldDerivedJson = JSON.stringify(coldChildHandle.agent.session.deriveMessages())
    expect(coldDerivedJson).not.toContain('COORD_PRIVATE_FACT_A_CLOSED_T1')
    expect(coldDerivedJson).not.toContain('COORD_PRIVATE_FACT_B_OPEN_T2')
    expect(coldDerivedJson).not.toContain('PEER_PRIVATE_FACT_A_CLOSED_T1')
    expect(coldDerivedJson).not.toContain('PEER_PRIVATE_FACT_B_OPEN_T2')
    expect(coldDerivedJson).not.toContain('<fork_notice>')
  })

  it('normalizes failed and cancelled turn-end tool tails and locks one immutable prefix across concurrent batch races', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-race-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    let listHook: (() => void) | undefined
    let createHook: ((opts: CreateAgentOptions) => void) | undefined
    const harness = await createDualHostHarness(ctx, profile, ws, {
      onListProviders: () => listHook?.(),
      onAgentCreate: (opts) => createHook?.(opts),
    })

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 10,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-race')
    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-race' as never,
      agent: rootHandle.agent,
      rawInput: 'verify failed/cancelled tails and batch race',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    await coordSwarm.execute(
      { action: 'add', name: 'alpha', brief: 'run cancelled tail' },
      rootExec,
    )
    const alphaId = harness.activations[0]!.childId!
    const alphaHandle = harness.agents.get(alphaId)!
    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }

    const abortStartedId = 'call_abort_started' as ToolCallId
    const abortNotStartedId = 'call_abort_not_started' as ToolCallId
    alphaHandle.agent.session.append('turn/start', { turn: 1 })
    alphaHandle.agent.session.append('step/start', { turn: 1, step: 1 })
    alphaHandle.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'CANCEL_T1_USER' }],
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
            { type: 'text', text: 'CANCELLED_TURN1_FACT' },
            { type: 'tool-call', id: abortStartedId, name: 'read_file', arguments: '{}' },
            { type: 'tool-call', id: abortNotStartedId, name: 'grep', arguments: '{}' },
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
      callId: abortStartedId,
      name: 'read_file',
      arguments: '{}',
    })
    const verbatimAbortPrefixLen = Number(alphaHandle.agent.session.seq)
    alphaHandle.agent.session.append('turn/end', {
      turn: 1,
      reason: { kind: 'aborted', reason: { kind: 'user' } },
    })

    appendCompletedOrOpenTurn(alphaHandle.agent.session, {
      turn: 2,
      userText: 'open turn after cancel',
      assistantText: 'OPEN_AFTER_CANCEL_FACT',
      closeTurn: false,
    })

    const cancelForkRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta-cancel', fork: 'alpha', brief: 'resume after cancel' },
      rootExec,
    )) as Record<string, unknown>
    expect(cancelForkRes).toMatchObject({ ok: true })
    expect(harness.agentCreates).toHaveLength(1)

    const cancelCreate = harness.agentCreates[0]!
    const cancelChild = harness.agents.get(cancelCreate.sessionId)!
    const checkedCancel = checkSessionLog(
      cancelChild.agent.id,
      cancelChild.agent.session.header,
      cancelChild.agent.session.snapshotEvents(),
      cancelChild.agent.session.inheritedEventCount,
      'snapshot',
    )
    validateSessionLog(
      checkedCancel.header,
      checkedCancel.events,
      checkedCancel.inheritedEventCount,
      undefined,
      harness.sessionStore.messageProjections,
    )
    if (profile.validateParentSource) {
      if (profile.line === '0.4') {
        expect(cancelCreate.parentSource).toBeUndefined()
        expect(cancelCreate.meta?.isSeeded).toBe(true)
        expect(Number(cancelCreate.inheritedEventCount)).toBeGreaterThan(verbatimAbortPrefixLen)
      } else {
        expect(cancelCreate.parentSource).toEqual({
          sessionId: alphaId,
          endSeq: verbatimAbortPrefixLen,
        })
        expect(Number(cancelCreate.parentSource?.endSeq)).toBeLessThan(
          Number(cancelCreate.inheritedEventCount),
        )
      }
    }
    const cancelMsgs = cancelChild.agent.session.deriveMessages()
    expect(cancelMsgs.map((m) => m.role)).toEqual(['user', 'user', 'assistant', 'tool', 'tool'])
    expect(cancelMsgs.filter((m) => m.role === 'tool').map((m) => m.toolCallId)).toEqual([
      abortStartedId,
      abortNotStartedId,
    ])
    const cancelEventsJson = JSON.stringify(cancelChild.agent.session.snapshotEvents())
    expect(cancelEventsJson).toContain(TOOL_OUTCOME_UNKNOWN)
    expect(cancelEventsJson).toContain(TOOL_NOT_STARTED)
    const cancelSerialized = JSON.stringify(cancelMsgs)
    expect(cancelSerialized).toContain('CANCELLED_TURN1_FACT')
    expect(cancelSerialized).not.toContain('OPEN_AFTER_CANCEL_FACT')

    const failedCallId = 'call_failed_err' as ToolCallId
    rootHandle.agent.session.append('turn/start', { turn: 1 })
    rootHandle.agent.session.append('step/start', { turn: 1, step: 1 })
    rootHandle.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'FAIL_T1_USER' }],
        source: { kind: 'user' },
      }),
      { surfaceOp: 'append' },
    )
    rootHandle.agent.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [
            { type: 'text', text: 'FAILED_TURN1_FACT' },
            { type: 'tool-call', id: failedCallId, name: 'bash', arguments: '{}' },
          ],
          source: { provider: 'mock', model: 'mock-fast' },
        }),
        stream: [],
      },
      { surfaceOp: 'append' },
    )
    rootHandle.agent.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: failedCallId,
      name: 'bash',
      arguments: '{}',
    })
    const verbatimErrorPrefixLen = Number(rootHandle.agent.session.seq)
    rootHandle.agent.session.append('step/end', { turn: 1, step: 1 })
    rootHandle.agent.session.append('turn/end', {
      turn: 1,
      reason: { kind: 'error', error: { message: 'execution error', code: 'TOOL_EXEC_FAIL' } },
    })

    appendCompletedOrOpenTurn(rootHandle.agent.session, {
      turn: 2,
      userText: 'open turn after error',
      assistantText: 'OPEN_AFTER_FAIL_FACT',
      closeTurn: false,
    })

    const failForkRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta-fail', fork: 'coordinator', brief: 'resume after error' },
      rootExec,
    )) as Record<string, unknown>
    expect(failForkRes).toMatchObject({ ok: true })
    expect(harness.agentCreates).toHaveLength(2)

    const failCreate = harness.agentCreates[1]!
    const failChild = harness.agents.get(failCreate.sessionId)!
    validateSessionLog(
      failChild.agent.session.header,
      failChild.agent.session.snapshotEvents(),
      failChild.agent.session.inheritedEventCount,
      undefined,
      harness.sessionStore.messageProjections,
    )
    if (profile.validateParentSource) {
      if (profile.line === '0.4') {
        expect(failCreate.parentSource).toBeUndefined()
        expect(failCreate.meta?.isSeeded).toBe(true)
        expect(Number(failCreate.inheritedEventCount)).toBeGreaterThan(verbatimErrorPrefixLen)
      } else {
        expect(failCreate.parentSource).toEqual({
          sessionId: rootHandle.agent.id,
          endSeq: verbatimErrorPrefixLen,
        })
      }
    }
    const failMsgs = failChild.agent.session.deriveMessages()
    expect(failMsgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool'])
    const failEventsJson = JSON.stringify(failChild.agent.session.snapshotEvents())
    expect(failEventsJson).toContain(TOOL_OUTCOME_UNKNOWN)
    const failSerialized = JSON.stringify(failMsgs)
    expect(failSerialized).toContain('FAILED_TURN1_FACT')
    expect(failSerialized).not.toContain('OPEN_AFTER_FAIL_FACT')

    await coordSwarm.execute({ action: 'add', name: 'racer', brief: 'run race source' }, rootExec)
    const racerId = harness.activations[1]!.childId!
    const racerHandle = harness.agents.get(racerId)!
    for (const listener of racerHandle.statusListeners) {
      listener({ agent: racerHandle.agent, status: 'running' })
    }
    appendCompletedOrOpenTurn(racerHandle.agent.session, {
      turn: 1,
      userText: 'race t1',
      assistantText: 'RACE_TURN1_FACT',
      closeTurn: true,
    })
    const raceTurn1EndSeq = Number(racerHandle.agent.session.seq)
    appendCompletedOrOpenTurn(racerHandle.agent.session, {
      turn: 2,
      userText: 'race t2',
      assistantText: 'RACE_OPEN_TURN2_FACT',
      closeTurn: false,
    })

    listHook = () => {
      listHook = undefined
      racerHandle.agent.session.append('step/end', { turn: 2, step: 1 })
      racerHandle.agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
      appendCompletedOrOpenTurn(racerHandle.agent.session, {
        turn: 3,
        userText: 'race t3 during listModels',
        assistantText: 'RACE_TURN3_DURING_LIST_FACT',
        closeTurn: true,
      })
    }

    let batchCreateStep = 0
    createHook = () => {
      batchCreateStep += 1
      if (batchCreateStep === 1) {
        appendCompletedOrOpenTurn(racerHandle.agent.session, {
          turn: 4,
          userText: 'race t4 between children',
          assistantText: 'RACE_TURN4_BETWEEN_CHILDREN_FACT',
          closeTurn: true,
        })
      }
    }

    const createsBeforeBatch = harness.agentCreates.length
    const batchRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'batch',
        tasks: ['slice A', 'slice B', 'slice C'],
        fork: 'racer',
        brief: 'parallel hypothesis test',
      },
      rootExec,
    )) as Record<string, unknown>
    createHook = undefined
    expect(batchRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const batchCreates = harness.agentCreates.slice(createsBeforeBatch)
    expect(batchCreates).toHaveLength(3)
    for (const entry of batchCreates) {
      expect(Number(entry.inheritedEventCount)).toBe(raceTurn1EndSeq)
      if (profile.validateParentSource) {
        expect(entry.parentSource).toEqual({
          sessionId: racerId,
          endSeq: raceTurn1EndSeq,
        })
      }
      const childHandle = harness.agents.get(entry.sessionId)!
      expect(childHandle.injected).toHaveLength(0)
      expect(childHandle.followups).toHaveLength(1)
      const inherited = childHandle.agent.session.snapshotEvents(
        SessionLogOffset(0),
        SessionLogOffset(raceTurn1EndSeq),
      )
      expect(inherited).toEqual(
        racerHandle.agent.session.snapshotEvents(
          SessionLogOffset(0),
          SessionLogOffset(raceTurn1EndSeq),
        ),
      )
      const derivedJson = JSON.stringify(childHandle.agent.session.deriveMessages())
      expect(derivedJson).toContain('RACE_TURN1_FACT')
      expect(derivedJson).not.toContain('RACE_OPEN_TURN2_FACT')
      expect(derivedJson).not.toContain('RACE_TURN3_DURING_LIST_FACT')
      expect(derivedJson).not.toContain('RACE_TURN4_BETWEEN_CHILDREN_FACT')
    }
  })

  it('forks killed and stopped sources via read-only persistence without resume, strips synthetic repairs, and rejects missing or unreadable logs', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-persisted-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const harness = await createDualHostHarness(ctx, profile, ws)

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 12,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-persisted')
    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-persisted' as never,
      agent: rootHandle.agent,
      rawInput: 'verify killed and stopped persisted forks',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext

    await coordSwarm.execute({ action: 'add', name: 'alpha', brief: 'slice alpha' }, rootExec)
    await coordSwarm.execute({ action: 'add', name: 'beta', brief: 'slice beta' }, rootExec)
    for (const listener of rootHandle.statusListeners) {
      listener({ agent: rootHandle.agent, status: 'running' })
    }

    const alphaId = harness.activations[0]!.childId!
    const alphaHandle = harness.agents.get(alphaId)!
    const betaId = harness.activations[1]!.childId!
    const betaHandle = harness.agents.get(betaId)!
    for (const listener of alphaHandle.statusListeners) {
      listener({ agent: alphaHandle.agent, status: 'running' })
    }
    for (const listener of betaHandle.statusListeners) {
      listener({ agent: betaHandle.agent, status: 'running' })
    }

    appendCompletedOrOpenTurn(alphaHandle.agent.session, {
      turn: 1,
      userText: 'alpha t1',
      assistantText: 'KILLED_CLOSED_FACT',
      closeTurn: true,
    })
    const alphaClosedEndSeq = Number(alphaHandle.agent.session.seq)
    appendCompletedOrOpenTurn(alphaHandle.agent.session, {
      turn: 2,
      userText: 'alpha t2 open',
      assistantText: 'KILLED_OPEN_FACT',
      closeTurn: false,
    })

    appendCompletedOrOpenTurn(betaHandle.agent.session, {
      turn: 1,
      userText: 'beta t1',
      assistantText: 'STOPPED_CLOSED_FACT',
      closeTurn: true,
    })
    const betaClosedEndSeq = Number(betaHandle.agent.session.seq)

    expect(harness.durableLogs.has(alphaId)).toBe(false)
    expect(harness.durableLogs.has(betaId)).toBe(false)

    ctx.agySwarm.getSwarm('root-persisted')!.acceptUserInput('user-kill', 'confirm kill @alpha')
    await coordSwarm.execute({ action: 'kill', name: 'alpha' }, rootExec)
    expect(harness.getSessionsFlushCalls()).toBeGreaterThanOrEqual(1)
    expect(harness.getPersistenceFlushCalls()).toBeGreaterThanOrEqual(1)
    expect(harness.durableLogs.has(alphaId)).toBe(true)
    expect(harness.agents.get(alphaId)).toBeUndefined()

    const coordPost = rootHandle.tools.get('post_message')!
    await coordPost.execute(
      { to: [], text: '[done] pausing round for stop persistence test' },
      rootExec,
    )
    expect(harness.durableLogs.has(betaId)).toBe(true)
    expect(harness.agents.get(betaId)).toBeUndefined()

    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-reopen' as never,
      agent: rootHandle.agent,
      rawInput: 'reopen round to fork stopped beta',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const orchestrator = ctx.agySwarm.getSwarm('root-persisted')!
    const alphaHeirRes = (await coordSwarm.execute(
      { action: 'add', name: 'alpha-heir', fork: 'alpha', brief: 'continue killed alpha' },
      rootExec,
    )) as Record<string, unknown>
    expect(alphaHeirRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const betaHeirRes = (await coordSwarm.execute(
      { action: 'add', name: 'beta-heir', fork: 'beta', brief: 'continue stopped beta' },
      rootExec,
    )) as Record<string, unknown>
    expect(betaHeirRes).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(harness.resumeCalls).toHaveLength(0)
    expect(harness.openOps).toHaveLength(2)
    expect(harness.openOps[0]).toEqual({ id: alphaId, access: 'read', readCalls: 1, closeCalls: 1 })
    expect(harness.openOps[1]).toEqual({ id: betaId, access: 'read', readCalls: 1, closeCalls: 1 })

    const alphaHeirCreate = harness.agentCreates[0]!
    expect(Number(alphaHeirCreate.inheritedEventCount)).toBe(alphaClosedEndSeq)
    const alphaHeirHandle = harness.agents.get(alphaHeirCreate.sessionId)!
    validateSessionLog(
      alphaHeirHandle.agent.session.header,
      alphaHeirHandle.agent.session.snapshotEvents(),
      alphaHeirHandle.agent.session.inheritedEventCount,
      undefined,
      harness.sessionStore.messageProjections,
    )
    const alphaHeirDerived = JSON.stringify(alphaHeirHandle.agent.session.deriveMessages())
    expect(alphaHeirDerived).toContain('KILLED_CLOSED_FACT')
    expect(alphaHeirDerived).not.toContain('KILLED_OPEN_FACT')
    expect(alphaHeirHandle.injected).toHaveLength(0)
    expect(alphaHeirHandle.followups).toHaveLength(1)
    const alphaHeirText = (alphaHeirHandle.followups[0]!.content[0] as { readonly text: string })
      .text
    expect(alphaHeirText).toContain('<fork_notice>')
    expect(alphaHeirText).toContain('@alpha has been terminated and will not continue')
    expect(alphaHeirText).not.toContain('still working')
    expect(alphaHeirText).toContain('@alpha-heir continue killed alpha')

    const alphaMember = orchestrator.board.member('alpha')!
    expect(alphaMember.killed).toBe(true)
    expect(alphaMember.status).toBe('stopped')
    expect(alphaMember.phase).toBe('killed')
    const reuseKilledRes = (await coordSwarm.execute(
      { action: 'add', name: 'alpha', brief: 'cannot reuse killed name' },
      rootExec,
    )) as Record<string, unknown>
    expect(reuseKilledRes['ok']).toBe(false)
    expect(reuseKilledRes['code']).toBe('invalid_request')

    const betaHeirCreate = harness.agentCreates[1]!
    expect(Number(betaHeirCreate.inheritedEventCount)).toBe(betaClosedEndSeq)
    const betaHeirHandle = harness.agents.get(betaHeirCreate.sessionId)!
    validateSessionLog(
      betaHeirHandle.agent.session.header,
      betaHeirHandle.agent.session.snapshotEvents(),
      betaHeirHandle.agent.session.inheritedEventCount,
      undefined,
      harness.sessionStore.messageProjections,
    )
    const betaHeirDerived = JSON.stringify(betaHeirHandle.agent.session.deriveMessages())
    expect(betaHeirDerived).toContain('STOPPED_CLOSED_FACT')
    expect(betaHeirHandle.injected).toHaveLength(0)
    expect(betaHeirHandle.followups).toHaveLength(1)
    const betaHeirText = (betaHeirHandle.followups[0]!.content[0] as { readonly text: string }).text
    expect(betaHeirText).toContain('<fork_notice>')
    expect(betaHeirText).toContain('@beta has stopped and will not continue')
    expect(betaHeirText).not.toContain('still working')
    expect(betaHeirText).toContain('@beta-heir continue stopped beta')
    expect(orchestrator.board.member('beta')?.status).toBe('stopped')
    expect(orchestrator.board.member('beta')?.killed).toBe(false)
    expect(harness.agents.get(betaId)).toBeUndefined()

    const registerStoppedFixture = (name: string, sessionId: string, killed: boolean): void => {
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

    registerStoppedFixture('missing-log', 'sess-missing', true)
    registerStoppedFixture('read-throws', 'sess-read-throws', false)
    registerStoppedFixture('corrupt-gap', 'sess-corrupt-gap', true)
    registerStoppedFixture('hdr-mismatch', 'sess-hdr-mismatch', false)
    registerStoppedFixture('empty-persisted', 'sess-empty-persisted', true)
    registerStoppedFixture('open-repaired-t1', 'sess-open-repaired-t1', true)
    registerStoppedFixture('open-repaired-ignorable', 'sess-open-repaired-ign', false)
    registerStoppedFixture('closed-plus-repaired-t2', 'sess-closed-plus-repaired-t2', false)
    registerStoppedFixture('killed-aborted-plus-int-t2', 'sess-killed-aborted-int-t2', true)

    harness.rawFixtures.set('sess-empty-persisted', { events: [] })
    harness.rawFixtures.set('sess-open-repaired-ign', {
      events: [
        { type: 'turn/start', seq: 0, time: 100, data: { turn: 1 } },
        { type: 'session/repair', seq: 1, time: 101, ignorable: true, data: { repair: true } },
        {
          type: 'turn/end',
          seq: 2,
          time: 102,
          ignorable: true,
          data: { turn: 1, reason: { kind: 'completed' } },
        },
      ],
    })

    harness.rawFixtures.set('sess-read-throws', {
      readError: new Error('EIO: disk read failed'),
      events: [],
    })
    harness.rawFixtures.set('sess-corrupt-gap', {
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
    harness.rawFixtures.set('sess-hdr-mismatch', {
      headerId: 'sess-other',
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

    const openT1CallId = 'call_open_t1' as ToolCallId
    const openT1Events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 100, data: { turn: 1 } },
      { type: 'step/start', seq: SessionSeq(1), time: 101, data: { turn: 1, step: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(2),
        time: 102,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'open t1 user' }],
          source: { kind: 'user' },
        }),
      },
      {
        type: 'assistant/message',
        seq: SessionSeq(3),
        time: 103,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [
              { type: 'text', text: 'OPEN_T1_REPAIRED_ONLY' },
              { type: 'tool-call', id: openT1CallId, name: 'read_file', arguments: '{}' },
            ],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
      },
      {
        type: 'tool/call',
        seq: SessionSeq(4),
        time: 104,
        data: { turn: 1, step: 1, callId: openT1CallId, name: 'read_file', arguments: '{}' },
      },
    ]
    const repairedOpenT1: readonly SessionEvent[] = [
      ...openT1Events,
      ...interruptedTurnClosers(openT1Events),
    ]
    harness.rawFixtures.set('sess-open-repaired-t1', {
      events: repairedOpenT1 as unknown as readonly Record<string, unknown>[],
    })

    const openT2CallId = 'call_open_t2' as ToolCallId
    const closedPlusOpenT2Events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 100, data: { turn: 1 } },
      { type: 'step/start', seq: SessionSeq(1), time: 101, data: { turn: 1, step: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(2),
        time: 102,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'real t1 user' }],
          source: { kind: 'user' },
        }),
      },
      {
        type: 'assistant/message',
        seq: SessionSeq(3),
        time: 103,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'REAL_COMPLETED_T1_FACT' }],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
      },
      { type: 'step/end', seq: SessionSeq(4), time: 104, data: { turn: 1, step: 1 } },
      {
        type: 'turn/end',
        seq: SessionSeq(5),
        time: 105,
        data: { turn: 1, reason: { kind: 'completed' } },
      },
      { type: 'turn/start', seq: SessionSeq(6), time: 200, data: { turn: 2 } },
      { type: 'step/start', seq: SessionSeq(7), time: 201, data: { turn: 2, step: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(8),
        time: 202,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'open t2 user' }],
          source: { kind: 'user' },
        }),
      },
      {
        type: 'assistant/message',
        seq: SessionSeq(9),
        time: 203,
        surfaceOp: 'append',
        data: {
          turn: 2,
          step: 1,
          message: createAssistantMessage({
            content: [
              { type: 'text', text: 'INTERRUPTED_T2_TAIL_FACT' },
              { type: 'tool-call', id: openT2CallId, name: 'bash', arguments: '{}' },
            ],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
      },
      {
        type: 'tool/call',
        seq: SessionSeq(10),
        time: 204,
        data: { turn: 2, step: 1, callId: openT2CallId, name: 'bash', arguments: '{}' },
      },
    ]
    const repairedClosedPlusT2: readonly SessionEvent[] = [
      ...closedPlusOpenT2Events,
      ...interruptedTurnClosers(closedPlusOpenT2Events),
    ]
    harness.rawFixtures.set('sess-closed-plus-repaired-t2', {
      events: repairedClosedPlusT2 as unknown as readonly Record<string, unknown>[],
    })
    harness.durableLogs.set('sess-closed-plus-repaired-t2', {
      header: buildSessionHeader('sess-closed-plus-repaired-t2' as SessionId, { isSeeded: false }),
      events: repairedClosedPlusT2,
    })

    const killedAbortedCallId = 'call_killed_aborted_t1' as ToolCallId
    const killedAbortedPlusIntT2: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 100, data: { turn: 1 } },
      { type: 'step/start', seq: SessionSeq(1), time: 101, data: { turn: 1, step: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(2),
        time: 102,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'killed aborted t1 user' }],
          source: { kind: 'user' },
        }),
      },
      {
        type: 'assistant/message',
        seq: SessionSeq(3),
        time: 103,
        surfaceOp: 'append',
        data: {
          turn: 1,
          step: 1,
          message: createAssistantMessage({
            content: [
              { type: 'text', text: 'KILLED_ABORTED_T1_FACT' },
              { type: 'tool-call', id: killedAbortedCallId, name: 'read_file', arguments: '{}' },
            ],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
      },
      {
        type: 'tool/call',
        seq: SessionSeq(4),
        time: 104,
        data: { turn: 1, step: 1, callId: killedAbortedCallId, name: 'read_file', arguments: '{}' },
      },
      {
        type: 'turn/end',
        seq: SessionSeq(5),
        time: 105,
        data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
      },
      { type: 'turn/start', seq: SessionSeq(6), time: 200, data: { turn: 2 } },
      { type: 'step/start', seq: SessionSeq(7), time: 201, data: { turn: 2, step: 1 } },
      {
        type: 'user/message',
        seq: SessionSeq(8),
        time: 202,
        surfaceOp: 'append',
        data: createUserMessage({
          content: [{ type: 'text', text: 'killed int t2 user' }],
          source: { kind: 'user' },
        }),
      },
      {
        type: 'assistant/message',
        seq: SessionSeq(9),
        time: 203,
        surfaceOp: 'append',
        data: {
          turn: 2,
          step: 1,
          message: createAssistantMessage({
            content: [{ type: 'text', text: 'KILLED_INT_T2_TAIL' }],
            source: { provider: 'mock', model: 'mock-fast' },
          }),
          stream: [],
        },
      },
    ]
    const repairedKilledAbortedPlusIntT2: readonly SessionEvent[] = [
      ...killedAbortedPlusIntT2,
      ...interruptedTurnClosers(killedAbortedPlusIntT2),
    ]
    harness.rawFixtures.set('sess-killed-aborted-int-t2', {
      events: repairedKilledAbortedPlusIntT2 as unknown as readonly Record<string, unknown>[],
    })
    harness.durableLogs.set('sess-killed-aborted-int-t2', {
      header: buildSessionHeader('sess-killed-aborted-int-t2' as SessionId, { isSeeded: false }),
      events: repairedKilledAbortedPlusIntT2,
    })

    const headBeforeRejections = orchestrator.board.head
    const createsBeforeRejections = harness.agentCreates.length
    const expectedRejections: ReadonlyArray<
      readonly [string, 'source_unavailable' | 'no_ended_turn']
    > = [
      ['missing-log', 'source_unavailable'],
      ['read-throws', 'source_unavailable'],
      ['corrupt-gap', 'source_unavailable'],
      ['hdr-mismatch', 'source_unavailable'],
      ['empty-persisted', 'no_ended_turn'],
      ['open-repaired-t1', 'no_ended_turn'],
      ['open-repaired-ignorable', 'no_ended_turn'],
    ]

    for (const [idx, [sourceName, expectedCode]] of expectedRejections.entries()) {
      const childName = `bad-persisted-${String(idx)}`
      const res = (await coordSwarm.execute(
        { action: 'add', name: childName, fork: sourceName, brief: 'must reject cleanly' },
        rootExec,
      )) as Record<string, unknown>
      expect(Object.keys(res).sort()).toEqual(['code', 'ok', 'reason'])
      expect(res['ok']).toBe(false)
      expect(res['code']).toBe(expectedCode)
      expect(orchestrator.board.member(childName)).toBeNull()
    }
    expect(orchestrator.board.head).toBe(headBeforeRejections)
    expect(harness.agentCreates).toHaveLength(createsBeforeRejections)

    const validRepairedForkRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 't1-from-repaired-t2',
        fork: 'closed-plus-repaired-t2',
        brief: 'inherit only real completed turn 1',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(validRepairedForkRes).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(harness.agentCreates).toHaveLength(createsBeforeRejections + 1)
    const repairedT2Create = harness.agentCreates[createsBeforeRejections]!
    expect(Number(repairedT2Create.inheritedEventCount)).toBe(6)
    const repairedT2Child = harness.agents.get(repairedT2Create.sessionId)!
    validateSessionLog(
      repairedT2Child.agent.session.header,
      repairedT2Child.agent.session.snapshotEvents(),
      repairedT2Child.agent.session.inheritedEventCount,
      undefined,
      harness.sessionStore.messageProjections,
    )
    const repairedT2Derived = JSON.stringify(repairedT2Child.agent.session.deriveMessages())
    expect(repairedT2Derived).toContain('REAL_COMPLETED_T1_FACT')
    expect(repairedT2Derived).not.toContain('INTERRUPTED_T2_TAIL_FACT')
    expect(repairedT2Derived).not.toContain('interrupted-tool-result')
    const repairedT2Followup = (
      repairedT2Child.followups[0]!.content[0] as { readonly text: string }
    ).text
    expect(repairedT2Followup).toContain(
      '@closed-plus-repaired-t2 has stopped and will not continue',
    )

    const killedAbortedForkRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 't1-from-killed-aborted',
        fork: 'killed-aborted-plus-int-t2',
        brief: 'normalize killed aborted turn 1 and exclude interrupted turn 2',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(killedAbortedForkRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const killedAbortedCreate = harness.agentCreates[createsBeforeRejections + 1]!
    const killedAbortedChild = harness.agents.get(killedAbortedCreate.sessionId)!
    validateSessionLog(
      killedAbortedChild.agent.session.header,
      killedAbortedChild.agent.session.snapshotEvents(),
      killedAbortedChild.agent.session.inheritedEventCount,
      undefined,
      harness.sessionStore.messageProjections,
    )
    if (profile.validateParentSource) {
      if (profile.line === '0.4') {
        expect(killedAbortedCreate.parentSource).toBeUndefined()
        expect(killedAbortedCreate.meta?.isSeeded).toBe(true)
        expect(Number(killedAbortedCreate.inheritedEventCount)).toBeGreaterThan(5)
      } else {
        expect(killedAbortedCreate.parentSource).toEqual({
          sessionId: 'sess-killed-aborted-int-t2',
          endSeq: 5,
        })
      }
    }
    const killedAbortedMsgs = killedAbortedChild.agent.session.deriveMessages()
    expect(killedAbortedMsgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool'])
    expect(JSON.stringify(killedAbortedMsgs)).toContain('KILLED_ABORTED_T1_FACT')
    expect(JSON.stringify(killedAbortedMsgs)).not.toContain('KILLED_INT_T2_TAIL')
    expect(JSON.stringify(killedAbortedChild.agent.session.snapshotEvents())).toContain(
      TOOL_OUTCOME_UNKNOWN,
    )
    const killedAbortedFollowup = (
      killedAbortedChild.followups[0]!.content[0] as { readonly text: string }
    ).text
    expect(killedAbortedFollowup).toContain(
      '@killed-aborted-plus-int-t2 has been terminated and will not continue',
    )

    expect(harness.resumeCalls).toHaveLength(0)
    for (const op of harness.openOps) {
      expect(op.access).toBe('read')
      expect(op.closeCalls).toBe(1)
    }

    const ctxNoPers = new Context()
    contexts.push(ctxNoPers)
    const noPersHarness = await createDualHostHarness(ctxNoPers, profile, ws, {
      omitSessionPersistence: true,
    })
    await ctxNoPers.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data-no-pers'),
      maxLiveWorkers: 6,
      defaultWorkspaceMode: 'inherit',
    })
    await ctxNoPers.plugin(toolsEntry)
    await ctxNoPers.plugin(commandsEntry)
    const noPersRoot = noPersHarness.spawnRootAgent('root-no-pers')
    await noPersHarness.commands.get('swarmit')!.handler({
      commandId: 'cmd-no-pers' as never,
      agent: noPersRoot.agent,
      rawInput: 'verify missing sessionPersistence service',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const noPersSwarm = noPersRoot.tools.get('swarm')!
    const noPersExec = {
      agent: noPersRoot.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await noPersSwarm.execute({ action: 'add', name: 'gone', brief: 'to be killed' }, noPersExec)
    ctxNoPers.agySwarm.getSwarm('root-no-pers')!.acceptUserInput('user-kill', 'confirm kill @gone')
    await noPersSwarm.execute({ action: 'kill', name: 'gone' }, noPersExec)
    const noPersOrch = ctxNoPers.agySwarm.getSwarm('root-no-pers')!
    const noPersHeadBefore = noPersOrch.board.head
    const missingServiceRes = (await noPersSwarm.execute(
      { action: 'add', name: 'heir', fork: 'gone', brief: 'cannot read without service' },
      noPersExec,
    )) as Record<string, unknown>
    expect(Object.keys(missingServiceRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(missingServiceRes['ok']).toBe(false)
    expect(missingServiceRes['code']).toBe('source_unavailable')
    expect(noPersOrch.board.member('heir')).toBeNull()
    expect(noPersOrch.board.head).toBe(noPersHeadBefore)
    expect(noPersHarness.resumeCalls).toHaveLength(0)
  })

  it('delegates permissions on seeded children across both hosts and fails closed with fork_boundary_unsupported on gaps', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-perms-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const hooks: DualHostHarnessHooks = {}
    const harness = await createDualHostHarness(ctx, profile, ws, hooks)

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 10,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-perms')
    harness.composedPresets.set(rootHandle.agent.ctx, 'strict-preset')
    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'auto' },
    )
    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'workspace-write', source: 'user' },
    )

    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-perms' as never,
      agent: rootHandle.agent,
      rawInput: 'verify delegated permissions and boundary rejections',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('root-perms')!

    appendCompletedOrOpenTurn(rootHandle.agent.session, {
      turn: 1,
      userText: 'coord turn 1',
      assistantText: 'COORD_PERMS_FACT',
      closeTurn: true,
    })

    const childRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'perm-child',
        fork: 'coordinator',
        brief: 'verify delegated permissions',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(childRes).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(harness.agentCreates).toHaveLength(1)
    const childCreate = harness.agentCreates[0]!
    expect(childCreate.meta).toMatchObject({
      isSeeded: true,
      origin: 'subagent',
      delegationDepth: 1,
      agentPreset: 'strict-preset',
      parentSession: rootHandle.agent.id,
    })
    const childHandle = harness.agents.get(childCreate.sessionId)!
    expect(childHandle.agent.options.subagentDepth).toBe(1)
    expect(harness.composedPresets.get(childHandle.agent.ctx)).toBe('strict-preset')
    expect(readLastSessionEventData(childHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'workspace-write',
      source: 'delegation',
    })
    expect(readLastSessionEventData(childHandle.agent.session, 'approval/policy')).toEqual({
      policy: 'never',
      source: 'delegation',
    })
    expect(readLastSessionEventData(childHandle.agent.session, 'permission/preset')).toEqual({
      preset: 'auto',
    })
    validateSessionLog(
      childHandle.agent.session.header,
      childHandle.agent.session.snapshotEvents(),
      childHandle.agent.session.inheritedEventCount,
      undefined,
      harness.sessionStore.messageProjections,
    )

    for (const listener of childHandle.statusListeners) {
      listener({ agent: childHandle.agent, status: 'running' })
    }
    appendCompletedOrOpenTurn(childHandle.agent.session, {
      turn: 2,
      userText: 'child turn 2',
      assistantText: 'CHILD_PERMS_FACT',
      closeTurn: true,
    })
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
    await Promise.resolve()

    expect(harness.agentCreates).toHaveLength(2)
    const grandchildCreate = harness.agentCreates[1]!
    expect(grandchildCreate.meta).toMatchObject({
      isSeeded: true,
      origin: 'subagent',
      delegationDepth: 2,
      agentPreset: 'strict-preset',
      parentSession: childHandle.agent.id,
    })
    const grandchildHandle = harness.agents.get(grandchildCreate.sessionId)!
    expect(grandchildHandle.agent.options.subagentDepth).toBe(2)
    expect(readLastSessionEventData(grandchildHandle.agent.session, 'permission/preset')).toEqual({
      preset: 'danger-full-access',
    })
    expect(readLastSessionEventData(grandchildHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'read-only',
      source: 'delegation',
    })
    expect(readLastSessionEventData(grandchildHandle.agent.session, 'approval/policy')).toEqual({
      policy: 'never',
      source: 'delegation',
    })
    validateSessionLog(
      grandchildHandle.agent.session.header,
      grandchildHandle.agent.session.snapshotEvents(),
      grandchildHandle.agent.session.inheritedEventCount,
      undefined,
      harness.sessionStore.messageProjections,
    )

    const assertFailClosed = async (
      enableFailure: () => void,
      disableFailure: () => void,
    ): Promise<void> => {
      const headBefore = orchestrator.board.head
      const createsBefore = harness.agentCreates.length
      enableFailure()
      const res = (await coordSwarm.execute(
        {
          action: 'add',
          name: 'blocked-perm',
          fork: 'coordinator',
          brief: 'must fail closed',
          workspace: 'share',
          paths: ['.'],
        },
        rootExec,
      )) as Record<string, unknown>
      disableFailure()
      expect(Object.keys(res).sort()).toEqual(['code', 'ok', 'reason'])
      expect(res['ok']).toBe(false)
      expect(res['code']).toBe('fork_boundary_unsupported')
      expect(orchestrator.board.member('blocked-perm')).toBeNull()
      expect(orchestrator.board.head).toBe(headBefore)
      expectOnlyRegisteredRoots(orchestrator.board)
      for (const created of harness.agentCreates.slice(createsBefore)) {
        expect(harness.agents.get(created.sessionId)).toBeUndefined()
        const roots = harness.writableRoots.filter((entry) => entry.sessionId === created.sessionId)
        expect(roots.every((entry) => entry.disposed)).toBe(true)
      }
    }

    await assertFailClosed(
      () => {
        hooks.failPresetCompose = true
      },
      () => {
        hooks.failPresetCompose = false
      },
    )
    await assertFailClosed(
      () => {
        hooks.failSandboxVerify = true
      },
      () => {
        hooks.failSandboxVerify = false
      },
    )
    await assertFailClosed(
      () => {
        hooks.failPermissionVerify = true
      },
      () => {
        hooks.failPermissionVerify = false
      },
    )
    await assertFailClosed(
      () => {
        harness.durableLogs.delete(rootHandle.agent.id)
        hooks.failNextSessionFlush = true
      },
      () => {
        hooks.failNextSessionFlush = false
      },
    )

    const retryOk = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'blocked-perm',
        fork: 'coordinator',
        brief: 'succeeds cleanly after recovery',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(retryOk).toMatchObject({ ok: true })
    expect(orchestrator.board.member('blocked-perm')?.dsh_subagent_name).toBe('blocked-perm')
  })

  it('pins and downgrades caller permissions when lower-privileged callers fork elevated peers and fails closed on unbridgeable elevation', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-downgrade-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const hooks: DualHostHarnessHooks = {
      defaultSandboxMode: 'workspace-write',
      derivePermissionPresets: true,
    }
    const harness = await createDualHostHarness(ctx, profile, ws, hooks)

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 12,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-downgrade')
    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-downgrade' as never,
      agent: rootHandle.agent,
      rawInput: 'verify caller-vs-peer permission boundaries',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('root-downgrade')!

    appendCompletedOrOpenTurn(rootHandle.agent.session, {
      turn: 1,
      userText: 'coord turn 1',
      assistantText: 'COORD_BASE_FACT',
      closeTurn: true,
    })

    const selfForkRes = (await coordSwarm.execute(
      { action: 'add', name: 'unswitched-self', fork: 'coordinator', brief: 'no seed sandbox' },
      rootExec,
    )) as Record<string, unknown>
    expect(selfForkRes).toMatchObject({ ok: true })
    const selfForkHandle = harness.agents.get(harness.agentCreates[0]!.sessionId)!
    expect(readLastSessionEventData(selfForkHandle.agent.session, 'sandbox/mode')).toBeUndefined()

    await coordSwarm.execute(
      { action: 'add', name: 'elevated-dfa', brief: 'peer switched to danger-full-access' },
      rootExec,
    )
    const dfaId = harness.activations.find((a) => a.label === 'elevated-dfa')!.childId!
    const dfaHandle = harness.agents.get(dfaId)!
    for (const listener of dfaHandle.statusListeners) {
      listener({ agent: dfaHandle.agent, status: 'running' })
    }
    ;(dfaHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'danger-full-access', source: 'user' },
    )
    ;(dfaHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'approval/policy',
      { policy: 'never', source: 'user' },
    )
    ;(dfaHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'danger-full-access' },
    )
    appendCompletedOrOpenTurn(dfaHandle.agent.session, {
      turn: 1,
      userText: 'peer dfa turn 1',
      assistantText: 'DFA_PEER_FACT',
      closeTurn: true,
    })

    await coordSwarm.execute(
      { action: 'add', name: 'elevated-auto', brief: 'peer switched to auto' },
      rootExec,
    )
    const autoId = harness.activations.find((a) => a.label === 'elevated-auto')!.childId!
    const autoHandle = harness.agents.get(autoId)!
    for (const listener of autoHandle.statusListeners) {
      listener({ agent: autoHandle.agent, status: 'running' })
    }
    ;(autoHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'danger-full-access', source: 'user' },
    )
    ;(autoHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'approval/policy',
      { policy: 'ask', source: 'user' },
    )
    ;(autoHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'auto' },
    )
    appendCompletedOrOpenTurn(autoHandle.agent.session, {
      turn: 1,
      userText: 'peer auto turn 1',
      assistantText: 'AUTO_PEER_FACT',
      closeTurn: true,
    })

    const downFromDfaRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'child-from-dfa',
        fork: 'elevated-dfa',
        brief: 'downgrade danger-full-access peer to caller default workspace-write',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(downFromDfaRes).toMatchObject({ ok: true })
    const downDfaCreate = harness.agentCreates[harness.agentCreates.length - 1]!
    const downDfaHandle = harness.agents.get(downDfaCreate.sessionId)!
    expect(readLastSessionEventData(downDfaHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'workspace-write',
      source: 'delegation',
    })
    expect(readLastSessionEventData(downDfaHandle.agent.session, 'approval/policy')).toEqual({
      policy: 'never',
      source: 'delegation',
    })
    const permPresetsSvc = ctx.reflect.get('permissionPresets') as {
      readonly current: (s: SessionInterface) => string
    }
    expect(['auto', 'danger-full-access']).not.toContain(
      permPresetsSvc.current(downDfaHandle.agent.session),
    )

    const downFromAutoRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'child-from-auto',
        fork: 'elevated-auto',
        brief: 'downgrade auto peer without auto restore crash',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(downFromAutoRes).toMatchObject({ ok: true })
    const downAutoCreate = harness.agentCreates[harness.agentCreates.length - 1]!
    const downAutoHandle = harness.agents.get(downAutoCreate.sessionId)!
    expect(readLastSessionEventData(downAutoHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'workspace-write',
      source: 'delegation',
    })
    expect(readLastSessionEventData(downAutoHandle.agent.session, 'approval/policy')).toEqual({
      policy: 'never',
      source: 'delegation',
    })
    expect(['auto', 'danger-full-access']).not.toContain(
      permPresetsSvc.current(downAutoHandle.agent.session),
    )

    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'read-only', source: 'user' },
    )
    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'read-only' },
    )
    const downReadOnlyRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'child-readonly',
        fork: 'elevated-auto',
        brief: 'pin caller explicit read-only over peer auto',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(downReadOnlyRes).toMatchObject({ ok: true })
    const downReadOnlyHandle = harness.agents.get(
      harness.agentCreates[harness.agentCreates.length - 1]!.sessionId,
    )!
    expect(readLastSessionEventData(downReadOnlyHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'read-only',
      source: 'delegation',
    })
    expect(['auto', 'danger-full-access']).not.toContain(
      permPresetsSvc.current(downReadOnlyHandle.agent.session),
    )

    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'approval/policy',
      { policy: 'never', source: 'user' },
    )
    expect(permPresetsSvc.current(rootHandle.agent.session)).toBe('custom')
    const customForkAutoRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'custom-fork-auto',
        fork: 'elevated-auto',
        brief: 'custom caller fails closed when peer preset is auto and auto is inactive',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(customForkAutoRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(customForkAutoRes['ok']).toBe(false)
    expect(customForkAutoRes['code']).toBe('fork_boundary_unsupported')
    expect(orchestrator.board.member('custom-fork-auto')).toBeNull()

    const ctxUnpinned = new Context()
    contexts.push(ctxUnpinned)
    const unpinnedHooks: DualHostHarnessHooks = {
      leakSubagentSandboxMode: 'danger-full-access',
    }
    const unpinnedHarness = await createDualHostHarness(ctxUnpinned, profile, ws, unpinnedHooks)
    await ctxUnpinned.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data-unpinned'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctxUnpinned.plugin(toolsEntry)
    await ctxUnpinned.plugin(commandsEntry)
    const unpinnedRoot = unpinnedHarness.spawnRootAgent('root-unpinned')
    await unpinnedHarness.commands.get('swarmit')!.handler({
      commandId: 'cmd-unpinned' as never,
      agent: unpinnedRoot.agent,
      rawInput: 'verify unbridgeable gaps fail closed',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const unpinnedSwarm = unpinnedRoot.tools.get('swarm')!
    const unpinnedExec = {
      agent: unpinnedRoot.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const unpinnedOrch = ctxUnpinned.agySwarm.getSwarm('root-unpinned')!
    appendCompletedOrOpenTurn(unpinnedRoot.agent.session, {
      turn: 1,
      userText: 't1',
      assistantText: 'UNPINNED_COORD',
      closeTurn: true,
    })

    const headBeforeLeak = unpinnedOrch.board.head
    const createsBeforeLeak = unpinnedHarness.agentCreates.length
    const leakedSandboxRes = (await unpinnedSwarm.execute(
      {
        action: 'add',
        name: 'leaked-child',
        fork: 'coordinator',
        brief: 'must fail closed if unexpected sandbox override appears',
        workspace: 'share',
        paths: ['.'],
      },
      unpinnedExec,
    )) as Record<string, unknown>
    expect(Object.keys(leakedSandboxRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(leakedSandboxRes['ok']).toBe(false)
    expect(leakedSandboxRes['code']).toBe('fork_boundary_unsupported')
    expect(unpinnedOrch.board.member('leaked-child')).toBeNull()
    expect(unpinnedOrch.board.head).toBe(headBeforeLeak)
    expectOnlyRegisteredRoots(unpinnedOrch.board)
    const leakedCreate = unpinnedHarness.agentCreates[createsBeforeLeak]!
    expect(unpinnedHarness.agents.get(leakedCreate.sessionId)).toBeUndefined()
    expect(
      unpinnedHarness.writableRoots
        .filter((entry) => entry.sessionId === leakedCreate.sessionId)
        .every((entry) => entry.disposed),
    ).toBe(true)
    const probeHandle = unpinnedHarness.spawnRootAgent(leakedCreate.sessionId)
    await expect(
      ctxUnpinned.agySwarm.activateForAgent(probeHandle.agent, ''),
    ).resolves.toMatchObject({
      swarmId: leakedCreate.sessionId,
    })
    unpinnedHooks.leakSubagentSandboxMode = undefined

    await unpinnedSwarm.execute(
      { action: 'add', name: 'peer-elev', brief: 'peer with elevated history' },
      unpinnedExec,
    )
    const peerElevId = unpinnedHarness.activations[0]!.childId!
    const peerElevHandle = unpinnedHarness.agents.get(peerElevId)!
    for (const listener of peerElevHandle.statusListeners) {
      listener({ agent: peerElevHandle.agent, status: 'running' })
    }
    ;(peerElevHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'danger-full-access', source: 'user' },
    )
    ;(peerElevHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'approval/policy',
      { policy: 'never', source: 'user' },
    )
    ;(peerElevHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'danger-full-access' },
    )
    appendCompletedOrOpenTurn(peerElevHandle.agent.session, {
      turn: 1,
      userText: 'peer elev',
      assistantText: 'PEER_ELEV_FACT',
      closeTurn: true,
    })

    const headBeforeNoDefault = unpinnedOrch.board.head
    const noDefaultSandboxRes = (await unpinnedSwarm.execute(
      {
        action: 'add',
        name: 'blocked-no-default',
        fork: 'peer-elev',
        brief: 'cannot bridge sandbox without caller override or defaultMode',
        workspace: 'share',
        paths: ['.'],
      },
      unpinnedExec,
    )) as Record<string, unknown>
    expect(Object.keys(noDefaultSandboxRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(noDefaultSandboxRes['ok']).toBe(false)
    expect(noDefaultSandboxRes['code']).toBe('fork_boundary_unsupported')
    expect(unpinnedOrch.board.member('blocked-no-default')).toBeNull()
    expect(unpinnedOrch.board.head).toBe(headBeforeNoDefault)
    expectOnlyRegisteredRoots(unpinnedOrch.board)

    ;(unpinnedRoot.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'workspace-write', source: 'user' },
    )
    const customCallerCreatesBefore = unpinnedHarness.agentCreates.length
    const customCallerRes = (await unpinnedSwarm.execute(
      {
        action: 'add',
        name: 'blocked-custom',
        fork: 'peer-elev',
        brief: 'default/custom caller fails closed when child preset stays danger-full-access',
        workspace: 'share',
        paths: ['.'],
      },
      unpinnedExec,
    )) as Record<string, unknown>
    expect(Object.keys(customCallerRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(customCallerRes['ok']).toBe(false)
    expect(customCallerRes['code']).toBe('fork_boundary_unsupported')
    expect(unpinnedOrch.board.member('blocked-custom')).toBeNull()
    expect(unpinnedOrch.board.head).toBe(headBeforeNoDefault)
    for (const created of unpinnedHarness.agentCreates.slice(customCallerCreatesBefore)) {
      expect(unpinnedHarness.agents.get(created.sessionId)).toBeUndefined()
      expect(
        unpinnedHarness.writableRoots
          .filter((entry) => entry.sessionId === created.sessionId)
          .every((entry) => entry.disposed),
      ).toBe(true)
    }

    ;(unpinnedRoot.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'workspace-write' },
    )
    const retryAfterPresetRes = (await unpinnedSwarm.execute(
      {
        action: 'add',
        name: 'blocked-custom',
        fork: 'peer-elev',
        brief: 'succeeds and downgrades cleanly once caller has workspace-write preset',
        workspace: 'share',
        paths: ['.'],
      },
      unpinnedExec,
    )) as Record<string, unknown>
    expect(retryAfterPresetRes).toMatchObject({ ok: true })
    expect(orchestrator.board.member('child-from-dfa')).not.toBeNull()
    expect(unpinnedOrch.board.member('blocked-custom')?.dsh_subagent_name).toBe('blocked-custom')

    const ctxNoApproval = new Context()
    contexts.push(ctxNoApproval)
    const noApprovalHarness = await createDualHostHarness(ctxNoApproval, profile, ws, {
      defaultSandboxMode: 'workspace-write',
      omitApproval: true,
    })
    await ctxNoApproval.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data-no-approval'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctxNoApproval.plugin(toolsEntry)
    await ctxNoApproval.plugin(commandsEntry)
    const noApprovalRoot = noApprovalHarness.spawnRootAgent('root-no-approval')
    await noApprovalHarness.commands.get('swarmit')!.handler({
      commandId: 'cmd-no-approval' as never,
      agent: noApprovalRoot.agent,
      rawInput: 'verify missing approval fails closed on approval/policy seed',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)
    const noApprovalSwarm = noApprovalRoot.tools.get('swarm')!
    const noApprovalExec = {
      agent: noApprovalRoot.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    await noApprovalSwarm.execute(
      { action: 'add', name: 'peer-approval', brief: 'has approval/policy event' },
      noApprovalExec,
    )
    const peerApprovalHandle = noApprovalHarness.agents.get(
      noApprovalHarness.activations[0]!.childId!,
    )!
    for (const listener of peerApprovalHandle.statusListeners) {
      listener({ agent: peerApprovalHandle.agent, status: 'running' })
    }
    ;(
      peerApprovalHandle.agent.session as unknown as { append(t: string, d: unknown): void }
    ).append('approval/policy', { policy: 'ask', source: 'user' })
    appendCompletedOrOpenTurn(peerApprovalHandle.agent.session, {
      turn: 1,
      userText: 't1',
      assistantText: 'PEER_APPROVAL',
      closeTurn: true,
    })
    const noApprovalRes = (await noApprovalSwarm.execute(
      {
        action: 'add',
        name: 'blocked-approval',
        fork: 'peer-approval',
        brief: 'must fail closed without approval service',
        workspace: 'share',
        paths: ['.'],
      },
      noApprovalExec,
    )) as Record<string, unknown>
    expect(Object.keys(noApprovalRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(noApprovalRes['ok']).toBe(false)
    expect(noApprovalRes['code']).toBe('fork_boundary_unsupported')
    expect(
      ctxNoApproval.agySwarm.getSwarm('root-no-approval')!.board.member('blocked-approval'),
    ).toBeNull()
  })

  it('enforces all six structured swarm add codes and recovers cleanly from Turn 1 mid-batch partial_failure', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-codes-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    let failActivationTarget: string | null = 'coldzero-1'
    let failCreateOnCall: number | null = null
    let createCallCounter = 0
    const hooks: DualHostHarnessHooks = {
      shouldFailStartActivation: (spec) => {
        if (failActivationTarget !== null && spec.label === failActivationTarget) {
          failActivationTarget = null
          return `simulated activation failure after agent/created for ${spec.label}`
        }
        return null
      },
      onAgentCreate: () => {
        createCallCounter += 1
        if (failCreateOnCall !== null && createCallCounter === failCreateOnCall) {
          failCreateOnCall = null
          hooks.failSandboxVerify = true
        }
      },
    }
    const harness = await createDualHostHarness(ctx, profile, ws, hooks)

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 10,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-codes')
    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'workspace-write', source: 'user' },
    )
    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-codes' as never,
      agent: rootHandle.agent,
      rawInput: 'verify all six swarm add codes and Turn 1 partial_failure recovery',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('root-codes')!

    for (const listener of rootHandle.statusListeners) {
      listener({ agent: rootHandle.agent, status: 'running' })
    }
    expect(rootHandle.tools.has('post_message')).toBe(false)
    expect(rootHandle.tools.has('read_board')).toBe(false)
    expect(rootHandle.tools.has('swarm_wait')).toBe(false)

    const coordTurn1NoEndedRes = (await coordSwarm.execute(
      { action: 'add', name: 'coord-t1-fail', fork: 'coordinator', brief: 'no ended turn yet' },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(coordTurn1NoEndedRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(coordTurn1NoEndedRes['ok']).toBe(false)
    expect(coordTurn1NoEndedRes['code']).toBe('no_ended_turn')
    expect(orchestrator.board.member('coord-t1-fail')).toBeNull()

    const projectionsBeforeZero = rootHandle.agent.session
      .snapshotEvents()
      .map((ev) => pluginRecordOf(ev))
      .filter((record) => record?.type === 'plugin:agy-swarm/state').length

    const zeroStartedRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'coldzero',
        n: 2,
        brief: 'fail on first',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(zeroStartedRes).sort()).toEqual([
      'code',
      'failed',
      'ok',
      'reason',
      'started',
      'unattempted',
    ])
    expect(zeroStartedRes['ok']).toBe(false)
    expect(zeroStartedRes['code']).toBe('partial_failure')
    expect(zeroStartedRes['started']).toEqual([])
    expectOnlyRegisteredRoots(orchestrator.board)
    expect(zeroStartedRes['failed']).toEqual(['coldzero-1'])
    expect(zeroStartedRes['unattempted']).toEqual(['coldzero-2'])
    expect(
      rootHandle.agent.session
        .snapshotEvents()
        .map((ev) => pluginRecordOf(ev))
        .filter((record) => record?.type === 'plugin:agy-swarm/state').length,
    ).toBe(projectionsBeforeZero)
    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).not.toBe(true)

    failActivationTarget = 'coldbatch-2'
    const coldPartialRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'coldbatch',
        tasks: ['slice 1', 'slice 2', 'slice 3'],
        brief: 'turn 1 partial failure batch',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(coldPartialRes).sort()).toEqual([
      'code',
      'failed',
      'ok',
      'reason',
      'started',
      'unattempted',
    ])
    expect(coldPartialRes['ok']).toBe(false)
    expect(coldPartialRes['code']).toBe('partial_failure')
    expect(coldPartialRes['started']).toEqual(['coldbatch-1'])
    expect(coldPartialRes['failed']).toEqual(['coldbatch-2'])
    expect(coldPartialRes['unattempted']).toEqual(['coldbatch-3'])

    const cold1Id = harness.activations.find((a) => a.label === 'coldbatch-1')!.childId!
    const cold2FailedId = harness.activations.find((a) => a.label === 'coldbatch-2')!.childId!
    expect(harness.agents.get(cold1Id)).toBeDefined()
    expect(harness.agents.get(cold2FailedId)).toBeUndefined()
    expect(orchestrator.board.member('coldbatch-1')).not.toBeNull()
    expect(orchestrator.board.member('coldbatch-2')).toBeNull()
    expect(orchestrator.board.member('coldbatch-3')).toBeNull()
    expect(existsSync(orchestrator.board.member('coldbatch-1')!.workspace!.path)).toBe(true)
    expectOnlyRegisteredRoots(orchestrator.board)
    expect(
      harness.writableRoots
        .filter((entry) => entry.sessionId === cold2FailedId)
        .every((entry) => entry.disposed),
    ).toBe(true)

    const projectionsAfterPartial = rootHandle.agent.session
      .snapshotEvents()
      .map((ev) => pluginRecordOf(ev))
      .filter((record) => record?.type === 'plugin:agy-swarm/state')
    expect(projectionsAfterPartial.length).toBe(projectionsBeforeZero)
    expect(projectionsAfterPartial.length).toBe(0)
    const latestProjData = orchestrator.board.projectionSummary()
    expect(latestProjData.members.map((m) => m.name).sort()).toEqual(['coldbatch-1', 'coordinator'])

    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).toBe(true)
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(false)

    for (const stopListener of rootHandle.stopListeners) {
      await stopListener({
        agent: rootHandle.agent,
        turn: 1,
        signal: new AbortController().signal,
      })
    }
    expect(rootHandle.tools.has('post_message')).toBe(false)

    rootHandle.agent.session.append('turn/start', { turn: 2 })
    expect(rootHandle.tools.has('post_message')).toBe(true)
    expect(rootHandle.tools.has('read_board')).toBe(true)
    expect(rootHandle.tools.has('swarm_wait')).toBe(true)
    expect(orchestrator.board.member('coordinator')?.boardToolsUnlocked).toBe(true)

    const cold1Handle = harness.agents.get(cold1Id)!
    await expect(ctx.agySwarm.activateForAgent(cold1Handle.agent, '')).rejects.toThrow(
      /root session/,
    )
    const cold2FailedProbe = harness.spawnRootAgent(cold2FailedId)
    await expect(ctx.agySwarm.activateForAgent(cold2FailedProbe.agent, '')).resolves.toMatchObject({
      swarmId: cold2FailedId,
    })

    for (const listener of cold1Handle.statusListeners) {
      listener({ agent: cold1Handle.agent, status: 'running' })
    }
    appendCompletedOrOpenTurn(cold1Handle.agent.session, {
      turn: 1,
      userText: 'source t1',
      assistantText: 'FORK_BATCH_SOURCE_FACT',
      closeTurn: true,
    })

    failCreateOnCall = createCallCounter + 2
    const forkPartialRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'forkbatch',
        tasks: ['slice A', 'slice B', 'slice C'],
        fork: 'coldbatch-1',
        brief: 'fork batch partial failure',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    hooks.failSandboxVerify = false
    expect(Object.keys(forkPartialRes).sort()).toEqual([
      'code',
      'failed',
      'ok',
      'reason',
      'started',
      'unattempted',
    ])
    expect(forkPartialRes['ok']).toBe(false)
    expect(forkPartialRes['code']).toBe('partial_failure')
    expect(forkPartialRes['started']).toEqual(['forkbatch-1'])
    expect(forkPartialRes['failed']).toEqual(['forkbatch-2'])
    expect(forkPartialRes['unattempted']).toEqual(['forkbatch-3'])

    await Promise.resolve()
    expect(harness.agentCreates).toHaveLength(2)
    const fork1Create = harness.agentCreates[0]!
    const fork2FailedCreate = harness.agentCreates[1]!
    const fork1Handle = harness.agents.get(fork1Create.sessionId)!
    expect(fork1Handle).toBeDefined()
    expect(harness.agents.get(fork2FailedCreate.sessionId)).toBeUndefined()
    expectOnlyRegisteredRoots(orchestrator.board)
    expect(
      harness.writableRoots
        .filter((entry) => entry.sessionId === fork2FailedCreate.sessionId)
        .every((entry) => entry.disposed),
    ).toBe(true)
    await expect(ctx.agySwarm.activateForAgent(fork1Handle.agent, '')).rejects.toThrow(
      /root session/,
    )
    const fork2FailedProbe = harness.spawnRootAgent(fork2FailedCreate.sessionId)
    await expect(ctx.agySwarm.activateForAgent(fork2FailedProbe.agent, '')).resolves.toMatchObject({
      swarmId: fork2FailedCreate.sessionId,
    })
    const fork1FollowupsBeforeRetry = fork1Handle.followups.length
    expect(fork1FollowupsBeforeRetry).toBe(1)

    const retry2Res = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'forkbatch-2',
        fork: 'coldbatch-1',
        brief: 'retry slice B',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(retry2Res).toMatchObject({ ok: true })
    const retry3Res = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'forkbatch-3',
        fork: 'coldbatch-1',
        brief: 'retry slice C',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(retry3Res).toMatchObject({ ok: true })
    await Promise.resolve()

    expect(orchestrator.board.member('forkbatch-2')?.dsh_subagent_name).toBe('forkbatch-2')
    expect(orchestrator.board.member('forkbatch-3')?.dsh_subagent_name).toBe('forkbatch-3')
    expect(fork1Handle.followups).toHaveLength(fork1FollowupsBeforeRetry)

    const retry2Create = harness.agentCreates[2]!
    const retry3Create = harness.agentCreates[3]!
    for (const created of [retry2Create, retry3Create]) {
      const handle = harness.agents.get(created.sessionId)!
      validateSessionLog(
        handle.agent.session.header,
        handle.agent.session.snapshotEvents(),
        handle.agent.session.inheritedEventCount,
        undefined,
        harness.sessionStore.messageProjections,
      )
      expect(JSON.stringify(handle.agent.session.deriveMessages())).toContain(
        'FORK_BATCH_SOURCE_FACT',
      )
    }

    await coordSwarm.execute(
      { action: 'channel', op: 'create', channel: 'archived-ch', topic: 'old' },
      rootExec,
    )
    await coordSwarm.execute({ action: 'channel', op: 'archive', channel: 'archived-ch' }, rootExec)
    await coordSwarm.execute(
      { action: 'add', name: 'starting-w', brief: 'not started yet' },
      rootExec,
    )

    const startingWorkerId = harness.activations.find((a) => a.label === 'starting-w')!.childId!
    const startingWorkerHandle = harness.agents.get(startingWorkerId)!
    await coordSwarm.execute({ action: 'add', name: 'meta-w', brief: 'metadata only' }, rootExec)
    const metaWorkerId = harness.activations.find((a) => a.label === 'meta-w')!.childId!
    const metaWorkerHandle = harness.agents.get(metaWorkerId)!
    for (const listener of metaWorkerHandle.statusListeners) {
      listener({ agent: metaWorkerHandle.agent, status: 'running' })
    }
    metaWorkerHandle.agent.session.append('request/header', {
      header: { config: { provider: 'mock', model: 'mock-fast' } },
      reason: 'initial',
    })
    metaWorkerHandle.agent.session.append(
      'system/message',
      {
        turn: 0,
        step: 0,
        message: {
          id: 'sys-meta-1' as never,
          role: 'system',
          source: { kind: 'system-prompt' },
          content: [{ type: 'text', text: 'system prompt metadata' }],
        },
      },
      { surfaceOp: 'append' },
    )

    const badToolWorkerRes = (await coordSwarm.execute(
      { action: 'add', name: 'bad-boundary', brief: 'unrepairable log' },
      rootExec,
    )) as Record<string, unknown>
    expect(badToolWorkerRes).toMatchObject({ ok: true })
    const badBoundaryId = harness.activations.find((a) => a.label === 'bad-boundary')!.childId!
    const badBoundaryHandle = harness.agents.get(badBoundaryId)!
    for (const listener of badBoundaryHandle.statusListeners) {
      listener({ agent: badBoundaryHandle.agent, status: 'running' })
    }
    badBoundaryHandle.agent.session.append('turn/start', { turn: 1 })
    badBoundaryHandle.agent.session.append('step/start', { turn: 1, step: 1 })
    badBoundaryHandle.agent.session.append(
      'user/message',
      createUserMessage({
        content: [{ type: 'text', text: 'bad orphan call' }],
        source: { kind: 'user' },
      }),
      { surfaceOp: 'append' },
    )
    badBoundaryHandle.agent.session.append('tool/call', {
      turn: 1,
      step: 1,
      callId: 'orphan_call_err' as ToolCallId,
      name: 'bash',
      arguments: '{}',
    })
    badBoundaryHandle.agent.session.append('turn/end', {
      turn: 1,
      reason: { kind: 'error', error: { message: 'broken', code: 'BROKEN' } },
    })

    await vi.waitFor(() => {
      expect(
        orchestrator.board
          .posts()
          .some(
            (post) => post.agent === 'system' && post.text.includes('bad-boundary failed its turn'),
          ),
      ).toBe(true)
    })

    const headBeforePreflight = orchestrator.board.head
    const createsBeforePreflight = harness.agentCreates.length
    const activationsBeforePreflight = harness.activations.length

    const preflightCases: ReadonlyArray<{
      readonly label: string
      readonly args: Readonly<Record<string, unknown>>
      readonly expectedCode:
        | 'invalid_request'
        | 'quota_exceeded'
        | 'source_unavailable'
        | 'no_ended_turn'
        | 'fork_boundary_unsupported'
    }> = [
      {
        label: 'invalid name',
        args: { action: 'add', name: '--Bad-Name', brief: 'x' },
        expectedCode: 'invalid_request',
      },
      {
        label: 'reserved name all',
        args: { action: 'add', name: 'all', brief: 'x' },
        expectedCode: 'invalid_request',
      },
      {
        label: 'empty brief',
        args: { action: 'add', name: 'valid-1', brief: '   ' },
        expectedCode: 'invalid_request',
      },
      {
        label: 'missing channel',
        args: { action: 'add', name: 'valid-2', brief: 'x', channels: ['no-such-channel'] },
        expectedCode: 'invalid_request',
      },
      {
        label: 'archived channel',
        args: { action: 'add', name: 'valid-3', brief: 'x', channels: ['archived-ch'] },
        expectedCode: 'invalid_request',
      },
      {
        label: 'empty model string',
        args: { action: 'add', name: 'valid-4b', brief: 'x', model: '' },
        expectedCode: 'invalid_request',
      },
      {
        label: 'unknown model',
        args: { action: 'add', name: 'valid-4', brief: 'x', model: 'unknown-model-xyz' },
        expectedCode: 'invalid_request',
      },
      {
        label: 'duplicate existing name',
        args: { action: 'add', name: 'coldbatch-1', brief: 'x' },
        expectedCode: 'invalid_request',
      },
      {
        label: 'empty fork string',
        args: { action: 'add', name: 'valid-5', fork: '@', brief: 'x' },
        expectedCode: 'invalid_request',
      },
      {
        label: 'empty fork string literal',
        args: { action: 'add', name: 'valid-5b', fork: '', brief: 'x' },
        expectedCode: 'invalid_request',
      },
      {
        label: 'quota exceeded',
        args: { action: 'add', name: 'quota', n: 4, brief: 'exceeds maxLiveWorkers=10' },
        expectedCode: 'quota_exceeded',
      },
      {
        label: 'unknown fork source',
        args: { action: 'add', name: 'valid-6', fork: 'nonexistent-member', brief: 'x' },
        expectedCode: 'source_unavailable',
      },
      {
        label: 'starting source',
        args: { action: 'add', name: 'valid-7', fork: 'starting-w', brief: 'x' },
        expectedCode: 'source_unavailable',
      },
      {
        label: 'metadata-only source',
        args: { action: 'add', name: 'valid-8', fork: 'meta-w', brief: 'x' },
        expectedCode: 'no_ended_turn',
      },
      {
        label: 'unrepairable fork boundary',
        args: { action: 'add', name: 'valid-10', fork: 'bad-boundary', brief: 'x' },
        expectedCode: 'fork_boundary_unsupported',
      },
    ]

    for (const testCase of preflightCases) {
      const targetName = String(testCase.args['name'])
      const res = (await coordSwarm.execute(testCase.args, rootExec)) as Record<string, unknown>
      expect(Object.keys(res).sort()).toEqual(['code', 'ok', 'reason'])
      expect(res['ok']).toBe(false)
      expect(res['code'], testCase.label).toBe(testCase.expectedCode)
      if (targetName !== 'coldbatch-1') {
        expect(orchestrator.board.member(targetName)).toBeNull()
      }
    }

    for (const listener of startingWorkerHandle.statusListeners) {
      listener({ agent: startingWorkerHandle.agent, status: 'running' })
    }
    const openFirstTurnRes = (await coordSwarm.execute(
      { action: 'add', name: 'valid-open-t1', fork: 'starting-w', brief: 'open turn 1' },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(openFirstTurnRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(openFirstTurnRes['ok']).toBe(false)
    expect(openFirstTurnRes['code']).toBe('no_ended_turn')
    expect(orchestrator.board.member('valid-open-t1')).toBeNull()

    appendCompletedOrOpenTurn(startingWorkerHandle.agent.session, {
      turn: 1,
      userText: 'open t1 user',
      assistantText: 'OPEN_T1_ONLY',
      closeTurn: false,
    })
    const openInProgressRes = (await coordSwarm.execute(
      { action: 'add', name: 'valid-open-progress', fork: 'starting-w', brief: 'open turn 1' },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(openInProgressRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(openInProgressRes['ok']).toBe(false)
    expect(openInProgressRes['code']).toBe('no_ended_turn')
    expect(orchestrator.board.member('valid-open-progress')).toBeNull()

    expect(orchestrator.board.head).toBe(headBeforePreflight)
    expect(harness.agentCreates).toHaveLength(createsBeforePreflight)
    expect(harness.activations).toHaveLength(activationsBeforePreflight)

    const origBoardAppend = orchestrator.board.append.bind(orchestrator.board)
    let failAppendTarget: string | null = 'appendfail-2'
    const appendSpy = vi.spyOn(orchestrator.board, 'append').mockImplementation(async (input) => {
      if (failAppendTarget !== null && input.text.includes(`@${failAppendTarget}`)) {
        failAppendTarget = null
        throw new Error('ENOSPC: simulated board append failure on appendfail-2')
      }
      return origBoardAppend(input)
    })
    const createsBeforeAppendFail = harness.agentCreates.length
    const appendFailRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'appendfail',
        n: 3,
        fork: 'coldbatch-1',
        brief: 'rollback after board.append fails on #2',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    appendSpy.mockRestore()
    expect(appendFailRes).toMatchObject({
      ok: false,
      code: 'partial_failure',
      started: ['appendfail-1'],
      failed: ['appendfail-2'],
      unattempted: ['appendfail-3'],
    })
    const appendFail2Id = harness.agentCreates[createsBeforeAppendFail + 1]!.sessionId
    expect(harness.agents.get(appendFail2Id)).toBeUndefined()
    expect(orchestrator.board.member('appendfail-2')).toBeNull()
    expectOnlyRegisteredRoots(orchestrator.board)
    expect(
      harness.writableRoots
        .filter((entry) => entry.sessionId === appendFail2Id)
        .every((entry) => entry.disposed),
    ).toBe(true)
  })

  it('maps SESSION_FORK_INHERITED_COUNT_MISMATCH on preflight and Turn-1 mid-batch partial_failure without cold-start fallback', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-count-mismatch-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    let mismatchOnCall: number | null = 1
    let createCounter = 0
    const hooks: DualHostHarnessHooks = {
      onAgentCreate: (opts) => {
        createCounter += 1
        if (mismatchOnCall !== null && createCounter === mismatchOnCall) {
          mismatchOnCall = null
          throw Object.assign(
            new Error(
              `session ${JSON.stringify(opts.sessionId)}: fork inherits 9 events but shares 5 with its parent`,
            ),
            {
              code: 'SESSION_FORK_INHERITED_COUNT_MISMATCH',
              name: 'HarnessError',
            },
          )
        }
      },
    }
    const harness = await createDualHostHarness(ctx, profile, ws, hooks)

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-mismatch')
    appendCompletedOrOpenTurn(rootHandle.agent.session, {
      turn: 1,
      userText: 'turn 1',
      assistantText: 'MISMATCH_SOURCE_FACT',
      closeTurn: true,
    })
    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-mismatch' as never,
      agent: rootHandle.agent,
      rawInput: 'verify SESSION_FORK_INHERITED_COUNT_MISMATCH mapping',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('root-mismatch')!

    for (const listener of rootHandle.statusListeners) {
      listener({ agent: rootHandle.agent, status: 'running' })
    }
    expect(rootHandle.tools.has('post_message')).toBe(false)

    const headBeforeSingle = orchestrator.board.head
    const activationsBefore = harness.activations.length
    const projectionsBeforeSingle = rootHandle.agent.session
      .snapshotEvents()
      .map((ev) => pluginRecordOf(ev))
      .filter((record) => record?.type === 'plugin:agy-swarm/state').length

    const singleRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'mismatch-single',
        fork: 'coordinator',
        brief: 'single worker count mismatch',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(singleRes).sort()).toEqual(['code', 'ok', 'reason'])
    expect(singleRes['ok']).toBe(false)
    expect(singleRes['code']).toBe('fork_boundary_unsupported')
    expect(orchestrator.board.member('mismatch-single')).toBeNull()
    expect(orchestrator.board.head).toBe(headBeforeSingle)
    expect(harness.activations).toHaveLength(activationsBefore)
    expectOnlyRegisteredRoots(orchestrator.board)
    expect(
      rootHandle.agent.session
        .snapshotEvents()
        .map((ev) => pluginRecordOf(ev))
        .filter((record) => record?.type === 'plugin:agy-swarm/state').length,
    ).toBe(projectionsBeforeSingle)

    mismatchOnCall = createCounter + 2
    const batchRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'mismatch',
        tasks: ['slice 1', 'slice 2', 'slice 3'],
        fork: 'coordinator',
        brief: 'batch count mismatch on #2',
        workspace: 'share',
        paths: ['.'],
      },
      rootExec,
    )) as Record<string, unknown>
    expect(Object.keys(batchRes).sort()).toEqual([
      'code',
      'failed',
      'ok',
      'reason',
      'started',
      'unattempted',
    ])
    expect(batchRes['ok']).toBe(false)
    expect(batchRes['code']).toBe('partial_failure')
    expect(batchRes['started']).toEqual(['mismatch-1'])
    expect(batchRes['failed']).toEqual(['mismatch-2'])
    expect(batchRes['unattempted']).toEqual(['mismatch-3'])
    expect(harness.activations).toHaveLength(activationsBefore)
    expect(orchestrator.board.member('mismatch-1')).not.toBeNull()
    expect(orchestrator.board.member('mismatch-2')).toBeNull()
    expect(orchestrator.board.member('mismatch-3')).toBeNull()
    expectOnlyRegisteredRoots(orchestrator.board)
    expect(orchestrator.board.member('coordinator')?.board_tools_unlock_pending).toBe(true)
    expect(
      rootHandle.agent.session
        .snapshotEvents()
        .map((ev) => pluginRecordOf(ev))
        .filter((record) => record?.type === 'plugin:agy-swarm/state').length,
    ).toBe(0)
    expect(
      orchestrator.board
        .projectionSummary()
        .members.map((m) => m.name)
        .sort(),
    ).toEqual(['coordinator', 'mismatch-1'])
  })

  it('clears forked child inbox queues during setup before ordered handoff while preserving source and resumed inboxes', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-inbox-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const harness = await createDualHostHarness(ctx, profile, ws)

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 8,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-inbox')
    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-inbox' as never,
      agent: rootHandle.agent,
      rawInput: 'verify child inbox clearing and source/resumed isolation',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('root-inbox')!

    appendCompletedOrOpenTurn(rootHandle.agent.session, {
      turn: 1,
      userText: 'coord work',
      assistantText: 'COORD_INBOX_FACT',
      closeTurn: true,
    })
    rootHandle.inboxQueue.push(
      createUserMessage({
        content: [{ type: 'text', text: 'SOURCE_QUEUED_MUST_STAY' }],
        source: { kind: 'user' },
      }),
    )

    const activeForkRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'inbox-child',
        fork: 'coordinator',
        brief: 'active fork inbox isolation',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(activeForkRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const childCreate = harness.agentCreates[0]!
    const childHandle = harness.agents.get(childCreate.sessionId)!
    expect(childHandle.clearedDuringSetup).toBe(true)
    expect(childHandle.inboxClearCalls).toBe(1)
    expect(childHandle.inboxQueue).toHaveLength(0)
    expect(rootHandle.inboxClearCalls).toBe(0)
    expect(rootHandle.inboxQueue).toHaveLength(1)
    expect(JSON.stringify(rootHandle.inboxQueue)).toContain('SOURCE_QUEUED_MUST_STAY')

    const assignmentText = (childHandle.followups[0]!.content[0] as { readonly text: string }).text
    const noticeIdx = assignmentText.indexOf('<fork_notice>')
    const preambleIdx = assignmentText.indexOf('You are @inbox-child')
    const briefIdx = assignmentText.indexOf('@inbox-child active fork inbox isolation')
    expect(noticeIdx).toBeGreaterThanOrEqual(0)
    expect(preambleIdx).toBeGreaterThan(noticeIdx)
    expect(briefIdx).toBeGreaterThan(preambleIdx)

    await coordSwarm.execute(
      { action: 'add', name: 'stopped-src', brief: 'to be killed' },
      rootExec,
    )
    const stoppedSrcId = harness.activations.find((a) => a.label === 'stopped-src')!.childId!
    const stoppedSrcHandle = harness.agents.get(stoppedSrcId)!
    for (const listener of stoppedSrcHandle.statusListeners) {
      listener({ agent: stoppedSrcHandle.agent, status: 'running' })
    }
    appendCompletedOrOpenTurn(stoppedSrcHandle.agent.session, {
      turn: 1,
      userText: 'prior worker turn',
      assistantText: 'INACTIVE_SOURCE_FACT',
      closeTurn: true,
    })
    stoppedSrcHandle.inboxQueue.push(
      createUserMessage({
        content: [{ type: 'text', text: 'KILLED_SOURCE_QUEUED_MUST_CLEAR' }],
        source: { kind: 'user' },
      }),
    )
    orchestrator.acceptUserInput('user-kill', 'confirm kill @stopped-src')
    await coordSwarm.execute({ action: 'kill', name: 'stopped-src' }, rootExec)
    const inactiveForkRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'inactive-heir',
        fork: 'stopped-src',
        brief: 'inactive fork inbox isolation',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(inactiveForkRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const inactiveHeirCreate = harness.agentCreates[harness.agentCreates.length - 1]!
    const inactiveHeirHandle = harness.agents.get(inactiveHeirCreate.sessionId)!
    expect(inactiveHeirHandle.clearedDuringSetup).toBe(true)
    expect(inactiveHeirHandle.inboxClearCalls).toBe(1)
    expect(inactiveHeirHandle.inboxQueue).toHaveLength(0)
    const inactiveAssignmentText = (
      inactiveHeirHandle.followups[0]!.content[0] as { readonly text: string }
    ).text
    const inactiveNoticeIdx = inactiveAssignmentText.indexOf('<fork_notice>')
    const inactivePreambleIdx = inactiveAssignmentText.indexOf(
      '@stopped-src has been terminated and will not continue',
    )
    const inactiveBriefIdx = inactiveAssignmentText.indexOf(
      '@inactive-heir inactive fork inbox isolation',
    )
    expect(inactiveNoticeIdx).toBeGreaterThanOrEqual(0)
    expect(inactivePreambleIdx).toBeGreaterThan(inactiveNoticeIdx)
    expect(inactiveBriefIdx).toBeGreaterThan(inactivePreambleIdx)

    await coordSwarm.execute(
      { action: 'add', name: 'resume-target', brief: 'resumed worker' },
      rootExec,
    )
    const resumeId = harness.activations.find((a) => a.label === 'resume-target')!.childId!
    const resumeHandle = harness.agents.get(resumeId)!
    resumeHandle.inboxQueue.push(
      createUserMessage({
        content: [{ type: 'text', text: 'RESUMED_QUEUED_MUST_STAY' }],
        source: { kind: 'user' },
      }),
    )
    const resumedSession = await ctx.agySwarmRuntime!.provider.resumeMemberSession({
      ctx,
      rootAgent: rootHandle.agent,
      referenceParent: rootHandle.agent,
      member: orchestrator.board.member('resume-target')!,
      sessionId: resumeId,
    })
    expect(resumedSession.agent.id).toBe(resumeId)
    expect(resumeHandle.inboxClearCalls).toBe(0)
    expect(resumeHandle.inboxQueue).toHaveLength(1)
    expect(JSON.stringify(resumeHandle.inboxQueue)).toContain('RESUMED_QUEUED_MUST_STAY')
  })

  it('keeps read-only Verifiers free of elevated permission/preset under real preset derivation and auto pinInitialPermission', async () => {
    const root = mkdtempSync(join(tmpdir(), `dsh-forks-verifier-preset-${profile.hostVersion}-`))
    const ws = join(root, 'ws')
    mkdirSync(ws, { recursive: true })
    dirs.push(root)

    const ctx = new Context()
    contexts.push(ctx)
    const harness = await createDualHostHarness(ctx, profile, ws, {
      defaultSandboxMode: 'workspace-write',
      derivePermissionPresets: true,
    })

    await ctx.plugin(hostEntry, {
      enabled: true,
      dataDir: join(root, 'data'),
      maxLiveWorkers: 10,
      defaultWorkspaceMode: 'inherit',
    })
    await ctx.plugin(toolsEntry)
    await ctx.plugin(commandsEntry)

    const rootHandle = harness.spawnRootAgent('root-verifier-preset')
    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'sandbox/mode',
      { mode: 'danger-full-access', source: 'user' },
    )
    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'approval/policy',
      { policy: 'never', source: 'user' },
    )
    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'auto' },
    )

    await harness.commands.get('swarmit')!.handler({
      commandId: 'cmd-verifier-preset' as never,
      agent: rootHandle.agent,
      rawInput: 'verify Verifier preset isolation under elevated auto caller',
      attachments: [],
      signal: new AbortController().signal,
    } as CommandInvocation)

    const coordSwarm = rootHandle.tools.get('swarm')!
    const rootExec = {
      agent: rootHandle.agent,
      signal: new AbortController().signal,
      concludeTurn: vi.fn(),
    } as unknown as ToolRunContext
    const orchestrator = ctx.agySwarm.getSwarm('root-verifier-preset')!
    const permPresetsSvc = ctx.reflect.get('permissionPresets') as {
      readonly current: (s: SessionInterface) => string
    }
    expect(permPresetsSvc.current(rootHandle.agent.session)).toBe('auto')

    await coordSwarm.execute(
      { action: 'add', name: 'verifier', role: 'verifier', brief: 'check contracts' },
      rootExec,
    )
    const verifierId = harness.activations.find((a) => a.label === 'verifier')!.childId!
    const verifierHandle = harness.agents.get(verifierId)!
    for (const listener of verifierHandle.statusListeners) {
      listener({ agent: verifierHandle.agent, status: 'running' })
    }
    appendCompletedOrOpenTurn(verifierHandle.agent.session, {
      turn: 1,
      userText: 'initial audit',
      assistantText: 'VERIFIER_AUDIT_FACT',
      closeTurn: true,
    })

    const forkedVerifierRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'verifier-2',
        role: 'verifier',
        fork: 'verifier',
        brief: 'continue audit from verifier history under elevated auto coordinator',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(forkedVerifierRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const forkedVerifierCreate = harness.agentCreates[harness.agentCreates.length - 1]!
    const forkedVerifierHandle = harness.agents.get(forkedVerifierCreate.sessionId)!
    expect(readLastSessionEventData(forkedVerifierHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'read-only',
      source: 'delegation',
    })
    expect(
      readLastSessionEventData(forkedVerifierHandle.agent.session, 'permission/preset'),
    ).toBeUndefined()
    expect(permPresetsSvc.current(forkedVerifierHandle.agent.session)).toBe('custom')
    expect(orchestrator.board.member('verifier-2')?.confinement).toBe('verified')

    ;(rootHandle.agent.session as unknown as { append(t: string, d: unknown): void }).append(
      'permission/preset',
      { preset: 'danger-full-access' },
    )
    expect(permPresetsSvc.current(rootHandle.agent.session)).toBe('danger-full-access')

    const dfaForkedVerifierRes = (await coordSwarm.execute(
      {
        action: 'add',
        name: 'verifier-3',
        role: 'verifier',
        fork: 'verifier',
        brief: 'continue audit under danger-full-access coordinator',
      },
      rootExec,
    )) as Record<string, unknown>
    expect(dfaForkedVerifierRes).toMatchObject({ ok: true })
    await Promise.resolve()

    const dfaVerifierCreate = harness.agentCreates[harness.agentCreates.length - 1]!
    const dfaVerifierHandle = harness.agents.get(dfaVerifierCreate.sessionId)!
    expect(readLastSessionEventData(dfaVerifierHandle.agent.session, 'sandbox/mode')).toEqual({
      mode: 'read-only',
      source: 'delegation',
    })
    expect(
      readLastSessionEventData(dfaVerifierHandle.agent.session, 'permission/preset'),
    ).toBeUndefined()
    expect(permPresetsSvc.current(dfaVerifierHandle.agent.session)).toBe('custom')
    expect(orchestrator.board.member('verifier-3')?.confinement).toBe('verified')
  })
})
