import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { BoardSyncStore } from '@client/state/board-sync'
import { disposeOptionalHandle, isRecord, readOptionalService } from './host-state.ts'

export function installConnectionBridge(ctx: ClientContext, store: BoardSyncStore): void {
  const win = globalThis
  const doc = win.document
  let dshOff = false
  let netOff = win.navigator?.onLine === false
  let paused = netOff
  let seen: number | undefined
  let woke: number | undefined
  let readGen: (() => number | undefined) | null = null
  let unsubs: Array<() => void> = []
  let done = false

  const probe = (force?: boolean): void => {
    if (!paused) store.probeNow(force)
  }
  const applyPause = (): boolean => {
    const next = dshOff || netOff
    const resumed = paused && !next
    paused = next
    store.setPaused(next)
    return resumed
  }
  const syncGen = (fromReset?: boolean): void => {
    if (done) return
    const id = readGen?.()
    if (id !== undefined) {
      if (fromReset && id === woke) {
        woke = undefined
        return
      }
      if (seen === undefined) seen = id
      else if (id > seen) {
        seen = id
        woke = fromReset ? undefined : id
        probe(true)
        return
      }
    }
    if (fromReset) {
      woke = undefined
      probe()
    }
  }
  const detach = (): void => {
    for (const u of unsubs) u()
    unsubs = []
    readGen = null
  }

  if (paused) store.setPaused(true)

  const onOff = (): void => {
    netOff = true
    applyPause()
  }
  const onOn = (): void => {
    netOff = false
    if (!applyPause()) probe()
  }
  const onVis = (): void => {
    if (doc?.visibilityState === 'visible') probe()
  }
  win.addEventListener?.('offline', onOff)
  win.addEventListener?.('online', onOn)
  doc?.addEventListener?.('visibilitychange', onVis)

  const unsubReset: unknown =
    typeof ctx.on === 'function' ? ctx.on('connection/reset', () => syncGen(true)) : undefined

  const injectHandle: unknown = ctx.inject(['connection'], (scope) => {
    if (done) return
    const raw = readOptionalService(scope, 'connection')
    if (!isRecord(raw)) return
    const conn = raw as unknown as ConnectionHandle
    if (isRecord(conn.state)) {
      const syncState = (): void => {
        if (done) return
        dshOff = conn.state.getSnapshot() === 'disconnected'
        applyPause()
      }
      syncState()
      unsubs.push(conn.state.subscribe(syncState))
    }
    if (isRecord(conn.generation)) {
      readGen = () => conn.generation.getSnapshot()?.id
      syncGen()
      unsubs.push(conn.generation.subscribe(() => syncGen()))
    }
    scope.effect(() => () => {
      detach()
      if (!done && dshOff) {
        dshOff = false
        applyPause()
      }
    })
  })

  ctx.effect(() => () => {
    done = true
    detach()
    disposeOptionalHandle(unsubReset)
    disposeOptionalHandle(injectHandle)
    win.removeEventListener?.('offline', onOff)
    win.removeEventListener?.('online', onOn)
    doc?.removeEventListener?.('visibilitychange', onVis)
  })
}
