import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { Board } from '@host/board'
import type { SwarmOrchestrator } from '@host/swarm'
import { serveStageContent } from './stage-content.ts'

export interface SwarmLookupProvider {
  getSwarm(swarmId?: string | null): SwarmOrchestrator | null
  getBoard?(swarmId?: string | null): Board | null
  onBoardActivation(swarmId: string, listener: (live: Board) => void): () => void
}

const UI_MESSAGES_MAX_BYTES = 1024 * 1024

function methodNotAllowedResponse(): Response {
  return new Response(
    JSON.stringify({ error: 'method not allowed; Swarm HTTP API is read-only' }),
    {
      status: 405,
      headers: {
        Allow: 'GET, HEAD',
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  )
}

function jsonResponse(payload: unknown, method: string, status = 200): Response {
  return new Response(method === 'HEAD' ? null : JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

function notFoundResponse(swarmId: string | null, method: string): Response {
  return jsonResponse(
    { error: swarmId !== null ? `swarm ${swarmId} not found` : 'no active swarm' },
    method,
    404,
  )
}

function parseIntParam(raw: string | null): number | null {
  if (raw === null || raw.trim().length === 0) return null
  const num = Number(raw)
  return Number.isFinite(num) ? Math.trunc(num) : null
}

function resolveRequestedBoard(
  provider: SwarmLookupProvider,
  request: Request,
): { readonly swarmIdParam: string | null; readonly board: Board | null } {
  const url = new URL(request.url)
  const rawId = url.searchParams.get('swarmId')
  const swarmIdParam = rawId !== null && rawId.trim().length > 0 ? rawId.trim() : null
  const board = provider.getBoard?.(swarmIdParam) ?? provider.getSwarm(swarmIdParam)?.board ?? null
  return {
    swarmIdParam,
    board,
  }
}

function createReadOnlyRoute(
  path: string,
  provider: SwarmLookupProvider,
  handleGet: (board: Board, request: Request, url: URL) => Response | Promise<Response>,
): ConnectionFetchRoute {
  return {
    path,
    methods: ['GET', 'HEAD', 'POST'],
    requestBody: 'buffered',
    fetch: async (request: Request) => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return methodNotAllowedResponse()
      }
      const { swarmIdParam, board } = resolveRequestedBoard(provider, request)
      if (board === null) {
        return notFoundResponse(swarmIdParam, request.method)
      }
      return handleGet(board, request, new URL(request.url))
    },
  }
}

export function registerSwarmHttpRoutes(ctx: Context, provider: SwarmLookupProvider): () => void {
  const fiber = ctx.inject(['connection'], (scope) => {
    const encoder = new TextEncoder()
    const routes: ConnectionFetchRoute[] = [
      createReadOnlyRoute('/api/agy-swarm/snapshot', provider, (board, request) =>
        jsonResponse(board.projectionSummary(), request.method),
      ),
      createReadOnlyRoute('/api/agy-swarm/messages', provider, (board, request, url) => {
        const since = parseIntParam(url.searchParams.get('since'))
        const limit = parseIntParam(url.searchParams.get('limit'))
        const channel = url.searchParams.get('channel')
        const page = board.read('coordinator', {
          since,
          ...(limit !== null ? { limit } : {}),
          ...(channel !== null && channel.length > 0 ? { channel } : {}),
          maxBytes: UI_MESSAGES_MAX_BYTES,
          advance: false,
        })
        return jsonResponse(page, request.method)
      }),
      createReadOnlyRoute('/api/agy-swarm/graph', provider, (board, request) =>
        jsonResponse(board.graph(), request.method),
      ),
      createReadOnlyRoute('/api/agy-swarm/stage', provider, (board, request) =>
        jsonResponse(board.stageSnapshot(), request.method),
      ),
      createReadOnlyRoute('/api/agy-swarm/stage/content', provider, (board, request, url) =>
        serveStageContent(board, request, url),
      ),
      createReadOnlyRoute('/api/agy-swarm/view', provider, (board, request) => {
        try {
          const view = board.readOverviewView()
          return jsonResponse({ ok: true, view, head: board.head }, request.method)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return jsonResponse(
            { ok: false, error: message, view: null, head: board.head },
            request.method,
          )
        }
      }),
      createReadOnlyRoute('/api/agy-swarm/events', provider, (board, request) => {
        if (request.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache',
            },
          })
        }

        let cleanup: (() => void) | null = null
        let closed = false
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const closeStream = (): void => {
              if (closed) return
              closed = true
              const teardown = cleanup
              cleanup = null
              teardown?.()
              try {
                controller.close()
              } catch {
                return
              }
            }
            const sendEvent = (event: string, data: unknown): void => {
              if (closed) return
              try {
                const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
                controller.enqueue(encoder.encode(frame))
              } catch {
                closeStream()
              }
            }
            if (request.signal.aborted) {
              closed = true
              try {
                controller.close()
              } catch {
                return
              }
              return
            }
            let unsubscribe: () => void = () => undefined
            cleanup = () => {
              const dispose = unsubscribe
              unsubscribe = () => undefined
              dispose()
              request.signal.removeEventListener('abort', closeStream)
            }
            request.signal.addEventListener('abort', closeStream, { once: true })

            const follow = (live: Board): void => {
              if (closed) return
              const unsubPost = live.onPost((msg) => sendEvent('message', msg))
              const unsubChange = live.onChange(() =>
                sendEvent('snapshot', live.projectionSummary()),
              )
              const unsubStage = live.onStageChange((stage) => sendEvent('stage', stage))
              unsubscribe = () => {
                unsubPost()
                unsubChange()
                unsubStage()
              }
              sendEvent('snapshot', live.projectionSummary())
              if (closed) return
              const stageSnapshot = live.stageSnapshot()
              if (stageSnapshot.artifacts.length > 0 || (stageSnapshot.stageVersion ?? 0) > 0) {
                sendEvent('stage', stageSnapshot)
              }
            }
            if (provider.getSwarm(board.swarmId) === null) {
              unsubscribe = provider.onBoardActivation(board.swarmId, follow)
              sendEvent('snapshot', board.projectionSummary())
              if (!closed) {
                const stageSnapshot = board.stageSnapshot()
                if (stageSnapshot.artifacts.length > 0 || (stageSnapshot.stageVersion ?? 0) > 0) {
                  sendEvent('stage', stageSnapshot)
                }
              }
            } else {
              follow(board)
            }
            if (request.signal.aborted) {
              closeStream()
            }
          },
          cancel() {
            closed = true
            cleanup?.()
            cleanup = null
          },
        })

        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
          },
        })
      }),
    ]

    const disposers = routes.map((route) => scope.connection.fetch.register(route))
    scope.effect(() => () => {
      for (const dispose of disposers) {
        void dispose()
      }
    })
  })

  return () => {
    void fiber.dispose()
  }
}
