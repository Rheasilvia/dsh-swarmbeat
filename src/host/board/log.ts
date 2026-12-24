import { dirname } from 'node:path'
import type {
  BoardControlOperation,
  BoardControlRecord,
  BoardPostRecord,
  BoardRecord,
} from '@shared'
import { appendJsonLine, nowIso } from './fs-store.ts'
import { parseBoardLogFile, type BoardLogCorruptSegment } from './log-parser.ts'
import { isControlRecord, postsFromMessages } from './types.ts'
import { readSeqFloorState, writeSeqFloorState, type BoardWriterLease } from './writer-lock.ts'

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
  readonly pendingBroadcasts = new Set<number>()

  private readonly dir: string
  private readonly readOnly: boolean
  private readonly writerLease: BoardWriterLease | null
  private readonly assertWritable: (() => void) | undefined
  private readonly recordsList: BoardRecord[]
  private readonly hasCorruptChannelHint: boolean
  private readonly legacyGapSeqs: number[]
  private readonly skippedReservedSeqs: Set<number>
  private readonly missingSeqsList: number[]
  private headSeq: number
  private reservedFloorValue: number
  private committedFloorValue: number
  private pendingFloorSync = false
  private lock: Promise<void> = Promise.resolve()

  constructor(
    boardFile: string,
    options: {
      readonly readOnly?: boolean
      readonly writerLease?: BoardWriterLease | null
      readonly assertWritable?: () => void
    } = {},
  ) {
    this.boardFile = boardFile
    this.dir = dirname(boardFile)
    this.readOnly = options.readOnly === true
    this.writerLease = options.writerLease ?? null
    this.assertWritable = options.assertWritable
    const parsed = parseBoardLogFile(boardFile)
    this.recordsList = parsed.records
    this.headSeq = parsed.headSeq
    this.corruptSegments = parsed.corruptSegments
    this.hasUnterminatedTail = parsed.hasUnterminatedTail
    this.hasCorruptChannelHint = parsed.hasCorruptChannelHint
    const floorState = readSeqFloorState(this.dir)
    this.reservedFloorValue = Math.max(this.headSeq, floorState.floor)
    this.committedFloorValue = Math.max(this.headSeq, floorState.committed)
    this.skippedReservedSeqs = new Set(floorState.skipped)
    const seen = new Set(this.recordsList.map((r) => r.seq))
    const missing: number[] = []
    for (let s = 1; s <= this.committedFloorValue; s += 1) {
      if (!seen.has(s) && !this.skippedReservedSeqs.has(s)) {
        missing.push(s)
      }
    }
    this.missingSeqsList = missing
    const legacyGaps: number[] = []
    if (!floorState.hasCommitted && floorState.floor > this.headSeq) {
      for (let s = this.headSeq + 1; s <= floorState.floor; s += 1) {
        if (!this.skippedReservedSeqs.has(s)) legacyGaps.push(s)
      }
    }
    this.legacyGapSeqs = legacyGaps
  }

  get firstMissingSeq(): number | null {
    return this.missingSeqsList[0] ?? null
  }

  get records(): readonly BoardRecord[] {
    return this.recordsList
  }

  get head(): number {
    return this.headSeq
  }

  get reservedFloor(): number {
    return this.reservedFloorValue
  }

  private hasControlOrChannel(): boolean {
    return (
      this.hasCorruptChannelHint ||
      this.recordsList.some(
        (record) =>
          isControlRecord(record) || (record.channel !== undefined && record.channel !== 'main'),
      )
    )
  }

  private unresolvedLegacyGaps(): number[] {
    return this.legacyGapSeqs.filter((s) => !this.skippedReservedSeqs.has(s))
  }

  diagnostics(): BoardLogDiagnostics {
    const hasChannel = this.hasControlOrChannel()
    const legacyGaps = this.unresolvedLegacyGaps()
    const uncertainLegacyChannel = legacyGaps.length > 0 && hasChannel
    const incompleteHistory =
      this.corruptSegments.length > 0 || this.missingSeqsList.length > 0 || uncertainLegacyChannel
    const hasMidLogCorruption =
      this.corruptSegments.length > (this.hasUnterminatedTail ? 1 : 0) ||
      this.missingSeqsList.length > 0 ||
      uncertainLegacyChannel
    const missingSeqs = uncertainLegacyChannel
      ? [...this.missingSeqsList, ...legacyGaps]
      : this.missingSeqsList
    return {
      incompleteHistory,
      hasUnterminatedTail: this.hasUnterminatedTail,
      corruptSegments: this.corruptSegments,
      channelHistoryUncertain: incompleteHistory && hasChannel,
      hasMidLogCorruption,
      reservedFloor: this.reservedFloorValue,
      unusedReservedCount: Math.max(0, this.reservedFloorValue - this.headSeq),
      missingSeqs,
    }
  }

  posts(): readonly BoardPostRecord[] {
    return postsFromMessages(this.recordsList)
  }

  lastPostOf(name: string): BoardPostRecord | null {
    return lastPostOfMember(this.recordsList, name)
  }

  async runSerialized<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.lock.then(task, task)
    this.lock = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private ensureWritable(): void {
    if (this.readOnly) throw new Error('read-only board log')
    this.assertWritable?.()
    this.writerLease?.assertHeld()
  }

  private persistFloor(floor = this.reservedFloorValue): void {
    writeSeqFloorState(this.dir, floor, [...this.skippedReservedSeqs], this.committedFloorValue)
  }

  syncCommittedFloor(): void {
    if (!this.pendingFloorSync) return
    this.ensureWritable()
    this.persistFloor()
    this.pendingFloorSync = false
  }

  private reserveNextSeq(): number {
    this.ensureWritable()
    this.syncCommittedFloor()
    if (
      this.reservedFloorValue > this.committedFloorValue &&
      !(this.unresolvedLegacyGaps().length > 0 && this.hasControlOrChannel())
    ) {
      for (let s = this.committedFloorValue + 1; s <= this.reservedFloorValue; s += 1) {
        this.skippedReservedSeqs.add(s)
      }
    }
    const seq = Math.max(this.headSeq, this.reservedFloorValue, this.committedFloorValue) + 1
    this.persistFloor(seq)
    this.reservedFloorValue = seq
    return seq
  }

  private markSeqCommitted(seq: number): void {
    this.committedFloorValue = Math.max(this.committedFloorValue, seq)
    this.pendingFloorSync = true
    this.persistFloor()
    this.pendingFloorSync = false
  }

  appendPost(
    entry: {
      readonly agent: string
      readonly text: string
      readonly channel: string
      readonly request_id?: string
      readonly request_hash?: string
      readonly kind?: BoardPostRecord['kind']
      readonly task_id?: string
      readonly thread_id?: string
    },
    onDurable?: (record: BoardPostRecord) => void,
  ): BoardPostRecord {
    const seq = this.reserveNextSeq()
    const record: BoardPostRecord = {
      seq,
      agent: entry.agent,
      text: entry.text,
      time: nowIso(),
      ...(entry.channel !== 'main' ? { channel: entry.channel } : {}),
      ...(entry.request_id !== undefined ? { request_id: entry.request_id } : {}),
      ...(entry.request_hash !== undefined ? { request_hash: entry.request_hash } : {}),
      ...(entry.kind !== undefined ? { kind: entry.kind } : {}),
      ...(entry.task_id !== undefined ? { task_id: entry.task_id } : {}),
      ...(entry.thread_id !== undefined ? { thread_id: entry.thread_id } : {}),
    }
    appendJsonLine(this.boardFile, record)
    this.recordsList.push(record)
    this.headSeq = seq
    onDurable?.(record)
    this.markSeqCommitted(seq)
    return record
  }

  appendControl(entry: {
    readonly agent: string
    readonly control: BoardControlOperation
  }): BoardControlRecord {
    const seq = this.reserveNextSeq()
    const record: BoardControlRecord = {
      seq,
      agent: entry.agent.toLowerCase(),
      time: nowIso(),
      control: entry.control,
    }
    appendJsonLine(this.boardFile, record)
    this.recordsList.push(record)
    this.headSeq = seq
    this.markSeqCommitted(seq)
    return record
  }
}
