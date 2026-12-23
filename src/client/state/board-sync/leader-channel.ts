import type { BoardStreamErrorInfo } from './types.ts'

export const DEFAULT_LEADER_CHANNEL_NAME = 'dsh-swarmbeat:board-stream'

interface Peer {
  ids: readonly string[]
  cur: Record<string, number>
  ts: number
}

export interface LeaderHandlers {
  role(leader: boolean): void
  peers(): void
  open(): void
  frame(sid: string, evt: string, data: string, id?: string): void
  err(info?: BoardStreamErrorInfo): void
  probe(force: boolean): void
}

export interface LeaderOptions {
  ch?: string | null
  elMs: number
  hbMs?: number
  lsMs?: number
  local(): { ids: readonly string[]; cur: Record<string, number> }
  h: LeaderHandlers
}

export interface LeaderChannel {
  lead(): boolean
  pIds(): string[]
  pCur(sid: string): number
  sync(rel?: boolean): void
  tx(t: 'o' | 'f' | 'e' | 'p', a?: unknown, b?: string, c?: string, d?: string): void
  dispose(): void
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const s = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const n = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined)
const DIRECT: LeaderChannel = {
  lead: () => true,
  pIds: () => [],
  pCur: () => 0,
  sync: () => {},
  tx: () => {},
  dispose: () => {},
}

