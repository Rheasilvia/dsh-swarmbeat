import { useCallback, useSyncExternalStore } from 'react'
import type { z } from 'zod'
import {
  BoardMessagesResponseSchema,
  BoardOverviewResponseSchema,
  SwarmGraphSnapshotSchema,
  SwarmProjectionSnapshotSchema,
  SwarmSseFrameSchema,
  type BoardMessagesResponse,
  type DecoratedBoardMessage,
  type SwarmGraphSnapshot,
  type SwarmProjectionSnapshot,
} from '../../../protocol/index.ts'
import {
  DEFAULT_BOARD_SYNC_MAX_SWARMS,
  DEFAULT_BOARD_SYNC_PAGE_LIMIT,
  IDLE_BOARD_SYNC_STATE,
  type BoardEndpoint,
  type BoardHttpResult,
  type BoardOverviewState,
  type BoardReadyData,
  type BoardRefreshStatus,
  type BoardStreamHealth,
  type BoardSyncError,
  type BoardSyncState,
  type BoardSyncStore,
  type BoardSyncStoreOptions,
  type BoardTabRequest,
  type StaticBoardSyncInput,
} from './board-sync-types.ts'
import { createFetchBoardTransport } from './board-transport.ts'

const EMPTY_GRAPH: SwarmGraphSnapshot = Object.freeze({ nodes: [], edges: [] })
const INITIAL_STREAM_HEALTH: BoardStreamHealth = Object.freeze({
  status: 'idle',
  degraded: false,
  malformedFrameCount: 0,
})
const MAX_UNSUBSCRIBED_SHELLS = 64

interface InternalSwarmEntry {
  readonly swarmId: string
  readonly listeners: Set<() => void>
  readonly messagesBySeq: Map<number, DecoratedBoardMessage>
  generation: number
  abortController: AbortController | null
  streamUnsub: (() => void) | null
  publicState: BoardSyncState
  stream: BoardStreamHealth
  tabRequest?: BoardTabRequest
  contiguousSeq: number
  syncedHead: number
  highestLiveSeq: number
  isPaginating: boolean
  isCatchingUp: boolean
  catchUpQueued: boolean
  fetchedViewHead: number | null
  inFlightViewHead: number | null
  pendingViewHead: number | null
  graphFallbackRequested: boolean
  pendingLiveSnapshot: SwarmProjectionSnapshot | null
  disposed: boolean
}

function createCleanStreamHealth(status: BoardStreamHealth['status']): BoardStreamHealth {
  return {
    status,
    degraded: false,
    malformedFrameCount: 0,
  }
}

function formatZodIssue(error: z.ZodError): string {
  const first = error.issues[0]
  if (first === undefined) return error.message
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : ''
  return `${path}${first.message}`
}

function mapFailureToSyncError(
  endpoint: BoardEndpoint,
  result: Exclude<BoardHttpResult, { readonly ok: true }>,
): BoardSyncError | null {
  if (result.kind === 'aborted') return null
  if (result.kind === 'http') {
    return { kind: 'http', endpoint, status: result.status, message: result.message }
  }
  return { kind: 'network', endpoint, message: result.message }
}

function parseWithSchema<T>(
  endpoint: BoardEndpoint,
  schema: z.ZodType<T>,
  result: BoardHttpResult,
):
  | { readonly kind: 'ok'; readonly data: T }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'error'; readonly error: BoardSyncError } {
  if (!result.ok) {
    const mapped = mapFailureToSyncError(endpoint, result)
    return mapped === null ? { kind: 'aborted' } : { kind: 'error', error: mapped }
  }
  const parsed = schema.safeParse(result.payload)
  if (!parsed.success) {
    return {
      kind: 'error',
      error: { kind: 'schema', endpoint, message: formatZodIssue(parsed.error) },
    }
  }
  return { kind: 'ok', data: parsed.data }
}

function buildLoadingState(
  swarmId: string,
  stream: BoardStreamHealth,
  tabRequest?: BoardTabRequest,
): BoardSyncState {
  return {
    status: 'loading',
    swarmId,
    stream,
    ...(tabRequest !== undefined ? { tabRequest } : {}),
  }
}

