import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import type { SessionExecutorPort } from '../service/index.ts'
import { jsonResponse } from './stage-content.ts'

const isVer = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

const reject = (status: number, headers?: Readonly<Record<string, string>>) =>
  jsonResponse({ error: 'Executor' }, 'GET', status, headers)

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
      if (!executor || !executor.available) return reject(503)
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
      return outcome.ok ? jsonResponse(outcome.snapshot, 'GET') : reject(outcome.status)
    },
  }
}
