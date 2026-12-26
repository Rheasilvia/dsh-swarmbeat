import type { Board } from '@host/board'
import { sliceSafeUtf16, type WakeEngine } from '@host/wake'
import { deriveMemberState, type SwarmMemberRecord } from '@shared'
import type { PreStepContext } from './turn-state.ts'

export interface WorkingMentions {
  readonly seqs: readonly number[]
  readonly text: string
}

export function collectPendingMentions(
  wake: WakeEngine,
  member: SwarmMemberRecord,
  incoming: readonly number[] = [],
): WorkingMentions | undefined {
  const covered = new Set([
    ...(member.notified_seqs ?? []),
    ...incoming,
    ...wake.handedOffSeqs(member),
  ])
  const pending = wake.unreadMentions(member).filter((post) => !covered.has(post.seq))
  if (!pending.length) return undefined
  const seqs: number[] = []
  const lines = ['[board] New messages addressed to you. Apply relevant updates before continuing.']
  let remaining = 3500
  for (let i = 0; i < pending.length; i += 1) {
    const post = pending[i]!
    const prefix = '#' + String(post.seq) + ' @' + post.agent + ' '
    const limit = Math.min(900, remaining - prefix.length - 64)
    if (limit < 120) {
      for (const omitted of pending.slice(i)) wake.board.markOmittedNotice(omitted.seq, member.name)
      lines.push(
        'Further mentions from #' +
          String(post.seq) +
          ' through #' +
          String(pending.at(-1)?.seq) +
          ' omitted. Read the board for details.',
      )
      break
    }
    const truncated = post.text.length > limit
    if (truncated) wake.board.markOmittedNotice(post.seq, member.name)
    const excerpt = !truncated
      ? post.text
      : sliceSafeUtf16(post.text, limit) +
        '… [omitted, read_board with seqs=[' +
        String(post.seq) +
        ']]'
    const line = prefix + excerpt
    lines.push(line)
    remaining -= line.length + 1
    seqs.push(post.seq)
  }
  lines.push(
    'Before waiting, use read_board with since=' +
      String(Math.min(member.last_read_seq, pending[0]!.seq - 1)) +
      ' through the board head.',
  )
  return { seqs, text: lines.join('\n') }
}

export function pendingMentions(
  wake: WakeEngine,
  member: SwarmMemberRecord,
  incoming: readonly number[] = [],
): WorkingMentions | undefined {
  if (deriveMemberState(member) !== 'working' || member.paused) return undefined
  return collectPendingMentions(wake, member, incoming)
}

export function recordAdmittedMentions(
  board: Board,
  name: string,
  seqs: readonly number[],
  inTurn: boolean,
): void {
  const member = board.member(name)
  if (!member || member.killed || member.finished || !seqs.length) return
  const covered = new Set(member.notified_seqs)
  const before = covered.size
  for (const seq of seqs) {
    if (
      board.isUnread(seq, name, member.last_read_seq) &&
      seq <= board.head &&
      Number.isSafeInteger(seq)
    ) {
      covered.add(seq)
      if (!inTurn) continue
      board.recordDeliveryOutcome({
        seq,
        recipient: name,
        status: 'admitted',
        path: 'in_turn',
      })
    }
  }
  if (covered.size !== before) board.updateMemberMetadata(name, { notified_seqs: [...covered] })
}

export function stepMentions(
  wake: WakeEngine,
  member: SwarmMemberRecord,
  context: PreStepContext,
): WorkingMentions | undefined {
  const incoming = context.messages.flatMap((msg) =>
    msg.source.kind === 'agy-swarm/board-wake' ? (msg.source.seqs ?? []) : [],
  )
  return context.step > 1 || incoming.length > 0
    ? pendingMentions(wake, member, incoming)
    : undefined
}
