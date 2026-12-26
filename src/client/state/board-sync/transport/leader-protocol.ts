import type { BoardStreamErrorInfo } from '@client/state/board-sync/sync-types'

export type LeaderRelayMessage =
  | { readonly t: 'o' }
  | {
      readonly t: 'f'
      readonly s: string
      readonly e: string
      readonly d: string
      readonly i?: string
    }
  | { readonly t: 'e'; readonly x?: BoardStreamErrorInfo }
  | { readonly t: 'p'; readonly f: boolean }

export type LeaderBroadcastMessage =
  | {
      readonly t: 'h' | 'w' | 'c'
      readonly id: string
      readonly ids: readonly string[]
      readonly cur: Readonly<Record<string, number>>
    }
  | { readonly t: 'r'; readonly id: string }
  | { readonly t: 'o'; readonly id: string }
  | {
      readonly t: 'f'
      readonly id: string
      readonly s: string
      readonly e: string
      readonly d: string
      readonly i?: string
    }
  | {
      readonly t: 'e'
      readonly id: string
      readonly x?: BoardStreamErrorInfo
    }
  | { readonly t: 'p'; readonly id: string; readonly f: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' ? value : undefined

function parseSwarmIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string' && item.length > 0)
}

function parseCursors(raw: unknown): Record<string, number> {
  const cursors: Record<string, number> = {}
  if (!isRecord(raw)) return cursors
  for (const [swarmId, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
      cursors[swarmId] = value
    }
  }
  return cursors
}

function parseErrorInfo(raw: unknown): BoardStreamErrorInfo | undefined {
  if (!isRecord(raw)) return undefined
  const status = asNumber(raw['status'])
  const message = asString(raw['message'])
  const retryAfterMs = asNumber(raw['retryAfterMs'])
  const terminal = raw['terminal']
  return {
    ...(status !== undefined ? { status } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(typeof terminal === 'boolean' ? { terminal } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  }
}

export function parseLeaderBroadcastMessage(raw: unknown): LeaderBroadcastMessage | null {
  if (!isRecord(raw)) return null
  const tag = asString(raw['t'])
  const senderId = asString(raw['id'])
  if (!tag || !senderId) return null
  switch (tag) {
    case 'h':
    case 'w':
    case 'c':
      return {
        t: tag,
        id: senderId,
        ids: parseSwarmIds(raw['ids']),
        cur: parseCursors(raw['cur']),
      }
    case 'r':
      return { t: 'r', id: senderId }
    case 'o':
      return { t: 'o', id: senderId }
    case 'p':
      return { t: 'p', id: senderId, f: raw['f'] === true }
    case 'f': {
      const swarmId = asString(raw['s'])
      const event = asString(raw['e'])
      const data = asString(raw['d'])
      if (!swarmId || !event || data === undefined) return null
      const frameId = asString(raw['i'])
      return {
        t: 'f',
        id: senderId,
        s: swarmId,
        e: event,
        d: data,
        ...(frameId !== undefined ? { i: frameId } : {}),
      }
    }
    case 'e': {
      const error = parseErrorInfo(raw['x'])
      return { t: 'e', id: senderId, ...(error !== undefined ? { x: error } : {}) }
    }
    default:
      return null
  }
}
