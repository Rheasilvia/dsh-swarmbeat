import {
  parseLeaderBroadcastMessage,
  type LeaderBroadcastMessage,
  type LeaderRelayMessage,
} from './leader-protocol.ts'
import type { BoardStreamErrorInfo } from '@client/state/board-sync/sync-types'

export type { LeaderRelayMessage }

export const DEFAULT_LEADER_CHANNEL_NAME = 'dsh-swarmbeat:board-stream'

interface PeerEntry {
  readonly ids: readonly string[]
  readonly cur: Readonly<Record<string, number>>
  readonly ts: number
}

export interface LeaderHandlers {
  role(isLeader: boolean): void
  peers(): void
  open(): void
  frame(swarmId: string, event: string, data: string, id?: string): void
  err(error?: BoardStreamErrorInfo): void
  probe(force: boolean): void
}

export interface LeaderOptions {
  readonly ch?: string | null
  readonly elMs: number
  readonly hbMs?: number
  readonly lsMs?: number
  local(): {
    readonly ids: readonly string[]
    readonly cur: Record<string, number>
  }
  readonly h: LeaderHandlers
}

export interface LeaderChannel {
  lead(): boolean
  pIds(): string[]
  pCur(swarmId: string): number
  sync(releaseIfIdle?: boolean): void
  relay(message: LeaderRelayMessage): void
  dispose(): void
}

const DIRECT_CHANNEL: LeaderChannel = {
  lead: () => true,
  pIds: () => [],
  pCur: () => 0,
  sync: () => {},
  relay: () => {},
  dispose: () => {},
}

