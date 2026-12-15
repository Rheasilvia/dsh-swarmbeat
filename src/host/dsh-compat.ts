import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Message } from '@deepseek-ai/dsh-llm'
import * as sessionExports from '@deepseek-ai/dsh-session'
import {
  SESSION_FORMAT_VERSION,
  type Session,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionLogOffset,
  type SessionMessageProjection,
  type SessionSeq,
  type SurfaceTransitionValidator,
} from '@deepseek-ai/dsh-session'
import type * as sessionStore from '@deepseek-ai/dsh-session-store'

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
  readonly header?: { readonly id?: unknown }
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

export interface DshLlmService {
  listProviders?: () => readonly {
    readonly id: string
    readonly name: string
    readonly models?: readonly string[]
  }[]
  listConfigurableProviders?: () => readonly {
    readonly id?: string
    readonly models?: readonly { readonly id: string; readonly name?: string }[]
  }[]
}

export interface DshSystemPromptService {
  readonly getSectionOrder?: (name: string) => number
}

export interface DshOptionalServiceMap {
  readonly agents: NonNullable<Context['agents']>
  readonly subagents: NonNullable<Context['subagents']>
  readonly sessions: DshSessionsService
  readonly sessionPersistence: DshSessionPersistenceService
  readonly workingDirectory: DshWorkingDirectoryService
  readonly llm: DshLlmService
  readonly sandboxPolicy: DshSandboxPolicyService
  readonly permissionPresets: DshPermissionPresetsService
  readonly approval: DshApprovalService
  readonly agentPresets: DshAgentPresetsService
  readonly systemPrompt: DshSystemPromptService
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

interface CheckedSessionLog {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly events: readonly SessionEvent[]
}

type BuildSessionHeaderFn = (id: SessionId, meta?: { readonly isSeeded?: boolean }) => SessionHeader
type CheckSessionLogFn = (
  id: SessionId,
  header: SessionHeader | undefined,
  seed: readonly SessionEvent[] | undefined,
  inheritedEventCount: SessionLogOffset | undefined,
  mode: 'snapshot',
) => CheckedSessionLog

export interface DshSessionCompatProbe {
  readonly buildSessionHeader?: BuildSessionHeaderFn | undefined
  readonly checkSessionLog?: CheckSessionLogFn | undefined
  readonly validateSessionLog?: typeof sessionStore.validateSessionLog | undefined
  readonly foldSurface?: typeof sessionStore.foldSurface | undefined
}

interface ResolvedSessionCompat extends DshSessionCompatProbe {
  readonly appendPluginRecord: typeof sessionStore.appendPluginRecord | undefined
  readonly pluginRecordOf: typeof sessionStore.pluginRecordOf | undefined
}

let cachedOptionalStore: object | null | undefined
let cachedSessionCompat: ResolvedSessionCompat | undefined

function loadOptionalSessionStoreSync(): object | undefined {
  if (cachedOptionalStore !== undefined) return cachedOptionalStore ?? undefined
  try {
    const loaded: unknown = createRequire(import.meta.url)('@deepseek-ai/dsh-session-store')
    cachedOptionalStore = typeof loaded === 'object' && loaded !== null ? loaded : null
  } catch {
    cachedOptionalStore = null
  }
  return cachedOptionalStore ?? undefined
}

function pickCompatFn<T>(store: object | undefined, key: string): T | undefined {
  const fromSession = (sessionExports as Readonly<Record<string, unknown>>)[key]
  if (typeof fromSession === 'function') return fromSession as T
  if (store !== undefined) {
    const fromStore = (store as Readonly<Record<string, unknown>>)[key]
    if (typeof fromStore === 'function') return fromStore as T
  }
  return undefined
}

function resolveSessionCompat(): ResolvedSessionCompat {
  if (cachedSessionCompat !== undefined) return cachedSessionCompat
  const store = loadOptionalSessionStoreSync()
  cachedSessionCompat = {
    appendPluginRecord: pickCompatFn(store, 'appendPluginRecord'),
    pluginRecordOf: pickCompatFn(store, 'pluginRecordOf'),
    validateSessionLog: pickCompatFn(store, 'validateSessionLog'),
    foldSurface: pickCompatFn(store, 'foldSurface'),
    buildSessionHeader: pickCompatFn(store, 'buildSessionHeader'),
    checkSessionLog: pickCompatFn(store, 'checkSessionLog'),
  }
  return cachedSessionCompat
}

export const appendPluginRecord: typeof sessionStore.appendPluginRecord = (...args) => {
  const fn = resolveSessionCompat().appendPluginRecord
  if (fn === undefined) {
    throw new Error('dsh session plugin records are unavailable')
  }
  return fn(...args)
}

export const pluginRecordOf: typeof sessionStore.pluginRecordOf = (event) => {
  return resolveSessionCompat().pluginRecordOf?.(event)
}

export function isNonNegativeSafeInt(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  )
}

