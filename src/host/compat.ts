import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  Session,
  SessionEvent,
  SessionHeader,
  SessionHeaderMeta,
  SessionId,
  SessionLogOffset,
  SessionMessageProjection,
} from '@deepseek-ai/dsh-session'
import {
  evaluateDshRuntimeSources,
  type DshRuntimeCompatibilityResult,
  type DshRuntimeVersionSource,
} from '@shared'

export interface DshAgentPresetsService {
  readonly composedPreset?: (ctx: Context) => string | undefined
  readonly composeFrom?: (childCtx: Context, parentCtx: Context) => string | undefined
  readonly presetForSession?: (session: Session) => string | null
  readonly mount?: (ctx: Context, id?: string) => Promise<unknown>
}

export interface DshPermissionPresetsService {
  readonly current?: (session: Session) => string | undefined
}

export interface DshSandboxResolvedPolicy {
  readonly mode?: string
  readonly workspaceRoot?: string
  readonly additionalWritableRoots?: readonly string[]
}

export interface DshSandboxPolicyService {
  readonly overrideOf?: (session: Session) => string | undefined
  readonly resolve?: (request?: {
    readonly session?: Session
  }) => DshSandboxResolvedPolicy | undefined
  readonly defaultMode?: string
  readonly registerWritableRoot?: (session: Session, directory: string) => () => void
}

export interface DshApprovalService {
  readonly overrideOf?: (session: Session) => string | undefined
}

export interface DshWorkingDirectoryHost {
  readonly id: string
  readonly cwd: string
}

export interface DshWorkingDirectoryService {
  readonly get?: (session: Session) => string
  readonly set?: (
    target: Agent,
    path: string,
    signal?: AbortSignal,
    host?: DshWorkingDirectoryHost | null,
  ) => Promise<string>
  readonly host?: (session: Session) => DshWorkingDirectoryHost | undefined
  readonly setHost?: (
    target: Agent,
    host: DshWorkingDirectoryHost | null,
    signal?: AbortSignal,
  ) => Promise<void>
}

export type DshAllowedExecHost =
  | { readonly kind: 'local' }
  | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }

export interface DshExecHostPolicyService {
  readonly localAlias?: string
  readonly canSwitchHosts?: (session: Session) => boolean
  readonly allowedHosts?: (session: Session) => readonly DshAllowedExecHost[]
  readonly setAllowedHosts?: (session: Session, hosts: readonly DshAllowedExecHost[]) => void
  readonly currentHost?: (session: Session) => DshAllowedExecHost
  readonly setCurrentHost?: (
    agent: Agent,
    host: DshAllowedExecHost,
    signal?: AbortSignal,
  ) => Promise<void>
}

export interface DshWritableSessionData {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  close(): Promise<void>
}

export interface DshSessionDataCreateOptions {
  readonly seed?: readonly SessionEvent[]
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    readonly endSeq: SessionLogOffset
  }
  readonly signal?: AbortSignal
}

export interface DshSessionDataService {
  readonly create?: (
    id: SessionId,
    meta?: SessionHeaderMeta,
    options?: DshSessionDataCreateOptions,
  ) => Promise<DshWritableSessionData>
}

export interface DshSessionsService {
  readonly get?: (id: SessionId) => Agent['session'] | undefined
  readonly flush?: (session: Agent['session']) => Promise<boolean>
  readonly messageProjections?: readonly SessionMessageProjection[]
}

export interface DshPersistedSessionHandle {
  readonly header?: {
    readonly id?: unknown
    readonly parentSession?: unknown
    readonly createdAt?: unknown
  }
  read(
    offset?: number,
    length?: number,
  ): Promise<{ readonly events?: readonly unknown[] } | undefined>
  close(): Promise<void>
}

export interface DshSessionPersistenceService {
  open?(id: string, access: 'read' | 'write'): Promise<DshPersistedSessionHandle>
  flush?(): Promise<void>
}

export type DshLlmService = Pick<
  Context['llm'],
  'listProviders' | 'listModels' | 'resolveCallConfig'
