import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  buildSessionHeader,
  checkSessionLog,
  type Session,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionLogOffset,
  type SessionMessageProjection,
  type SurfaceTransitionValidator,
} from '@deepseek-ai/dsh-session'
import { foldSurface, validateSessionLog } from '@deepseek-ai/dsh-session-store'

export interface DshAgentPresetsService {
  readonly composedPreset?: (ctx: Context) => string | undefined
  readonly composeFrom?: (childCtx: Context, parentCtx: Context) => string | undefined
  readonly presetForSession?: (session: Session) => string | null
  readonly mount?: (ctx: Context, id?: string) => Promise<unknown>
}

export interface DshPermissionPresetsService {
  readonly current?: (session: Session) => string | undefined
}

export interface DshSandboxPolicyService {
  readonly overrideOf?: (session: Session) => string | undefined
  readonly resolve?: (request?: {
    readonly session?: Session
  }) => { readonly mode?: string } | undefined
  readonly defaultMode?: string
  readonly registerWritableRoot?: (session: Session, directory: string) => () => void
}

export interface DshApprovalService {
  readonly overrideOf?: (session: Session) => string | undefined
}

export interface DshWorkingDirectoryService {
  readonly get?: (session: Session) => string
  readonly set?: (target: Agent, path: string) => Promise<string>
}

export interface DshSessionsService {
  readonly get?: (id: SessionId) => Agent['session'] | undefined
  readonly flush?: (session: Agent['session']) => Promise<boolean>
  readonly messageProjections?: readonly SessionMessageProjection[]
}

export interface DshPersistedSessionHandle {
  readonly header?: { readonly id?: unknown; readonly parentSession?: unknown }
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

export interface DshOptionalServiceMap {
  readonly agents: NonNullable<Context['agents']>
  readonly subagents: NonNullable<Context['subagents']>
  readonly sessions: DshSessionsService
  readonly sessionPersistence: DshSessionPersistenceService
  readonly workingDirectory: DshWorkingDirectoryService
  readonly llm: DshLlmService
  readonly subagentModelSelection: DshSubagentModelSelection
  readonly sandboxPolicy: DshSandboxPolicyService
  readonly permissionPresets: DshPermissionPresetsService
  readonly approval: DshApprovalService
  readonly agentPresets: DshAgentPresetsService
  readonly systemPrompt: DshSystemPromptService
  readonly jobs: DshJobsService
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

function isNonNegativeSafeInt(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  )
}

export function createForkValidationCompat() {
  return {
    buildSessionHeader: (id: SessionId, isSeeded: boolean): SessionHeader =>
      buildSessionHeader(id, { isSeeded }),
    checkSessionLog: (
      id: SessionId,
      header: SessionHeader,
      events: readonly SessionEvent[],
      inheritedEventCount: SessionLogOffset,
    ) => checkSessionLog(id, header, events, inheritedEventCount, 'snapshot'),
    validateSessionLog: (
      header: SessionHeader,
      events: readonly SessionEvent[],
      inheritedEventCount: SessionLogOffset,
      surfaceValidator: SurfaceTransitionValidator | undefined,
      projections: readonly SessionMessageProjection[],
    ): void => {
      validateSessionLog(
        header,
        events,
        inheritedEventCount,
        surfaceValidator as never,
        projections,
      )
    },
    foldSessionSurface: (
      events: readonly SessionEvent[],
      projections: readonly SessionMessageProjection[],
    ) => foldSurface(events, projections),
    isNonNegativeSafeInt,
  }
}
