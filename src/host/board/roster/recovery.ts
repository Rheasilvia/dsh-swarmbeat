import {
  applyMemberLifecycleTransition,
  deriveMemberState,
  isAuxiliaryMember,
  isCoordinatorMember,
  type MemberLifecyclePatch,
  type MemberLifecycleTransition,
} from '@shared'
import { nowIso } from '@host/persistence'
import type { MutableMemberRecord } from '../types.ts'

export interface MountRecoveryReport {
  readonly lastActivity?: number
  readonly recovered: boolean
  readonly mutated: boolean
  readonly interrupted: readonly string[]
  readonly waiting: readonly string[]
  readonly manual?: readonly string[]
  readonly paused: readonly string[]
  readonly live: readonly string[]
  readonly hasStoppedWorkers: boolean
}

const EMPTY_RECOVERY_REPORT: MountRecoveryReport = Object.freeze({
  recovered: false,
  mutated: false,
  interrupted: [],
  waiting: [],
  paused: [],
  live: [],
  hasStoppedWorkers: false,
})

function applyTransitionIfChanged(
  member: MutableMemberRecord,
  transition: MemberLifecycleTransition,
  now: string,
): boolean {
  const { patch } = applyMemberLifecycleTransition(member, transition)
  const changed = (Object.keys(patch) as Array<keyof MemberLifecyclePatch>).some((key) => {
    const value = patch[key]
    return value !== undefined && member[key] !== value
  })
  if (!changed) return false
  Object.assign(member, patch, { updated_at: now })
  return true
}

function buildParkTransition(member: MutableMemberRecord): MemberLifecycleTransition {
  return {
    type: 'park',
    since: member.wait_since > 0 ? member.wait_since : member.last_read_seq,
    mentionsOnly: member.wake_mode !== 'anything',
  }
}

export function recoverRosterOnMount(
  membersMap: Map<string, MutableMemberRecord>,
  finished: boolean,
  options: {
    readonly enabled?: boolean
    readonly liveMemberStates?: ReadonlyMap<string, 'idle' | 'running'>
  } = {},
): MountRecoveryReport {
  if (options.enabled === false || finished || membersMap.size === 0) {
    return EMPTY_RECOVERY_REPORT
  }
  let lastActivity = 0
  let mutated = false
  let hasWorkerRecord = false
  let hasStoppedWorkers = false
  const interrupted: string[] = []
  const waiting: string[] = []
  const manual: string[] = []
  const paused: string[] = []
  const live: string[] = []
  const now = nowIso()
  const apply = (member: MutableMemberRecord, transition: MemberLifecycleTransition): void => {
    if (applyTransitionIfChanged(member, transition, now)) mutated = true
  }
  const liveStateOf = (member: MutableMemberRecord): 'idle' | 'running' | undefined => {
    const sid = member.dsh_session_id ?? member.conversation_id ?? undefined
    return sid !== undefined ? options.liveMemberStates?.get(sid) : undefined
  }

  for (const member of membersMap.values()) {
    if (!isAuxiliaryMember(member)) {
      lastActivity = Math.max(lastActivity, Date.parse(member.updated_at) || 0)
    }
    if (!isCoordinatorMember(member)) {
      hasWorkerRecord = true
      if (!member.killed && member.retired !== true) {
        if (member.manual_pause) {
          manual.push(member.name)
          const pause =
            member.manual_pause.state === 'stopping'
              ? { ...member.manual_pause, state: 'unconfirmed' as const }
              : member.manual_pause
          apply(member, { type: 'hold', pause })
          continue
        }
        const liveState = liveStateOf(member)
        if (liveState !== undefined) {
          live.push(member.name)
          apply(
            member,
            liveState === 'running' ? { type: 'resume_working' } : buildParkTransition(member),
          )
        } else {
          if (member.paused) paused.push(member.name)
          else {
            const state = deriveMemberState(member)
            if (state === 'working') interrupted.push(member.name)
            else if (state === 'waiting') waiting.push(member.name)
          }
          apply(member, { type: 'stop', waitSince: 0 })
          hasStoppedWorkers = true
        }
      }
    }
  }

  const coord = membersMap.get('coordinator')
  if (coord !== undefined && !coord.killed) {
    if (liveStateOf(coord) === 'running') apply(coord, { type: 'resume_working' })
    else if (deriveMemberState(coord) === 'working') apply(coord, buildParkTransition(coord))
    const shouldUnlock = hasWorkerRecord || coord.board_tools_unlock_pending === true
    if (shouldUnlock && (!coord.boardToolsUnlocked || coord.board_tools_unlock_pending === true)) {
      apply(coord, { type: 'unlock_board_tools' })
    }
  }

  return {
    recovered: true,
    lastActivity,
    mutated,
    interrupted,
    waiting,
    paused,
    ...(manual.length ? { manual } : {}),
    live,
    hasStoppedWorkers,
  }
}
