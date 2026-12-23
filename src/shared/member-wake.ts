import { getRoleCapabilities } from './role-policy.ts'
import type { SwarmMemberRecord } from './types.ts'

export function isMemberWakeBlocked(member: SwarmMemberRecord, boardFinished: boolean): boolean {
  if (member.killed || member.retired === true || member.finished || member.manual_pause) {
    return true
  }
  return boardFinished && !getRoleCapabilities(member).wakeableAfterFinish
}

export type MemberPostWakeDecision =
  | { readonly action: 'ignore' }
  | { readonly action: 'self_read'; readonly seq: number }
  | {
      readonly action: 'schedule_wake'
      readonly reason: 'board_moved' | 'anything' | 'mention'
      readonly triggerSeq: number
    }
  | { readonly action: 'missed_doorbell'; readonly waitSince: number }

export function evaluateMemberPostWake(
  member: SwarmMemberRecord,
  boardFinished: boolean,
  post: {
    readonly seq: number
    readonly agent: string
    readonly text: string
    readonly control?: unknown
  },
  checks: {
    readonly concernsMember: (mentionsOnly: boolean) => boolean
  },
): MemberPostWakeDecision {
  if (isMemberWakeBlocked(member, boardFinished) || post.control !== undefined) {
    return { action: 'ignore' }
  }
  if (member.name === post.agent) {
    return { action: 'self_read', seq: Math.max(member.last_read_seq, post.seq) }
  }
  if (member.paused) {
    if (checks.concernsMember(false) && post.seq > member.wait_since) {
      return { action: 'schedule_wake', reason: 'board_moved', triggerSeq: post.seq }
    }
    return { action: 'ignore' }
  }
  if (member.wake_mode === 'working') {
    return { action: 'ignore' }
  }
  const mentionsOnly = member.wake_mode !== 'anything'
  if (!checks.concernsMember(mentionsOnly)) {
    return { action: 'ignore' }
  }
  if (post.seq > member.wait_since) {
    return {
      action: 'schedule_wake',
      reason: member.wake_mode === 'anything' ? 'anything' : 'mention',
      triggerSeq: post.seq,
    }
  }
  if (post.seq > member.last_read_seq) {
    return { action: 'missed_doorbell', waitSince: member.wait_since }
  }
  return { action: 'ignore' }
}
