import type { DecoratedBoardMessage, StageSnapshot, SwarmProjectionSnapshot } from '@shared'
import type { Board } from '@host/board'
import { errorMessage } from '@host/platform'
import { jsonResponse } from '../response.ts'
import {
  collectReplayMessages,
  formatSseFrame,
  hasStagePayload,
  jsonNotFoundResponse,
  resolveStreamRequest,
  SSE_HEARTBEAT_INTERVAL_MS,
  SSE_KEEPALIVE_CHUNK,
  SSE_MAX_REPLAY_BYTES,
  SSE_MAX_REPLAY_MESSAGES,
  sseResponseHeaders,
  subscribeHeartbeat,
  type SseSwarmProvider,
} from './protocol.ts'

export {
  SSE_HEARTBEAT_INTERVAL_MS,
  SSE_MAX_REPLAY_BYTES,
  SSE_MAX_REPLAY_MESSAGES,
  sseResponseHeaders,
  type SseSwarmProvider,
}
export const SSE_MAX_PENDING_MESSAGES = 200
const ENCODER = new TextEncoder()

export interface SwarmSseHubOptions {
  readonly heartbeatIntervalMs?: number
  readonly warn?: (message: string) => void
}

export interface SwarmSseHub {
  handleRequest(request: Request, url: URL): Response
  dispose(): void
}

interface SwarmEntryState {
  readonly id: string
  board: Board | null
  unsub: () => void
  snap: SwarmProjectionSnapshot | null
  msgs: DecoratedBoardMessage[]
  stage: StageSnapshot | null
  col: boolean
  sched: boolean
}

function hasBufferedEntry(entries: ReadonlyMap<string, SwarmEntryState>): boolean {
  for (const e of entries.values()) {
    if (e.col || e.snap !== null || e.msgs.length > 0 || e.stage !== null) return true
  }
  return false
}

function closeControllerSafely(controller: ReadableStreamDefaultController<Uint8Array>): void {
  try {
    controller.close()
  } catch {
    return
  }
}

function createEntryState(id: string): SwarmEntryState {
  return {
    id,
    board: null,
    unsub: () => undefined,
    snap: null,
    msgs: [],
    stage: null,
    col: false,
    sched: false,
  }
}

