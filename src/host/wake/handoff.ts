import type { Board } from '@host/board'
import {
  deriveMemberState,
  isMemberStarting,
  isMemberWakeBlocked,
  isNarratorMember,
  listensToBoardActivity,
  type SwarmMemberRecord,
} from '@shared'
import { collectUnreadMessages } from './delivery.ts'
import { pendingNotifications, type WakePlan } from './planning.ts'
import type { BoardWake } from './types.ts'

interface WakeHandoffRecord {
  readonly deliveryId: string
  readonly admission: { confirmed: boolean }
  readonly member: SwarmMemberRecord
  readonly before: SwarmMemberRecord
  readonly roundEpoch: number
  readonly roundStartSeq: number
  readonly originTurn: number | null
  readonly originTurnClosed?: boolean
  readonly triggerSeqs: readonly number[]
  readonly seqs: readonly number[]
  readonly state: 'preparing' | 'queued' | 'claimed'
  readonly claimedTurn?: number
}

export class WakeHandoffTracker {
  readonly #entries = new Map<string, WakeHandoffRecord>()

  begin(input: Omit<WakeHandoffRecord, 'state'>): void {
    this.#entries.set(input.deliveryId, { ...input, state: 'preparing' })
  }

  queued(id: string, plan: WakePlan): void {
    const entry = this.#entries.get(id)
    if (!entry || entry.state !== 'preparing') return
    this.#entries.set(id, {
      ...entry,
      triggerSeqs: plan.triggerSeqs,
      seqs: plan.delivery.seqs,
      state: 'queued',
    })
  }

  get(recipient: string, id: string): WakeHandoffRecord | null {
    const entry = this.#entries.get(id)
    return entry?.member.name === recipient.toLowerCase() ? entry : null
  }

  take(recipient: string, id: string): WakeHandoffRecord | null {
    const entry = this.get(recipient, id)
    if (entry) this.#entries.delete(id)
    return entry
  }

  get pending(): boolean {
    return this.#entries.size > 0
  }

  clearAll(): void {
    this.#entries.clear()
  }

  invalidate(board: Board): void {
    for (const [id, entry] of this.#entries) {
      const { member, before } = entry
      if (
        board.member(member.name) !== member ||
        isMemberWakeBlocked(member, board.finished) ||
        member.paused ||
        member.phase === 'failed' ||
        deriveMemberState(member) === 'stopped' ||
        member.dsh_session_id !== before.dsh_session_id ||
        member.conversation_id !== before.conversation_id
      ) {
        this.#entries.delete(id)
      } else if (entry.roundEpoch !== board.roundEpoch) {
        if (board.finished && isNarratorMember(member)) {
          this.#entries.set(id, { ...entry, roundEpoch: board.roundEpoch })
        } else {
          this.#entries.delete(id)
        }
      }
    }
  }

  preparing(member: SwarmMemberRecord): boolean {
    for (const entry of this.#entries.values()) {
      if (entry.member === member && entry.state === 'preparing') return true
    }
    return false
  }

  excludedSeqs(
    member: SwarmMemberRecord,
    options: { readonly exceptId?: string; readonly guardTurn?: number | null } = {},
  ): ReadonlySet<number> {
    const out = new Set<number>()
    for (const entry of this.#entries.values()) {
      if (entry.member !== member || entry.deliveryId === options.exceptId) continue
      if (
        options.guardTurn !== undefined &&
        (entry.originTurnClosed ||
          entry.state === 'claimed' ||
          (entry.originTurn !== null &&
            options.guardTurn !== null &&
            entry.originTurn !== options.guardTurn))
      )
        continue
      for (const seq of entry.seqs) out.add(seq)
    }
    return out
  }

  dispatch(
    name: string,
    kind: 'claimed' | 'discarded' | 'idle' | 'turn_end',
    deliveryId: string | undefined,
    detail: number | boolean | undefined,
    recover: (lost: readonly WakeHandoffRecord[], reason: string, reschedule: boolean) => void,
  ): void {
    if (kind === 'claimed' || kind === 'discarded') {
      const entry = deliveryId && this.get(name, deliveryId)
      if (!entry) return
      if (kind === 'claimed' && typeof detail === 'number') {
        this.#entries.set(entry.deliveryId, { ...entry, state: 'claimed', claimedTurn: detail })
      } else if (kind === 'discarded') {
        this.#entries.delete(entry.deliveryId)
        recover([entry], 'handoff_discarded', detail === true)
      }
      return
    }
    const lost: WakeHandoffRecord[] = []
    for (const [id, entry] of this.#entries) {
      if (entry.member.name !== name.toLowerCase()) continue
      if (
        kind === 'turn_end' &&
        detail !== true &&
        (entry.state !== 'claimed' || entry.claimedTurn !== detail)
      ) {
        if (entry.originTurn === null || detail === undefined || entry.originTurn === detail) {
          this.#entries.set(id, { ...entry, originTurnClosed: true })
        }
        continue
      }
      if (entry.state === 'preparing' && kind === 'idle') continue
      this.#entries.delete(id)
      lost.push(entry)
    }
    if (kind === 'idle') recover(lost, 'handoff_lost', true)
    else if (detail === true) recover(lost, 'turn_aborted', false)
    else recover(lost, 'handoff_unadmitted', true)
  }
}

export function recoverLostWakeHandoffs(
  board: Board,
  lost: readonly WakeHandoffRecord[],
  reason: string,
  reschedule: boolean,
  excluded: ReadonlySet<number>,
  scheduleWake: (name: string, request: BoardWake) => void,
): void {
  const oldest = lost[0]
  if (!oldest) return
  const { member, before, roundStartSeq } = oldest
  const { name } = member
  if (board.member(name) !== member || roundStartSeq !== board.currentRoundStartSeq()) return
  const candidates = new Set(lost.flatMap((entry) => entry.triggerSeqs))
  const pending = pendingNotifications(
    board,
    member,
    collectUnreadMessages(
      board,
      deriveMemberState(before) === 'stopped' ? before : member,
      member.last_read_seq,
      { mentionsOnly: !listensToBoardActivity(before) },
    ).filter((post) => candidates.has(post.seq)),
    excluded,
  )
  for (const { seq } of pending) {
    board.recordDeliveryOutcome({
      seq,
      recipient: name,
      status: 'failed',
      path: 'wake',
      reason,
      roundStartSeq,
    })
  }
  if (
    !reschedule ||
    !candidates.size ||
    isMemberWakeBlocked(member, board.finished) ||
    member.paused ||
    member.phase === 'failed' ||
    isMemberStarting(member)
  )
    return
  if (deriveMemberState(member) === 'working' && excluded.size === 0) {
    if (deriveMemberState(before) === 'stopped') {
      board.transitionMember(name, { type: 'stop', waitSince: before.wait_since })
    } else {
      board.transitionMember(name, {
        type: 'park',
        since: member.last_read_seq,
        mentionsOnly: !listensToBoardActivity(before),
      })
    }
  }
  if (pending.length)
    scheduleWake(name, {
      reason: 'board_moved',
      triggerSeqs: pending.map((post) => post.seq),
    })
}
