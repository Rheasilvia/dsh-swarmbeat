import type {
  DecoratedBoardMessage,
  StageSnapshot,
  SwarmGraphSnapshot,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
} from '@shared'
import type {
  BoardEndpoint,
  BoardHttpResult,
  BoardRequest,
  BoardStreamObserver,
  BoardTransport,
} from '@client/sync'

export interface MemorySwarmSeed {
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview: SwarmOverviewView | null
  readonly overviewError?: string
  readonly stage?: StageSnapshot
}

export interface DeferredHandle {
  readonly resolve: () => void
  readonly reject: (reason: unknown) => void
}

export interface MemoryRequestLogEntry {
  readonly endpoint: BoardEndpoint
  readonly swarmId: string
  readonly since?: number
  readonly limit?: number
}

interface DeferredEntry {
  readonly endpoint: BoardEndpoint
  readonly predicate?: (request: BoardRequest) => boolean
  readonly promise: Promise<void>
  readonly resolve: () => void
  readonly reject: (reason: unknown) => void
}

export interface MemoryBoardTransportOptions {
  readonly swarms?: Readonly<Record<string, MemorySwarmSeed>>
  readonly forceTrimmed?: boolean
}

export interface MemoryBoardTransport extends BoardTransport {
  seedSwarm(swarmId: string, seed: MemorySwarmSeed): void
  setSnapshot(swarmId: string, snapshot: SwarmProjectionSnapshot): void
  setMessages(swarmId: string, messages: readonly DecoratedBoardMessage[]): void
  setOverview(swarmId: string, overview: SwarmOverviewView | null, error?: string): void
  setStage(swarmId: string, stage: StageSnapshot): void
  deferNext(endpoint: BoardEndpoint, predicate?: (request: BoardRequest) => boolean): DeferredHandle
  setRawOverride(
    endpoint: BoardEndpoint,
    handler: ((request: BoardRequest) => BoardHttpResult | Promise<BoardHttpResult>) | null,
  ): void
  emitOpen(swarmId: string): void
  emitSnapshot(swarmId: string, snapshot: SwarmProjectionSnapshot): void
  emitMessage(swarmId: string, message: DecoratedBoardMessage): void
  emitStage(swarmId: string, stage: StageSnapshot): void
  emitRawFrame(swarmId: string, event: string, rawData: string): void
  emitError(swarmId: string): void
  getRequestLog(): readonly MemoryRequestLogEntry[]
  countRequests(endpoint: BoardEndpoint, swarmId?: string): number
  activeStreamCount(swarmId: string): number
  openedStreamCount(swarmId: string): number
}

function makeDeferred(
  endpoint: BoardEndpoint,
  predicate?: (request: BoardRequest) => boolean,
): DeferredEntry {
  let resolveFn: () => void = () => {}
  let rejectFn: (reason: unknown) => void = () => {}
  const promise = new Promise<void>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })
  return {
    endpoint,
    ...(predicate !== undefined ? { predicate } : {}),
    promise,
    resolve: resolveFn,
    reject: rejectFn,
  }
}

