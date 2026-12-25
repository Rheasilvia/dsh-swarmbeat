import type { Board } from '@host/board'
import {
  deriveMemberState,
  isMemberStarting,
  isMemberWakeBlocked,
  type DecoratedBoardMessage,
  type SwarmMemberRecord,
} from '@shared'

export interface WakeHandoffRecord {
  readonly deliveryId: string
  readonly recipient: string
  readonly roundEpoch: number
  readonly originTurn: number | null
  readonly originTurnClosed: boolean
  readonly mentionsOnly: boolean
  readonly seqs: readonly number[]
  readonly state: 'queued' | 'claimed'
  readonly claimedTurn?: number
}

export class WakeHandoffTracker {
  readonly #entries = new Map<string, WakeHandoffRecord>()

  recordQueued(input: Omit<WakeHandoffRecord, 'originTurnClosed' | 'state' | 'claimedTurn'>): void {
    if (!input.seqs.length) return
    this.#entries.set(input.deliveryId, {
      ...input,
      recipient: input.recipient.toLowerCase(),
      originTurnClosed: false,
      state: 'queued',
    })
  }

  take(recipient: string, id: string): WakeHandoffRecord | null {
    const e = this.#entries.get(id)
    if (!e || e.recipient !== recipient.toLowerCase()) return null
    this.#entries.delete(id)
    return e
  }

  clearAll(): void {
    this.#entries.clear()
  }

  excludedSeqsForTurn(recipient: string, epoch: number, turn: number | null): ReadonlySet<number> {
    const key = recipient.toLowerCase()
    const out = new Set<number>()
    for (const e of this.#entries.values()) {
      if (
        e.recipient === key &&
        e.roundEpoch === epoch &&
        e.state === 'queued' &&
        !e.originTurnClosed &&
        (turn === null || e.originTurn === null || e.originTurn === turn)
      ) {
        for (const seq of e.seqs) out.add(seq)
      }
    }
    return out
  }

  dispatch(
    name: string,
    epoch: number,
    kind: 'claimed' | 'discarded' | 'idle' | 'turn_end',
    deliveryId: string | undefined,
    detail: number | boolean | undefined,
    recover: (lost: readonly WakeHandoffRecord[], reason: string, reschedule: boolean) => void,
  ): void {
    const key = name.toLowerCase()
    const drop = (pred: (e: WakeHandoffRecord) => boolean): WakeHandoffRecord[] => {
      const out: WakeHandoffRecord[] = []
      for (const [id, e] of this.#entries) {
        if (pred(e)) {
          this.#entries.delete(id)
          out.push(e)
        }
      }
      return out
    }
    if (kind === 'claimed') {
      const e = deliveryId !== undefined ? this.#entries.get(deliveryId) : undefined
      if (e && e.recipient === key && typeof detail === 'number') {
        this.#entries.set(deliveryId!, { ...e, state: 'claimed', claimedTurn: detail })
      }
    } else if (kind === 'discarded') {
      const e = deliveryId !== undefined ? this.take(key, deliveryId) : null
      if (e) recover([e], 'handoff_discarded', detail === true)
    } else if (kind === 'idle') {
      recover(
        drop((e) => e.recipient === key && e.roundEpoch === epoch),
        'handoff_lost',
        true,
      )
    } else {
      const turn = typeof detail === 'number' ? detail : undefined
      for (const [id, e] of this.#entries) {
        if (
          e.recipient === key &&
          !e.originTurnClosed &&
          (e.originTurn === null || turn === undefined || e.originTurn === turn)
        ) {
          this.#entries.set(id, { ...e, originTurnClosed: true })
        }
      }
      if (detail === true) {
        recover(
          drop((e) => e.recipient === key && e.roundEpoch === epoch),
          'turn_aborted',
          false,
        )
      } else if (turn !== undefined) {
        recover(
          drop((e) => e.recipient === key && e.state === 'claimed' && e.claimedTurn === turn),
          'handoff_unadmitted',
          true,
        )
      }
    }
  }
}

export function recoverLostWakeHandoffs(
  board: Board,
  closed: boolean,
  tracksAdmission: boolean,
  name: string,
  lost: readonly WakeHandoffRecord[],
  reason: string,
  reschedule: boolean,
  unreadFor: (
    member: SwarmMemberRecord,
    afterSeq: number,
    options?: { readonly mentionsOnly?: boolean },
  ) => readonly DecoratedBoardMessage[],
  scheduleWake: (
    name: string,
    context: { readonly reason: string; readonly triggerSeq: number | null },
  ) => void,
): void {
  if (!lost.length) return
  const m = board.member(name)
  const round = board.currentRoundStartSeq()
  const seqs = [...new Set(lost.flatMap((e) => e.seqs))]
  if (tracksAdmission) {
    for (const seq of seqs) {
      if (m && !board.isUnread(seq, name, m.last_read_seq)) continue
      board.recordDeliveryOutcome({
        seq,
        recipient: name,
        status: 'failed',
        path: 'wake',
        reason,
        roundStartSeq: round,
      })
    }
  }
  if (
    !reschedule ||
    closed ||
    !m ||
    isMemberWakeBlocked(m, board.finished) ||
    m.paused ||
    m.phase === 'failed'
  )
    return
  const mentionsOnly = lost.every((e) => e.mentionsOnly)
  const unread = unreadFor(m, Math.max(m.last_read_seq, 0), { mentionsOnly }).filter((p) =>
    seqs.includes(p.seq),
  )
  if (!unread.length) return
  if (deriveMemberState(m) === 'working' && !isMemberStarting(m)) {
    board.transitionMember(name, {
      type: 'park',
      since: Math.max(m.last_read_seq, 0),
      mentionsOnly,
    })
  }
  scheduleWake(name, { reason: 'board_moved', triggerSeq: unread.at(-1)?.seq ?? null })
}
