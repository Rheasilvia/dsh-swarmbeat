import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { BoardSyncStore } from '@client/state/board-sync'
import { disposeOptionalHandle, isRecord, readOptionalService } from './projection.ts'

interface SubscribableSnapshot {
  readonly getSnapshot: () => unknown
  readonly subscribe: (listener: () => void) => unknown
}

function isSubscribableSnapshot(value: unknown): value is SubscribableSnapshot {
  return (
    isRecord(value) &&
    typeof value['getSnapshot'] === 'function' &&
    typeof value['subscribe'] === 'function'
  )
}

function readGenerationId(snapshot: unknown): number | undefined {
  if (!isRecord(snapshot)) return undefined
  const id = snapshot['id']
  return typeof id === 'number' && Number.isFinite(id) ? id : undefined
}

export interface ConnectionBridgeOptions {
  readonly onReconnect?: () => void
}

export function installConnectionBridge(
  ctx: ClientContext,
  store: BoardSyncStore,
  options: ConnectionBridgeOptions = {},
): void {
  const globalTarget = globalThis
  const doc = globalTarget.document
  let isDshDisconnected = false
  let isNetworkOffline = globalTarget.navigator?.onLine === false
  let isPaused = isNetworkOffline
  let seenGenerationId: number | undefined
  let wokenGenerationId: number | undefined
  let readCurrentGenerationId: (() => number | undefined) | null = null
  let unsubscribers: Array<() => void> = []
  let isDisposed = false

  const probe = (force = false, recoveryOnly = false): void => {
    if (!isPaused) store.probeNow(force, recoveryOnly)
  }

  const applyPause = (): boolean => {
    const nextPaused = isDshDisconnected || isNetworkOffline
    const resumed = isPaused && !nextPaused
    isPaused = nextPaused
    store.setPaused(nextPaused)
    return resumed
  }

  const syncGeneration = (fromReset = false): void => {
    if (isDisposed) return
    const generationId = readCurrentGenerationId?.()
    if (generationId !== undefined) {
      if (fromReset && generationId === wokenGenerationId) {
        wokenGenerationId = undefined
        return
      }
      if (seenGenerationId === undefined) {
        seenGenerationId = generationId
      } else if (generationId > seenGenerationId) {
        seenGenerationId = generationId
        wokenGenerationId = fromReset ? undefined : generationId
        options.onReconnect?.()
        probe(true, false)
        return
      }
    }
    if (fromReset) {
      wokenGenerationId = undefined
      options.onReconnect?.()
      probe(false, true)
    }
  }

  const detachSubscriptions = (): void => {
    for (const unsubscribe of unsubscribers) unsubscribe()
    unsubscribers = []
    readCurrentGenerationId = null
  }

  if (isPaused) store.setPaused(true)

  const handleOffline = (): void => {
    isNetworkOffline = true
    applyPause()
  }
  const handleOnline = (): void => {
    isNetworkOffline = false
    if (applyPause()) options.onReconnect?.()
    else probe(false, false)
  }
  const handleVisibilityChange = (): void => {
    if (doc?.visibilityState === 'visible') probe(false, false)
  }

  globalTarget.addEventListener?.('offline', handleOffline)
  globalTarget.addEventListener?.('online', handleOnline)
  doc?.addEventListener?.('visibilitychange', handleVisibilityChange)

  const resetListenerDisposer: unknown =
    typeof ctx.on === 'function'
      ? ctx.on('connection/reset', () => syncGeneration(true))
      : undefined

  const injectHandle: unknown = ctx.inject(['connection'], (scope) => {
    if (isDisposed) return
    const rawConnection = readOptionalService(scope, 'connection')
    if (!isRecord(rawConnection)) return
    const stateHandle = rawConnection['state']
    if (isSubscribableSnapshot(stateHandle)) {
      const syncState = (): void => {
        if (isDisposed) return
        isDshDisconnected = stateHandle.getSnapshot() === 'disconnected'
        if (applyPause()) options.onReconnect?.()
      }
      syncState()
      const rawUnsubscribe = stateHandle.subscribe(syncState)
      unsubscribers.push(() => disposeOptionalHandle(rawUnsubscribe))
    }
    const generationHandle = rawConnection['generation']
    if (isSubscribableSnapshot(generationHandle)) {
      readCurrentGenerationId = () => readGenerationId(generationHandle.getSnapshot())
      syncGeneration()
      const rawUnsubscribe = generationHandle.subscribe(() => syncGeneration())
      unsubscribers.push(() => disposeOptionalHandle(rawUnsubscribe))
    }
    scope.effect(() => () => {
      detachSubscriptions()
      if (!isDisposed && isDshDisconnected) {
        isDshDisconnected = false
        applyPause()
      }
    })
  })

  ctx.effect(() => () => {
    isDisposed = true
    detachSubscriptions()
    disposeOptionalHandle(resetListenerDisposer)
    disposeOptionalHandle(injectHandle)
    globalTarget.removeEventListener?.('offline', handleOffline)
    globalTarget.removeEventListener?.('online', handleOnline)
    doc?.removeEventListener?.('visibilitychange', handleVisibilityChange)
  })
}