function buildErrorState(
  swarmId: string,
  error: BoardSyncError,
  stream: BoardStreamHealth,
  tabRequest?: BoardTabRequest,
): BoardSyncState {
  return {
    status: 'error',
    swarmId,
    error,
    stream,
    ...(tabRequest !== undefined ? { tabRequest } : {}),
  }
}

function buildReadyState(
  swarmId: string,
  data: BoardReadyData,
  stream: BoardStreamHealth,
  refresh: BoardRefreshStatus,
  refreshError?: BoardSyncError,
  tabRequest?: BoardTabRequest,
): BoardSyncState {
  return {
    status: 'ready',
    swarmId,
    data,
    stream,
    refresh,
    ...(refreshError !== undefined ? { refreshError } : {}),
    ...(tabRequest !== undefined ? { tabRequest } : {}),
  }
}

function materializeMessages(
  bySeq: ReadonlyMap<number, DecoratedBoardMessage>,
): readonly DecoratedBoardMessage[] {
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq)
}

function computeMaxSeq(
  messages: readonly DecoratedBoardMessage[],
  snapshotHead: number,
  fallback = 0,
): number {
  let max = Math.max(snapshotHead, fallback)
  for (const msg of messages) {
    if (msg.seq > max) max = msg.seq
  }
  return max
}

function advanceContiguousFromMap(
  bySeq: ReadonlyMap<number, DecoratedBoardMessage>,
  baseSeq: number,
): number {
  let cursor = baseSeq
  while (bySeq.has(cursor + 1)) {
    cursor += 1
  }
  return cursor
}

function shouldContinuePagination(page: BoardMessagesResponse, pageLimit: number): boolean {
  return page.trimmed || (page.messages.length >= pageLimit && page.tail_from_seq < page.head)
}

function parseOverviewResult(result: BoardHttpResult): BoardOverviewState | null {
  const parsed = parseWithSchema('view', BoardOverviewResponseSchema, result)
  if (parsed.kind === 'aborted') return null
  if (parsed.kind === 'error') {
    return { status: 'error', error: parsed.error.message }
  }
  if (!parsed.data.ok) {
    return { status: 'error', error: parsed.data.error }
  }
  return parsed.data.view === null
    ? { status: 'empty' }
    : { status: 'ready', view: parsed.data.view }
}

