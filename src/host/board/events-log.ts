import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BoardEventCutPhase, BoardEventRecord } from '@shared'
import { nowIso } from './fs-store.ts'

export const EVENTS_CHECKPOINT_INTERVAL = 250

export interface AppendBoardEventInput {
  readonly boardSeq: number
  readonly cutPhase: BoardEventCutPhase
  readonly actor: string
  readonly type: string
  readonly objectId?: string
  readonly data: Readonly<Record<string, unknown>>
  readonly checkpoint?: Readonly<Record<string, unknown>>
}

export interface BoardEventsPage {
  readonly events: readonly BoardEventRecord[]
  readonly eventHead: number
  readonly hasMore: boolean
  readonly nextAfterEventSeq: number
  readonly incomplete: boolean
}

export class BoardEventsLog {
  readonly filePath: string
  private readonly ro: boolean
  private readonly checkW: (() => void) | undefined
  private readonly recs: BoardEventRecord[] = []
  private headSeq = 0
  private inc = false

  constructor(
    dir: string,
    options: { readonly readOnly?: boolean; readonly assertWritable?: () => void } = {},
  ) {
    this.filePath = join(dir, 'events.jsonl')
    this.ro = options.readOnly === true
    this.checkW = options.assertWritable
    this.load()
  }

  private load(): void {
    if (!existsSync(this.filePath)) return
    const raw = readFileSync(this.filePath, 'utf8')
    const lines = raw.split(/\r?\n/u)
    for (const line of lines) {
      const trimmed = line.trim()
      if (trimmed.length === 0) continue
      try {
        const parsed = JSON.parse(trimmed) as BoardEventRecord
        if (typeof parsed.event_seq === 'number' && Number.isSafeInteger(parsed.event_seq)) {
          this.recs.push(parsed)
          if (parsed.event_seq > this.headSeq) this.headSeq = parsed.event_seq
        } else {
          this.inc = true
        }
      } catch {
        this.inc = true
      }
    }
  }

  get eventHead(): number {
    return this.headSeq
  }

  get incomplete(): boolean {
    return this.inc
  }

  all(): readonly BoardEventRecord[] {
    return this.recs
  }

  append(input: AppendBoardEventInput): BoardEventRecord {
    const nextSeq = this.headSeq + 1
    return this.appendPrepared(
      {
        event_seq: nextSeq,
        board_seq: input.boardSeq,
        cut_phase: input.cutPhase,
        time: nowIso(),
        actor: input.actor,
        type: input.type,
        ...(input.objectId !== undefined ? { object_id: input.objectId } : {}),
        data: input.data,
      },
      input.checkpoint,
    )
  }

  appendPrepared(
    base: BoardEventRecord,
    checkpoint?: Readonly<Record<string, unknown>>,
  ): BoardEventRecord {
    if (this.ro) throw new Error('read-only board')
    this.checkW?.()
    const nextSeq = this.headSeq + 1
    if (base.event_seq !== nextSeq) {
      throw new Error(
        `event_seq mismatch: expected ${String(nextSeq)}, got ${String(base.event_seq)}`,
      )
    }
    const includeCheckpoint =
      checkpoint !== undefined && (nextSeq === 1 || nextSeq % EVENTS_CHECKPOINT_INTERVAL === 0)
    const entry: BoardEventRecord = {
      ...base,
      ...(includeCheckpoint ? { checkpoint } : {}),
    }
    appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8')
    this.recs.push(entry)
    this.headSeq = nextSeq
    return entry
  }

  page(
    options: {
      readonly afterEventSeq?: number
      readonly beforeBoardSeq?: number
      readonly includeBetweenPosts?: boolean
      readonly limit?: number
      readonly includeCheckpoint?: boolean
    } = {},
  ): BoardEventsPage {
    const after = Math.max(0, Math.trunc(options.afterEventSeq ?? 0))
    const limit = Math.max(1, Math.min(2000, Math.trunc(options.limit ?? 500)))
    const includeBetween = options.includeBetweenPosts === true
    let endIdx = this.recs.length
    if (options.beforeBoardSeq !== undefined && Number.isFinite(options.beforeBoardSeq)) {
      const target = Math.trunc(options.beforeBoardSeq)
      const firstAfter = this.recs.findIndex(
        (rec) =>
          rec.board_seq > target ||
          (rec.board_seq === target && !includeBetween && rec.cut_phase === 'between_posts'),
      )
      if (firstAfter >= 0) endIdx = firstAfter
    }
    let startIdx = 0
    if (options.includeCheckpoint && (after > 0 || options.beforeBoardSeq !== undefined)) {
      for (let i = endIdx - 1; i >= 0; i -= 1) {
        const rec = this.recs[i]!
        if ((after === 0 || rec.event_seq <= after) && rec.checkpoint !== undefined) {
          startIdx = i
          break
        }
      }
    } else if (after > 0) {
      startIdx = this.recs.findIndex((rec) => rec.event_seq > after)
      if (startIdx < 0) startIdx = endIdx
    }
    const boundedEnd = Math.min(endIdx, startIdx + limit)
    const slice = this.recs.slice(startIdx, boundedEnd)
    const last = slice[slice.length - 1]
    const cutTruncated = boundedEnd < endIdx
    const hasMore =
      options.beforeBoardSeq !== undefined ? cutTruncated : boundedEnd < this.recs.length
    return {
      events: slice,
      eventHead: this.headSeq,
      hasMore,
      nextAfterEventSeq: last !== undefined ? last.event_seq : after,
      incomplete: this.inc || cutTruncated,
    }
  }
}
