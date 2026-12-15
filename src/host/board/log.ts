import type {
  BoardControlOperation,
  BoardControlRecord,
  BoardPostRecord,
  BoardRecord,
} from '@shared'
import { appendJsonLine, nowIso, readJsonLines } from './fs-store.ts'
import { isControlRecord, postsFromMessages } from './types.ts'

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

  private readonly recordsList: BoardRecord[]
  private headSeq: number
  private lock: Promise<void> = Promise.resolve()

  constructor(boardFile: string) {
    this.boardFile = boardFile
    this.recordsList = readJsonLines<BoardRecord>(boardFile)
    this.headSeq = this.recordsList.reduce(
      (max, record) => Math.max(max, Number(record.seq) || 0),
      0,
    )
  }

  get records(): readonly BoardRecord[] {
    return this.recordsList
  }

  get head(): number {
    return this.headSeq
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

  appendPost(entry: {
    readonly agent: string
    readonly text: string
    readonly channel: string
  }): BoardPostRecord {
    const seq = this.headSeq + 1
    const record: BoardPostRecord = {
      seq,
      agent: entry.agent,
      text: entry.text,
      time: nowIso(),
      ...(entry.channel !== 'main' ? { channel: entry.channel } : {}),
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
    const seq = this.headSeq + 1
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
