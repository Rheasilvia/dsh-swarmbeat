import { randomUUID } from 'node:crypto'
import type { Board } from '@host/board'
import {
  deriveMemberState,
  isMemberStarting,
  isMemberWakeBlocked,
  listensToBoardActivity,
  type SwarmMemberRecord,
} from '@shared'
import { collectUnreadMessages } from './delivery.ts'
import type { WakeHandoffTracker } from './handoff.ts'
import { planWake, type WakePlan } from './planning.ts'
import type {
  BoardWake,
  WakeDelivery,
  WakeEngineOptions,
  WakeLogger,
  WakeRequest,
} from './types.ts'

interface DispatchDeps {
  readonly board: Board
  readonly logger: WakeLogger
  readonly handoff: WakeHandoffTracker
  readonly onWake: WakeEngineOptions['onWake']
  readonly getCurrentTurn: WakeEngineOptions['getCurrentTurn']
  readonly tracksAdmission: boolean
  readonly scheduleWake: (name: string, request: BoardWake) => void
}

export function recordDelivery(
  board: Board,
  seqs: readonly number[],
  recipient: string,
  status: 'admitted' | 'queued' | 'failed',
  roundStartSeq: number,
  reason?: string,
  deliveryId?: string,
): void {
  for (const seq of seqs) {
    board.recordDeliveryOutcome({
      seq,
      recipient,
      status,
      ...(deliveryId ? { delivery_id: deliveryId } : {}),
      path: 'wake',
      ...(reason !== undefined ? { reason } : {}),
      roundStartSeq,
    })
  }
}

function rollback(
  deps: DispatchDeps,
  member: SwarmMemberRecord,
  before: SwarmMemberRecord,
  head: number,
): void {
  const { board } = deps
  const { name } = member
  if (
    board.isClosed ||
    board.member(name) !== member ||
    deriveMemberState(member) !== 'working' ||
    isMemberStarting(member) ||
    isMemberWakeBlocked(member, board.finished)
  )
    return
  if (deriveMemberState(before) === 'stopped') {
    board.transitionMember(name, { type: 'stop', waitSince: before.wait_since })
  } else if (before.paused) {
    board.transitionMember(name, { type: 'pause_quota', waitSince: before.wait_since })
  } else if (before.phase === 'failed') {
    board.transitionMember(name, { type: 'fail_turn', waitSince: before.wait_since })
  } else if (deriveMemberState(before) !== 'working' || isMemberStarting(before)) {
    board.transitionMember(name, {
      type: 'park',
      since: before.wait_since,
      mentionsOnly: !listensToBoardActivity(before),
    })
  }
  const next = collectUnreadMessages(board, member, head, {
    mentionsOnly: !listensToBoardActivity(member),
  }).filter((m) => m.seq > head)
  if (next.length) {
    deps.scheduleWake(name, { reason: 'board_moved', triggerSeqs: next.map((m) => m.seq) })
  }
}

export async function dispatchWake(
  deps: DispatchDeps,
  member: SwarmMemberRecord,
  request: WakeRequest,
): Promise<WakeDelivery | null> {
  const { board, handoff, getCurrentTurn, tracksAdmission } = deps
  const { name } = member
  const before = { ...member }
  const head = board.head
  const roundStartSeq = board.currentRoundStartSeq()
  const originTurn = getCurrentTurn?.(member) ?? null
  const deliveryId = randomUUID()
  const plan = () =>
    planWake(
      board,
      before,
      request,
      handoff.excludedSeqs(member, { exceptId: deliveryId }),
      deliveryId,
      head,
    )
  const initial = plan()
  if (!initial) return null
  const admission = { confirmed: false }
  board.transitionMember(name, { type: 'wake' })
  handoff.begin({
    admission,
    deliveryId,
    member,
    before,
    roundEpoch: board.roundEpoch,
    roundStartSeq,
    originTurn,
    triggerSeqs: initial.triggerSeqs,
    seqs: initial.delivery.seqs,
  })
  let selected = initial
  const queue = (current: WakePlan) => {
    if (tracksAdmission) {
      recordDelivery(
        board,
        current.delivery.seqs,
        name,
        'queued',
        roundStartSeq,
        undefined,
        deliveryId,
      )
    }
    handoff.queued(deliveryId, current)
  }
  const refresh = (): WakeDelivery | null => {
    const pending = handoff.get(name, deliveryId)
    if (!pending || pending.state !== 'preparing') return null
    const turn = getCurrentTurn?.(member)
    if (
      board.isClosed ||
      board.currentRoundStartSeq() !== roundStartSeq ||
      deriveMemberState(member) !== 'working' ||
      (turn != null && originTurn !== null && turn !== originTurn)
    ) {
      handoff.take(name, deliveryId)
      return null
    }
    const current = plan()
    if (!current) {
      handoff.take(name, deliveryId)
      rollback(deps, member, before, head)
      return null
    }
    selected = current
    queue(current)
    return current.delivery
  }
  try {
    await deps.onWake?.(before, initial.delivery, refresh)
  } catch (error) {
    if (!handoff.take(name, deliveryId) || board.isClosed) return null
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error)
    deps.logger.error(`wake ${name} failed: ${text}`)
    recordDelivery(
      board,
      selected.triggerSeqs,
      name,
      'failed',
      roundStartSeq,
      error instanceof Error ? error.message.slice(0, 120) : 'wake_failed',
    )
    rollback(deps, member, before, head)
    return null
  }
  const entry = handoff.get(name, deliveryId)
  if (
    (!entry && !admission.confirmed) ||
    board.isClosed ||
    board.member(name) !== member ||
    board.currentRoundStartSeq() !== roundStartSeq
  )
    return null
  const { delivery } = selected
  if (entry?.state === 'preparing') queue(selected)
  if (!tracksAdmission || !delivery.seqs.length) handoff.take(name, deliveryId)
  for (const seq of delivery.omittedSeqs ?? []) board.markOmittedNotice(seq, name)
  if (!tracksAdmission && !admission.confirmed) {
    recordDelivery(board, delivery.seqs, name, 'admitted', roundStartSeq)
  }
  const last = delivery.seqs.at(-1)
  if (last !== undefined) board.markSeen(name, last)
  return delivery
}