> & {
  readonly resolveModelInfo?: Context['llm']['resolveModelInfo']
}

interface DshSubagentModelSelection {
  allowedRoutes(): readonly { readonly provider: string; readonly model: string }[] | undefined
}

export interface DshSystemPromptService {
  readonly getSectionOrder?: (name: string) => number
}

export interface DshJobsService {
  readonly list?: (id: SessionId) => readonly { readonly status: string; readonly owner?: string }[]
}

export interface DshProfileContextService {
  readonly home: string
  readonly dir?: string
  readonly runtimeVersion?: unknown
}

export interface DshPluginPackageResolutionEntry {
  readonly name?: unknown
  readonly version?: unknown
  readonly scope?: unknown
  readonly packageDir?: unknown
  readonly declarer?: unknown
}

export interface DshPluginPackagesService {
  readonly resolution?: {
    readonly entries?: readonly DshPluginPackageResolutionEntry[]
  }
}

export interface DshSkillRegistration {
  readonly name: string
  readonly description: string
  readonly content: string
  readonly source?: string
  readonly invocation?: {
    readonly modelInvocable: boolean
    readonly userInvocable: boolean
  }
}

export interface DshSkillsService {
  readonly register?: (skill: DshSkillRegistration) => () => void
}

export interface DshOptionalServiceMap {
  readonly agents: NonNullable<Context['agents']>
  readonly subagents: NonNullable<Context['subagents']>
  readonly sessions: DshSessionsService
  readonly sessionData: DshSessionDataService
  readonly sessionPersistence: DshSessionPersistenceService
  readonly workingDirectory: DshWorkingDirectoryService
  readonly execHostPolicy: DshExecHostPolicyService
  readonly llm: DshLlmService
  readonly subagentModelSelection: DshSubagentModelSelection
  readonly sandboxPolicy: DshSandboxPolicyService
  readonly permissionPresets: DshPermissionPresetsService
  readonly approval: DshApprovalService
  readonly agentPresets: DshAgentPresetsService
  readonly systemPrompt: DshSystemPromptService
  readonly jobs: DshJobsService
  readonly profileContext: DshProfileContextService
  readonly pluginPackages: DshPluginPackagesService
  readonly skills: DshSkillsService
  readonly tools: unknown
}

function readServiceFrom(ctx: Context, name: string): unknown {
  if (typeof ctx !== 'object' || ctx === null) return undefined
  const record = ctx as unknown as Readonly<Record<string, unknown>> & {
    readonly get?: (key: string) => unknown
    readonly reflect?: { readonly get?: (key: string) => unknown }
  }
  if (typeof record.get === 'function') {
    const direct: unknown = record.get.call(ctx, name)
    if (direct !== undefined) return direct
  }
  if (typeof record.reflect?.get === 'function') {
    const reflected: unknown = record.reflect.get(name)
    if (reflected !== undefined) return reflected
  }
  return Object.prototype.hasOwnProperty.call(ctx, name) ? record[name] : undefined
}

export function lookupOptionalService<K extends keyof DshOptionalServiceMap>(
  ctx: Context,
  name: K,
  fallbackCtx?: Context,
): DshOptionalServiceMap[K] | undefined
export function lookupOptionalService<T>(
  ctx: Context,
  name: string,
  fallbackCtx?: Context,
): T | undefined
export function lookupOptionalService<T>(
  ctx: Context,
  name: string,
  fallbackCtx?: Context,
): T | undefined {
  const primary = readServiceFrom(ctx, name)
  if (primary !== undefined) return primary as T
  if (fallbackCtx !== undefined) {
    const fallback = readServiceFrom(fallbackCtx, name)
    if (fallback !== undefined) return fallback as T
  }
  return undefined
}

export function readAgentWorkingDirectory(
  ctx: Context,
  agent: Agent,
  options?: { readonly fallbackToHeaderCwd?: boolean },
): string | undefined {
  const wd = lookupOptionalService(ctx, 'workingDirectory')
  if (wd !== undefined && typeof wd.get === 'function') {
    try {
      const current = wd.get(agent.session)
      if (typeof current === 'string' && current.trim().length > 0) {
        return current
      }
    } catch {
      return options?.fallbackToHeaderCwd === true ? agent.session.header.cwd : undefined
    }
  }
  return options?.fallbackToHeaderCwd === true ? agent.session.header.cwd : undefined
}

