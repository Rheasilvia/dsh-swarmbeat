import { join } from 'node:path'
import type {
  DeliveryOutcomeStatus,
  BoardPostRecord,
  PostDeliveryDetail,
  RecipientDeliveryReceipt,
  RouteTarget,
  RecipientReadStatus,
  SwarmMemberRecord,
} from '@shared'
import { appendJsonLine, nowIso, readJsonLines } from '@host/persistence'
import type { BoardOptions, MutableMemberRecord, RecordDeliveryInput } from '../types.ts'

interface ReceiptTargetsEvent {
  readonly type: 'targets'
  readonly late?: readonly string[]
  readonly seq: number
  readonly agent: string
  readonly resolved: readonly string[]
  readonly unresolved: readonly string[]
  readonly warnings: readonly string[]
  readonly round_start_seq: number
  readonly time: string
}

interface ReceiptOutcomeEvent extends Omit<RecordDeliveryInput, 'roundStartSeq'> {
  readonly type: 'outcome'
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
  readonly type: 'pending' | 'dispatched' | 'notified'
  readonly seq: number
  readonly round_start_seq: number
  readonly time: string
}

interface ReceiptOmittedEvent {
  readonly type: 'omitted'
  readonly seq: number
  readonly recipient: string
  readonly round_start_seq: number
  readonly time: string
}

type ReceiptEvent =
  | ReceiptTargetsEvent
  | ReceiptOutcomeEvent
  | ReceiptWarningsEvent
  | ReceiptBroadcastEvent
  | ReceiptOmittedEvent
  | {
      readonly type: 'read'
      readonly seq: number
      readonly recipient: string
      readonly via?: 'tool' | 'park_guard'
    }

interface MutableTargetState {
  readonly late: Set<string>
  readonly seq: number
  readonly agent: string
  readonly resolved: readonly string[]
  readonly unresolved: readonly string[]
  warnings: string[]
  readonly roundStartSeq: number
  readonly outcomes: Map<string, ReceiptOutcomeEvent>
}

const RECEIPT_TYPES = new Set(
  'targets outcome warnings pending dispatched notified read omitted'.split(' '),
)
const OUTCOME_RANK: Readonly<Record<DeliveryOutcomeStatus, number>> = {
  unknown: 0,
  unknown_target: 1,
  queued: 2,
  failed: 3,
  suppressed: 3,
  admitted: 4,
}

