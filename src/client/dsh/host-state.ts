import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { SwarmProjectionSnapshotSchema, type SwarmProjectionSnapshot } from '@shared'
import {
  parseTokenUsageBuckets,
  type SessionTokenUsageEntry,
  type TokenUsageBuckets,
} from '@client/domain/token-usage'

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

function isOpenResourceFn(value: unknown): value is (address: string) => void {
  return typeof value === 'function'
}

function isSessionList(value: unknown): value is SessionList {
  return (
    isRecord(value) &&
    typeof value['getSnapshot'] === 'function' &&
    typeof value['subscribe'] === 'function'
  )
}

export function readSessionList(service: unknown): SessionList | undefined {
  if (!isRecord(service)) return undefined
  return isSessionList(service['list']) ? service['list'] : undefined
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
  const projState =
    projEntry !== undefined && typeof projEntry['state'] === 'string'
      ? projEntry['state']
      : undefined
  const projValues =
    projEntry !== undefined && isRecord(projEntry['values']) ? projEntry['values'] : undefined
  const projUsage =
    projValues !== undefined ? parseTokenUsageBuckets(projValues['tokenUsage']) : undefined

  const summaryEntry = isRecord(listSnapshot)
    ? readOwnRecordEntry(listSnapshot['byId'], sessionId)
    : undefined
  const formatStatus =
    summaryEntry !== undefined && typeof summaryEntry['formatStatus'] === 'string'
      ? summaryEntry['formatStatus']
      : undefined
  const summaryProjValues =
    summaryEntry !== undefined && isRecord(summaryEntry['projectionValues'])
      ? summaryEntry['projectionValues']
      : undefined
  const cachedUsage =
    summaryProjValues !== undefined
      ? parseTokenUsageBuckets(summaryProjValues['tokenUsage'])
      : undefined

  return { projState, projUsage, formatStatus, cachedUsage }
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
  if (typeof address !== 'string' || !isOpenResourceFn(openResource)) return null
  return {
    navigation: { address },
    actions: {
      openResource: (nextAddress: string) => {
        openResource.call(actions, nextAddress)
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
