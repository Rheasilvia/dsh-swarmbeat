import { dirname } from 'node:path'
import type {
  BoardControlOperation,
  BoardControlRecord,
  BoardPostRecord,
  BoardRecord,
} from '@shared'
import type { BoardEventsLog } from './events.ts'
import { appendJsonLine, copyDefined, nowIso } from '../core/files.ts'
import {
  isControlRecord,
  parseBoardLogFile,
  postsFromMessages,
  type BoardLogCorruptSegment,
} from './parser.ts'
import { readSeqFloorState, writeSeqFloorState, type BoardWriterLease } from './lock.ts'

export interface BoardLogDiagnostics {
  readonly incompleteHistory: boolean
  readonly hasUnterminatedTail: boolean
  readonly corruptSegments: readonly BoardLogCorruptSegment[]
  readonly channelHistoryUncertain: boolean
  readonly hasMidLogCorruption: boolean
  readonly reservedFloor: number
  readonly unusedReservedCount: number
  readonly missingSeqs: readonly number[]
}

export function lastPostOfMember(
  records: readonly BoardRecord[],
  name: string,
): BoardPostRecord | null {
  const target = name.toLowerCase()
  for (let index = records.length - 1; index >= 0; index--) {
    const msg = records[index]
    if (msg !== undefined && !isControlRecord(msg) && msg.agent === target) {
      return msg
    }
  }
  return null
}

export class BoardLog {
  readonly boardFile: string
  readonly corruptSegments: readonly BoardLogCorruptSegment[]
  readonly hasUnterminatedTail: boolean

  readonly #dir: string
  readonly #ro: boolean
  readonly #lease: BoardWriterLease | null
  readonly #checkW: (() => void) | undefined
  readonly #recs: BoardRecord[]
  readonly #chHint: boolean
  readonly #gaps: number[]
  readonly #skipped: Set<number>
  readonly #missing: number[]
  #headSeq: number
  #resFloor: number
  #comFloor: number
  #visible: { head: number; event: number; rows: readonly BoardRecord[] } | undefined
  #dirty = false
  #lock: Promise<void> = Promise.resolve()

