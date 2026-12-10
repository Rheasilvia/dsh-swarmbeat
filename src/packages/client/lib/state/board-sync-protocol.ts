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
  BoardTransport,
} from './board-sync-types.ts'

export const EMPTY_GRAPH: SwarmGraphSnapshot = Object.freeze({ nodes: [], edges: [] })

export const INITIAL_STREAM_HEALTH: BoardStreamHealth = Object.freeze({
  status: 'idle',
  degraded: false,
  malformedFrameCount: 0,
})

export const MAX_UNSUBSCRIBED_SHELLS = 64

export interface InternalSwarmEntry {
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

export interface BoardSyncStateMetaPatch {
  readonly refresh?: BoardRefreshStatus
  readonly refreshError?: BoardSyncError | null
}

export interface BoardSyncEntryRuntime {
  readonly transport: BoardTransport
  readonly pageLimit: number
  readonly isActiveGeneration: (entry: InternalSwarmEntry, generation: number) => boolean
  readonly notify: (entry: InternalSwarmEntry) => void
  readonly syncPublicStateWithCurrentMeta: (
    entry: InternalSwarmEntry,
    overrides?: BoardSyncStateMetaPatch,
  ) => void
  readonly updateReadyData: (
    entry: InternalSwarmEntry,
    patch: Partial<BoardReadyData>,
    optionsPatch?: BoardSyncStateMetaPatch,
  ) => void
  readonly handleBackgroundError: (entry: InternalSwarmEntry, error: BoardSyncError) => void
  readonly handleInitialError: (entry: InternalSwarmEntry, error: BoardSyncError) => void
}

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

export function mergeEntryMessages(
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
