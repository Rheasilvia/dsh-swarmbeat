import { createLeaderChannel, type LeaderChannel } from './leader-channel.ts'
import { isValidMultiplexedEventId } from './sse-parser.ts'
import type { BoardStreamErrorInfo, BoardStreamObserver, BoardTransport } from './types.ts'

export const MULTIPLEX_DEBOUNCE_MS = 80
export const PROBE_SILENCE_MS = 20_000

export interface MultiplexCoordinatorOptions {
  readonly transport: BoardTransport
  readonly debounceMs?: number
  readonly channelName?: string | null
  readonly leaseMs?: number
  readonly heartbeatMs?: number
}

export interface MultiplexCoordinator {
  readonly isMultiplexed: boolean
  subscribeEvents(swarmId: string, observer: BoardStreamObserver): () => void
  setSettled(swarmId: string, settled: boolean): void
  setPaused(paused: boolean): void
  probeNow(force?: boolean): void
  dispose(): void
}

export const isSettledSwarmSnapshot = (snap: {
  readonly finished: boolean
  readonly counts: { readonly working: number }
}): boolean => snap.finished && snap.counts.working === 0

export function readSnapshotSettled(payload: unknown): boolean | null {
  if (typeof payload !== 'object' || payload === null) return null
  const r = payload as Record<string, unknown>
  const c = r['counts']
  if (typeof r['finished'] !== 'boolean' || typeof c !== 'object' || c === null) return null
  const w = (c as Record<string, unknown>)['working']
  return typeof w === 'number' ? r['finished'] && w === 0 : null
}

function parseSeq(id: string | undefined, sid: string): number {
  if (!isValidMultiplexedEventId(id, sid)) return 0
  const n = Number(id.slice(sid.length + 1))
  return Number.isSafeInteger(n) && n > 0 ? n : 0
}