export function createLeaderChannel(opt: LeaderOptions): LeaderChannel {
  const Ctor = globalThis.BroadcastChannel
  const name = opt.ch === undefined ? DEFAULT_LEADER_CHANNEL_NAME : opt.ch
  if (name === null || typeof Ctor !== 'function') return DIRECT
  let ch: BroadcastChannel
  try {
    ch = new Ctor(name)
  } catch {
    return DIRECT
  }

  const me = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const hbMs = opt.hbMs ?? 1_000
  const lsMs = opt.lsMs ?? 3_000
  const peers = new Map<string, Peer>()
  const h = opt.h
  let lead = false
  let lid: string | null = null
  let off = false
  let elT: ReturnType<typeof setTimeout> | null = null
  let hbT: ReturnType<typeof setInterval> | null = null
  let lsT: ReturnType<typeof setTimeout> | null = null

  const post = (m: Record<string, unknown>): void => {
    if (!off) {
      try {
        ch.postMessage(m)
      } catch {
        return
      }
    }
  }
  const loc = (t: 'h' | 'c' | 'w'): void => {
    const l = opt.local()
    post({ t, id: me, ids: l.ids, cur: l.cur })
  }
  const stopT = (x: 'el' | 'hb' | 'ls'): void => {
    if (x === 'el' && elT !== null) {
      clearTimeout(elT)
      elT = null
    }
    if (x === 'hb' && hbT !== null) {
      clearInterval(hbT)
      hbT = null
    }
    if (x === 'ls' && lsT !== null) {
      clearTimeout(lsT)
      lsT = null
    }
  }
  const setLead = (next: boolean): void => {
    if (lead === next) return
    lead = next
    stopT('hb')
    if (lead) {
      lid = me
      stopT('el')
      stopT('ls')
      loc('c')
      hbT = setInterval(() => {
        if (off || !lead) return
        loc('c')
        const cut = Date.now() - lsMs
        let chg = false
        for (const [k, p] of peers) {
          if (p.ts < cut) {
            peers.delete(k)
            chg = true
          }
        }
        if (chg) h.peers()
      }, hbMs)
    } else peers.clear()
    h.role(lead)
  }
  const sched = (ms = opt.elMs): void => {
    if (off || lead || lid !== null) return
    stopT('el')
    elT = setTimeout(() => {
      elT = null
      if (!off && !lead && lid === null && opt.local().ids.length > 0) setLead(true)
    }, ms)
  }
  const elect = (): void => {
    if (!off && !lead && opt.local().ids.length > 0) {
      loc('h')
      sched()
    }
  }
  const lease = (): void => {
    stopT('ls')
    lsT = setTimeout(() => {
      lsT = null
      if (off || lead) return
      if (lid !== null) peers.delete(lid)
      lid = null
      elect()
    }, lsMs)
  }
  const putPeer = (id: string, rawIds: unknown, rawCur: unknown): void => {
    const ids = Array.isArray(rawIds)
      ? rawIds.filter((x): x is string => !!x && typeof x === 'string')
      : []
    const prev = peers.get(id)
    if (ids.length === 0) {
      if (prev) {
        peers.delete(id)
        if (lead) h.peers()
      }
      return
    }
    const cur: Record<string, number> = {}
    if (isObj(rawCur)) {
      for (const [k, v] of Object.entries(rawCur)) {
        if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) cur[k] = v
      }
    }
    peers.set(id, { ids, cur, ts: Date.now() })
    if (lead && (!prev || prev.ids.join(',') !== ids.join(','))) h.peers()
  }

  ch.onmessage = (ev: MessageEvent<unknown>): void => {
    const d = ev.data
    if (off || !isObj(d)) return
    const t = s(d['t'])
    const id = s(d['id'])
    if (!t || !id || id === me) return
    if (t === 'h' || t === 'w') {
      putPeer(id, d['ids'], d['cur'])
      if (t === 'h') {
        if (lead) loc('c')
        else if (lid === null && id < me) sched(opt.elMs * 3)
      }
    } else if (t === 'c') {
      if (lead) {
        if (id < me) {
          lid = id
          setLead(false)
          lease()
          loc('w')
        }
      } else {
        stopT('el')
        lid = id
        lease()
        if (opt.local().ids.length > 0) loc('w')
      }
    } else if (t === 'r') {
      peers.delete(id)
      if (lead) h.peers()
      else if (lid === id) {
        lid = null
        stopT('ls')
        elect()
      }
    } else if (lead) {
      if (t === 'p') h.probe(d['f'] === true)
    } else if (lid === id) {
      lease()
      if (t === 'o') h.open()
      else if (t === 'f') {
        const sid = s(d['s'])
        const evt = s(d['e'])
        const raw = s(d['d'])
        if (sid && evt && raw !== undefined) h.frame(sid, evt, raw, s(d['i']))
      } else if (t === 'e') {
        const r = d['x']
        if (!isObj(r)) h.err(undefined)
        else {
          const st = n(r['status'])
          const msg = s(r['message'])
          const retry = n(r['retryAfterMs'])
          h.err({
            ...(st !== undefined ? { status: st } : {}),
            ...(msg !== undefined ? { message: msg } : {}),
            ...(typeof r['terminal'] === 'boolean' ? { terminal: r['terminal'] } : {}),
            ...(retry !== undefined ? { retryAfterMs: retry } : {}),
          })
        }
      }
    }
  }

  const onHide = (): void => post({ t: 'r', id: me })
  globalThis.addEventListener?.('pagehide', onHide)

  return {
    lead: () => lead,
    pIds: () => {
      const out = new Set<string>()
      for (const p of peers.values()) for (const id of p.ids) out.add(id)
      return [...out]
    },
    pCur: (sid) => {
      let best = 0
      for (const p of peers.values()) best = Math.max(best, p.cur[sid] ?? 0)
      return best
    },
    sync: (rel = false) => {
      if (off) return
      if (lead) {
        if (rel && opt.local().ids.length === 0 && peers.size === 0) {
          setLead(false)
          lid = null
          post({ t: 'r', id: me })
        }
      } else if (lid !== null) loc('w')
      else elect()
    },
    tx: (t, a, b, c, d) => {
      if (t === 'p') {
        if (!lead && lid !== null) post({ t, id: me, f: a === true })
      } else if (lead) {
        post(
          t === 'o'
            ? { t, id: me }
            : t === 'f'
              ? { t, id: me, s: a, e: b, d: c, ...(d !== undefined ? { i: d } : {}) }
              : a !== undefined
                ? { t, id: me, x: a }
                : { t, id: me },
        )
      }
    },
    dispose: () => {
      if (off) return
      off = true
      stopT('el')
      stopT('hb')
      stopT('ls')
      globalThis.removeEventListener?.('pagehide', onHide)
      try {
        ch.postMessage({ t: 'r', id: me })
        ch.close()
      } catch {
        void 0
      }
      peers.clear()
    },
  }
}
