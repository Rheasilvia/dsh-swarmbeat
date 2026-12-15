import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { SwarmProjectionSnapshotSchema, type SwarmProjectionSnapshot } from '@shared'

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
