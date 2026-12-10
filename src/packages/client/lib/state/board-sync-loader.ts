import {
  BoardMessagesResponseSchema,
  SwarmGraphSnapshotSchema,
  SwarmProjectionSnapshotSchema,
} from '#protocol'
import {
  advanceContiguousFromMap,
  buildReadyState,
  computeMaxSeq,
  createCleanStreamHealth,
  EMPTY_GRAPH,
  materializeMessages,
  mergeEntryMessages,
  parseOverviewResult,
  parseWithSchema,
  shouldContinuePagination,
  type BoardSyncEntryRuntime,
  type InternalSwarmEntry,
} from './board-sync-protocol.ts'

export interface BoardSyncLoader {
  readonly scheduleGraphFallback: (
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ) => void
  readonly scheduleViewForHead: (
    entry: InternalSwarmEntry,
    generation: number,
    head: number,
    signal: AbortSignal,
  ) => void
  readonly runCatchUp: (
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ) => Promise<void>
  readonly startFullLoad: (
    entry: InternalSwarmEntry,
    generation: number,
    signal: AbortSignal,
  ) => Promise<void>
}

export function createBoardSyncLoader(runtime: BoardSyncEntryRuntime): BoardSyncLoader {
  const {
    transport,
    pageLimit,
    isActiveGeneration,
    notify,
    syncPublicStateWithCurrentMeta,
    updateReadyData,
    handleBackgroundError,
    handleInitialError,
  } = runtime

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
      mergeEntryMessages(entry, page.messages)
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
    mergeEntryMessages(entry, page.messages)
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
    mergeEntryMessages(entry, page1.messages)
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

  return {
    scheduleGraphFallback,
    scheduleViewForHead,
    runCatchUp,
    startFullLoad,
  }
}