export function createSwarmSseHub(
  provider: SseSwarmProvider,
  options: SwarmSseHubOptions = {},
): SwarmSseHub {
  const heartbeatIntervalMs =
    options.heartbeatIntervalMs !== undefined &&
    Number.isFinite(options.heartbeatIntervalMs) &&
    options.heartbeatIntervalMs > 0
      ? Math.trunc(options.heartbeatIntervalMs)
      : SSE_HEARTBEAT_INTERVAL_MS
  const warn = options.warn
  const activeStreams = new Set<() => void>()

  const handleRequest = (request: Request, url: URL): Response => {
    const resolved = resolveStreamRequest(provider, request, url, warn)
    if (resolved.boards.length === 0) {
      if (resolved.unavailableError !== undefined) {
        return jsonResponse(
          {
            error: resolved.unavailableError.message,
            diagnostic: resolved.unavailableError.diagnostic,
          },
          request.method,
          503,
        )
      }
      return jsonNotFoundResponse(resolved.notFoundMessage, request.method)
    }
    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers: sseResponseHeaders() })
    }

    let cleanup: (() => void) | null = null
    let flushPending: (() => void) | null = null
    let closeActiveStream: (() => void) | null = null
    let closed = false
    const teardownStream = (): void => {
      closed = true
      if (closeActiveStream !== null) activeStreams.delete(closeActiveStream)
      const teardown = cleanup
      cleanup = null
      flushPending = null
      teardown?.()
    }

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const entries = new Map<string, SwarmEntryState>()

        const closeStream = (): void => {
          if (closed) return
          teardownStream()
          closeControllerSafely(controller)
        }
        closeActiveStream = closeStream

        if (request.signal.aborted) {
          closed = true
          closeControllerSafely(controller)
          return
        }

        const sendRaw = (chunk: Uint8Array): boolean => {
          if (closed) return false
          try {
            controller.enqueue(chunk)
            return true
          } catch (error) {
            warn?.(`SSE enqueue failed: ${errorMessage(error)}`)
            closeStream()
            return false
          }
        }

        const sendEventNow = (
          swarmId: string,
          event: 'snapshot' | 'message' | 'stage',
          data: unknown,
          messageSeq?: number,
        ): void => {
          sendRaw(
            ENCODER.encode(formatSseFrame(resolved.multiplexed, swarmId, event, data, messageSeq)),
          )
        }

        const canSendImmediately = (): boolean =>
          controller.desiredSize !== null &&
          controller.desiredSize > 0 &&
          !hasBufferedEntry(entries)

        const emitCoalesced = (
          entry: SwarmEntryState,
          event: 'snapshot' | 'stage',
          payload: SwarmProjectionSnapshot | StageSnapshot,
          bufferPending: () => void,
        ): void => {
          if (closed) return
          if (canSendImmediately()) {
            sendEventNow(entry.id, event, payload)
            return
          }
          bufferPending()
        }

        const emitSnapshot = (entry: SwarmEntryState, snapshot: SwarmProjectionSnapshot): void =>
          emitCoalesced(entry, 'snapshot', snapshot, () => {
            entry.snap = snapshot
          })

        const emitStage = (entry: SwarmEntryState, stage: StageSnapshot): void =>
          emitCoalesced(entry, 'stage', stage, () => {
            entry.stage = stage
          })

        const emitMessage = (entry: SwarmEntryState, message: DecoratedBoardMessage): void => {
          if (closed) return
          if (canSendImmediately()) {
            sendEventNow(entry.id, 'message', message, message.seq)
            return
          }
          if (entry.col) return
          if (entry.msgs.length >= SSE_MAX_PENDING_MESSAGES) {
            const dropped = entry.msgs.length + 1
            entry.msgs.length = 0
            entry.col = true
            entry.snap = entry.board?.projectionSummary() ?? entry.snap
            warn?.(`SSE ${entry.id} stalled (dropped ${String(dropped)}); collapsing to snapshot`)
            return
          }
          entry.msgs.push(message)
        }

        const scheduleSnapshot = (entry: SwarmEntryState, live: Board): void => {
          if (closed || entry.sched) return
          entry.sched = true
          queueMicrotask(() => {
            entry.sched = false
            if (closed || entries.get(entry.id) !== entry || entry.col) return
            emitSnapshot(entry, live.projectionSummary())
          })
        }

        const emitInitial = (
          entry: SwarmEntryState,
          target: Board,
          afterSeq: number | null,
        ): void => {
          emitSnapshot(entry, target.projectionSummary())
          if (closed) return
          for (const msg of collectReplayMessages(target, afterSeq, resolved.multiplexed)) {
            if (closed) return
            emitMessage(entry, msg)
          }
          if (!closed && hasStagePayload(target)) {
            emitStage(entry, target.stageSnapshot())
          }
        }

        const flushOne = (): void => {
          if (closed || controller.desiredSize === null || controller.desiredSize <= 0) return
          const list = [...entries.values()]
          for (const e of list) {
            if (!e.col) continue
            const s = e.board?.projectionSummary() ?? e.snap
            e.col = false
            e.snap = null
            if (s !== null) return sendEventNow(e.id, 'snapshot', s)
          }
          for (const e of list) {
            const m = e.msgs.shift()
            if (m !== undefined) return sendEventNow(e.id, 'message', m, m.seq)
          }
          for (const e of list) {
            if (e.snap !== null) {
              const s = e.snap
              e.snap = null
              return sendEventNow(e.id, 'snapshot', s)
            }
          }
          for (const e of list) {
            if (e.stage !== null) {
              const st = e.stage
              e.stage = null
              return sendEventNow(e.id, 'stage', st)
            }
          }
        }

        const unsubHeartbeat = subscribeHeartbeat(heartbeatIntervalMs, () => {
          if (closed || controller.desiredSize === null || controller.desiredSize <= 0) return
          sendRaw(SSE_KEEPALIVE_CHUNK)
        })
        activeStreams.add(closeStream)
        cleanup = () => {
          for (const entry of entries.values()) entry.unsub()
          entries.clear()
          unsubHeartbeat()
          request.signal.removeEventListener('abort', closeStream)
        }
        request.signal.addEventListener('abort', closeStream, { once: true })
        flushPending = flushOne

        for (const board of resolved.boards) {
          if (closed) break
          const entry = createEntryState(board.swarmId)
          entries.set(entry.id, entry)
          const afterSeq = resolved.cursors.get(entry.id) ?? null
          const follow = (live: Board, replayAfter: number | null): void => {
            if (closed || entries.get(entry.id) !== entry) return
            entry.unsub()
            entry.board = live
            const u1 = live.onPost((msg) => emitMessage(entry, msg))
            const u2 = live.onChange(() => scheduleSnapshot(entry, live))
            const u3 = live.onStageChange((stage) => emitStage(entry, stage))
            const u4 = live.onClose(() => {
              if (closed || entries.get(entry.id) !== entry) return
              entry.unsub()
              entries.delete(entry.id)
              entry.board = null
              entry.snap = null
              entry.msgs.length = 0
              entry.stage = null
              entry.col = false
              if (entries.size === 0) closeStream()
            })
            entry.unsub = () => {
              u1()
              u2()
              u3()
              u4()
            }
            emitInitial(entry, live, replayAfter)
          }
          if (provider.getSwarm(entry.id) === null) {
            entry.unsub = provider.onBoardActivation(entry.id, (live) => follow(live, null))
            emitInitial(entry, board, afterSeq)
          } else {
            follow(board, afterSeq)
          }
        }

        if (request.signal.aborted) {
          closeStream()
        }
      },
      pull() {
        flushPending?.()
      },
      cancel: teardownStream,
    })

    return new Response(stream, {
      status: 200,
      headers: sseResponseHeaders(),
    })
  }

  return {
    handleRequest,
    dispose() {
      for (const closeStream of [...activeStreams]) {
        closeStream()
      }
      activeStreams.clear()
    },
  }
}
