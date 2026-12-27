import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import {
  SwarmActivationProjectionSchema,
  SwarmProjectionSnapshotSchema,
  type SwarmProjectionSnapshot,
} from '@shared'
import {
  parseTokenUsageBuckets,
  type SessionTokenUsageEntry,
  type TokenUsageBuckets,
} from '@client/domain/usage'

export interface SessionList {
  readonly getSnapshot: () => unknown
  readonly subscribe: (listener: () => void) => () => void
}

export interface SidebarTabView {
  readonly navigation: { readonly address: string }
  readonly actions: { readonly openResource: (address: string) => void }
}

const projectionCache = new WeakMap<object, SwarmProjectionSnapshot | null>()

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readOptionalService(scope: unknown, name: string): unknown {
  if (!isRecord(scope)) return undefined
  if (typeof scope['get'] === 'function') {
    const direct: unknown = (scope['get'] as (service: string) => unknown).call(scope, name)
    if (direct !== undefined) return direct
  }
  const reflect = scope['reflect']
  if (isRecord(reflect) && typeof reflect['get'] === 'function') {
    const reflected: unknown = (reflect['get'] as (service: string) => unknown)(name)
    if (reflected !== undefined) return reflected
  }
  return Object.hasOwn(scope, name) ? scope[name] : undefined
}

export function disposeOptionalHandle(handle: unknown): void {
  if (typeof handle === 'function') {
    ;(handle as () => void)()
    return
  }
  if (isRecord(handle) && typeof handle['dispose'] === 'function') {
    ;(handle['dispose'] as () => void)()
  }
}

export function readSessionList(service: unknown): SessionList | undefined {
  const list = isRecord(service) ? service['list'] : undefined
  return isRecord(list) &&
    typeof list['getSnapshot'] === 'function' &&
    typeof list['subscribe'] === 'function'
    ? (list as unknown as SessionList)
    : undefined
}

export function readSessionRefreshProjections(
  service: unknown,
): ((sessionId: string) => Promise<void>) | undefined {
  if (!isRecord(service)) return undefined
  const refresh = service['refreshProjections']
  if (typeof refresh !== 'function') return undefined
  return async (sessionId: string) => {
    await Promise.resolve(refresh.call(service, sessionId))
  }
}

interface RawSessionProjectionFields {
  readonly projState: string | undefined
  readonly projUsage: TokenUsageBuckets | undefined
  readonly formatStatus: string | undefined
  readonly cachedUsage: TokenUsageBuckets | undefined
}

function readOwnRecordEntry(container: unknown, key: string): Record<string, unknown> | undefined {
  if (!isRecord(container) || !Object.hasOwn(container, key)) return undefined
  const entry = container[key]
  return isRecord(entry) ? entry : undefined
}

function readSessionProjectionFields(
  listSnapshot: unknown,
  sessionId: string,
): RawSessionProjectionFields {
  const projEntry = isRecord(listSnapshot)
    ? readOwnRecordEntry(listSnapshot['projectionsBySession'], sessionId)
    : undefined
  const summaryEntry = isRecord(listSnapshot)
    ? readOwnRecordEntry(listSnapshot['byId'], sessionId)
    : undefined
  const readUsage = (rec: Record<string, unknown> | undefined, field: string) =>
    rec && isRecord(rec[field]) ? parseTokenUsageBuckets(rec[field]['tokenUsage']) : undefined
  return {
    projState: typeof projEntry?.['state'] === 'string' ? projEntry['state'] : undefined,
    projUsage: readUsage(projEntry, 'values'),
    formatStatus:
      typeof summaryEntry?.['formatStatus'] === 'string' ? summaryEntry['formatStatus'] : undefined,
    cachedUsage: readUsage(summaryEntry, 'projectionValues'),
  }
}

export function readSessionTokenUsageEntry(
  listSnapshot: unknown,
  sessionId: string,
): SessionTokenUsageEntry {
  const { projState, projUsage, formatStatus, cachedUsage } = readSessionProjectionFields(
    listSnapshot,
    sessionId,
  )
  if (projState === 'migration-required' || formatStatus === 'migration-required') {
    return { status: 'migration-required' }
  }
  if (projState === 'loading') {
    const bestUsage = projUsage ?? cachedUsage
    return bestUsage !== undefined ? { status: 'loading', usage: bestUsage } : { status: 'loading' }
  }
  if (projState === 'error') {
    return cachedUsage !== undefined
      ? { status: 'cached', usage: cachedUsage }
      : { status: 'unavailable' }
  }
  if (projUsage !== undefined) {
    return { status: 'ready', usage: projUsage }
  }
  if (cachedUsage !== undefined) {
    return { status: 'cached', usage: cachedUsage }
  }
  return { status: 'unavailable' }
}