  constructor(
    boardFile: string,
    options: {
      readonly readOnly?: boolean
      readonly writerLease?: BoardWriterLease | null
      readonly assertWritable?: () => void
    } = {},
  ) {
    this.boardFile = boardFile
    this.#dir = dirname(boardFile)
    this.#ro = options.readOnly === true
    this.#lease = options.writerLease ?? null
    this.#checkW = options.assertWritable
    const parsed = parseBoardLogFile(boardFile)
    this.#recs = parsed.records
    this.#headSeq = parsed.headSeq
    this.corruptSegments = parsed.corruptSegments
    this.hasUnterminatedTail = parsed.hasUnterminatedTail
    this.#chHint = parsed.hasCorruptChannelHint
    const fs = readSeqFloorState(this.#dir)
    this.#resFloor = Math.max(this.#headSeq, fs.floor)
    this.#comFloor = Math.max(this.#headSeq, fs.committed)
    this.#skipped = new Set(fs.skipped)
    const seen = new Set(this.#recs.map((r) => r.seq))
    const missing: number[] = []
    for (let s = 1; s <= this.#comFloor; s += 1) {
      if (!seen.has(s) && !this.#skipped.has(s)) missing.push(s)
    }
    this.#missing = missing
    const gaps: number[] = []
    if (!fs.hasCommitted && fs.floor > this.#headSeq) {
      for (let s = this.#headSeq + 1; s <= fs.floor; s += 1) {
        if (!this.#skipped.has(s)) gaps.push(s)
      }
    }
    this.#gaps = gaps
  }

  get firstMissingSeq(): number | null {
    return this.#missing[0] ?? null
  }
  get records(): readonly BoardRecord[] {
    return this.#recs
  }
  get head(): number {
    return this.#headSeq
  }
  get reservedFloor(): number {
    return this.#resFloor
  }

  #hasChannel(): boolean {
    return (
      this.#chHint ||
      this.#recs.some(
        (r) => isControlRecord(r) || (r.channel !== undefined && r.channel !== 'main'),
      )
    )
  }

  #openGaps(): number[] {
    return this.#gaps.filter((s) => !this.#skipped.has(s))
  }

  diagnostics(): BoardLogDiagnostics {
    const hasCh = this.#hasChannel()
    const gaps = this.#openGaps()
    const uncertainCh = gaps.length > 0 && hasCh
    const incompleteHistory =
      this.corruptSegments.length > 0 || this.#missing.length > 0 || uncertainCh
    return {
      incompleteHistory,
      hasUnterminatedTail: this.hasUnterminatedTail,
      corruptSegments: this.corruptSegments,
      channelHistoryUncertain: incompleteHistory && hasCh,
      hasMidLogCorruption:
        this.corruptSegments.length > (this.hasUnterminatedTail ? 1 : 0) ||
        this.#missing.length > 0 ||
        uncertainCh,
      reservedFloor: this.#resFloor,
      unusedReservedCount: Math.max(0, this.#resFloor - this.#headSeq),
      missingSeqs: uncertainCh ? [...this.#missing, ...gaps] : this.#missing,
    }
  }

  postAt(seq: number): BoardPostRecord | undefined {
    let lo = 0
    let hi = this.#recs.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      const post = this.#recs[mid]!
      if (post.seq === seq) return isControlRecord(post) ? undefined : post
      if (post.seq < seq) lo = mid + 1
      else hi = mid
    }
    return undefined
  }

  posts(): readonly BoardPostRecord[] {
    return postsFromMessages(this.#recs)
  }

  published(events: BoardEventsLog): readonly BoardRecord[] {
    if (this.#visible?.head !== this.#headSeq || this.#visible.event !== events.eventHead) {
      const rows = this.#recs.filter((r) => isControlRecord(r) || events.isPublished(r))
      this.#visible = { head: this.#headSeq, event: events.eventHead, rows }
    }
    return this.#visible.rows
  }

  async runSerialized<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.#lock.then(task, task)
    this.#lock = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  #ensureWritable(): void {
    if (this.#ro) throw new Error('read-only board log')
    this.#checkW?.()
    this.#lease?.assertHeld()
  }

  #persistFloor(floor = this.#resFloor): void {
    writeSeqFloorState(this.#dir, floor, [...this.#skipped], this.#comFloor)
  }

  syncCommittedFloor(): void {
    if (!this.#dirty) return
    this.#ensureWritable()
    this.#persistFloor()
    this.#dirty = false
  }

  #reserveNextSeq(): number {
    this.#ensureWritable()
    this.syncCommittedFloor()
    if (this.#resFloor > this.#comFloor && !(this.#openGaps().length > 0 && this.#hasChannel())) {
      for (let s = this.#comFloor + 1; s <= this.#resFloor; s += 1) this.#skipped.add(s)
    }
    const seq = Math.max(this.#headSeq, this.#resFloor, this.#comFloor) + 1
    this.#persistFloor(seq)
    this.#resFloor = seq
    return seq
  }

  #markCommitted(seq: number): void {
    this.#comFloor = Math.max(this.#comFloor, seq)
    this.#dirty = true
    this.#persistFloor()
    this.#dirty = false
  }

  appendPost(
    entry: {
      readonly agent: string
      readonly route: NonNullable<BoardPostRecord['route']>
      readonly text: string
      readonly channel: string
      readonly request_id?: string
      readonly request_hash?: string
      readonly kind?: BoardPostRecord['kind']
      readonly task_id?: string
      readonly thread_id?: string
      readonly assign_ver?: number
      readonly directed_brief?: true
    },
    onDurable?: (record: BoardPostRecord) => void,
  ): BoardPostRecord {
    const seq = this.#reserveNextSeq()
    const record: BoardPostRecord = {
      seq,
      agent: entry.agent,
      text: entry.text,
      route: entry.route,
      time: nowIso(),
      ...(entry.channel !== 'main' ? { channel: entry.channel } : {}),
      ...(entry.request_id !== undefined ? { broadcast: true as const } : {}),
      ...copyDefined(entry, [
        'request_id',
        'request_hash',
        'kind',
        'task_id',
        'thread_id',
        'assign_ver',
        'directed_brief',
      ]),
    }
    appendJsonLine(this.boardFile, record)
    this.#recs.push(record)
    this.#headSeq = seq
    onDurable?.(record)
    this.#markCommitted(seq)
    return record
  }

  appendControl(entry: {
    readonly agent: string
    readonly control: BoardControlOperation
  }): BoardControlRecord {
    const seq = this.#reserveNextSeq()
    const record: BoardControlRecord = {
      seq,
      agent: entry.agent.toLowerCase(),
      time: nowIso(),
      control: entry.control,
    }
    appendJsonLine(this.boardFile, record)
    this.#recs.push(record)
    this.#headSeq = seq
    this.#markCommitted(seq)
    return record
  }
}
