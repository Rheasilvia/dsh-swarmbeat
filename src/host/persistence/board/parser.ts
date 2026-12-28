import { existsSync, readFileSync } from 'node:fs'
import { PostRouteSchema } from '@shared'
import { BoardStorageError } from '../core/diagnostics.ts'
import type {
  BoardControlOperation,
  BoardControlRecord,
  BoardPostRecord,
  BoardRecord,
} from '@shared'
import { isPlainObject } from '../core/files.ts'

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
  if (!isPlainObject(raw) || !isPositiveSafeInt(raw['seq'])) return false
  if (typeof raw['agent'] !== 'string' || raw['agent'].length === 0) return false
  if (typeof raw['time'] !== 'string' || raw['time'].length === 0) return false
  if ('control' in raw) return isValidControlOperation(raw['control'])
  if ('route' in raw) {
    const route = PostRouteSchema.safeParse(raw['route']).data
    const author = raw['agent']
    if (
      !route ||
      route.targets.some((t) => t.member === author) ||
      route.selectors.some(
        (s) =>
          s.startsWith('@') &&
          s !== '@all' &&
          !s.startsWith('@#') &&
          s.slice(1) !== author &&
          !route.targets.some((t) => !t.via_channel && t.member === s.slice(1)),
      )
    ) {
      throw new BoardStorageError('invalid_schema', 'board', 'Invalid board post route.')
    }
    raw['route'] = route
  }
  return (
    typeof raw['text'] === 'string' &&
    (raw['broadcast'] === undefined || raw['broadcast'] === true) &&
    (raw['directed_brief'] === undefined || raw['directed_brief'] === true) &&
    (raw['assign_ver'] === undefined || isPositiveSafeInt(raw['assign_ver'])) &&
    ['channel', 'request_id', 'request_hash', 'kind', 'task_id', 'thread_id'].every(
      (k) => raw[k] === undefined || typeof raw[k] === 'string',
    )
  )
}

function decodeUtf8Strict(slice: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(slice)
  } catch {
    return null
  }
}

export function parseBoardLogFile(filePath: string): ParsedBoardLog {
  const empty: ParsedBoardLog = {
    records: [],
    headSeq: 0,
    corruptSegments: [],
    hasUnterminatedTail: false,
    endsWithNewline: true,
    hasCorruptChannelHint: false,
  }
  if (!existsSync(filePath)) return empty
  const buffer = readFileSync(filePath)
  if (buffer.length === 0) return empty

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
    const nextStart = isLastWithoutNewline ? buffer.length : nlIndex + 1
    const markCorrupt = (reason: BoardLogCorruptReason, trackTail = false): void => {
      corruptSegments.push({
        lineNumber,
        byteOffset: lineStart,
        byteLength: rawLineEnd - lineStart,
        reason,
      })
      if (trackTail && isLastWithoutNewline) hasUnterminatedTail = true
      lineStart = nextStart
    }

    const decoded = decodeUtf8Strict(buffer.subarray(lineStart, lineEnd))
    if (decoded === null) {
      markCorrupt('invalid_utf8', true)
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
      markCorrupt('invalid_json', true)
      continue
    }
    if (!isValidBoardRecord(parsed)) {
      if (/"(control|channel)"/u.test(trimmed)) hasCorruptChannelHint = true
      markCorrupt('invalid_shape', true)
      continue
    }
    if (seenSeqs.has(parsed.seq)) {
      markCorrupt('duplicate_seq')
      continue
    }
    if (parsed.seq <= headSeq) {
      markCorrupt('decreasing_seq')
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

export function isControlRecord(record: BoardRecord): record is BoardControlRecord {
  return 'control' in record
}

export function postsFromMessages(messages: readonly BoardRecord[]): readonly BoardPostRecord[] {
  return messages.filter((record): record is BoardPostRecord => !isControlRecord(record))
}
