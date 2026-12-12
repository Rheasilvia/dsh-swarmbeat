export interface SessionList {
  readonly getSnapshot: () => unknown
  readonly subscribe: (listener: () => void) => () => void
}

function isSessionList(value: unknown): value is SessionList {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getSnapshot' in value &&
    typeof value.getSnapshot === 'function' &&
    'subscribe' in value &&
    typeof value.subscribe === 'function'
  )
}

export function readSessionList(service: unknown): SessionList | undefined {
  if (typeof service !== 'object' || !service || !('list' in service)) return
  return isSessionList(service.list) ? service.list : undefined
}

export function sessionProjections(snapshot: unknown): unknown {
  return typeof snapshot === 'object' && snapshot && 'projectionsBySession' in snapshot
    ? snapshot.projectionsBySession
    : undefined
}