export function createBoardSyncStore(options: BoardSyncStoreOptions = {}): BoardSyncStore {
  const maxSwarms = options.maxSwarms ?? DEFAULT_BOARD_SYNC_MAX_SWARMS
  if (!Number.isInteger(maxSwarms) || maxSwarms < 1) {
    throw new RangeError(`Expected maxSwarms to be a positive integer, got: ${String(maxSwarms)}`)
  }
  const pageLimit = options.pageLimit ?? DEFAULT_BOARD_SYNC_PAGE_LIMIT
  if (!Number.isInteger(pageLimit) || pageLimit < 1) {
    throw new RangeError(`Expected pageLimit to be a positive integer, got: ${String(pageLimit)}`)
  }

  const transport = options.transport ?? createFetchBoardTransport()
  const entries = new Map<string, InternalSwarmEntry>()
  const unsubscribedShells = new Map<string, BoardSyncState>()
  let tabNonce = 0
  let disposed = false

  function notify(entry: InternalSwarmEntry): void {
    for (const listener of [...entry.listeners]) {
      listener()
    }
  }

  function touchLru(entry: InternalSwarmEntry): void {
    entries.delete(entry.swarmId)
    entries.set(entry.swarmId, entry)
    unsubscribedShells.delete(entry.swarmId)
  }

  function evictInactiveLru(protectedSwarmId?: string): void {
    for (const [id, candidate] of entries) {
      if (entries.size <= maxSwarms) break
      if (id === protectedSwarmId || candidate.listeners.size > 0) continue
      candidate.disposed = true
      candidate.generation += 1
      candidate.abortController?.abort()
      candidate.abortController = null
      candidate.streamUnsub?.()
      candidate.streamUnsub = null
      entries.delete(id)
    }
  }

  function getOrCreateEntry(swarmId: string): InternalSwarmEntry {
    const existing = entries.get(swarmId)
    if (existing !== undefined) {
      touchLru(existing)
      return existing
    }
    const created: InternalSwarmEntry = {
      swarmId,
      listeners: new Set(),
      messagesBySeq: new Map(),
      generation: 0,
      abortController: null,
      streamUnsub: null,
      publicState: buildLoadingState(swarmId, INITIAL_STREAM_HEALTH),
      stream: INITIAL_STREAM_HEALTH,
      contiguousSeq: 0,
      syncedHead: 0,
      highestLiveSeq: 0,
      isPaginating: false,
      isCatchingUp: false,
      catchUpQueued: false,
      fetchedViewHead: null,
      inFlightViewHead: null,
      pendingViewHead: null,
      graphFallbackRequested: false,
      pendingLiveSnapshot: null,
      disposed: false,
    }
    entries.set(swarmId, created)
    unsubscribedShells.delete(swarmId)
    evictInactiveLru(swarmId)
    return created
  }

  function isActiveGeneration(entry: InternalSwarmEntry, generation: number): boolean {
    return !disposed && !entry.disposed && entry.generation === generation
  }

  function buildNextReadyState(
    entry: InternalSwarmEntry,
    data: BoardReadyData,
    optionsPatch: {
      readonly refresh?: BoardRefreshStatus
      readonly refreshError?: BoardSyncError | null
    } = {},
  ): BoardSyncState {
    const currentRefresh = entry.publicState.status === 'ready' ? entry.publicState.refresh : 'idle'
    const currentRefreshError =
      entry.publicState.status === 'ready' ? entry.publicState.refreshError : undefined
    const nextRefresh = optionsPatch.refresh ?? currentRefresh
    const nextRefreshError =
      optionsPatch.refreshError === null
        ? undefined
        : (optionsPatch.refreshError ?? currentRefreshError)
    return buildReadyState(
      entry.swarmId,
      data,
      entry.stream,
      nextRefresh,
      nextRefreshError,
      entry.tabRequest,
    )
  }

  function syncPublicStateWithCurrentMeta(
    entry: InternalSwarmEntry,
    overrides: {
      readonly refresh?: BoardRefreshStatus
      readonly refreshError?: BoardSyncError | null
    } = {},
  ): void {
    if (entry.publicState.status === 'loading') {
      entry.publicState = buildLoadingState(entry.swarmId, entry.stream, entry.tabRequest)
      return
    }
    if (entry.publicState.status === 'error') {
      entry.publicState = buildErrorState(
        entry.swarmId,
        entry.publicState.error,
        entry.stream,
        entry.tabRequest,
      )
      return
    }
    if (entry.publicState.status === 'ready') {
      entry.publicState = buildNextReadyState(entry, entry.publicState.data, overrides)
    }
  }

  function updateReadyData(
    entry: InternalSwarmEntry,
    patch: Partial<BoardReadyData>,
    optionsPatch: {
      readonly refresh?: BoardRefreshStatus
      readonly refreshError?: BoardSyncError | null
    } = {},
  ): void {
    if (entry.publicState.status !== 'ready') return
    entry.publicState = buildNextReadyState(
      entry,
      { ...entry.publicState.data, ...patch },
      optionsPatch,
    )
    notify(entry)
  }

  function handleBackgroundError(entry: InternalSwarmEntry, error: BoardSyncError): void {
    syncPublicStateWithCurrentMeta(entry, { refresh: 'idle', refreshError: error })
    notify(entry)
  }

  function handleInitialError(entry: InternalSwarmEntry, error: BoardSyncError): void {
    entry.publicState = buildErrorState(entry.swarmId, error, entry.stream, entry.tabRequest)
    notify(entry)
  }

  function mergeMessages(
    entry: InternalSwarmEntry,
    incoming: readonly DecoratedBoardMessage[],
  ): boolean {
    let added = false
    for (const msg of incoming) {
      if (!entry.messagesBySeq.has(msg.seq)) {
        added = true
      }
      entry.messagesBySeq.set(msg.seq, msg)
    }
    return added
  }

  function scheduleGraphFallback(
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ): void {
    if (entry.graphFallbackRequested) return
    entry.graphFallbackRequested = true
    void transport.fetch({ endpoint: 'graph', swarmId: entry.swarmId }, signal).then((result) => {
      if (!isActiveGeneration(entry, generation)) return
      const parsed = parseWithSchema('graph', SwarmGraphSnapshotSchema, result)
      if (parsed.kind === 'aborted') return
      if (parsed.kind === 'error') {
        syncPublicStateWithCurrentMeta(entry, { refreshError: parsed.error })
        notify(entry)
        return
      }
      updateReadyData(entry, { graph: parsed.data })
    })
  }

  function scheduleViewForHead(
    entry: InternalSwarmEntry,
    generation: number,
    head: number,
    signal: AbortSignal,
  ): void {
    if (entry.inFlightViewHead === head || entry.fetchedViewHead === head) {
      return
    }
    if (entry.inFlightViewHead !== null) {
      entry.pendingViewHead = head
      return
    }
    entry.inFlightViewHead = head
    void transport.fetch({ endpoint: 'view', swarmId: entry.swarmId }, signal).then((result) => {
      if (!isActiveGeneration(entry, generation)) return
      entry.inFlightViewHead = null
      const overview = parseOverviewResult(result)
      if (overview !== null) {
        entry.fetchedViewHead = head
        updateReadyData(entry, { overview })
      }
      const pendingHead = entry.pendingViewHead
      entry.pendingViewHead = null
      if (pendingHead !== null && pendingHead !== entry.fetchedViewHead) {
        scheduleViewForHead(entry, generation, pendingHead, signal)
      }
    })
  }

  async function continuePagination(
    entry: InternalSwarmEntry,
    generation: number,
    initialCursor: number,
    signal: AbortSignal,
  ): Promise<void> {
    let cursor = initialCursor
    let hasMore = cursor > 0
    entry.isPaginating = hasMore
    while (hasMore && isActiveGeneration(entry, generation)) {
      const result = await transport.fetch(
        { endpoint: 'messages', swarmId: entry.swarmId, since: cursor, limit: pageLimit },
        signal,
      )
      if (!isActiveGeneration(entry, generation)) return
      const parsed = parseWithSchema('messages', BoardMessagesResponseSchema, result)
      if (parsed.kind === 'aborted') return
      if (parsed.kind === 'error') {
        entry.isPaginating = false
        syncPublicStateWithCurrentMeta(entry, { refresh: 'idle', refreshError: parsed.error })
        notify(entry)
        return
      }
      const page = parsed.data
      mergeMessages(entry, page.messages)
      const progressed = page.messages.length > 0 && page.tail_from_seq > cursor
      const nextCursor = progressed ? page.tail_from_seq : cursor
      hasMore = progressed && shouldContinuePagination(page, pageLimit)
      cursor = nextCursor
      entry.syncedHead = Math.max(entry.syncedHead, page.head)
      if (hasMore) {
        entry.contiguousSeq = nextCursor
      } else {
        entry.contiguousSeq = advanceContiguousFromMap(
          entry.messagesBySeq,
          Math.max(entry.contiguousSeq, nextCursor, page.head),
        )
        entry.isPaginating = false
      }
      const materialized = materializeMessages(entry.messagesBySeq)
      const currentSnapshot =
        entry.publicState.status === 'ready' ? entry.publicState.data.snapshot : null
      updateReadyData(
        entry,
        {
          messages: materialized,
          lastSeq: computeMaxSeq(
            materialized,
            currentSnapshot?.head ?? page.head,
            entry.contiguousSeq,
          ),
          hasMoreHistory: hasMore,
        },
        { refresh: hasMore ? 'paginating' : 'idle', refreshError: null },
      )
    }
    entry.isPaginating = false
    if (
      (entry.catchUpQueued || entry.highestLiveSeq > entry.contiguousSeq) &&
      isActiveGeneration(entry, generation)
    ) {
      entry.catchUpQueued = false
      void runCatchUp(entry, generation, signal)
    }
  }

  async function runCatchUp(
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (entry.isCatchingUp || entry.isPaginating) {
      entry.catchUpQueued = true
      return
    }
    entry.isCatchingUp = true
    if (entry.publicState.status === 'ready') {
      syncPublicStateWithCurrentMeta(entry, { refresh: 'refreshing' })
      notify(entry)
    }

    const sinceCursor = entry.contiguousSeq
    const beforeSyncedHead = entry.syncedHead
    const [snapshotRes, messagesRes] = await Promise.all([
      transport.fetch({ endpoint: 'snapshot', swarmId: entry.swarmId }, signal),
      transport.fetch(
        { endpoint: 'messages', swarmId: entry.swarmId, since: sinceCursor, limit: pageLimit },
        signal,
      ),
    ])
    if (!isActiveGeneration(entry, generation)) return

    const parsedSnapshot = parseWithSchema('snapshot', SwarmProjectionSnapshotSchema, snapshotRes)
    const parsedMessages = parseWithSchema('messages', BoardMessagesResponseSchema, messagesRes)

    if (parsedSnapshot.kind === 'aborted' || parsedMessages.kind === 'aborted') {
      entry.isCatchingUp = false
      return
    }
    if (parsedSnapshot.kind === 'error') {
      entry.isCatchingUp = false
      handleBackgroundError(entry, parsedSnapshot.error)
      return
    }
    if (parsedMessages.kind === 'error') {
      entry.isCatchingUp = false
      handleBackgroundError(entry, parsedMessages.error)
      return
    }

    const page = parsedMessages.data
    mergeMessages(entry, page.messages)
    const materialized = materializeMessages(entry.messagesBySeq)
    const hasMore =
      page.messages.length > 0 &&
      page.tail_from_seq > sinceCursor &&
      shouldContinuePagination(page, pageLimit)

    entry.syncedHead = Math.max(entry.syncedHead, page.head)
    if (hasMore) {
      entry.contiguousSeq = page.tail_from_seq
    } else {
      entry.contiguousSeq = advanceContiguousFromMap(
        entry.messagesBySeq,
        Math.max(entry.contiguousSeq, page.tail_from_seq, page.head),
      )
    }

    const existingSnapshot =
      entry.publicState.status === 'ready' ? entry.publicState.data.snapshot : null
    const nextSnapshot =
      existingSnapshot !== null && existingSnapshot.head > parsedSnapshot.data.head
        ? existingSnapshot
        : parsedSnapshot.data

    entry.stream = createCleanStreamHealth(entry.stream.status)
    entry.isCatchingUp = false

    updateReadyData(
      entry,
      {
        snapshot: nextSnapshot,
        messages: materialized,
        lastSeq: computeMaxSeq(materialized, nextSnapshot.head, entry.contiguousSeq),
        hasMoreHistory: hasMore,
      },
      { refresh: hasMore ? 'paginating' : 'idle', refreshError: null },
    )

    if (nextSnapshot.head !== entry.fetchedViewHead) {
      scheduleViewForHead(entry, generation, nextSnapshot.head, signal)
    }
    if (materialized.length === 0) {
      scheduleGraphFallback(entry, generation, signal)
    }
    if (hasMore) {
      await continuePagination(entry, generation, page.tail_from_seq, signal)
    } else if (
      (entry.catchUpQueued ||
        (nextSnapshot.head > entry.syncedHead && entry.syncedHead > beforeSyncedHead)) &&
      isActiveGeneration(entry, generation)
    ) {
      entry.catchUpQueued = false
      await runCatchUp(entry, generation, signal)
    }
  }

  async function startFullLoad(
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ): Promise<void> {
    const [snapshotRes, messagesRes, viewRes] = await Promise.all([
      transport.fetch({ endpoint: 'snapshot', swarmId: entry.swarmId }, signal),
      transport.fetch(
        { endpoint: 'messages', swarmId: entry.swarmId, since: 0, limit: pageLimit },
        signal,
      ),
      transport.fetch({ endpoint: 'view', swarmId: entry.swarmId }, signal),
    ])
    if (!isActiveGeneration(entry, generation)) return

    const parsedSnapshot = parseWithSchema('snapshot', SwarmProjectionSnapshotSchema, snapshotRes)
    const parsedMessages = parseWithSchema('messages', BoardMessagesResponseSchema, messagesRes)
    if (parsedSnapshot.kind === 'aborted' || parsedMessages.kind === 'aborted') return

    if (parsedSnapshot.kind === 'error') {
      handleInitialError(entry, parsedSnapshot.error)
      return
    }
    if (parsedMessages.kind === 'error') {
      handleInitialError(entry, parsedMessages.error)
      return
    }

    const overview = parseOverviewResult(viewRes) ?? { status: 'empty' }
    const page1 = parsedMessages.data
    mergeMessages(entry, page1.messages)
    const materialized = materializeMessages(entry.messagesBySeq)
    const hasMore = page1.tail_from_seq > 0 && shouldContinuePagination(page1, pageLimit)

    const liveSnap = entry.pendingLiveSnapshot
    entry.pendingLiveSnapshot = null
    const nextSnapshot =
      liveSnap !== null && liveSnap.head > parsedSnapshot.data.head ? liveSnap : parsedSnapshot.data

    entry.syncedHead = Math.max(entry.syncedHead, page1.head)
    entry.contiguousSeq = hasMore
      ? page1.tail_from_seq
      : advanceContiguousFromMap(
          entry.messagesBySeq,
          Math.max(entry.contiguousSeq, page1.tail_from_seq, page1.head),
        )
    entry.fetchedViewHead = viewRes.ok ? parsedSnapshot.data.head : null

    entry.publicState = buildReadyState(
      entry.swarmId,
      {
        snapshot: nextSnapshot,
        messages: materialized,
        graph: EMPTY_GRAPH,
        overview,
        lastSeq: computeMaxSeq(materialized, nextSnapshot.head, entry.contiguousSeq),
        hasMoreHistory: hasMore,
      },
      entry.stream,
      hasMore ? 'paginating' : 'idle',
      undefined,
      entry.tabRequest,
    )
    notify(entry)

    if (nextSnapshot.head !== entry.fetchedViewHead) {
      scheduleViewForHead(entry, generation, nextSnapshot.head, signal)
    }
    if (materialized.length === 0) {
      scheduleGraphFallback(entry, generation, signal)
    }
    if (hasMore) {
      await continuePagination(entry, generation, page1.tail_from_seq, signal)
    } else if (nextSnapshot.head > entry.syncedHead || entry.highestLiveSeq > entry.contiguousSeq) {
      await runCatchUp(entry, generation, signal)
    }
  }

  function markStreamDegraded(entry: InternalSwarmEntry, reason: string): void {
    entry.stream = {
      status: entry.stream.status === 'idle' ? 'live' : entry.stream.status,
      degraded: true,
      malformedFrameCount: entry.stream.malformedFrameCount + 1,
      lastMalformedReason: reason,
    }
    syncPublicStateWithCurrentMeta(entry)
    notify(entry)
  }

  function openStreamForEntry(
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ): void {
    entry.streamUnsub?.()
    entry.stream = {
      ...entry.stream,
      status: 'connecting',
    }
    syncPublicStateWithCurrentMeta(entry)
    entry.streamUnsub = transport.subscribeEvents(entry.swarmId, {
      onOpen() {
        if (!isActiveGeneration(entry, generation)) return
        const wasReconnecting = entry.stream.status === 'reconnecting'
        entry.stream = {
          ...entry.stream,
          status: 'live',
        }
        syncPublicStateWithCurrentMeta(entry)
        notify(entry)
        if (wasReconnecting) {
          if (entry.publicState.status === 'ready') {
            void runCatchUp(entry, generation, signal)
          } else if (entry.publicState.status === 'error') {
            entry.publicState = buildLoadingState(entry.swarmId, entry.stream, entry.tabRequest)
            notify(entry)
            void startFullLoad(entry, generation, signal)
          }
        }
      },

      onFrame(event, rawData) {
        if (!isActiveGeneration(entry, generation)) return
        let parsedJson: unknown
        try {
          parsedJson = JSON.parse(rawData)
        } catch (error: unknown) {
          markStreamDegraded(
            entry,
            error instanceof Error ? error.message : 'Invalid JSON in SSE frame',
          )
          return
        }
        const frame = SwarmSseFrameSchema.safeParse({ event, data: parsedJson })
        if (!frame.success) {
          markStreamDegraded(entry, formatZodIssue(frame.error))
          return
        }

        entry.stream = {
          ...entry.stream,
          status: 'live',
        }

        if (frame.data.event === 'snapshot') {
          const incoming = frame.data.data
          if (entry.publicState.status !== 'ready') {
            if (
              entry.pendingLiveSnapshot === null ||
              incoming.head > entry.pendingLiveSnapshot.head
            ) {
              entry.pendingLiveSnapshot = incoming
            }
            syncPublicStateWithCurrentMeta(entry)
            notify(entry)
            return
          }
          const current = entry.publicState.data.snapshot
          const nextSnapshot = incoming.head >= current.head ? incoming : current
          updateReadyData(entry, {
            snapshot: nextSnapshot,
            lastSeq: Math.max(entry.publicState.data.lastSeq, nextSnapshot.head),
          })
          scheduleViewForHead(entry, generation, nextSnapshot.head, signal)
          if (entry.publicState.data.messages.length === 0) {
            scheduleGraphFallback(entry, generation, signal)
          }
          if (nextSnapshot.head > entry.syncedHead && !entry.isPaginating && !entry.isCatchingUp) {
            void runCatchUp(entry, generation, signal)
          }
          return
        }

        const msg = frame.data.data
        mergeMessages(entry, [msg])
        if (msg.seq > entry.highestLiveSeq) {
          entry.highestLiveSeq = msg.seq
        }
        let gapDetected = false
        if (!entry.isPaginating) {
          if (msg.seq <= entry.contiguousSeq + 1) {
            entry.contiguousSeq = Math.max(entry.contiguousSeq, msg.seq)
          } else {
            gapDetected = true
          }
          entry.syncedHead = Math.max(entry.syncedHead, msg.seq)
        }
        if (entry.publicState.status === 'ready') {
          const materialized = materializeMessages(entry.messagesBySeq)
          updateReadyData(entry, {
            messages: materialized,
            lastSeq: Math.max(entry.publicState.data.lastSeq, msg.seq),
          })
          if (gapDetected) {
            void runCatchUp(entry, generation, signal)
          }
        } else {
          syncPublicStateWithCurrentMeta(entry)
          notify(entry)
        }
      },

      onError() {
        if (!isActiveGeneration(entry, generation)) return
        entry.stream = {
          ...entry.stream,
          status: 'reconnecting',
        }
        syncPublicStateWithCurrentMeta(entry)
        notify(entry)
      },
    })
  }

  function startEntrySync(entry: InternalSwarmEntry, forceFull: boolean): void {
    entry.generation += 1
    const generation = entry.generation
    entry.abortController?.abort()
    const controller = new AbortController()
    entry.abortController = controller
    entry.isPaginating = false
    entry.isCatchingUp = false
    entry.catchUpQueued = false
    entry.pendingLiveSnapshot = null
    entry.graphFallbackRequested = false

    const isFreshFullLoad = forceFull || entry.publicState.status !== 'ready'
    if (isFreshFullLoad) {
      entry.messagesBySeq.clear()
      entry.contiguousSeq = 0
      entry.syncedHead = 0
      entry.highestLiveSeq = 0
      entry.fetchedViewHead = null
      entry.inFlightViewHead = null
      entry.pendingViewHead = null
      entry.publicState = buildLoadingState(entry.swarmId, entry.stream, entry.tabRequest)
      notify(entry)
    }

    openStreamForEntry(entry, generation, controller.signal)

    if (!isFreshFullLoad) {
      void runCatchUp(entry, generation, controller.signal)
      return
    }

    void startFullLoad(entry, generation, controller.signal)
  }

  function stopEntrySync(entry: InternalSwarmEntry): void {
    entry.generation += 1
    entry.abortController?.abort()
    entry.abortController = null
    entry.streamUnsub?.()
    entry.streamUnsub = null
    entry.isPaginating = false
    entry.isCatchingUp = false
    entry.catchUpQueued = false
    entry.inFlightViewHead = null
    entry.pendingViewHead = null
    entry.pendingLiveSnapshot = null
    entry.stream = {
      ...entry.stream,
      status: 'idle',
    }
    syncPublicStateWithCurrentMeta(entry, { refresh: 'idle' })
  }

  return {
    getSnapshot(swarmId) {
      if (swarmId === null) return IDLE_BOARD_SYNC_STATE
      const entry = entries.get(swarmId)
      if (entry !== undefined) return entry.publicState
      const cachedShell = unsubscribedShells.get(swarmId)
      if (cachedShell !== undefined) return cachedShell
      if (unsubscribedShells.size >= MAX_UNSUBSCRIBED_SHELLS) {
        const oldestKey = unsubscribedShells.keys().next().value
        if (oldestKey !== undefined) {
          unsubscribedShells.delete(oldestKey)
        }
      }
      const createdShell = buildLoadingState(swarmId, INITIAL_STREAM_HEALTH)
      unsubscribedShells.set(swarmId, createdShell)
      return createdShell
    },

    subscribe(swarmId, listener) {
      if (disposed || swarmId === null) {
        return () => {}
      }
      const entry = getOrCreateEntry(swarmId)
      const prevCount = entry.listeners.size
      entry.listeners.add(listener)
      if (prevCount === 0) {
        startEntrySync(entry, entry.publicState.status !== 'ready')
      }
      let unsubscribed = false
      return () => {
        if (unsubscribed) return
        unsubscribed = true
        entry.listeners.delete(listener)
        if (entry.listeners.size === 0) {
          stopEntrySync(entry)
          evictInactiveLru()
        }
      }
    },

    requestTab(swarmId, tab = 'board') {
      if (disposed) return
      const entry = getOrCreateEntry(swarmId)
      tabNonce += 1
      entry.tabRequest = { tab, nonce: tabNonce }
      syncPublicStateWithCurrentMeta(entry)
      notify(entry)
    },

    retry(swarmId) {
      if (disposed || swarmId === null) return
      const entry = getOrCreateEntry(swarmId)
      entry.stream = createCleanStreamHealth(entry.stream.status)
      entry.fetchedViewHead = null
      entry.inFlightViewHead = null
      entry.pendingViewHead = null
      syncPublicStateWithCurrentMeta(entry, { refreshError: null })
      if (entry.listeners.size > 0) {
        startEntrySync(entry, entry.publicState.status !== 'ready')
      } else {
        notify(entry)
      }
    },

    dispose() {
      if (disposed) return
      disposed = true
      for (const entry of entries.values()) {
        stopEntrySync(entry)
        entry.disposed = true
        entry.listeners.clear()
      }
      entries.clear()
      unsubscribedShells.clear()
    },
  }
}