export function requireDshLlm(ctx: Context): DshLlmService {
  const llm = lookupOptionalService(ctx, 'llm')
  if (llm === undefined) throw new Error('LLM service is unavailable for model selection')
  return llm
}

export function requireDshSubagents(ctx: Context): NonNullable<Context['subagents']> {
  const subagents = lookupOptionalService(ctx, 'subagents')
  if (subagents === undefined) {
    throw new Error('subagent runtime is unavailable for swarm worker creation')
  }
  return subagents
}

export function requireDshAgents(ctx: Context): NonNullable<Context['agents']> {
  const agents = lookupOptionalService(ctx, 'agents')
  if (agents === undefined) {
    throw new Error('agent registry is unavailable for swarm member operations')
  }
  return agents
}

export async function flushLiveSession(ctx: Context, agent: Agent): Promise<void> {
  const sessions = lookupOptionalService(ctx, 'sessions')
  if (
    sessions !== undefined &&
    typeof sessions.get === 'function' &&
    typeof sessions.flush === 'function' &&
    sessions.get(agent.id) === agent.session
  ) {
    await sessions.flush(agent.session).catch(() => undefined)
  }
}

export async function flushSessionPersistence(ctx: Context): Promise<void> {
  const persistence = lookupOptionalService(ctx, 'sessionPersistence')
  if (persistence !== undefined && typeof persistence.flush === 'function') {
    await persistence.flush().catch(() => undefined)
  }
}

const DSH_APP_BOOT_PACKAGE = '@deepseek-ai/dsh-app-boot'

export function evaluateHostRuntimeCompatibility(ctx: Context): DshRuntimeCompatibilityResult {
  const profileContext = lookupOptionalService(ctx, 'profileContext')
  const pluginPackages = lookupOptionalService(ctx, 'pluginPackages')
  const sources: DshRuntimeVersionSource[] = []

  if (
    typeof profileContext === 'object' &&
    profileContext !== null &&
    'runtimeVersion' in profileContext &&
    profileContext.runtimeVersion !== undefined
  ) {
    sources.push({
      source: 'profileContext.runtimeVersion',
      version: profileContext.runtimeVersion,
    })
  }

  const resolution =
    typeof pluginPackages === 'object' && pluginPackages !== null
      ? pluginPackages.resolution
      : undefined
  if (typeof resolution === 'object' && resolution !== null && 'entries' in resolution) {
    const rawEntries: unknown = resolution.entries
    if (rawEntries !== undefined && !Array.isArray(rawEntries)) {
      return {
        compatible: false,
        reason: 'malformed',
        detail: 'DSH pluginPackages.resolution.entries is malformed.',
      }
    }
    if (Array.isArray(rawEntries)) {
      const appBootEntries: DshPluginPackageResolutionEntry[] = []
      for (const candidate of rawEntries) {
        if (typeof candidate !== 'object' || candidate === null) continue
        const entry = candidate as DshPluginPackageResolutionEntry
        if (entry.name === DSH_APP_BOOT_PACKAGE && entry.scope === 'installation') {
          appBootEntries.push(entry)
        }
      }
      if (appBootEntries.length > 1) {
        return {
          compatible: false,
          reason: 'conflicting',
          detail: `Multiple installation-scope ${DSH_APP_BOOT_PACKAGE} entries found in pluginPackages.resolution.entries.`,
        }
      }
      const uniqueEntry = appBootEntries[0]
      if (
        uniqueEntry !== undefined &&
        'version' in uniqueEntry &&
        uniqueEntry.version !== undefined
      ) {
        sources.push({
          source: `pluginPackages(${DSH_APP_BOOT_PACKAGE})`,
          version: uniqueEntry.version,
        })
      }
    }
  }

  return evaluateDshRuntimeSources(sources)
}