export function shouldRefreshSessionProjection(listSnapshot: unknown, sessionId: string): boolean {
  const { projState, formatStatus } = readSessionProjectionFields(listSnapshot, sessionId)
  return (projState === undefined || projState === 'idle') && formatStatus !== 'migration-required'
}

export function sessionProjections(snapshot: unknown): unknown {
  return isRecord(snapshot) ? snapshot['projectionsBySession'] : undefined
}

function parseCachedSwarmProjection(raw: unknown): SwarmProjectionSnapshot | null {
  if (!isRecord(raw)) return null
  if (projectionCache.has(raw)) {
    return projectionCache.get(raw) ?? null
  }
  const parsed = SwarmProjectionSnapshotSchema.safeParse(raw)
  const resolved = parsed.success ? parsed.data : null
  projectionCache.set(raw, resolved)
  return resolved
}

export function readSwarmProjection(
  projectionsBySession: unknown,
  sessionId: string,
): SwarmProjectionSnapshot | null {
  if (!isRecord(projectionsBySession)) return null
  const entry = Object.hasOwn(projectionsBySession, sessionId)
    ? projectionsBySession[sessionId]
    : undefined
  if (!isRecord(entry)) return null
  const values = entry['values']
  if (!isRecord(values)) return null
  return parseCachedSwarmProjection(values['agySwarm'])
}

export function readSwarmActivationSeq(listSnapshot: unknown, sessionId: string): number | null {
  if (!isRecord(listSnapshot)) return null
  const projEntry = readOwnRecordEntry(listSnapshot['projectionsBySession'], sessionId)
  const projValues = projEntry && isRecord(projEntry['values']) ? projEntry['values'] : undefined
  if (projValues !== undefined && Object.hasOwn(projValues, 'agySwarmActivation')) {
    const parsed = SwarmActivationProjectionSchema.safeParse(projValues['agySwarmActivation'])
    if (parsed.success) return parsed.data
  }
  const summaryEntry = readOwnRecordEntry(listSnapshot['byId'], sessionId)
  const summaryValues =
    summaryEntry && isRecord(summaryEntry['projectionValues'])
      ? summaryEntry['projectionValues']
      : undefined
  if (summaryValues !== undefined && Object.hasOwn(summaryValues, 'agySwarmActivation')) {
    const parsed = SwarmActivationProjectionSchema.safeParse(summaryValues['agySwarmActivation'])
    if (parsed.success) return parsed.data
  }
  return null
}

export function isNonRootSessionSummary(listSnapshot: unknown, sessionId: string): boolean {
  if (!isRecord(listSnapshot)) return false
  const summary = readOwnRecordEntry(listSnapshot['byId'], sessionId)
  if (summary === undefined) return false
  return summary['origin'] !== undefined || summary['parentId'] !== undefined
}

export function useSessionSwarmProjection(
  useSessions: <R>(selector: (state: SessionListState) => R) => R,
  sessionId: string,
): SwarmProjectionSnapshot | null {
  return useSessions((state) => readSwarmProjection(state.projectionsBySession, sessionId))
}

export function readSidebarTabView(tab: unknown): SidebarTabView | null {
  if (!isRecord(tab)) return null
  const navigation = tab['navigation']
  const actions = tab['actions']
  if (!isRecord(navigation) || !isRecord(actions)) return null
  const address = navigation['address']
  const openResource = actions['openResource']
  if (typeof address !== 'string' || typeof openResource !== 'function') return null
  return {
    navigation: { address },
    actions: {
      openResource: (nextAddress: string) => {
        ;(openResource as (a: string) => void).call(actions, nextAddress)
      },
    },
  }
}

export function readWorkerParent(projections: unknown, sessionId: string): string {
  if (!isRecord(projections)) return ''
  for (const [parent, snapshot] of Object.entries(projections)) {
    if (!parent || !isRecord(snapshot) || !isRecord(snapshot['values'])) continue
    const catalog: unknown = snapshot['values']['subagentCatalog']
    if (!Array.isArray(catalog)) continue
    for (const child of catalog) {
      if (!isRecord(child) || child['id'] !== sessionId) continue
      const mode = child['mode']
      if (mode === 'continuable' || mode === 'one-shot' || mode === 'unknown') {
        return '?' + new URLSearchParams({ parent, mode }).toString()
      }
    }
  }
  return ''
}