export function createMemoryBoardTransport(
  options: MemoryBoardTransportOptions = {},
): MemoryBoardTransport {
  const swarms = new Map<string, MemorySwarmSeed>()
  if (options.swarms !== undefined) {
    for (const [swarmId, seed] of Object.entries(options.swarms)) {
      swarms.set(swarmId, seed)
    }
  }

  const observers = new Map<string, Set<BoardStreamObserver>>()
  const openedCounts = new Map<string, number>()
  const requestLog: MemoryRequestLogEntry[] = []
  const deferredQueue: DeferredEntry[] = []
  const overrides = new Map<
    BoardEndpoint,
    (request: BoardRequest) => BoardHttpResult | Promise<BoardHttpResult>
  >()

  async function maybeWaitDeferred(request: BoardRequest): Promise<void> {
    const idx = deferredQueue.findIndex(
      (item) =>
        item.endpoint === request.endpoint &&
        (item.predicate === undefined || item.predicate(request)),
    )
    if (idx === -1) return
    const [entry] = deferredQueue.splice(idx, 1)
    if (entry !== undefined) {
      await entry.promise
    }
  }

  function buildSeedResponse(request: BoardRequest): BoardHttpResult {
    const seed = swarms.get(request.swarmId)
    if (seed === undefined) {
      return {
        ok: false,
        kind: 'http',
        status: 404,
        message: `swarm ${request.swarmId} not found`,
      }
    }
    if (request.endpoint === 'snapshot') {
      return { ok: true, payload: seed.snapshot }
    }
    if (request.endpoint === 'graph') {
      return { ok: true, payload: seed.graph }
    }
    if (request.endpoint === 'stage') {
      return {
        ok: true,
        payload: seed.stage ?? {
          swarmId: request.swarmId,
          head: seed.snapshot.head,
          artifacts: [],
        },
      }
    }
    if (request.endpoint === 'view') {
      if (seed.overviewError !== undefined) {
        return {
          ok: true,
          payload: {
            ok: false,
            error: seed.overviewError,
            view: null,
            head: seed.snapshot.head,
          },
        }
      }
      return {
        ok: true,
        payload: {
          ok: true,
          view: seed.overview,
          head: seed.snapshot.head,
        },
      }
    }
    const filtered = seed.messages
      .filter((msg) => msg.seq > request.since)
      .sort((left, right) => left.seq - right.seq)
    const slice = filtered.slice(0, request.limit)
    const last = slice[slice.length - 1]
    const tailFromSeq = last !== undefined ? last.seq : request.since
    const hasMore = filtered.length > slice.length
    return {
      ok: true,
      payload: {
        messages: slice,
        head: seed.snapshot.head,
        tail_from_seq: tailFromSeq,
        trimmed: options.forceTrimmed === true ? hasMore : false,
        note: null,
      },
    }
  }

  return {
    async fetch(request, signal) {
      requestLog.push({
        endpoint: request.endpoint,
        swarmId: request.swarmId,
        ...(request.endpoint === 'messages' ? { since: request.since, limit: request.limit } : {}),
      })
      if (signal.aborted) {
        return { ok: false, kind: 'aborted' }
      }
      try {
        await maybeWaitDeferred(request)
      } catch (error: unknown) {
        if (signal.aborted) {
          return { ok: false, kind: 'aborted' }
        }
        return {
          ok: false,
          kind: 'network',
          message: error instanceof Error ? error.message : String(error),
        }
      }
      if (signal.aborted) {
        return { ok: false, kind: 'aborted' }
      }
      const override = overrides.get(request.endpoint)
      if (override !== undefined) {
        return override(request)
      }
      return buildSeedResponse(request)
    },

    subscribeEvents(swarmId, observer) {
      let set = observers.get(swarmId)
      if (set === undefined) {
        set = new Set()
        observers.set(swarmId, set)
      }
      set.add(observer)
      openedCounts.set(swarmId, (openedCounts.get(swarmId) ?? 0) + 1)
      return () => {
        const current = observers.get(swarmId)
        if (current === undefined) return
        current.delete(observer)
        if (current.size === 0) {
          observers.delete(swarmId)
        }
      }
    },

    seedSwarm(swarmId, seed) {
      swarms.set(swarmId, seed)
    },

    setSnapshot(swarmId, snapshot) {
      const current = swarms.get(swarmId)
      if (current === undefined) return
      swarms.set(swarmId, { ...current, snapshot })
    },

    setMessages(swarmId, messages) {
      const current = swarms.get(swarmId)
      if (current === undefined) return
      swarms.set(swarmId, { ...current, messages })
    },

    setOverview(swarmId, overview, error) {
      const current = swarms.get(swarmId)
      if (current === undefined) return
      swarms.set(swarmId, {
        ...current,
        overview,
        ...(error !== undefined ? { overviewError: error } : {}),
      })
    },

    setStage(swarmId, stage) {
      const current = swarms.get(swarmId)
      if (current === undefined) return
      swarms.set(swarmId, { ...current, stage })
    },

    deferNext(endpoint, predicate) {
      const entry = makeDeferred(endpoint, predicate)
      deferredQueue.push(entry)
      return { resolve: entry.resolve, reject: entry.reject }
    },

    setRawOverride(endpoint, handler) {
      if (handler === null) {
        overrides.delete(endpoint)
      } else {
        overrides.set(endpoint, handler)
      }
    },

    emitOpen(swarmId) {
      const set = observers.get(swarmId)
      if (set === undefined) return
      for (const observer of [...set]) {
        observer.onOpen()
      }
    },

    emitSnapshot(swarmId, snapshot) {
      const set = observers.get(swarmId)
      if (set === undefined) return
      const payload = JSON.stringify(snapshot)
      for (const observer of [...set]) {
        observer.onFrame('snapshot', payload)
      }
    },

    emitMessage(swarmId, message) {
      const set = observers.get(swarmId)
      if (set === undefined) return
      const payload = JSON.stringify(message)
      for (const observer of [...set]) {
        observer.onFrame('message', payload)
      }
    },

    emitStage(swarmId, stage) {
      const set = observers.get(swarmId)
      if (set === undefined) return
      const payload = JSON.stringify(stage)
      for (const observer of [...set]) {
        observer.onFrame('stage', payload)
      }
    },

    emitRawFrame(swarmId, event, rawData) {
      const set = observers.get(swarmId)
      if (set === undefined) return
      for (const observer of [...set]) {
        observer.onFrame(event, rawData)
      }
    },

    emitError(swarmId) {
      const set = observers.get(swarmId)
      if (set === undefined) return
      for (const observer of [...set]) {
        observer.onError()
      }
    },

    getRequestLog() {
      return [...requestLog]
    },

    countRequests(endpoint, swarmId) {
      return requestLog.filter(
        (item) => item.endpoint === endpoint && (swarmId === undefined || item.swarmId === swarmId),
      ).length
    },

    activeStreamCount(swarmId) {
      return observers.get(swarmId)?.size ?? 0
    },

    openedStreamCount(swarmId) {
      return openedCounts.get(swarmId) ?? 0
    },
  }
}