export function createMultiplexCoordinator(opt: MultiplexCoordinatorOptions): MultiplexCoordinator {
  const { transport } = opt
  const debMs = opt.debounceMs ?? MULTIPLEX_DEBOUNCE_MS
  const obsMap = new Map<string, Set<BoardStreamObserver>>()
  const settled = new Set<string>()
  const cursors = new Map<string, number>()
  const direct = new Map<string, () => void>()
  const subMx = transport.subscribeMultiplexed?.bind(transport)
  const isMx = subMx !== undefined

  let off = false
  let paused = false
  let open = false
  let term = false
  let lastAt = 0
  let key = ''
  let activeUnsub: (() => void) | null = null
  let debT: ReturnType<typeof setTimeout> | null = null
  let mq = false
  let ch: LeaderChannel | null = null

  const clrDeb = (): void => {
    if (debT !== null) {
      clearTimeout(debT)
      debT = null
    }
  }
  const closeMx = (): void => {
    clrDeb()
    activeUnsub?.()
    activeUnsub = null
    key = ''
    open = false
  }
  const localIds = (): string[] =>
    [...obsMap]
      .filter(([id, set]) => set.size > 0 && !settled.has(id))
      .map(([id]) => id)
      .sort()
  const unionIds = (): string[] =>
    [...new Set([...localIds(), ...(ch?.lead() ? ch.pIds() : [])])].sort()
  const getCur = (ids: readonly string[]): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const id of ids) {
      let best = Math.max(cursors.get(id) ?? 0, ch?.pCur(id) ?? 0)
      for (const obs of obsMap.get(id) ?? [])
        best = Math.max(best, parseSeq(obs.getLastEventId?.(), id))
      if (best > 0) out[id] = best
    }
    return out
  }
  const liveEach = (fn: (obs: BoardStreamObserver) => void): void => {
    for (const [id, set] of obsMap) if (!settled.has(id)) for (const obs of [...set]) fn(obs)
  }
  const onOpen = (rel: boolean): void => {
    open = true
    term = false
    lastAt = Date.now()
    if (!rel) ch?.tx('o')
    liveEach((o) => o.onOpen())
  }
  const onFrame = (
    sid: string,
    evt: string,
    data: string,
    id: string | undefined,
    rel: boolean,
  ): void => {
    lastAt = Date.now()
    if (evt === 'message') {
      const seq = parseSeq(id, sid)
      if (seq > (cursors.get(sid) ?? 0)) cursors.set(sid, seq)
    }
    if (!rel) ch?.tx('f', sid, evt, data, id)
    if (settled.has(sid)) return
    for (const o of [...(obsMap.get(sid) ?? [])]) o.onFrame(evt, data, id)
    if (evt === 'snapshot') {
      try {
        if (readSnapshotSettled(JSON.parse(data)) === true) setSettled(sid, true)
      } catch {
        return
      }
    }
  }
  const onErr = (info: BoardStreamErrorInfo | undefined, rel: boolean): void => {
    open = false
    if (info?.terminal) term = true
    if (!rel) ch?.tx('e', info)
    liveEach((o) => o.onError(info))
  }
  const openNow = (ids: readonly string[]): void => {
    if (off || paused || !subMx || (ch && !ch.lead())) return
    closeMx()
    if (ids.length === 0) return
    key = ids.join(',')
    term = false
    activeUnsub = subMx(ids, {
      onOpen: () => onOpen(false),
      onActivity: () => {
        lastAt = Date.now()
      },
      onFrame: (sid, evt, data, id) => onFrame(sid, evt, data, id, false),
      onError: (info) => onErr(info, false),
      getLastEventId: () => {
        const c = getCur(ids)
        return (
          ids
            .filter((id) => c[id])
            .map((id) => `${id}:${String(c[id])}`)
            .join(',') || undefined
        )
      },
      hasReadyState: () =>
        ids.some((id) => [...(obsMap.get(id) ?? [])].some((o) => o.hasReadyState?.())),
    })
  }
  const apply = (): void => {
    if (off || paused || (ch && !ch.lead())) return
    const ids = unionIds()
    if (ids.length === 0) {
      closeMx()
      ch?.sync(true)
    } else if (ids.join(',') !== key || term) openNow(ids)
  }
  const reconcile = (imm: boolean): void => {
    if (off || !isMx) return
    ch?.sync(false)
    if (paused || (ch && !ch.lead())) return closeMx()
    const ids = unionIds()
    if (ids.length > 0 && ids.join(',') === key && !term) return clrDeb()
    if (imm || (ids.length === 0 && !key)) return apply()
    if (!key) {
      if (!mq) {
        mq = true
        queueMicrotask(() => {
          mq = false
          if (!key) apply()
        })
      }
      return
    }
    clrDeb()
    debT = setTimeout(() => ((debT = null), apply()), debMs)
  }
  const syncDirect = (sid: string): void => {
    const set = obsMap.get(sid)
    const want = !off && !paused && !settled.has(sid) && (set?.size ?? 0) > 0
    const cur = direct.get(sid)
    if (!want) {
      if (cur) {
        direct.delete(sid)
        cur()
      }
      return
    }
    if (cur) return
    const first = set?.values().next().value
    if (!first) return
    direct.set(
      sid,
      transport.subscribeEvents(sid, {
        onOpen: () => [...(obsMap.get(sid) ?? [])].forEach((o) => o.onOpen()),
        onFrame: (e, d, i) => [...(obsMap.get(sid) ?? [])].forEach((o) => o.onFrame(e, d, i)),
        onError: (x) => [...(obsMap.get(sid) ?? [])].forEach((o) => o.onError(x)),
        getLastEventId: () => first.getLastEventId?.(),
        hasReadyState: () => first.hasReadyState?.() ?? false,
      }),
    )
  }
  const setSettled = (sid: string, next: boolean): void => {
    if (off || next === settled.has(sid)) return
    if (next) settled.add(sid)
    else settled.delete(sid)
    if (isMx) reconcile(false)
    else syncDirect(sid)
  }
  const probeNow = (force = false): void => {
    if (off || paused) return
    if (!isMx) {
      if (force) {
        for (const [id, u] of [...direct]) {
          direct.delete(id)
          u()
          syncDirect(id)
        }
      }
      return
    }
    if (ch && !ch.lead()) return ch.tx('p', force)
    const ids = unionIds()
    if (ids.length > 0 && (force || !open || Date.now() - lastAt > PROBE_SILENCE_MS)) openNow(ids)
  }

  if (isMx) {
    ch = createLeaderChannel({
      ...(opt.channelName !== undefined ? { ch: opt.channelName } : {}),
      elMs: debMs,
      ...(opt.heartbeatMs !== undefined ? { hbMs: opt.heartbeatMs } : {}),
      ...(opt.leaseMs !== undefined ? { lsMs: opt.leaseMs } : {}),
      local: () => {
        const ids = localIds()
        return { ids, cur: getCur(ids) }
      },
      h: {
        role: (isLead) => (!off && isLead ? reconcile(true) : closeMx()),
        peers: () => !off && ch?.lead() && reconcile(false),
        open: () => onOpen(true),
        frame: (sid, evt, data, id) => onFrame(sid, evt, data, id, true),
        err: (info) => onErr(info, true),
        probe: probeNow,
      },
    })
  }

  return {
    isMultiplexed: isMx,
    subscribeEvents(sid, obs) {
      if (off) return () => {}
      const set = obsMap.get(sid) ?? new Set<BoardStreamObserver>()
      set.add(obs)
      obsMap.set(sid, set)
      term = false
      if (isMx) {
        if (ch && !ch.lead() && open) obs.onOpen()
        reconcile(false)
      } else syncDirect(sid)
      let done = false
      return () => {
        if (done) return
        done = true
        const cur = obsMap.get(sid)
        if (cur) {
          cur.delete(obs)
          if (cur.size === 0) obsMap.delete(sid)
        }
        if (isMx) reconcile(obsMap.size === 0)
        else syncDirect(sid)
      }
    },
    setSettled,
    setPaused(next) {
      if (off || paused === next) return
      paused = next
      if (isMx) reconcile(true)
      else for (const id of obsMap.keys()) syncDirect(id)
    },
    probeNow,
    dispose() {
      if (off) return
      off = true
      closeMx()
      ch?.dispose()
      ch = null
      for (const u of direct.values()) u()
      direct.clear()
      obsMap.clear()
      settled.clear()
      cursors.clear()
    },
  }
}
