import { existsSync, readFileSync } from 'node:fs'
import type {
  BoardControlOperation,
  BoardControlRecord,
  BoardPostRecord,
  BoardRecord,
} from '@shared'

export type BoardLogCorruptReason =
  'invalid_utf8' | 'invalid_json' | 'invalid_shape' | 'duplicate_seq' | 'decreasing_seq'

export interface BoardLogCorruptSegment {
  readonly lineNumber: number
  readonly byteOffset: number
  readonly byteLength: number
  readonly reason: BoardLogCorruptReason
}

export interface ParsedBoardLog {
  readonly records: BoardRecord[]
  readonly headSeq: number
  readonly corruptSegments: readonly BoardLogCorruptSegment[]
  readonly hasUnterminatedTail: boolean
  readonly endsWithNewline: boolean
  readonly hasCorruptChannelHint: boolean
}

const VALID_CONTROL_OPS = new Set<string>(['create', 'archive', 'subscribe', 'unsubscribe'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isValidControlOperation(value: unknown): value is BoardControlOperation {
  if (!isPlainObject(value)) return false
  if (typeof value['op'] !== 'string' || !VALID_CONTROL_OPS.has(value['op'])) return false
  if (typeof value['channel'] !== 'string' || value['channel'].length === 0) return false
  if (value['op'] === 'create') {
    return typeof value['topic'] === 'string'
  }
  if (value['op'] === 'archive') return true
  return (
    Array.isArray(value['members']) &&
    value['members'].every((m) => typeof m === 'string') &&
    isPlainObject(value['prev']) &&
    isPlainObject(value['next'])
  )
}

function isValidBoardRecord(raw: unknown): raw is BoardRecord {
  if (!isPlainObject(raw)) return false
  if (!isPositiveSafeInt(raw['seq'])) return false
  if (typeof raw['agent'] !== 'string' || raw['agent'].length === 0) return false
  if (typeof raw['time'] !== 'string' || raw['time'].length === 0) return false
  if ('control' in raw) {
    return isValidControlOperation(raw['control'])
  }
  if (typeof raw['text'] !== 'string') return false
  if (raw['channel'] !== undefined && typeof raw['channel'] !== 'string') return false
  if (raw['request_id'] !== undefined && typeof raw['request_id'] !== 'string') return false
  if (raw['request_hash'] !== undefined && typeof raw['request_hash'] !== 'string') return false
  if (raw['kind'] !== undefined && typeof raw['kind'] !== 'string') return false
  if (raw['task_id'] !== undefined && typeof raw['task_id'] !== 'string') return false
  if (raw['thread_id'] !== undefined && typeof raw['thread_id'] !== 'string') return false
  return true
}

function decodeUtf8Strict(slice: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(slice)
  } catch {
    return null
  }
}

export function parseBoardLogFile(filePath: string): ParsedBoardLog {
  if (!existsSync(filePath)) {
    return {
      records: [],
      headSeq: 0,
      corruptSegments: [],
      hasUnterminatedTail: false,
      endsWithNewline: true,
      hasCorruptChannelHint: false,
    }
  }

  const buffer = readFileSync(filePath)
  if (buffer.length === 0) {
    return {
      records: [],
      headSeq: 0,
      corruptSegments: [],
      hasUnterminatedTail: false,
      endsWithNewline: true,
      hasCorruptChannelHint: false,
    }
  }

  const endsWithNewline = buffer[buffer.length - 1] === 0x0a
  const records: BoardRecord[] = []
  const corruptSegments: BoardLogCorruptSegment[] = []
  const seenSeqs = new Set<number>()
  let headSeq = 0
  let lineStart = 0
  let lineNumber = 0
  let hasUnterminatedTail = false
  let hasCorruptChannelHint = false

  while (lineStart < buffer.length) {
    const nlIndex = buffer.indexOf(0x0a, lineStart)
    const isLastWithoutNewline = nlIndex === -1
    const rawLineEnd = isLastWithoutNewline ? buffer.length : nlIndex
    const lineEnd =
      rawLineEnd > lineStart && buffer[rawLineEnd - 1] === 0x0d ? rawLineEnd - 1 : rawLineEnd
    lineNumber += 1
    const slice = buffer.subarray(lineStart, lineEnd)
    const nextStart = isLastWithoutNewline ? buffer.length : nlIndex + 1

    const decoded = decodeUtf8Strict(slice)
    if (decoded === null) {
      corruptSegments.push({
        lineNumber,
        byteOffset: lineStart,
        byteLength: rawLineEnd - lineStart,
        reason: 'invalid_utf8',
      })
      if (isLastWithoutNewline) hasUnterminatedTail = true
      lineStart = nextStart
      continue
    }

    const trimmed = decoded.trim()
    if (trimmed.length === 0) {
      lineStart = nextStart
      continue
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      if (/"(control|channel)"/u.test(trimmed)) hasCorruptChannelHint = true
      corruptSegments.push({
        lineNumber,
        byteOffset: lineStart,
        byteLength: rawLineEnd - lineStart,
        reason: 'invalid_json',
      })
      if (isLastWithoutNewline) hasUnterminatedTail = true
      lineStart = nextStart
      continue
    }

    if (!isValidBoardRecord(parsed)) {
      if (/"(control|channel)"/u.test(trimmed)) hasCorruptChannelHint = true
      corruptSegments.push({
        lineNumber,
        byteOffset: lineStart,
        byteLength: rawLineEnd - lineStart,
        reason: 'invalid_shape',
      })
      if (isLastWithoutNewline) hasUnterminatedTail = true
      lineStart = nextStart
      continue
    }

    if (seenSeqs.has(parsed.seq)) {
      corruptSegments.push({
        lineNumber,
        byteOffset: lineStart,
        byteLength: rawLineEnd - lineStart,
        reason: 'duplicate_seq',
      })
      lineStart = nextStart
      continue
    }

    if (parsed.seq <= headSeq) {
      corruptSegments.push({
        lineNumber,
        byteOffset: lineStart,
        byteLength: rawLineEnd - lineStart,
        reason: 'decreasing_seq',
      })
      lineStart = nextStart
      continue
    }

    seenSeqs.add(parsed.seq)
    headSeq = parsed.seq
    records.push(parsed as BoardPostRecord | BoardControlRecord)
    lineStart = nextStart
  }

  return {
    records,
    headSeq,
    corruptSegments,
    hasUnterminatedTail,
    endsWithNewline,
    hasCorruptChannelHint,
  }
}
