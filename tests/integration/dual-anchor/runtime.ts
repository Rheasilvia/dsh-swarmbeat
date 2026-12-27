import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { extractPluginArchive } from '../archive.ts'
import { sandboxShell } from './shell.ts'
import type {
  AnchorLine,
  CapturedLlmCall,
  PersistenceBackend,
  RealAgentHandle,
  RealAgentRegistryHandle,
  RealCommandRuntime,
  RealCordisContext,
  RealExecHostPolicyService,
  RealSandboxPolicyService,
  RealSessionDataService,
  RealSessionPersistenceHandle,
  RealSwarmService,
  RealWorkingDirectoryService,
  ScriptedLlmHandler,
} from './types.ts'

export interface BootRealHostOptions {
  readonly modulesDir: string
  readonly archivePath: string
  readonly line: AnchorLine
  readonly runtimeVersion: string
  readonly baseDir: string
  readonly dshHome: string
  readonly sessionsDir: string
  readonly persistenceKind: PersistenceBackend
  readonly defaultSandboxMode?: 'workspace-write' | 'read-only' | 'danger-full-access'
  readonly swarmBeforeEnv?: boolean
  readonly mountSwarm?: boolean
  readonly swarmConfig?: Record<string, unknown>
  readonly useLegacyResolution?: boolean
  readonly extraExecHosts?: readonly {
    readonly id: string
    readonly displayName: string
    readonly cwd: string
  }[]
}

export interface WorkspaceRegistryHarness {
  storeEnv(id: string, paths: readonly string[]): void
  accountSession(sessionId: string, envId: string): void
  readonly service: Record<string, unknown>
}

export interface ScriptedLlmHarness {
  readonly calls: CapturedLlmCall[]
  enqueue(sessionId: string, handler: ScriptedLlmHandler): void
  enqueueMatch(predicate: (call: CapturedLlmCall) => boolean, handler: ScriptedLlmHandler): void
  enqueueAny(handler: ScriptedLlmHandler): void
  setDefault(handler: ScriptedLlmHandler): void
  callsFor(sessionId: string): readonly CapturedLlmCall[]
  resetCalls(): void
}

export interface SeedCreateObservation {
  readonly sessionId: string
  readonly isSeeded: boolean
  readonly inheritedEventCount: number | undefined
  readonly parentSource: { readonly sessionId: string; readonly endSeq: number } | undefined
}

export interface RealDshHost {
  readonly ctx: RealCordisContext
  readonly line: AnchorLine
  readonly runtimeVersion: string
  readonly stageRoot: string
  readonly llm: ScriptedLlmHarness
  readonly seedObservations: Map<string, SeedCreateObservation>
  readonly llmErrorCtor: new (
    message: string,
    code: string,
    options?: Record<string, unknown>,
  ) => Error
  readonly quotaFailureCode: string
  readonly workspaceRegistry: WorkspaceRegistryHarness
  readonly registeredRoutes: Map<string, (request: Request) => Promise<Response> | Response>
  readonly agents: RealAgentRegistryHandle
  readonly commands: RealCommandRuntime
  readonly workingDirectory: RealWorkingDirectoryService
  readonly sandboxPolicy: RealSandboxPolicyService
  readonly sessionPersistence: RealSessionPersistenceHandle
  readonly sessionData: RealSessionDataService | undefined
  readonly execHostPolicy: RealExecHostPolicyService | undefined
  readonly tools: {
    list?(ctx?: unknown): readonly { readonly name: string }[]
    execute?(
      name: string,
      input: Record<string, unknown>,
      context: Record<string, unknown>,
    ): Promise<unknown>
  }
  readonly swarm: () => RealSwarmService | undefined
  readonly createUserMessage: (input: Record<string, unknown>) => unknown
  readonly createAssistantMessage: (input: Record<string, unknown>) => unknown
  readonly createSystemMessage: (text: string) => unknown
  readonly toolCallRecovery: {
    recover(events: readonly unknown[], now: number): { readonly events: readonly unknown[] }
  }
  readonly setSandboxMode: (
    session: RealAgentHandle['session'],
    mode: 'read-only' | 'workspace-write' | 'danger-full-access',
  ) => Promise<void>
  readonly setApprovalPolicy: (
    session: RealAgentHandle['session'],
    policy: 'ask' | 'never',
  ) => Promise<void>
  readonly setPermissionPreset: (
    session: RealAgentHandle['session'],
    preset: string,
  ) => Promise<void>
  readonly hostModules: {
    readonly index: Record<string, unknown>
    readonly tools: Record<string, unknown>
    readonly commands: Record<string, unknown>
  }
  runTurn(agent: RealAgentHandle, promptText: string, timeoutMs?: number): Promise<unknown>
  waitForTurnEnd(agent: RealAgentHandle, timeoutMs?: number): Promise<unknown>
  flushSession(agent: RealAgentHandle): Promise<void>
  executeCommand(
    agent: RealAgentHandle,
    line: string,
  ): Promise<{ readonly status?: string; readonly result?: unknown } | undefined>
  dispose(): Promise<void>
}

