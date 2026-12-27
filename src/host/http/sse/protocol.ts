import type { DecoratedBoardMessage } from '@shared'
import { isBoardStorageError, type Board, type BoardStorageError } from '@host/board'
import type { SwarmOrchestrator } from '@host/swarm'
import { jsonResponse } from '../response.ts'

export const SSE_HEARTBEAT_INTERVAL_MS = 20_000
export const SSE_MAX_REPLAY_MESSAGES = 200
export const SSE_MAX_REPLAY_BYTES = 1024 * 1024
export const SSE_KEEPALIVE_CHUNK = new TextEncoder().encode(': keepalive\n\n')

export interface SseSwarmProvider {
  getSwarm(swarmId?: string | null): SwarmOrchestrator | null
  getBoard?(swarmId?: string | null): Board | null
  onBoardActivation(swarmId: string, listener: (live: Board) => void): () => void
}

export interface ResolvedStreamRequest {
  readonly multiplexed: boolean
  readonly boards: readonly Board[]
  readonly cursors: ReadonlyMap<string, number>
  readonly notFoundMessage: string
  readonly unavailableError?: BoardStorageError
}

interface HeartbeatBucket {
  readonly timer: ReturnType<typeof setInterval>
  readonly listeners: Set<() => void>
}

const HEARTBEAT_BUCKETS = new Map<number, HeartbeatBucket>()

export function subscribeHeartbeat(intervalMs: number, listener: () => void): () => void {
  let bucket = HEARTBEAT_BUCKETS.get(intervalMs)
  if (bucket === undefined) {
    const listeners = new Set<() => void>()
    const timer = setInterval(() => {
      for (const callback of [...listeners]) {
        callback()
      }
    }, intervalMs)
    timer.unref?.()
    bucket = { timer, listeners }
    HEARTBEAT_BUCKETS.set(intervalMs, bucket)
  }
  bucket.listeners.add(listener)
  const activeBucket = bucket
  return () => {
    activeBucket.listeners.delete(listener)
    if (activeBucket.listeners.size === 0 && HEARTBEAT_BUCKETS.get(intervalMs) === activeBucket) {
      clearInterval(activeBucket.timer)
      HEARTBEAT_BUCKETS.delete(intervalMs)
    }
  }
}

export function sseResponseHeaders(): Record<string, string> {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  }
}

export function jsonNotFoundResponse(message: string, method: string): Response {
  return jsonResponse({ error: message }, method, 404)
}

function parseNonNegativeSafeInt(raw: string): number | null {
  if (!/^\d+$/u.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function parseVectorLastEventId(
  header: string | null,
  allowedIds: ReadonlySet<string>,
): Map<string, number> {
  const cursors = new Map<string, number>()
  if (header === null || header.trim().length === 0) return cursors
  for (const token of header.split(',')) {
    const trimmed = token.trim()
    const sep = trimmed.lastIndexOf(':')
    if (sep <= 0 || sep === trimmed.length - 1) continue
    const swarmId = trimmed.slice(0, sep).trim()
    const seq = parseNonNegativeSafeInt(trimmed.slice(sep + 1).trim())
    if (swarmId.length === 0 || seq === null || !allowedIds.has(swarmId)) continue
    cursors.set(swarmId, seq)
  }
  return cursors
}

export function lookupBoard(provider: SseSwarmProvider, swarmId: string | null): Board | null {
  return provider.getBoard?.(swarmId) ?? provider.getSwarm(swarmId)?.board ?? null
}

export function resolveStreamRequest(
  provider: SseSwarmProvider,
  request: Request,
  url: URL,
  warn?: (message: string) => void,
): ResolvedStreamRequest {
  const lastEventId = request.headers.get('last-event-id')
  if (url.searchParams.has('swarmIds')) {
    const requestedIds = new Set<string>()
    for (const part of (url.searchParams.get('swarmIds') ?? '').split(',')) {
      const id = part.trim()
      if (id.length > 0) requestedIds.add(id)
    }
    const boards: Board[] = []
    const resolvedIds = new Set<string>()
    let unavailableError: BoardStorageError | undefined
    for (const id of requestedIds) {
      try {
        const board = lookupBoard(provider, id)
        if (board !== null) {
          boards.push(board)
          resolvedIds.add(board.swarmId)
        }
      } catch (error) {
        if (isBoardStorageError(error)) {
          unavailableError ??= error
          warn?.(`SSE skipping unavailable board ${id}: ${error.message}`)
          continue
        }
        throw error
      }
    }
    return {
      multiplexed: true,
      boards,
      cursors: parseVectorLastEventId(lastEventId, resolvedIds),
      notFoundMessage:
        requestedIds.size > 0
          ? `swarm ${[...requestedIds].join(', ')} not found`
          : 'no active swarm',
      ...(unavailableError !== undefined ? { unavailableError } : {}),
    }
  }

  const rawId = url.searchParams.get('swarmId')
  const swarmIdParam = rawId !== null && rawId.trim().length > 0 ? rawId.trim() : null
  let board: Board | null = null
  let unavailableError: BoardStorageError | undefined
  try {
    board = lookupBoard(provider, swarmIdParam)
  } catch (error) {
    if (isBoardStorageError(error)) unavailableError = error
    else throw error
  }
  const cursors = new Map<string, number>()
  const parsed = lastEventId !== null ? parseNonNegativeSafeInt(lastEventId.trim()) : null
  if (board !== null && parsed !== null) {
    cursors.set(board.swarmId, parsed)
  }
  return {
    multiplexed: false,
    boards: board !== null ? [board] : [],
    cursors,
    notFoundMessage: swarmIdParam !== null ? `swarm ${swarmIdParam} not found` : 'no active swarm',
    ...(unavailableError !== undefined ? { unavailableError } : {}),
  }
}

export function formatSseFrame(
  multiplexed: boolean,
  swarmId: string,
  event: 'snapshot' | 'message' | 'stage',
  data: unknown,
  messageSeq?: number,
): string {
  const payload = multiplexed ? { swarmId, data } : data
  const idLine =
    event === 'message' && messageSeq !== undefined
      ? `id: ${multiplexed ? `${swarmId}:${String(messageSeq)}` : String(messageSeq)}\n`
      : ''
  return `event: ${event}\n${idLine}data: ${JSON.stringify(payload)}\n\n`
}

export function collectReplayMessages(
  board: Board,
  afterSeq: number | null,
  multiplexed: boolean,
): readonly DecoratedBoardMessage[] {
  if (afterSeq === null || afterSeq >= board.head) return []
  const missedPosts = board.posts().filter((post) => post.seq > afterSeq)
  if (missedPosts.length === 0 || missedPosts.length > SSE_MAX_REPLAY_MESSAGES) return []
  const decorated: DecoratedBoardMessage[] = []
  let totalBytes = 0
  for (const post of missedPosts) {
    const message = board.decorateMessage(post)
    const frame = formatSseFrame(multiplexed, board.swarmId, 'message', message, message.seq)
    totalBytes += Buffer.byteLength(frame, 'utf8')
    if (totalBytes > SSE_MAX_REPLAY_BYTES) return []
    decorated.push(message)
  }
  return decorated
}

export function hasStagePayload(board: Board): boolean {
  const stageSnapshot = board.stageSnapshot()
  return stageSnapshot.artifacts.length > 0 || (stageSnapshot.stageVersion ?? 0) > 0
}
