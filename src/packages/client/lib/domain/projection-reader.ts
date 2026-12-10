import {
  SwarmProjectionSnapshotSchema,
  type SwarmProjectionSnapshot,
} from '../../../protocol/index.ts'

export interface SidebarTabView {
  readonly navigation: { readonly address: string }
  readonly actions: { readonly openResource: (address: string) => void }
}

const projectionCache = new WeakMap<object, SwarmProjectionSnapshot | null>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOpenResourceFn(value: unknown): value is (address: string) => void {
  return typeof value === 'function'
}

export function parseCachedSwarmProjection(raw: unknown): SwarmProjectionSnapshot | null {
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
