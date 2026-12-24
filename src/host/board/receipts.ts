import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  DeliveryOutcomeStatus,
  PostDeliveryDetail,
  RecipientDeliveryReceipt,
  RecipientReadStatus,
  SwarmMemberRecord,
} from '@shared'
import { appendJsonLine, nowIso } from './fs-store.ts'
import type { MutableMemberRecord } from './types.ts'

interface ReceiptTargetsEvent {
  readonly type: 'targets'
  readonly seq: number
  readonly agent: string
  readonly resolved: readonly string[]
  readonly unresolved: readonly string[]
  readonly warnings: readonly string[]
  readonly round_start_seq: number
  readonly time: string
}

interface ReceiptOutcomeEvent {
  readonly type: 'outcome'
  readonly seq: number
  readonly recipient: string
  readonly status: DeliveryOutcomeStatus
  readonly path?: 'wake' | 'in_turn' | 'brief'
  readonly reason?: string
  readonly round_start_seq: number
  readonly time: string
}

interface ReceiptWarningsEvent {
  readonly type: 'warnings'
  readonly seq: number
  readonly warnings: readonly string[]
  readonly time: string
}

interface ReceiptBroadcastEvent {
  readonly type: 'pending' | 'dispatched'
  readonly seq: number
  readonly round_start_seq: number
  readonly time: string
}

type ReceiptEvent =
  ReceiptTargetsEvent | ReceiptOutcomeEvent | ReceiptWarningsEvent | ReceiptBroadcastEvent

interface MutableTargetState {
  readonly seq: number
  readonly agent: string
  readonly resolved: readonly string[]
  readonly unresolved: readonly string[]
  warnings: string[]
  readonly roundStartSeq: number
  readonly outcomes: Map<
    string,
    {
      status: DeliveryOutcomeStatus
      path?: 'wake' | 'in_turn' | 'brief'
      reason?: string
      updatedAt: string
      roundStartSeq: number
    }
  >
}

const RECEIPT_TYPES = new Set('targets outcome warnings pending dispatched'.split(' '))
const OUTCOME_RANK: Readonly<Record<DeliveryOutcomeStatus, number>> = {
  unknown: 0,
  unknown_target: 1,
  queued: 2,
  failed: 3,
  suppressed: 3,
  admitted: 4,
}

function readReceiptEvents(filePath: string): ReceiptEvent[] {
  if (!existsSync(filePath)) return []
  const raw = readFileSync(filePath, 'utf8')
  const events: ReceiptEvent[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue
      const obj = parsed as Record<string, unknown>
      if (typeof obj['seq'] !== 'number' || !RECEIPT_TYPES.has(String(obj['type']))) continue
      events.push(parsed as ReceiptEvent)
    } catch {
      continue
    }
  }
  return events
}

export class BoardReceiptStore {
  readonly filePath: string
  private readonly readOnly: boolean
  private readonly targets = new Map<number, MutableTargetState>()
  private readonly pending = new Set<number>()
  private readonly sent = new Set<number>()

  constructor(dir: string, options: { readonly readOnly?: boolean } = {}) {
    this.filePath = join(dir, 'receipts.jsonl')
    this.readOnly = options.readOnly === true
    for (const event of readReceiptEvents(this.filePath)) {
      this.applyEvent(event)
    }
  }

  private applyEvent(event: ReceiptEvent): void {
    if (event.type === 'pending' || event.type === 'dispatched') {
      ;(event.type === 'pending' ? this.pending : this.sent).add(event.seq)
      return
    }
    if (event.type === 'targets') {
      if (!this.targets.has(event.seq)) {
        this.targets.set(event.seq, {
          seq: event.seq,
          agent: event.agent,
          resolved: [...new Set(event.resolved.map((name) => name.toLowerCase()))],
          unresolved: [...new Set(event.unresolved)],
          warnings: [...event.warnings],
          roundStartSeq: event.round_start_seq,
          outcomes: new Map(),
        })
      }
      return
    }
    if (event.type === 'warnings') {
      const target = this.targets.get(event.seq)
      if (target === undefined) return
      target.warnings = [...new Set([...target.warnings, ...event.warnings])]
      return
    }
    if (event.type !== 'outcome') return
    const target = this.targets.get(event.seq)
    if (target === undefined) return
    if (event.round_start_seq < target.roundStartSeq) return
    const key = event.recipient.toLowerCase()
    const prev = target.outcomes.get(key)
    if (prev !== undefined && OUTCOME_RANK[event.status] < OUTCOME_RANK[prev.status]) return
    target.outcomes.set(key, {
      status: event.status,
      ...(event.path !== undefined ? { path: event.path } : {}),
      ...(event.reason !== undefined ? { reason: event.reason } : {}),
      updatedAt: event.time,
      roundStartSeq: event.round_start_seq,
    })
  }

