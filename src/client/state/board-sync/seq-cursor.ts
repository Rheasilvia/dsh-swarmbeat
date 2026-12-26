import type { BoardMessagesResponse, DecoratedBoardMessage } from '@shared'
import type { BoardSyncError, BoardSyncState } from './sync-types.ts'
import { isTerminalHttpStatus } from '@client/state/board-sync/transport/reconnect-backoff'

export interface CursorCheckState {
  readonly publicState: BoardSyncState
  readonly stream: { readonly degraded: boolean }
  readonly isPaginating: boolean
  readonly catchUpQueued: boolean
  readonly contiguousSeq: number
  readonly syncedHead: number
  readonly highestLiveSeq: number
}

export function materializeMessages(
  bySeq: ReadonlyMap<number, DecoratedBoardMessage>,
): readonly DecoratedBoardMessage[] {
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq)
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

export function mergeMessagesMap(
  existing: ReadonlyMap<number, DecoratedBoardMessage>,
  incoming: readonly DecoratedBoardMessage[],
): ReadonlyMap<number, DecoratedBoardMessage> {
  if (incoming.length === 0) return existing
  const next = new Map(existing)
  for (const msg of incoming) {
    next.set(msg.seq, msg)
  }
  return next
}

export function mergePageAndComputeCursor(
  state: {
    readonly messagesBySeq: ReadonlyMap<number, DecoratedBoardMessage>
    readonly contiguousSeq: number
    readonly syncedHead: number
  },
  page: BoardMessagesResponse,
  sinceCursor: number,
  pageLimit: number,
  requireProgress: boolean,
): {
  readonly messagesBySeq: ReadonlyMap<number, DecoratedBoardMessage>
  readonly materialized: readonly DecoratedBoardMessage[]
  readonly hasMore: boolean
  readonly nextCursor: number
  readonly contiguousSeq: number
  readonly syncedHead: number
} {
  const messagesBySeq = mergeMessagesMap(state.messagesBySeq, page.messages)
  const materialized = materializeMessages(messagesBySeq)
  const progressed =
    !requireProgress || (page.messages.length > 0 && page.tail_from_seq > sinceCursor)
  const nextCursor = progressed ? page.tail_from_seq : sinceCursor
  const hasMore =
    progressed &&
    (requireProgress ? true : page.messages.length > 0) &&
    nextCursor > (requireProgress ? 0 : sinceCursor) &&
    shouldContinuePagination(page, pageLimit)
  const syncedHead = Math.max(state.syncedHead, page.head)
  const contiguousSeq = hasMore
    ? nextCursor
    : advanceContiguousFromMap(messagesBySeq, Math.max(state.contiguousSeq, nextCursor, page.head))
  return {
    messagesBySeq,
    materialized,
    hasMore,
    nextCursor,
    contiguousSeq,
    syncedHead,
  }
}

export function needsCatchUpOnOpen(state: CursorCheckState): boolean {
  return (
    state.stream.degraded ||
    state.catchUpQueued ||
    state.isPaginating ||
    state.highestLiveSeq > state.contiguousSeq ||
    (state.publicState.status === 'ready' && state.publicState.data.hasMoreHistory)
  )
}

export function hasUnsyncedGap(state: CursorCheckState): boolean {
  return (
    state.catchUpQueued ||
    state.highestLiveSeq > state.contiguousSeq ||
    (state.publicState.status === 'ready' &&
      (state.publicState.data.snapshot.head > state.syncedHead ||
        state.publicState.data.snapshot.head > state.contiguousSeq ||
        state.publicState.data.hasMoreHistory))
  )
}

export function isRetryableSyncError(error: BoardSyncError): boolean {
  return !(error.kind === 'http' && isTerminalHttpStatus(error.status))
}
