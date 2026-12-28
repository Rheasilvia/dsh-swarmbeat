import { createHash } from 'node:crypto'
import {
  normalizedSelectors,
  hasControlChar,
  type BoardPostKind,
  type BoardPostRecord,
  type BoardRecord,
} from '@shared'
import { BoardStorageError } from '@host/persistence'
import { isControlRecord } from '../types.ts'

export const MAX_REQUEST_ID_LENGTH = 128

export interface PostIntentInput {
  readonly to?: readonly string[]
  readonly operation?: 'post' | 'brief' | 'assignment'
  readonly text: string
  readonly channelPresent: boolean
  readonly channelNormalized: string | null
  readonly suggestPrompt?: string | null
  readonly kind?: BoardPostKind | null
  readonly taskId?: string | null
  readonly threadId?: string | null
}

export function validateRequestId(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') throw new Error('request_id must be a string')
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.length > MAX_REQUEST_ID_LENGTH) {
    throw new Error(`request_id exceeds ${String(MAX_REQUEST_ID_LENGTH)} characters`)
  }
  if (hasControlChar(trimmed)) throw new Error('request_id may not contain control characters')
  return trimmed
}

export function computePostIntentHash(intent: PostIntentInput): string {
  const canonical = JSON.stringify([
    intent.text,
    intent.channelPresent,
    intent.channelNormalized ?? null,
    intent.suggestPrompt ?? null,
    intent.kind ?? null,
    intent.taskId ?? null,
    intent.threadId ?? null,
    ...(intent.to !== undefined
      ? [intent.operation ?? 'post', normalizedSelectors(intent.to)]
      : []),
  ])
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

export interface StoredRequestEntry {
  readonly seq: number
  readonly hash: string
  readonly record: BoardPostRecord
}

export class RequestIdIndex {
  readonly #entries = new Map<string, StoredRequestEntry>()

  constructor(records: readonly BoardRecord[]) {
    for (const record of records) {
      if (isControlRecord(record)) continue
      if (record.request_id !== undefined && record.request_hash !== undefined) {
        this.record(record.agent, record.request_id, record.request_hash, record)
      }
    }
  }

  #keyOf(agent: string, requestId: string): string {
    return `${agent.toLowerCase()}\u0000${requestId}`
  }

  lookup(agent: string, requestId: string, hash: string): StoredRequestEntry | null {
    const existing = this.#entries.get(this.#keyOf(agent, requestId))
    if (existing === undefined) return null
    if (existing.hash !== hash) {
      throw new BoardStorageError(
        'request_conflict',
        'board',
        `request_id ${JSON.stringify(requestId)} was already committed with a different message intent`,
      )
    }
    return existing
  }

  record(agent: string, requestId: string, hash: string, record: BoardPostRecord): void {
    this.#entries.set(this.#keyOf(agent, requestId), { seq: record.seq, hash, record })
  }
}