  recordTargets(input: {
    readonly seq: number
    readonly agent: string
    readonly resolved: readonly string[]
    readonly unresolved: readonly string[]
    readonly warnings: readonly string[]
    readonly roundStartSeq: number
  }): void {
    if (this.readOnly) return
    const event: ReceiptTargetsEvent = {
      type: 'targets',
      seq: input.seq,
      agent: input.agent.toLowerCase(),
      resolved: [...new Set(input.resolved.map((name) => name.toLowerCase()))],
      unresolved: [...new Set(input.unresolved)],
      warnings: [...input.warnings],
      round_start_seq: input.roundStartSeq,
      time: nowIso(),
    }
    appendJsonLine(this.filePath, event)
    this.applyEvent(event)
  }

  recordOutcome(input: {
    readonly seq: number
    readonly recipient: string
    readonly status: DeliveryOutcomeStatus
    readonly path?: 'wake' | 'in_turn' | 'brief'
    readonly reason?: string
    readonly roundStartSeq: number
  }): void {
    if (this.readOnly) return
    const target = this.targets.get(input.seq)
    if (target === undefined) return
    if (input.roundStartSeq < target.roundStartSeq) return
    const event: ReceiptOutcomeEvent = {
      type: 'outcome',
      seq: input.seq,
      recipient: input.recipient.toLowerCase(),
      status: input.status,
      ...(input.path !== undefined ? { path: input.path } : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      round_start_seq: input.roundStartSeq,
      time: nowIso(),
    }
    appendJsonLine(this.filePath, event)
    this.applyEvent(event)
  }

  appendWarnings(seq: number, warnings: readonly string[]): void {
    if (this.readOnly || warnings.length === 0) return
    const target = this.targets.get(seq)
    if (target === undefined) return
    const event: ReceiptWarningsEvent = {
      type: 'warnings',
      seq,
      warnings: [...new Set(warnings)],
      time: nowIso(),
    }
    appendJsonLine(this.filePath, event)
    this.applyEvent(event)
  }

  private markBroadcast(type: 'pending' | 'dispatched', seq: number, roundStartSeq: number): void {
    if (this.readOnly || this.sent.has(seq) || (type === 'pending' && this.pending.has(seq))) return
    const event: ReceiptBroadcastEvent = {
      type,
      seq,
      round_start_seq: roundStartSeq,
      time: nowIso(),
    }
    appendJsonLine(this.filePath, event)
    this.applyEvent(event)
  }

  markPendingBroadcast(seq: number, roundStartSeq: number): void {
    this.markBroadcast('pending', seq, roundStartSeq)
  }

  markBroadcastDispatched(seq: number, roundStartSeq: number): void {
    this.markBroadcast('dispatched', seq, roundStartSeq)
  }

  isPendingBroadcast(seq: number): boolean {
    return this.pending.has(seq) && !this.sent.has(seq)
  }

  hasTargetsFor(seq: number): boolean {
    return this.targets.has(seq)
  }

  getResolvedTargets(seq: number): readonly string[] | null {
    const entry = this.targets.get(seq)
    return entry !== undefined ? entry.resolved : null
  }

  getWarnings(seq: number): readonly string[] {
    return this.targets.get(seq)?.warnings ?? []
  }

  getDetail(
    seq: number,
    membersMap: ReadonlyMap<string, MutableMemberRecord | SwarmMemberRecord>,
  ): PostDeliveryDetail {
    const target = this.targets.get(seq)
    if (target === undefined) {
      return { seq, legacy: true, unresolved: [], recipients: [], warnings: [] }
    }
    const recipients: RecipientDeliveryReceipt[] = target.resolved.map((name) => {
      const outcome = target.outcomes.get(name)
      const member = membersMap.get(name)
      const readStatus: RecipientReadStatus =
        member === undefined || member.killed
          ? 'unknown'
          : member.last_read_seq >= seq
            ? 'read'
            : 'unread'
      return {
        recipient: name,
        status: outcome?.status ?? 'unknown',
        read_status: readStatus,
        ...(outcome?.path !== undefined ? { path: outcome.path } : {}),
        ...(outcome?.reason !== undefined ? { reason: outcome.reason } : {}),
        ...(outcome?.updatedAt !== undefined ? { updated_at: outcome.updatedAt } : {}),
      }
    })
    return {
      seq,
      legacy: false,
      unresolved: target.unresolved,
      recipients,
      warnings: target.warnings,
    }
  }
}