export function createLeaderChannel(options: LeaderOptions): LeaderChannel {
  const ChannelCtor = globalThis.BroadcastChannel
  const name = options.ch === undefined ? DEFAULT_LEADER_CHANNEL_NAME : options.ch
  if (name === null || typeof ChannelCtor !== 'function') return DIRECT_CHANNEL
  let channel: BroadcastChannel
  try {
    channel = new ChannelCtor(name)
  } catch {
    return DIRECT_CHANNEL
  }

  const clientId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const heartbeatMs = options.hbMs ?? 1_000
  const leaseMs = options.lsMs ?? 3_000
  const peers = new Map<string, PeerEntry>()
  const handlers = options.h
  let isLeader = false
  let leaderId: string | null = null
  let isDisposed = false
  let electionTimer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let leaseTimer: ReturnType<typeof setTimeout> | null = null

  const post = (message: LeaderBroadcastMessage): void => {
    if (isDisposed) return
    try {
      channel.postMessage(message)
    } catch {
      return
    }
  }

  const sendLocal = (tag: 'h' | 'c' | 'w'): void => {
    const localState = options.local()
    post({ t: tag, id: clientId, ids: localState.ids, cur: localState.cur })
  }

  const clearTimer = (kind: 'election' | 'heartbeat' | 'lease'): void => {
    if (kind === 'election' && electionTimer !== null) {
      clearTimeout(electionTimer)
      electionTimer = null
    }
    if (kind === 'heartbeat' && heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    if (kind === 'lease' && leaseTimer !== null) {
      clearTimeout(leaseTimer)
      leaseTimer = null
    }
  }

  const setLeader = (nextIsLeader: boolean): void => {
    if (isLeader === nextIsLeader) return
    isLeader = nextIsLeader
    clearTimer('heartbeat')
    if (isLeader) {
      leaderId = clientId
      clearTimer('election')
      clearTimer('lease')
      sendLocal('c')
      heartbeatTimer = setInterval(() => {
        if (isDisposed || !isLeader) return
        sendLocal('c')
        const expiryCutoff = Date.now() - leaseMs
        let changed = false
        for (const [peerId, peer] of peers) {
          if (peer.ts < expiryCutoff) {
            peers.delete(peerId)
            changed = true
          }
        }
        if (changed) handlers.peers()
      }, heartbeatMs)
    } else {
      peers.clear()
    }
    handlers.role(isLeader)
  }

  const scheduleElection = (delayMs = options.elMs): void => {
    if (isDisposed || isLeader || leaderId !== null) return
    clearTimer('election')
    electionTimer = setTimeout(() => {
      electionTimer = null
      if (!isDisposed && !isLeader && leaderId === null && options.local().ids.length > 0) {
        setLeader(true)
      }
    }, delayMs)
  }

  const startElection = (): void => {
    if (!isDisposed && !isLeader && options.local().ids.length > 0) {
      sendLocal('h')
      scheduleElection()
    }
  }

  const resetLease = (): void => {
    clearTimer('lease')
    leaseTimer = setTimeout(() => {
      leaseTimer = null
      if (isDisposed || isLeader) return
      if (leaderId !== null) peers.delete(leaderId)
      leaderId = null
      startElection()
    }, leaseMs)
  }

  const upsertPeer = (
    peerId: string,
    swarmIds: readonly string[],
    cursors: Readonly<Record<string, number>>,
  ): void => {
    const previous = peers.get(peerId)
    if (swarmIds.length === 0) {
      if (previous !== undefined) {
        peers.delete(peerId)
        if (isLeader) handlers.peers()
      }
      return
    }
    peers.set(peerId, { ids: swarmIds, cur: cursors, ts: Date.now() })
    if (isLeader && (previous === undefined || previous.ids.join(',') !== swarmIds.join(','))) {
      handlers.peers()
    }
  }

  channel.onmessage = (event: MessageEvent<unknown>): void => {
    if (isDisposed) return
    const message = parseLeaderBroadcastMessage(event.data)
    if (message === null || message.id === clientId) return
    switch (message.t) {
      case 'h':
      case 'w':
        upsertPeer(message.id, message.ids, message.cur)
        if (message.t === 'h') {
          if (isLeader) sendLocal('c')
          else if (leaderId === null && message.id < clientId) {
            scheduleElection(options.elMs * 3)
          }
        }
        return
      case 'c':
        if (isLeader) {
          if (message.id < clientId) {
            leaderId = message.id
            setLeader(false)
            resetLease()
            sendLocal('w')
          }
        } else {
          clearTimer('election')
          leaderId = message.id
          resetLease()
          if (options.local().ids.length > 0) sendLocal('w')
        }
        return
      case 'r':
        peers.delete(message.id)
        if (isLeader) handlers.peers()
        else if (leaderId === message.id) {
          leaderId = null
          clearTimer('lease')
          startElection()
        }
        return
      case 'p':
        if (isLeader) handlers.probe(message.f)
        return
      case 'o':
      case 'f':
      case 'e':
        if (isLeader || leaderId !== message.id) return
        resetLease()
        if (message.t === 'o') handlers.open()
        else if (message.t === 'f') {
          handlers.frame(message.s, message.e, message.d, message.i)
        } else {
          handlers.err(message.x)
        }
        return
    }
  }

  const handlePageHide = (): void => post({ t: 'r', id: clientId })
  globalThis.addEventListener?.('pagehide', handlePageHide)

  return {
    lead: () => isLeader,
    pIds: () => {
      const merged = new Set<string>()
      for (const peer of peers.values()) {
        for (const swarmId of peer.ids) merged.add(swarmId)
      }
      return [...merged]
    },
    pCur: (swarmId) => {
      let highest = 0
      for (const peer of peers.values()) highest = Math.max(highest, peer.cur[swarmId] ?? 0)
      return highest
    },
    sync: (releaseIfIdle = false) => {
      if (isDisposed) return
      if (isLeader) {
        if (releaseIfIdle && options.local().ids.length === 0 && peers.size === 0) {
          setLeader(false)
          leaderId = null
          post({ t: 'r', id: clientId })
        }
      } else if (leaderId !== null) {
        sendLocal('w')
      } else {
        startElection()
      }
    },
    relay: (message) => {
      if (message.t === 'p') {
        if (!isLeader && leaderId !== null) {
          post({ ...message, id: clientId })
        }
        return
      }
      if (isLeader) post({ ...message, id: clientId })
    },
    dispose: () => {
      if (isDisposed) return
      isDisposed = true
      clearTimer('election')
      clearTimer('heartbeat')
      clearTimer('lease')
      globalThis.removeEventListener?.('pagehide', handlePageHide)
      try {
        channel.postMessage({ t: 'r', id: clientId } satisfies LeaderBroadcastMessage)
        channel.close()
      } catch {
        void 0
      }
      peers.clear()
    },
  }
}