export function isInheritedSeedMarkerEvent(event: SessionEvent | undefined): boolean {
  return (
    event?.type === 'session/end-seed' &&
    (event.data as { readonly inherited?: unknown } | undefined)?.inherited === true
  )
}

function buildSessionHeaderFallback(
  id: SessionId,
  meta?: { readonly isSeeded?: boolean },
): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: Date.now(),
    isSeeded: meta?.isSeeded ?? false,
  } as SessionHeader
}

function checkSessionLogFallback(
  id: SessionId,
  header: SessionHeader | undefined,
  seed: readonly SessionEvent[] | undefined,
  inheritedEventCount: SessionLogOffset | undefined,
): CheckedSessionLog {
  if (header === undefined || header.id !== id) {
    throw new Error(`session header identity mismatch for ${JSON.stringify(id)}`)
  }
  const events = seed ?? []
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event === undefined) throw new Error(`missing session event at seq ${String(i)}`)
    if (typeof event.type !== 'string' || event.type.length === 0) {
      throw new Error(`session event at seq ${String(i)} has invalid type`)
    }
    const seq = Number(event.seq)
    if (!isNonNegativeSafeInt(seq) || seq !== i) {
      throw new Error(`session event seq ${String(event.seq)} is not contiguous at ${String(i)}`)
    }
    if (!isNonNegativeSafeInt(event.time) || event.data === undefined) {
      throw new Error(`session event at seq ${String(i)} has invalid timestamp or data`)
    }
    const serialized: string | undefined = JSON.stringify(event.data)
    if (typeof serialized !== 'string') {
      throw new Error(`session event at seq ${String(i)} data is not JSON-serializable`)
    }
  }
  const inheritedNum = inheritedEventCount === undefined ? 0 : Number(inheritedEventCount)
  if (!isNonNegativeSafeInt(inheritedNum)) {
    throw new Error(
      `invalid inheritedEventCount ${String(inheritedNum)} for ${String(events.length)} events`,
    )
  }
  if (!header.isSeeded && inheritedNum !== 0) {
    throw new Error('unseeded session inheritedEventCount must be 0')
  }
  if (inheritedNum > events.length) {
    throw new Error(
      `invalid inheritedEventCount ${String(inheritedNum)} exceeds ${String(events.length)} events`,
    )
  }
  const markedSeed = isInheritedSeedMarkerEvent(events[inheritedNum])
  if (header.isSeeded && inheritedNum !== events.length && !markedSeed) {
    throw new Error('seed extends past inheritedEventCount without session/end-seed marker')
  }
  if (markedSeed && events.slice(inheritedNum + 1).some(isInheritedSeedMarkerEvent)) {
    throw new Error('duplicate session/end-seed marker after inherited cut')
  }
  return {
    header,
    inheritedEventCount: inheritedNum as SessionLogOffset,
    events: [...events],
  }
}

function fallbackSurfaceNodes(events: readonly SessionEvent[]): {
  readonly nodes: readonly SessionSeq[]
  readonly projectedMessages: ReadonlyMap<SessionSeq, Message>
} {
  const nodes: SessionSeq[] = []
  for (const event of events) {
    if (event.surfaceOp === 'append') {
      nodes.push(event.seq)
    } else if (event.surfaceOp !== undefined) {
      const startIdx = nodes.indexOf(event.surfaceOp.startSeq)
      const endIdx = nodes.indexOf(event.surfaceOp.endSeq)
      if (startIdx < 0 || endIdx < startIdx) {
        throw new Error(`invalid surface replace range at seq ${String(event.seq)}`)
      }
      nodes.splice(startIdx, endIdx - startIdx + 1, event.seq)
    }
  }
  return { nodes, projectedMessages: new Map() }
}

export function createForkValidationCompat(probe?: () => DshSessionCompatProbe) {
  const resolveProbe = (): DshSessionCompatProbe =>
    probe !== undefined ? probe() : resolveSessionCompat()
  return {
    buildSessionHeader: (id: SessionId, isSeeded: boolean): SessionHeader => {
      const fn = resolveProbe().buildSessionHeader
      return fn !== undefined ? fn(id, { isSeeded }) : buildSessionHeaderFallback(id, { isSeeded })
    },
    checkSessionLog: (
      id: SessionId,
      header: SessionHeader,
      events: readonly SessionEvent[],
      inheritedEventCount: SessionLogOffset,
    ): CheckedSessionLog => {
      const fn = resolveProbe().checkSessionLog
      return fn !== undefined
        ? fn(id, header, events, inheritedEventCount, 'snapshot')
        : checkSessionLogFallback(id, header, events, inheritedEventCount)
    },
    validateSessionLog: (
      header: SessionHeader,
      events: readonly SessionEvent[],
      inheritedEventCount: SessionLogOffset,
      surfaceValidator: SurfaceTransitionValidator | undefined,
      projections: readonly SessionMessageProjection[],
    ): void => {
      resolveProbe().validateSessionLog?.(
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
    ) => resolveProbe().foldSurface?.(events, projections) ?? fallbackSurfaceNodes(events),
    isNonNegativeSafeInt,
  }
}