export function createNonTmpFixtureRoot(prefix: string): string {
  const scratchParent = resolve(process.cwd(), '.scratch')
  mkdirSync(scratchParent, { recursive: true })
  const dir = realpathSync.native(mkdtempSync(join(scratchParent, `${prefix}-`)))
  const sysTmp = realpathSync.native(tmpdir())
  assert(
    !dir.startsWith(sysTmp) && !dir.startsWith('/tmp') && !dir.startsWith('/private/tmp'),
    `Fixture root must live outside os.tmpdir() and /tmp, got ${dir}`,
  )
  return dir
}

export function textTurn(text: string): ScriptedLlmHandler {
  return async () => [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

export function toolCallTurn(
  toolName: string,
  args: Record<string, unknown>,
  callId: string,
): ScriptedLlmHandler {
  const serialized = JSON.stringify(args)
  return async () => [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    {
      type: 'tool-call-delta',
      index: 0,
      id: callId,
      name: toolName,
      argumentsDelta: serialized,
    },
    {
      type: 'block-end',
      index: 0,
      block: { type: 'tool-call', id: callId, name: toolName, arguments: serialized },
    },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

export function extractTextBlocks(call: CapturedLlmCall): readonly string[] {
  const out: string[] = []
  for (const message of call.messages) {
    for (const part of message.content) {
      if (typeof part.text === 'string' && part.text.length > 0) {
        out.push(part.text)
      }
    }
  }
  return out
}

function createWorkspaceRegistryHarness(): WorkspaceRegistryHarness {
  const environments = new Map<
    string,
    {
      readonly id: string
      readonly resources: readonly { readonly kind: 'dir'; readonly path: string }[]
      readonly createdAt: number
      readonly updatedAt: number
    }
  >()
  const sessionToEnv = new Map<string, string>()
  return {
    storeEnv(id, paths) {
      environments.set(id, {
        id,
        resources: paths.map((entryPath) => ({ kind: 'dir', path: entryPath })),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    },
    accountSession(sessionId, envId) {
      sessionToEnv.set(sessionId, envId)
    },
    service: {
      environments: {
        get: (id: string) => environments.get(id),
        require: (id: string) => {
          const found = environments.get(id)
          if (found === undefined) throw new Error(`missing env ${id}`)
          return found
        },
        mainDirectory: (id: string) => environments.get(id)?.resources[0]?.path,
        setResources: () => Promise.reject(new Error('read-only test registry')),
        unavailable: () => Promise.reject(new Error('read-only test registry')),
      },
      resolveBySession: (sessionId: string) => {
        const defaultEnvironmentId = sessionToEnv.get(sessionId)
        return defaultEnvironmentId === undefined ? undefined : { defaultEnvironmentId }
      },
    },
  }
}

function createAgentPresetsStub(): Record<string, unknown> {
  const composed = new WeakMap<object, string>()
  return {
    composedPreset(agentCtx: object) {
      return composed.get(agentCtx)
    },
    composeFrom(childCtx: object, parentCtx: object) {
      const preset = composed.get(parentCtx)
      if (preset !== undefined) composed.set(childCtx, preset)
    },
    async mount(childCtx: object, presetName: string | undefined) {
      composed.set(childCtx, presetName ?? 'default')
    },
  }
}

async function importFromModules(
  modulesDir: string,
  pkgName: string,
): Promise<Record<string, unknown>> {
  const entry = resolve(modulesDir, pkgName, 'lib/index.js')
  if (!existsSync(entry)) {
    const req = createRequire(resolve(modulesDir, '@deepseek-ai/dsh-app-boot/lib/index.js'))
    const resolved = req.resolve(pkgName)
    return (await import(pathToFileURL(resolved).href)) as Record<string, unknown>
  }
  return (await import(pathToFileURL(entry).href)) as Record<string, unknown>
}

let stageCounter = 0

export async function bootRealDshHost(options: BootRealHostOptions): Promise<RealDshHost> {
  const modulesDir = resolve(options.modulesDir)
  const archivePath = resolve(options.archivePath)
  stageCounter += 1
  const stageRoot = mkdtempSync(join(tmpdir(), `swarmbeat-dual-stage-${String(stageCounter)}-`))
  const pluginStage = join(stageRoot, 'plugin')
  mkdirSync(pluginStage, { recursive: true })
  mkdirSync(options.dshHome, { recursive: true })
  mkdirSync(options.sessionsDir, { recursive: true })
  symlinkSync(
    modulesDir,
    join(stageRoot, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  extractPluginArchive(archivePath, pluginStage)
  const require = createRequire(import.meta.url)
  const manifest = require(join(pluginStage, 'package', 'package.json')) as {
    dependencies?: Record<string, string>
  }
  if (manifest.dependencies?.['umzug']) {
    const local = require.resolve('umzug/package.json')
    if ((require(local) as { version: string }).version !== manifest.dependencies['umzug']) {
      throw new Error('Install the Umzug version pinned by the plugin archive')
    }
    const dependencies = join(pluginStage, 'node_modules')
    mkdirSync(dependencies)
    symlinkSync(
      dirname(local),
      join(dependencies, 'umzug'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  }

  const loadPkg = (pkgName: string) => importFromModules(modulesDir, pkgName)
  const [
    cordisMod,
    llmMod,
    sessionMod,
    sessionStoreMod,
    sessionDataMod,
    jsonlMod,
    sqliteMod,
    projectionMod,
    agentMod,
    agentLoopMod,
    systemPromptMod,
    toolsMod,
    nativeToolRegMod,
    commandsMod,
    subagentMod,
    subagentSpawnMod,
    workingDirMod,
    sandboxPolicyMod,
    sandboxLocalMod,
    fsSandboxMod,
    subprocessLocalMod,
    shellEnvMod,
    shellSandboxMod,
    permPresetsMod,
    approvalMod,
    execHostMod,
    toolFsMod,
    shellToolMod,
  ] = await Promise.all([
    loadPkg('@deepseek-ai/cordis'),
    loadPkg('@deepseek-ai/dsh-llm'),
    loadPkg('@deepseek-ai/dsh-session'),
    loadPkg('@deepseek-ai/dsh-session-store'),
    loadPkg('@deepseek-ai/dsh-session-data-persisted'),
    loadPkg('@deepseek-ai/dsh-session-persistence-jsonl'),
    loadPkg('@deepseek-ai/dsh-session-persistence-sqlite'),
    loadPkg('@deepseek-ai/dsh-session-projection'),
    loadPkg('@deepseek-ai/dsh-agent'),
    loadPkg('@deepseek-ai/dsh-agent-loop'),
    loadPkg('@deepseek-ai/dsh-system-prompt'),
    loadPkg('@deepseek-ai/dsh-tools'),
    loadPkg('@deepseek-ai/dsh-tool-registry-native'),
    loadPkg('@deepseek-ai/dsh-commands'),
    loadPkg('@deepseek-ai/dsh-subagent'),
    loadPkg('@deepseek-ai/dsh-subagent-spawn-in-process'),
    loadPkg('@deepseek-ai/dsh-working-directory'),
    loadPkg('@deepseek-ai/dsh-sandbox-policy'),
    loadPkg('@deepseek-ai/dsh-sandbox-local'),
    loadPkg('@deepseek-ai/dsh-fs-sandbox'),
    loadPkg('@deepseek-ai/dsh-subprocess-local'),
    loadPkg('@deepseek-ai/dsh-shell-env'),
    loadPkg(`@deepseek-ai/dsh-${sandboxShell.name}-sandbox`),
    loadPkg('@deepseek-ai/dsh-permission-presets'),
    loadPkg('@deepseek-ai/dsh-user-approval'),
    loadPkg('@deepseek-ai/dsh-exec-host'),
    loadPkg('@deepseek-ai/dsh-tool-fs'),
    loadPkg(`@deepseek-ai/dsh-tool-${sandboxShell.name}`),
  ])

  const execHostPolicyMod =
    options.line === '0.4' ? await loadPkg('@deepseek-ai/dsh-exec-host-policy') : null
  const sessionEnvMod =
    options.line === '0.4' ? await loadPkg('@deepseek-ai/dsh-session-environment') : null

  const ContextCtor = cordisMod['Context'] as new () => RealCordisContext
  const LlmAdapterBase = llmMod['LlmAdapter'] as new () => Record<string, unknown>
  const LlmErrorCtor = llmMod['LlmError'] as new (
    message: string,
    code: string,
    options?: Record<string, unknown>,
  ) => Error
  const rawQuotaCode = llmMod['ACCOUNT_QUOTA_EXCEEDED_CODE']
  const quotaFailureCode =
    typeof rawQuotaCode === 'string' ? rawQuotaCode : 'ACCOUNT_QUOTA_EXCEEDED'
  const createUserMessage = llmMod['createUserMessage'] as (
    input: Record<string, unknown>,
  ) => unknown
  const createAssistantMessage = llmMod['createAssistantMessage'] as (
    input: Record<string, unknown>,
  ) => unknown
  const createSystemMessage = llmMod['createSystemMessage'] as (text: string) => unknown
  const toolCallRecovery = sessionMod['ToolCallRecovery'] as {
    recover(events: readonly unknown[], now: number): { readonly events: readonly unknown[] }
  }

  const calls: CapturedLlmCall[] = []
  const sessionHandlers = new Map<string, ScriptedLlmHandler[]>()
  const matchHandlers: Array<{
    readonly predicate: (call: CapturedLlmCall) => boolean
    readonly handler: ScriptedLlmHandler
  }> = []
  const anyHandlers: ScriptedLlmHandler[] = []
  let defaultHandler: ScriptedLlmHandler = textTurn('ok')

  class ScriptedAdapter extends LlmAdapterBase {
    async *stream(streamOptions: Record<string, unknown>): AsyncIterable<Record<string, unknown>> {
      const sessionId =
        typeof streamOptions['sessionId'] === 'string' ? streamOptions['sessionId'] : 'unknown'
      const rawMessages = Array.isArray(streamOptions['messages']) ? streamOptions['messages'] : []
      const rawTools = Array.isArray(streamOptions['tools']) ? streamOptions['tools'] : []
      const captured: CapturedLlmCall = {
        sessionId,
        model: typeof streamOptions['model'] === 'string' ? streamOptions['model'] : 'mock-model',
        messages: rawMessages as CapturedLlmCall['messages'],
        tools: rawTools as CapturedLlmCall['tools'],
      }
      calls.push(captured)
      const queue = sessionHandlers.get(sessionId)
      const matchIndex =
        queue === undefined || queue.length === 0
          ? matchHandlers.findIndex((entry) => entry.predicate(captured))
          : -1
      const handler =
        queue !== undefined && queue.length > 0
          ? queue.shift()!
          : matchIndex >= 0
            ? matchHandlers.splice(matchIndex, 1)[0]!.handler
            : anyHandlers.length > 0
              ? anyHandlers.shift()!
              : defaultHandler
      const chunks = await handler(captured)
      for (const chunk of chunks) {
        yield chunk
      }
    }
  }

  const llmHarness: ScriptedLlmHarness = {
    calls,
    enqueue(sessionId, handler) {
      const list = sessionHandlers.get(sessionId) ?? []
      list.push(handler)
      sessionHandlers.set(sessionId, list)
    },
    enqueueMatch(predicate, handler) {
      matchHandlers.push({ predicate, handler })
    },
    enqueueAny(handler) {
      anyHandlers.push(handler)
    },
    setDefault(handler) {
      defaultHandler = handler
    },
    callsFor(sessionId) {
      return calls.filter((call) => call.sessionId === sessionId)
    },
    resetCalls() {
      calls.length = 0
    },
  }

  const ctx = new ContextCtor()
  if (ctx.logger && typeof ctx.logger.warn === 'function') {
    ctx.logger.warn = () => undefined
  }
  const workspaceRegistry = createWorkspaceRegistryHarness()
  const registeredRoutes = new Map<string, (request: Request) => Promise<Response> | Response>()

  const profileDir = join(options.dshHome, 'profiles', 'dual-anchor-test')
  mkdirSync(profileDir, { recursive: true })
  const installAnchor = resolve(modulesDir, '@deepseek-ai/dsh/package.json')

  if (options.useLegacyResolution ?? options.line === '0.3') {
    ctx.provide('profileContext', {
      home: options.dshHome,
      name: 'dual-anchor-test',
      dir: profileDir,
      installAnchor,
    })
    ctx.provide('pluginPackages', {
      resolution: {
        entries: [
          {
            name: '@deepseek-ai/dsh-app-boot',
            scope: 'installation',
            version: options.runtimeVersion,
            packageDir: resolve(modulesDir, '@deepseek-ai/dsh-app-boot'),
            declarer: '@deepseek-ai/dsh',
          },
        ],
      },
    })
  } else {
    ctx.provide('profileContext', {
      home: options.dshHome,
      name: 'dual-anchor-test',
      dir: profileDir,
      installAnchor,
      runtimeVersion: options.runtimeVersion,
    })
  }

  ctx.provide('connection', {
    fetch: {
      register(route: {
        readonly path: string
        readonly fetch: (request: Request) => Promise<Response> | Response
      }) {
        registeredRoutes.set(route.path, route.fetch)
        return () => {
          if (registeredRoutes.get(route.path) === route.fetch) {
            registeredRoutes.delete(route.path)
          }
        }
      },
    },
  })

  await ctx.plugin(llmMod['LlmRuntime'])
  const llmRuntime = ctx.get('llm') as {
    registerAdapter(providers: readonly string[], adapter: unknown): void
  }
  llmRuntime.registerAdapter(['mock', 'deepseek-official'], new ScriptedAdapter())

  await ctx.plugin(sessionStoreMod['SessionStore'])
  await ctx.plugin(sessionDataMod['PersistedSessionDataService'])
  if (options.persistenceKind === 'sqlite') {
    await ctx.plugin(sqliteMod, { root: options.sessionsDir, compression: 'none' })
  } else {
    await ctx.plugin(jsonlMod, { root: options.sessionsDir, compression: 'none' })
  }
  await ctx.plugin(projectionMod['SessionProjectionRegistry'])
  await ctx.plugin(agentMod['AgentRegistry'])
  await ctx.plugin(systemPromptMod['SystemPrompt'])
  await ctx.plugin(toolsMod['ToolRuntime'])
  await ctx.plugin(nativeToolRegMod)
  await ctx.plugin(commandsMod['CommandRuntime'])
  const initialSandboxMode = options.defaultSandboxMode ?? 'workspace-write'
  await ctx.plugin(sandboxPolicyMod['SandboxPolicyService'], {
    mode: initialSandboxMode,
    workspaceRoot: options.baseDir,
  })
  await ctx.plugin(sandboxLocalMod['LocalSandboxProvider'])
  await ctx.plugin(fsSandboxMod['SandboxedFileSystem'], { cwd: options.baseDir })
  await ctx.plugin(workingDirMod['WorkingDirectoryService'], { defaultDirectory: options.baseDir })
  await ctx.plugin(subprocessLocalMod['LocalSubprocessRuntime'])
  await ctx.plugin(shellEnvMod)
  await ctx.plugin(shellSandboxMod[sandboxShell.executor], { cwd: options.baseDir })
  await ctx.plugin(approvalMod['ApprovalService'], { defaultPolicy: 'never' })
  await ctx.plugin(permPresetsMod['PermissionPresetService'], {
    defaultPreset: initialSandboxMode,
    presets: {
      'workspace-write': { sandbox: 'workspace-write', approval: 'never' },
      'read-only': { sandbox: 'read-only', approval: 'never' },
      'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    },
  })
  await ctx.plugin(execHostMod['ExecHostRegistry'])
  if (options.extraExecHosts !== undefined && options.extraExecHosts.length > 0) {
    const registry = ctx.get('execHosts') as {
      register?(host: Record<string, unknown>): () => void
    }
    for (const remote of options.extraExecHosts) {
      registry.register?.({
        id: remote.id,
        displayName: remote.displayName,
        cwd: remote.cwd,
        status: () => ({ state: 'connected' }),
        capabilities: async () => ({ cwd: remote.cwd, platform: 'linux' }),
      })
    }
  }
  if (execHostPolicyMod !== null) {
    await ctx.plugin(execHostPolicyMod, { style: 'switch' })
  }
  await ctx.plugin(toolFsMod)
  await ctx.plugin(shellToolMod)
  await ctx.plugin(agentLoopMod['AgentLoop'])
  await ctx.plugin(subagentMod['SubagentRuntime'])
  await ctx.plugin(subagentSpawnMod)

  ctx.provide('workspaceRegistry', workspaceRegistry.service)
  ctx.provide('agentPresets', createAgentPresetsStub())

  const cacheBust = `?stage=${String(stageCounter)}`
  const indexMod = (await import(
    `${pathToFileURL(join(pluginStage, 'package/lib/index.js')).href}${cacheBust}`
  )) as Record<string, unknown>
  const toolsPluginMod = (await import(
    `${pathToFileURL(join(pluginStage, 'package/lib/tools.js')).href}${cacheBust}`
  )) as Record<string, unknown>
  const commandsPluginMod = (await import(
    `${pathToFileURL(join(pluginStage, 'package/lib/commands.js')).href}${cacheBust}`
  )) as Record<string, unknown>

  const mountSwarmPlugins = async () => {
    const swarmConfig = {
      enabled: true,
      dataDir: join(options.dshHome, 'agy-swarm'),
      ...(options.swarmConfig ?? {}),
    }
    await ctx.plugin(indexMod, swarmConfig)
    await ctx.plugin(toolsPluginMod)
    await ctx.plugin(commandsPluginMod)
  }

  const shouldMountSwarm = options.mountSwarm ?? true
  if (shouldMountSwarm && options.swarmBeforeEnv === true) {
    await mountSwarmPlugins()
  }
  if (sessionEnvMod !== null) {
    await ctx.plugin(sessionEnvMod)
  }
  if (shouldMountSwarm && options.swarmBeforeEnv !== true) {
    await mountSwarmPlugins()
  }

  const setSandboxModeFn = sandboxPolicyMod['setSandboxMode'] as (
    session: RealAgentHandle['session'],
    mode: string,
  ) => Promise<void>
  const setApprovalPolicyFn = approvalMod['setApprovalPolicy'] as (
    session: RealAgentHandle['session'],
    policy: string,
  ) => Promise<void>

  const waitForTurnEnd = async (agent: RealAgentHandle, timeoutMs = 15000): Promise<unknown> => {
    const turnData = await new Promise<unknown>((resolveTurn, rejectTurn) => {
      const dispose = agent.ctx.on('session/event', (session, event) => {
        if (session !== agent.session) return
        const typed = event as { readonly type?: string; readonly data?: unknown }
        if (typed.type === 'turn/end') {
          clearTimeout(timer)
          dispose()
          resolveTurn(typed.data)
        }
      })
      const timer = setTimeout(() => {
        dispose()
        rejectTurn(new Error(`Timed out waiting for turn/end on ${agent.id}`))
      }, timeoutMs)
    })
    await agent.whenIdle?.()
    return turnData
  }

  const runTurn = async (
    agent: RealAgentHandle,
    promptText: string,
    timeoutMs = 15000,
  ): Promise<unknown> => {
    const done = waitForTurnEnd(agent, timeoutMs)
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: promptText }],
        source: { kind: 'user' },
      }),
    )
    return done
  }

  const commands = ctx.get('commands') as RealCommandRuntime
  const agents = ctx.get('agents') as RealAgentRegistryHandle
  const sessionData = ctx.get('sessionData') as RealSessionDataService | undefined
  const seedObservations = new Map<string, SeedCreateObservation>()

  const originalAgentsCreate = agents.create.bind(agents)
  agents.create = async (createOpts) => {
    const meta = createOpts['meta'] as { readonly isSeeded?: boolean } | undefined
    const sid = typeof createOpts['sessionId'] === 'string' ? createOpts['sessionId'] : undefined
    const parentSource = createOpts['parentSource'] as
      { readonly sessionId: string; readonly endSeq: number } | undefined
    const inheritedEventCount =
      typeof createOpts['inheritedEventCount'] === 'number'
        ? createOpts['inheritedEventCount']
        : undefined
    const res = await originalAgentsCreate(createOpts)
    seedObservations.set(sid ?? res.agent.id, {
      sessionId: sid ?? res.agent.id,
      isSeeded: meta?.isSeeded === true,
      inheritedEventCount,
      parentSource,
    })
    return res
  }

  if (sessionData !== undefined && typeof sessionData.create === 'function') {
    const originalSessionDataCreate = sessionData.create.bind(sessionData)
    sessionData.create = async (id, meta, createOpts) => {
      seedObservations.set(String(id), {
        sessionId: String(id),
        isSeeded: meta?.isSeeded === true,
        inheritedEventCount:
          typeof createOpts?.inheritedEventCount === 'number'
            ? createOpts.inheritedEventCount
            : undefined,
        parentSource:
          createOpts?.parentSource !== undefined
            ? {
                sessionId: String(createOpts.parentSource.sessionId),
                endSeq: Number(createOpts.parentSource.endSeq),
              }
            : undefined,
      })
      return originalSessionDataCreate(id, meta, createOpts)
    }
  }

  return {
    ctx,
    line: options.line,
    runtimeVersion: options.runtimeVersion,
    stageRoot,
    llm: llmHarness,
    seedObservations,
    llmErrorCtor: LlmErrorCtor,
    quotaFailureCode,
    workspaceRegistry,
    registeredRoutes,
    agents: ctx.get('agents') as RealAgentRegistryHandle,
    commands,
    workingDirectory: ctx.get('workingDirectory') as RealWorkingDirectoryService,
    sandboxPolicy: ctx.get('sandboxPolicy') as RealSandboxPolicyService,
    sessionPersistence: ctx.get('sessionPersistence') as RealSessionPersistenceHandle,
    sessionData: ctx.get('sessionData') as RealSessionDataService | undefined,
    execHostPolicy: ctx.get('execHostPolicy') as RealExecHostPolicyService | undefined,
    tools: ctx.get('tools') as RealDshHost['tools'],
    swarm: () => ctx.get('agySwarm') as RealSwarmService | undefined,
    createUserMessage,
    createAssistantMessage,
    createSystemMessage,
    toolCallRecovery,
    setSandboxMode: (session, mode) => setSandboxModeFn(session, mode),
    setApprovalPolicy: (session, policy) => setApprovalPolicyFn(session, policy),
    setPermissionPreset: async (session, preset) => {
      session.append('permission/preset', { preset })
    },
    hostModules: {
      index: indexMod,
      tools: toolsPluginMod,
      commands: commandsPluginMod,
    },
    runTurn,
    waitForTurnEnd,
    async flushSession(agent: RealAgentHandle) {
      const sessions = ctx.get('sessions') as
        { readonly flush?: (session: RealAgentHandle['session']) => Promise<void> } | undefined
      if (typeof sessions?.flush === 'function') {
        await sessions.flush(agent.session)
      }
      const persistence = ctx.get('sessionPersistence') as
        { readonly flush?: () => Promise<void> } | undefined
      if (typeof persistence?.flush === 'function') {
        await persistence.flush()
      }
    },
    executeCommand: (agent, line) =>
      commands.execute(agent, line, [], new AbortController().signal),
    async dispose() {
      try {
        await ctx.fiber.dispose()
      } finally {
        rmSync(stageRoot, { recursive: true, force: true })
      }
    },
  }
}
