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
import { readSeqFloor, writeSeqFloor, type BoardWriterLease } from './writer-lock.ts'

export interface BoardLogDiagnostics {
  readonly incompleteHistory: boolean
  readonly hasUnterminatedTail: boolean
  readonly corruptSegments: readonly BoardLogCorruptSegment[]
  readonly channelHistoryUncertain: boolean
  readonly reservedFloor: number
  readonly unusedReservedCount: number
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

  private readonly dir: string
  private readonly readOnly: boolean
  private readonly writerLease: BoardWriterLease | null
  private readonly recordsList: BoardRecord[]
  private headSeq: number
  private reservedFloorValue: number
  private lock: Promise<void> = Promise.resolve()

  constructor(
    boardFile: string,
    options: { readonly readOnly?: boolean; readonly writerLease?: BoardWriterLease | null } = {},
  ) {
    this.boardFile = boardFile
    this.dir = dirname(boardFile)
    this.readOnly = options.readOnly === true
    this.writerLease = options.writerLease ?? null
    const parsed = parseBoardLogFile(boardFile)
    this.recordsList = parsed.records
    this.headSeq = parsed.headSeq
    this.corruptSegments = parsed.corruptSegments
    this.hasUnterminatedTail = parsed.hasUnterminatedTail
    const diskFloor = readSeqFloor(this.dir)
    this.reservedFloorValue = Math.max(this.headSeq, diskFloor)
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

  diagnostics(): BoardLogDiagnostics {
    const hasControlOrChannel = this.recordsList.some(
      (record) =>
        isControlRecord(record) || (record.channel !== undefined && record.channel !== 'main'),
    )
    const incompleteHistory = this.corruptSegments.length > 0
    return {
      incompleteHistory,
      hasUnterminatedTail: this.hasUnterminatedTail,
      corruptSegments: this.corruptSegments,
      channelHistoryUncertain: incompleteHistory && hasControlOrChannel,
      reservedFloor: this.reservedFloorValue,
      unusedReservedCount: Math.max(0, this.reservedFloorValue - this.headSeq),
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

  private reserveNextSeq(): number {
    if (this.readOnly) {
      throw new Error('cannot append to a read-only board log')
    }
    this.writerLease?.assertHeld()
    const seq = Math.max(this.headSeq, this.reservedFloorValue) + 1
    writeSeqFloor(this.dir, seq)
    this.reservedFloorValue = seq
    return seq
  }

  appendPost(entry: {
    readonly agent: string
    readonly text: string
    readonly channel: string
    readonly request_id?: string
    readonly request_hash?: string
    readonly kind?: BoardPostRecord['kind']
    readonly task_id?: string
    readonly thread_id?: string
  }): BoardPostRecord {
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
    return record
  }
}
