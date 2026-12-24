import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { isBoardStorageError, type Board, type ReadBoardOptions } from '@host/board'
import type { BoardPostKind, BoardSearchDirection } from '@shared'
import type { SwarmOrchestrator } from '@host/swarm'
import { createSwarmSseHub, type SwarmSseHubOptions } from './sse-stream.ts'
import { serveStageContent } from './stage-content.ts'

export interface SwarmLookupProvider {
  getSwarm(swarmId?: string | null): SwarmOrchestrator | null
  getBoard?(swarmId?: string | null): Board | null
  onBoardActivation(swarmId: string, listener: (live: Board) => void): () => void
}

export interface SwarmHttpRouteOptions {
  readonly heartbeatIntervalMs?: number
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
      let board: Board | null
      try {
        const resolved = resolveRequestedBoard(provider, request)
        board = resolved.board
        if (board === null) {
          return notFoundResponse(resolved.swarmIdParam, request.method)
        }
      } catch (error) {
        if (isBoardStorageError(error)) {
          return jsonResponse(
            { error: error.message, diagnostic: error.diagnostic },
            request.method,
            503,
          )
        }
        throw error
      }
      return handleGet(board, request, new URL(request.url))
    },
  }
}

export function registerSwarmHttpRoutes(
  ctx: Context,
  provider: SwarmLookupProvider,
  options: SwarmHttpRouteOptions = {},
): () => void {
  const fiber = ctx.inject(['connection'], (scope) => {
    const hubOptions: SwarmSseHubOptions = {
      ...(options.heartbeatIntervalMs !== undefined
        ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
        : {}),
      warn: (message) => {
        if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message)
      },
    }
    const sseHub = createSwarmSseHub(provider, hubOptions)
    const routes: ConnectionFetchRoute[] = [
      createReadOnlyRoute('/api/agy-swarm/snapshot', provider, (board, request) =>
        jsonResponse(board.projectionSummary(), request.method),
      ),
      createReadOnlyRoute('/api/agy-swarm/messages', provider, (board, request, url) => {
        const sp = url.searchParams
        const optStr = (k: string) => sp.get(k) || undefined
        const limit = parseIntParam(sp.get('limit'))
        const dir = sp.get('direction')
        const options: ReadBoardOptions = {
          since: parseIntParam(sp.get('since')),
          ...(limit !== null ? { limit } : {}),
          ...(optStr('channel') ? { channel: optStr('channel')! } : {}),
          ...(optStr('member') ? { member: optStr('member')! } : {}),
          ...(dir === 'authored' || dir === 'addressed' || dir === 'either'
            ? { direction: dir as BoardSearchDirection }
            : {}),
          ...(optStr('kind') ? { kind: optStr('kind') as BoardPostKind } : {}),
          ...(optStr('task_id') ? { task_id: optStr('task_id')! } : {}),
          ...(optStr('thread_id') ? { thread_id: optStr('thread_id')! } : {}),
          ...(optStr('query') ? { query: optStr('query')! } : {}),
          maxBytes: UI_MESSAGES_MAX_BYTES,
          advance: false,
        }
        try {
          const page = board.read('coordinator', options)
          return jsonResponse(
            {
              ...page,
              ...(board.logDiagnostics.incompleteHistory ? { incomplete_history: true } : {}),
            },
            request.method,
          )
        } catch (error) {
          return jsonResponse(
            { error: error instanceof Error ? error.message : String(error) },
            request.method,
            400,
          )
        }
      }),
      createReadOnlyRoute('/api/agy-swarm/messages/delivery', provider, (board, request, url) => {
        const seqParam = parseIntParam(url.searchParams.get('seq'))
        const seqsRaw = url.searchParams.get('seqs')
        if (seqParam !== null && seqParam > 0) {
          return jsonResponse(board.deliveryDetail(seqParam), request.method)
        }
        if (seqsRaw !== null && seqsRaw.trim().length > 0) {
          const seqs = seqsRaw
            .split(',')
            .map((part) => parseIntParam(part))
            .filter((n): n is number => n !== null && n > 0)
            .slice(0, 50)
          return jsonResponse({ delivery: board.deliveryDetails(seqs) }, request.method)
        }
        return jsonResponse(
          { error: 'seq or seqs query parameter is required' },
          request.method,
          400,
        )
      }),
      createReadOnlyRoute('/api/agy-swarm/graph', provider, (board, request) =>
        jsonResponse(board.graph(), request.method),
      ),
      createReadOnlyRoute('/api/agy-swarm/tasks', provider, (board, request) =>
        jsonResponse(board.tasksSnapshot(), request.method),
      ),
      createReadOnlyRoute('/api/agy-swarm/history', provider, (board, request, url) => {
        const afterEventSeq = parseIntParam(url.searchParams.get('afterEventSeq'))
        const beforeBoardSeq = parseIntParam(url.searchParams.get('beforeBoardSeq'))
        const limit = parseIntParam(url.searchParams.get('limit'))
        const includeCheckpoint = url.searchParams.get('checkpoint') === '1'
        const page = board.events.page({
          ...(afterEventSeq !== null ? { afterEventSeq } : {}),
          ...(beforeBoardSeq !== null ? { beforeBoardSeq } : {}),
          ...(limit !== null ? { limit } : {}),
          ...(includeCheckpoint ? { includeCheckpoint: true } : {}),
        })
        return jsonResponse(page, request.method)
      }),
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
      {
        path: '/api/agy-swarm/events',
        methods: ['GET', 'HEAD', 'POST'],
        requestBody: 'buffered',
        fetch: async (request: Request) => {
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            return methodNotAllowedResponse()
          }
          return sseHub.handleRequest(request, new URL(request.url))
        },
      },
    ]

    const disposers = routes.map((route) => scope.connection.fetch.register(route))
    scope.effect(() => () => {
      sseHub.dispose()
      for (const dispose of disposers) {
        void dispose()
      }
    })
  })

  return () => {
    void fiber.dispose()
  }
}
