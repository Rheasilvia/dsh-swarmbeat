import type { z } from 'zod'
import {
  type BoardMessagesResponse,
  BoardOverviewResponseSchema,
  type DecoratedBoardMessage,
  type SwarmGraphSnapshot,
  type SwarmProjectionSnapshot,
} from '#protocol'
import type {
  BoardEndpoint,
  BoardHttpResult,
  BoardOverviewState,
  BoardReadyData,
  BoardRefreshStatus,
  BoardStreamHealth,
  BoardSyncError,
  BoardSyncState,
  BoardTabRequest,
  SwarmBoardViewTab,
} from './board-sync-types.ts'

export const EMPTY_GRAPH: SwarmGraphSnapshot = Object.freeze({ nodes: [], edges: [] })

export const INITIAL_STREAM_HEALTH: BoardStreamHealth = Object.freeze({
  status: 'idle',
  degraded: false,
  malformedFrameCount: 0,
})

export const MAX_UNSUBSCRIBED_SHELLS = 64

export interface BoardSyncStateMetaPatch {
  readonly refresh?: BoardRefreshStatus
  readonly refreshError?: BoardSyncError | null
}

export interface SyncSessionState {
  readonly swarmId: string
  readonly streamGeneration: number
  readonly requestGeneration: number
  readonly messagesBySeq: ReadonlyMap<number, DecoratedBoardMessage>
  readonly publicState: BoardSyncState
  readonly stream: BoardStreamHealth
  readonly tabRequest?: BoardTabRequest
  readonly contiguousSeq: number
  readonly syncedHead: number
  readonly highestLiveSeq: number
  readonly isPaginating: boolean
  readonly isCatchingUp: boolean
  readonly catchUpQueued: boolean
  readonly fetchedViewHead: number | null
  readonly inFlightViewHead: number | null
  readonly pendingViewHead: number | null
  readonly graphFallbackRequested: boolean
  readonly pendingLiveSnapshot: SwarmProjectionSnapshot | null
  readonly disposed: boolean
}

export type SyncSessionEvent =
  | { readonly type: 'start_sync'; readonly forceFull: boolean }
  | { readonly type: 'stop_sync' }
  | { readonly type: 'dispose' }
  | { readonly type: 'request_tab'; readonly tab: SwarmBoardViewTab; readonly nonce: number }
  | { readonly type: 'retry'; readonly hasListeners: boolean }
  | { readonly type: 'stream_open' }
  | { readonly type: 'stream_error' }
  | { readonly type: 'stream_degraded'; readonly reason: string }
  | { readonly type: 'stream_snapshot'; readonly snapshot: SwarmProjectionSnapshot }
  | { readonly type: 'stream_message'; readonly message: DecoratedBoardMessage }
  | {
      readonly type: 'full_load_ok'
      readonly snapshot: SwarmProjectionSnapshot
      readonly page: BoardMessagesResponse
      readonly overview: BoardOverviewState
      readonly viewOk: boolean
    }
  | { readonly type: 'full_load_error'; readonly error: BoardSyncError }
  | {
      readonly type: 'page_ok'
      readonly cursor: number
      readonly page: BoardMessagesResponse
    }
  | { readonly type: 'page_error'; readonly error: BoardSyncError }
  | {
      readonly type: 'catch_up_ok'
      readonly snapshot: SwarmProjectionSnapshot
      readonly page: BoardMessagesResponse
      readonly sinceCursor: number
      readonly beforeSyncedHead: number
    }
  | { readonly type: 'catch_up_error'; readonly error: BoardSyncError }
  | {
      readonly type: 'view_done'
      readonly head: number
      readonly overview: BoardOverviewState | null
    }
  | { readonly type: 'graph_ok'; readonly graph: SwarmGraphSnapshot }
  | { readonly type: 'graph_error'; readonly error: BoardSyncError }

export type SyncSessionEffect =
  | { readonly type: 'abort_http' }
  | { readonly type: 'open_stream'; readonly streamGeneration: number }
  | { readonly type: 'close_stream' }
  | { readonly type: 'fetch_full_load'; readonly requestGeneration: number }
  | { readonly type: 'fetch_page'; readonly requestGeneration: number; readonly cursor: number }
  | {
      readonly type: 'fetch_catch_up'
      readonly requestGeneration: number
      readonly sinceCursor: number
      readonly beforeSyncedHead: number
    }
  | { readonly type: 'fetch_view'; readonly requestGeneration: number; readonly head: number }
  | { readonly type: 'fetch_graph'; readonly requestGeneration: number }
  | { readonly type: 'notify' }

export function createCleanStreamHealth(status: BoardStreamHealth['status']): BoardStreamHealth {
  return {
    status,
    degraded: false,
    malformedFrameCount: 0,
  }
}

export function formatZodIssue(error: z.ZodError): string {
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

export function parseWithSchema<T>(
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

export function buildLoadingState(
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

export function buildErrorState(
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

export function buildReadyState(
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

export function materializeMessages(
  bySeq: ReadonlyMap<number, DecoratedBoardMessage>,
): readonly DecoratedBoardMessage[] {
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq)
}

export function computeMaxSeq(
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

export function advanceContiguousFromMap(
  bySeq: ReadonlyMap<number, DecoratedBoardMessage>,
  baseSeq: number,
): number {
  let cursor = baseSeq
  while (bySeq.has(cursor + 1)) {
    cursor += 1
  }
  return cursor
}

export function shouldContinuePagination(page: BoardMessagesResponse, pageLimit: number): boolean {
  return page.trimmed || (page.messages.length >= pageLimit && page.tail_from_seq < page.head)
}

export function parseOverviewResult(result: BoardHttpResult): BoardOverviewState | null {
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
