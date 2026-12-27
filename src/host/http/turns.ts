import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { formatTurnIndexKey, isSafeSwarmId, MAX_TURN_BATCH_SIZE } from '@shared'
import type { TurnIndexLookupItem, TurnIndexPort } from '../service/index.ts'
import { jsonResponse } from './response.ts'

function parseNonNegativeInt(raw: string | null): number | null {
  if (raw === null || !/^\d+$/u.test(raw.trim())) return null
  const num = Number(raw.trim())
  return Number.isSafeInteger(num) && num >= 0 ? num : null
}

function parseTurnItems(raw: string | null): TurnIndexLookupItem[] {
  if (raw === null || raw.trim().length === 0) return []
  const seen = new Set<string>()
  const items: TurnIndexLookupItem[] = []
  for (const part of raw.split(',')) {
    if (items.length >= MAX_TURN_BATCH_SIZE) break
    const trimmed = part.trim()
    const sep = trimmed.indexOf(':')
    if (sep <= 0 || sep === trimmed.length - 1) continue
    const turnNumber = parseNonNegativeInt(trimmed.slice(0, sep))
    const openingSeq = parseNonNegativeInt(trimmed.slice(sep + 1))
    if (turnNumber === null || turnNumber < 1 || openingSeq === null) continue
    const key = formatTurnIndexKey(turnNumber, openingSeq)
    if (seen.has(key)) continue
    seen.add(key)
    items.push({ turnNumber, openingSeq })
  }
  return items
}

export function createTurnIndexRoute(
  getTurnIndex?: () => TurnIndexPort | null,
): ConnectionFetchRoute {
  return {
    path: '/api/agy-swarm/turns',
    methods: ['GET', 'HEAD', 'POST'],
    requestBody: 'buffered',
    fetch: async (request: Request): Promise<Response> => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return jsonResponse(
          { error: 'method not allowed; Swarm HTTP API is read-only' },
          'GET',
          405,
          {
            Allow: 'GET, HEAD',
          },
        )
      }
      const url = new URL(request.url)
      const rawId = url.searchParams.get('swarmId')?.trim() ?? ''
      if (!isSafeSwarmId(rawId)) {
        return jsonResponse(
          { error: 'valid swarmId query parameter is required' },
          request.method,
          400,
        )
      }
      const rawCreatedAt = url.searchParams.get('createdAt')
      const createdAt = rawCreatedAt !== null ? parseNonNegativeInt(rawCreatedAt) : undefined
      if (rawCreatedAt !== null && createdAt === null) {
        return jsonResponse({ turns: {} }, request.method)
      }
      const items = parseTurnItems(url.searchParams.get('turns'))
      const turnIndex = getTurnIndex?.() ?? null
      if (turnIndex === null || items.length === 0) {
        return jsonResponse({ turns: {} }, request.method)
      }
      try {
        const result = await turnIndex.readBatch(rawId, items, {
          ...(createdAt !== undefined && createdAt !== null ? { createdAt } : {}),
          signal: request.signal,
        })
        return jsonResponse(result, request.method)
      } catch {
        return jsonResponse({ turns: {} }, request.method)
      }
    },
  }
}
