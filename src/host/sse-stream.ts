import type { DecoratedBoardMessage, StageSnapshot, SwarmProjectionSnapshot } from '@shared'
import type { Board } from '@host/board'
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
} from './sse-protocol.ts'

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
  readonly swarmId: string
  liveBoard: Board | null
  unsubscribe: () => void
  pendingSnapshot: SwarmProjectionSnapshot | null
  pendingMessages: DecoratedBoardMessage[]
  pendingStage: StageSnapshot | null
  collapsed: boolean
  changeScheduled: boolean
}

function hasBufferedEntry(entries: ReadonlyMap<string, SwarmEntryState>): boolean {
  for (const entry of entries.values()) {
    if (
      entry.collapsed ||
      entry.pendingSnapshot !== null ||
      entry.pendingMessages.length > 0 ||
      entry.pendingStage !== null
    ) {
      return true
    }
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

function createEntryState(swarmId: string): SwarmEntryState {
  return {
    swarmId,
    liveBoard: null,
    unsubscribe: () => undefined,
    pendingSnapshot: null,
    pendingMessages: [],
    pendingStage: null,
    collapsed: false,
    changeScheduled: false,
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
    const resolved = resolveStreamRequest(provider, request, url)
    if (resolved.boards.length === 0) {
      return jsonNotFoundResponse(resolved.notFoundMessage, request.method)
    }
    if (request.method === 'HEAD') {
      return new Response(null, { status: 200, headers: sseResponseHeaders() })
    }

    let cleanup: (() => void) | null = null
    let flushPending: (() => void) | null = null
    let closeActiveStream: (() => void) | null = null
    let closed = false

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const entries = new Map<string, SwarmEntryState>()

        const closeStream = (): void => {
          if (closed) return
          closed = true
          activeStreams.delete(closeStream)
          const teardown = cleanup
          cleanup = null
          flushPending = null
          teardown?.()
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
            const detail = error instanceof Error ? error.message : String(error)
            warn?.(`Abnormal SSE stream teardown while enqueueing chunk: ${detail}`)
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
            sendEventNow(entry.swarmId, event, payload)
            return
          }
          bufferPending()
        }

        const emitSnapshot = (entry: SwarmEntryState, snapshot: SwarmProjectionSnapshot): void =>
          emitCoalesced(entry, 'snapshot', snapshot, () => {
            entry.pendingSnapshot = snapshot
          })

        const emitStage = (entry: SwarmEntryState, stage: StageSnapshot): void =>
          emitCoalesced(entry, 'stage', stage, () => {
            entry.pendingStage = stage
          })

        const emitMessage = (entry: SwarmEntryState, message: DecoratedBoardMessage): void => {
          if (closed) return
          if (canSendImmediately()) {
            sendEventNow(entry.swarmId, 'message', message, message.seq)
            return
          }
          if (entry.collapsed) return
          if (entry.pendingMessages.length >= SSE_MAX_PENDING_MESSAGES) {
            const dropped = entry.pendingMessages.length + 1
            entry.pendingMessages.length = 0
            entry.collapsed = true
            entry.pendingSnapshot = entry.liveBoard?.projectionSummary() ?? entry.pendingSnapshot
            warn?.(
              `SSE stream for swarm ${entry.swarmId} stalled with >${String(SSE_MAX_PENDING_MESSAGES)} pending messages (dropped ${String(dropped)}); collapsing to latest snapshot`,
            )
            return
          }
          entry.pendingMessages.push(message)
        }

        const scheduleSnapshot = (entry: SwarmEntryState, live: Board): void => {
          if (closed || entry.changeScheduled) return
          entry.changeScheduled = true
          queueMicrotask(() => {
            entry.changeScheduled = false
            if (closed || entries.get(entry.swarmId) !== entry || entry.collapsed) return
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
          for (const entry of entries.values()) {
            if (entry.collapsed) {
              const snapshot = entry.liveBoard?.projectionSummary() ?? entry.pendingSnapshot
              entry.collapsed = false
              entry.pendingSnapshot = null
              if (snapshot !== null) {
                sendEventNow(entry.swarmId, 'snapshot', snapshot)
                return
              }
            }
          }
          for (const entry of entries.values()) {
            const nextMessage = entry.pendingMessages.shift()
            if (nextMessage !== undefined) {
              sendEventNow(entry.swarmId, 'message', nextMessage, nextMessage.seq)
              return
            }
          }
          for (const entry of entries.values()) {
            if (entry.pendingSnapshot !== null) {
              const snapshot = entry.pendingSnapshot
              entry.pendingSnapshot = null
              sendEventNow(entry.swarmId, 'snapshot', snapshot)
              return
            }
          }
          for (const entry of entries.values()) {
            if (entry.pendingStage !== null) {
              const stage = entry.pendingStage
              entry.pendingStage = null
              sendEventNow(entry.swarmId, 'stage', stage)
              return
            }
          }
        }

        const unsubHeartbeat = subscribeHeartbeat(heartbeatIntervalMs, () => {
          if (closed || controller.desiredSize === null || controller.desiredSize <= 0) return
          sendRaw(SSE_KEEPALIVE_CHUNK)
        })
        activeStreams.add(closeStream)
        cleanup = () => {
          for (const entry of entries.values()) {
            entry.unsubscribe()
          }
          entries.clear()
          unsubHeartbeat()
          request.signal.removeEventListener('abort', closeStream)
        }
        request.signal.addEventListener('abort', closeStream, { once: true })
        flushPending = flushOne

        for (const board of resolved.boards) {
          if (closed) break
          const entry = createEntryState(board.swarmId)
          entries.set(entry.swarmId, entry)
          const afterSeq = resolved.cursors.get(entry.swarmId) ?? null
          const follow = (live: Board, replayAfter: number | null): void => {
            if (closed || entries.get(entry.swarmId) !== entry) return
            entry.unsubscribe()
            entry.liveBoard = live
            const unsubPost = live.onPost((msg) => emitMessage(entry, msg))
            const unsubChange = live.onChange(() => scheduleSnapshot(entry, live))
            const unsubStage = live.onStageChange((stage) => emitStage(entry, stage))
            const unsubClose = live.onClose(() => {
              if (closed || entries.get(entry.swarmId) !== entry) return
              entry.unsubscribe()
              entries.delete(entry.swarmId)
              entry.liveBoard = null
              entry.pendingSnapshot = null
              entry.pendingMessages.length = 0
              entry.pendingStage = null
              entry.collapsed = false
              if (entries.size === 0) closeStream()
            })
            entry.unsubscribe = () => {
              unsubPost()
              unsubChange()
              unsubStage()
              unsubClose()
            }
            emitInitial(entry, live, replayAfter)
          }
          if (provider.getSwarm(entry.swarmId) === null) {
            entry.unsubscribe = provider.onBoardActivation(entry.swarmId, (live) =>
              follow(live, null),
            )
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
      cancel() {
        closed = true
        if (closeActiveStream !== null) activeStreams.delete(closeActiveStream)
        const teardown = cleanup
        cleanup = null
        flushPending = null
        teardown?.()
      },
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