export function useBoardSync(store: BoardSyncStore, swarmId: string | null): BoardSyncState {
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(swarmId, listener),
    [store, swarmId],
  )
  const getSnapshot = useCallback(() => store.getSnapshot(swarmId), [store, swarmId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function createStaticBoardSyncState(input: StaticBoardSyncInput): BoardSyncState {
  const overview: BoardOverviewState =
    input.overview === undefined || input.overview === null
      ? { status: 'empty' }
      : 'status' in input.overview
        ? input.overview
        : { status: 'ready', view: input.overview }

  const stream: BoardStreamHealth = {
    status: input.stream?.status ?? 'idle',
    degraded: input.stream?.degraded ?? false,
    malformedFrameCount: input.stream?.malformedFrameCount ?? 0,
    ...(input.stream?.lastMalformedReason !== undefined
      ? { lastMalformedReason: input.stream.lastMalformedReason }
      : {}),
  }

  return buildReadyState(
    input.snapshot.swarmId,
    {
      snapshot: input.snapshot,
      messages: input.messages,
      graph: input.graph ?? EMPTY_GRAPH,
      overview,
      lastSeq: computeMaxSeq(input.messages, input.snapshot.head),
      hasMoreHistory: false,
    },
    stream,
    input.refresh ?? 'idle',
    input.refreshError,
    input.tabRequest,
  )
}