function readReceiptEvents(filePath: string): ReceiptEvent[] {
  const events: ReceiptEvent[] = []
  for (const line of readJsonLines(filePath)) {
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
  readonly #readOnly: boolean
  readonly #onChange: (() => void) | undefined
  readonly #targets = new Map<number, MutableTargetState>()
  readonly #read = new Map<number, Set<string>>()
  readonly #omitted = new Map<number, Set<string>>()
  readonly #broadcast = {
    pending: new Set<number>(),
    dispatched: new Set<number>(),
    notified: new Set<number>(),
  }
  readonly #recovered: Set<number>
  roundStart = 0

  constructor(
    dir: string,
    options: { readonly readOnly?: boolean; readonly onChange?: () => void } = {},
  ) {
    this.filePath = join(dir, 'receipts.jsonl')
    this.#readOnly = options.readOnly === true
    this.#onChange = options.onChange
    for (const event of readReceiptEvents(this.filePath)) {
      this.#applyEvent(event)
    }
    this.#recovered = new Set(this.#broadcast.notified)
    for (const { outcomes } of this.#targets.values()) {
      for (const [name, pending] of outcomes) {
        if (pending.status === 'queued' && pending.delivery_id) {
          outcomes.set(name, { ...pending, status: 'unknown', reason: 'admission_unconfirmed' })
        }
      }
    }
  }

  #applyEvent(event: ReceiptEvent, onChange?: () => void): void {
    if (event.type === 'read') {
      const key = event.recipient.toLowerCase()
      this.#targets.get(event.seq)?.late.delete(event.recipient)
      this.#omitted.get(event.seq)?.delete(key)
      const recipients = this.#read.get(event.seq) ?? new Set<string>()
      recipients.add(event.recipient)
      this.#read.set(event.seq, recipients)
      onChange?.()
      return
    }
    if (event.type === 'omitted') {
      const key = event.recipient.toLowerCase()
      if (this.#read.get(event.seq)?.has(event.recipient)) return
      const set = this.#omitted.get(event.seq) ?? new Set<string>()
      set.add(key)
      this.#omitted.set(event.seq, set)
      onChange?.()
      return
    }
    if (event.type === 'pending' || event.type === 'dispatched' || event.type === 'notified') {
      this.#broadcast[event.type].add(event.seq)
      return
    }
    if (event.type === 'targets') {
      if (!this.#targets.has(event.seq)) {
        this.#targets.set(event.seq, {
          seq: event.seq,
          late: new Set(
            Array.isArray(event.late)
              ? event.late.filter((name: unknown): name is string => typeof name === 'string')
              : [],
          ),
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
    const target = this.#targets.get(event.seq)
    if (!target) return
    if (event.type === 'warnings') {
      target.warnings = [...new Set([...target.warnings, ...event.warnings])]
      return
    }
    if (event.type !== 'outcome') return
    if (event.round_start_seq < target.roundStartSeq) return
    const key = event.recipient.toLowerCase()
    const prev = target.outcomes.get(key)
    const retryQueued =
      prev?.status === 'failed' && event.status === 'queued' && event.path === 'wake'
    if (
      prev !== undefined &&
      !retryQueued &&
      OUTCOME_RANK[event.status] < OUTCOME_RANK[prev.status]
    ) {
      return
    }
    if (prev?.status === 'admitted' && event.path === 'in_turn') return
    target.outcomes.set(key, event)
    if (this.#broadcast.dispatched.has(event.seq)) onChange?.()
  }

  #append(event: ReceiptEvent) {
    if (this.#readOnly) return
    appendJsonLine(this.filePath, event)
    this.#applyEvent(event, this.#onChange)
  }

  recordTargets({
    roundStartSeq,
    ...target
  }: Omit<ReceiptTargetsEvent, 'type' | 'time' | 'round_start_seq'> & {
    readonly roundStartSeq: number
  }): void {
    this.#append({ ...target, type: 'targets', round_start_seq: roundStartSeq, time: nowIso() })
  }

  recordOutcome({
    roundStartSeq,
    ...outcome
  }: RecordDeliveryInput & {
    readonly roundStartSeq: number
  }): void {
    const target = this.#targets.get(outcome.seq)
    if (
      outcome.path === 'in_turn' &&
      target?.outcomes.get(outcome.recipient)?.status === 'admitted'
    )
      return
    if (target && roundStartSeq >= target.roundStartSeq)
      this.#append({ ...outcome, type: 'outcome', round_start_seq: roundStartSeq, time: nowIso() })
  }

  appendWarnings(seq: number, warnings: readonly string[]): void {
    if (warnings.length && this.#targets.has(seq))
      this.#append({ type: 'warnings', seq, warnings: [...new Set(warnings)], time: nowIso() })
  }

  #markBroadcast(type: ReceiptBroadcastEvent['type'], seq: number, round_start_seq: number) {
    if (!this.#broadcast[type].has(seq))
      this.#append({ type, seq, round_start_seq, time: nowIso() })
  }

  markPendingBroadcast(seq: number, roundStartSeq: number): void {
    this.#markBroadcast('pending', seq, roundStartSeq)
  }

  isPendingBroadcast({ seq, broadcast }: BoardPostRecord): boolean {
    if (this.#broadcast.notified.has(seq)) return false
    if (!broadcast) return this.#broadcast.pending.has(seq) && !this.#broadcast.dispatched.has(seq)
    const target = this.#targets.get(seq)
    return (
      !target?.resolved.length ||
      !target.resolved.every((name) => target.outcomes.get(name)?.status === 'admitted')
    )
  }

  blocksDelivery(seq: number, name: string): boolean {
    const reason = this.#targets.get(seq)?.outcomes.get(name)?.reason
    return reason === 'admission_unconfirmed' || reason === 'monitor_inactive'
  }

  pendingWakes(seq: number) {
    if (!this.#recovered.delete(seq)) return []
    const target = this.#targets.get(seq)
    return (
      target?.resolved.filter((name) => {
        const o = target.outcomes.get(name)
        return o?.path === 'wake' && o.status === 'queued'
      }) ?? []
    )
  }

  dispatch(post: BoardPostRecord, round: number, notify: () => void) {
    const { seq } = post
    this.#markBroadcast('dispatched', seq, round)
    this.#broadcast.notified.add(seq)
    try {
      notify()
    } catch (error) {
      this.#broadcast.notified.delete(seq)
      throw error
    }
    if (post.broadcast)
      this.#append({ type: 'notified', seq, round_start_seq: round, time: nowIso() })
  }

  hasDeferredRead(seq: number, name: string): boolean {
    return seq > this.roundStart && this.#targets.get(seq)?.late.has(name) === true
  }

  markOmitted(seq: number, recipient: string, roundStartSeq: number): void {
    const key = recipient.toLowerCase()
    if (
      seq <= this.roundStart ||
      this.#read.get(seq)?.has(recipient) ||
      this.#omitted.get(seq)?.has(key)
    ) {
      return
    }
    this.#append({
      type: 'omitted',
      seq,
      recipient,
      round_start_seq: roundStartSeq,
      time: nowIso(),
    })
  }

  isOmitted(seq: number, recipient: string): boolean {
    return seq > this.roundStart && this.#omitted.get(seq)?.has(recipient.toLowerCase()) === true
  }

  isUnread(seq: number, recipient: string, cursor: number): boolean {
    if (seq <= this.roundStart) return false
    return seq <= cursor
      ? this.hasDeferredRead(seq, recipient) || this.isOmitted(seq, recipient)
      : !this.#read.get(seq)?.has(recipient)
  }

  acknowledgeRead(seq: number, recipient: string, cursor: number, via?: 'tool' | 'park_guard') {
    if (
      via
        ? !this.isUnread(seq, recipient, cursor)
        : !this.hasDeferredRead(seq, recipient) && !this.isOmitted(seq, recipient)
    ) {
      return
    }
    this.#append({ type: 'read', seq, recipient, ...(via && { via }) })
  }

  hasTargetsFor(seq: number): boolean {
    return this.#targets.has(seq)
  }

  getResolvedTargets(seq: number): readonly string[] | null {
    return this.#targets.get(seq)?.resolved ?? null
  }

  getWarnings(seq: number): readonly string[] {
    return this.#targets.get(seq)?.warnings ?? []
  }

  getDetail(
    seq: number,
    membersMap: ReadonlyMap<string, MutableMemberRecord | SwarmMemberRecord>,
    route: BoardPostRecord['route'],
    canDeliver?: BoardOptions['canDeliverMonitorAlert'],
  ): PostDeliveryDetail {
    const target = this.#targets.get(seq)
    const audience: readonly Pick<RouteTarget, 'member' | 'suppressed'>[] | undefined =
      route?.targets ?? target?.resolved.map((member) => ({ member }))
    if (!audience) {
      return { seq, legacy: true, unresolved: [], recipients: [], warnings: [] }
    }
    const recipients: RecipientDeliveryReceipt[] = audience.map(({ member: name, suppressed }) => {
      const outcome = target?.outcomes.get(name)
      const member = membersMap.get(name)
      const expired =
        route?.targets[0]?.authority === 'monitor' &&
        outcome?.status === 'queued' &&
        !outcome.delivery_id &&
        member &&
        canDeliver?.(seq, member) === false
      const reason = expired ? 'stall_resolved' : outcome ? outcome.reason : suppressed
      const readStatus: RecipientReadStatus =
        member === undefined || member.killed
          ? 'unknown'
          : this.#read.get(seq)?.has(name) ||
              (member.last_read_seq >= seq && !target?.late.has(name) && !this.isOmitted(seq, name))
            ? 'read'
            : 'unread'
      return {
        recipient: name,
        status: expired
          ? 'suppressed'
          : (outcome?.status ?? (suppressed ? 'suppressed' : 'unknown')),
        read_status: readStatus,
        ...(outcome?.path !== undefined ? { path: outcome.path } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(outcome?.time !== undefined ? { updated_at: outcome.time } : {}),
      }
    })
    return {
      seq,
      legacy: false,
      unresolved: target?.unresolved ?? [],
      recipients,
      warnings: target?.warnings ?? [],
    }
  }
}
