import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { SessionExecutorPort } from '../service/index.ts'
import { jsonResponse } from './response.ts'

const isVer = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

const reject = (status: number, headers?: Readonly<Record<string, string>>, reason?: string) =>
  jsonResponse(
    { error: 'Executor', ...(reason !== undefined ? { reason } : {}) },
    'GET',
    status,
    headers,
  )

export function createExecutorRoute(
  getSessionExecutor?: () => SessionExecutorPort | null,
): ConnectionFetchRoute {
  return {
    path: '/api/agy-swarm/executor',
    methods: ['GET', 'HEAD', 'POST'],
    requestBody: 'buffered',
    fetch: async (request: Request): Promise<Response> => {
      const writing = request.method === 'POST'
      if (!writing && request.method !== 'GET') return reject(405, { Allow: 'GET, POST' })
      const executor = getSessionExecutor?.()
      if (!executor || !executor.available) {
        return reject(503, undefined, 'capability_unavailable')
      }
      if (
        writing &&
        request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
          'application/json'
      ) {
        return reject(415)
      }
      const parsed: unknown = writing ? await request.json().catch(() => null) : null
      if (writing && (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))) {
        return reject(400)
      }
      const body = parsed as Readonly<Record<string, unknown>> | null
      const id = writing ? body?.['sessionId'] : new URL(request.url).searchParams.get('sessionId')
      if (typeof id !== 'string' || !id) return reject(400)
      if (writing && (!isVer(body?.['rev']) || !isVer(body?.['createdAt']))) return reject(400)
      const outcome = writing
        ? await executor.saveForSession(
            {
              sessionId: id,
              rev: body!['rev'] as number,
              createdAt: body!['createdAt'] as number,
              provider: body!['provider'],
              model: body!['model'],
              effort: body!['effort'],
            },
            request.signal,
          )
        : await executor.getForSession(id, request.signal)
      if (outcome.ok) return jsonResponse(outcome.snapshot, 'GET')
      if (outcome.status === 503) {
        const state = executor.storeState?.()
        const reason =
          state === 'unsupported_version'
            ? 'unsupported_schema_version'
            : state === 'damaged'
              ? 'store_damaged'
              : state === 'unavailable_capability'
                ? 'capability_unavailable'
                : 'unavailable'
        return reject(503, undefined, reason)
      }
      return reject(outcome.status)
    },
  }
}
