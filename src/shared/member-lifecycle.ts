import { SWARM_MEMBER_PHASES } from './constants.ts'
import { getRoleCapabilities } from './role-policy.ts'
import type {
  ForkSourceState,
  MemberManualPause,
  RuntimeMemberRecord,
  SwarmMemberPhase,
  SwarmMemberRecord,
  SwarmMemberState,
  SwarmWakeMode,
  WorkspaceDescriptor,
} from './types.ts'

const PHASE_SET = new Set<string>(SWARM_MEMBER_PHASES)
const RUNTIME_STATUS_SET = new Set<string>(['starting', 'working', 'waiting', 'stopped'])

export function normalizeMemberPhase(raw: unknown): SwarmMemberPhase {
  return typeof raw === 'string' && PHASE_SET.has(raw) ? (raw as SwarmMemberPhase) : 'starting'
}

export function normalizeMemberStatus(raw: unknown): RuntimeMemberRecord['status'] {
  if (typeof raw === 'string' && RUNTIME_STATUS_SET.has(raw)) {
    return raw as RuntimeMemberRecord['status']
  }
  if (isLegacyInactiveStatus(raw)) {
    return 'waiting'
  }
  return 'starting'
}

export function isLegacyInactiveStatus(raw: unknown): boolean {
  return raw === 'inactive' || raw === 'failed'
}

export interface MemberLifecyclePatch {
  readonly manual_pause?: MemberManualPause | null
  readonly status?: RuntimeMemberRecord['status']
  readonly phase?: SwarmMemberPhase
  readonly wake_mode?: SwarmWakeMode
  readonly wait_since?: number
  readonly paused?: boolean
  readonly finished?: boolean
  readonly killed?: boolean
  readonly model?: string
  readonly desired_model?: string
  readonly applied_model?: string
  readonly boardToolsUnlocked?: boolean
  readonly board_tools_unlock_pending?: boolean
}

export type MemberLifecycleTransition =
  | { readonly type: 'hold'; readonly pause: MemberManualPause }
  | { readonly type: 'release_hold' }
  | { readonly type: 'start_turn' }
  | { readonly type: 'park'; readonly since: number; readonly mentionsOnly: boolean }
  | { readonly type: 'block_park' }
  | { readonly type: 'resume_working' }
  | { readonly type: 'wake' }
  | { readonly type: 'pause_quota'; readonly waitSince: number }
  | { readonly type: 'set_paused'; readonly paused: boolean; readonly waitSince?: number }
  | { readonly type: 'fail_turn'; readonly waitSince: number }
  | {
      readonly type: 'switch_model'
      readonly model: string
      readonly isSelf: boolean
      readonly head: number
    }
  | {
      readonly type: 'stop'
      readonly waitSince: number
      readonly clearManualPause?: boolean
    }
  | { readonly type: 'kill' }
  | { readonly type: 'finish'; readonly waitSince: number }
  | { readonly type: 'reopen'; readonly model?: string }
  | { readonly type: 'mark_unlock_pending' }
  | { readonly type: 'unlock_board_tools' }
  | { readonly type: 'complete_assignment'; readonly briefSeq: number }

export interface MemberTransitionResult {
  readonly patch: MemberLifecyclePatch
  readonly unlockedBoardTools: boolean
}

export function applyMemberLifecycleTransition(
  member: SwarmMemberRecord,
  transition: MemberLifecycleTransition,
): MemberTransitionResult {
  if (member.killed && transition.type !== 'kill') {
    throw new Error(`member ${JSON.stringify(member.name)} has been killed`)
  }
  if (
    member.manual_pause &&
    !['hold', 'release_hold', 'kill', 'stop', 'finish'].includes(transition.type)
  )
    return { patch: {}, unlockedBoardTools: false }
  const capabilities = getRoleCapabilities(member)
  switch (transition.type) {
    case 'start_turn': {
      const pendingUnlock = member.board_tools_unlock_pending === true
      const unlockedBoardTools =
        capabilities.requiresBoardToolUnlock && pendingUnlock && !member.boardToolsUnlocked
      return {
        patch: {
          status: 'working',
          phase: 'running',
          wake_mode: 'working',
          wait_since: 0,
          paused: false,
          boardToolsUnlocked: unlockedBoardTools ? true : member.boardToolsUnlocked,
          board_tools_unlock_pending:
            unlockedBoardTools || member.boardToolsUnlocked ? false : pendingUnlock,
        },
        unlockedBoardTools,
      }
    }
    case 'park':
      return {
        patch: {
          status: 'waiting',
          phase: 'waiting',
          wake_mode: transition.mentionsOnly ? 'mentions' : 'anything',
          wait_since: transition.since,
          paused: false,
        },
        unlockedBoardTools: false,
      }
    case 'block_park':
      return {
        patch: {
          status: 'working',
          phase: 'running',
          wake_mode: 'working',
          wait_since: 0,
        },
        unlockedBoardTools: false,
      }
    case 'release_hold':
    case 'resume_working':
    case 'wake':
      return {
        patch: {
          ...(transition.type === 'release_hold' ? { manual_pause: null } : {}),
          status: 'working',
          phase: 'running',
          wake_mode: 'working',
          wait_since: 0,
          paused: false,
        },
        unlockedBoardTools: false,
      }
    case 'hold':
    case 'pause_quota':
      return {
        patch: {
          ...(transition.type === 'hold' ? { manual_pause: transition.pause } : {}),
          status: 'waiting',
          phase: 'paused',
          paused: true,
          wake_mode: 'mentions',
          wait_since: transition.type === 'hold' ? member.last_read_seq : transition.waitSince,
        },
        unlockedBoardTools: false,
      }
    case 'set_paused':
      if (transition.paused) {
        return {
          patch: {
            status: 'waiting',
            phase: 'paused',
            paused: true,
            wake_mode: 'mentions',
            ...(transition.waitSince !== undefined ? { wait_since: transition.waitSince } : {}),
          },
          unlockedBoardTools: false,
        }
      }
      return {
        patch: {
          paused: false,
          phase: member.status === 'working' ? 'running' : 'waiting',
        },
        unlockedBoardTools: false,
      }
    case 'fail_turn':
      return {
        patch: {
          status: 'waiting',
          phase: 'failed',
          wake_mode: 'mentions',
          wait_since: transition.waitSince,
        },
        unlockedBoardTools: false,
      }
    case 'switch_model':
      return {
        patch: {
          model: transition.model,
          desired_model: transition.model,
          applied_model: transition.model,
          paused: false,
          status: transition.isSelf ? member.status : 'waiting',
          phase: member.paused ? 'running' : transition.isSelf ? member.phase : 'waiting',
          wake_mode: transition.isSelf ? member.wake_mode : 'mentions',
          wait_since: transition.isSelf ? member.wait_since : transition.head,
        },
        unlockedBoardTools: false,
      }
    case 'stop':
      return {
        patch: {
          ...(transition.clearManualPause && member.manual_pause ? { manual_pause: null } : {}),
          status: 'stopped',
          phase: 'stopped',
          wake_mode: 'mentions',
          wait_since: transition.waitSince,
          paused: transition.clearManualPause ? false : Boolean(member.manual_pause),
        },
        unlockedBoardTools: false,
      }
    case 'kill':
      return {
        patch: {
          ...(member.manual_pause ? { manual_pause: null } : {}),
          killed: true,
          status: 'stopped',
          phase: 'killed',
          wake_mode: 'working',
          wait_since: 0,
          paused: false,
        },
        unlockedBoardTools: false,
      }
    case 'finish':
      return {
        patch: {
          finished: true,
          status: 'waiting',
          phase: 'done',
          wake_mode: 'mentions',
          wait_since: transition.waitSince,
          paused: false,
        },
        unlockedBoardTools: false,
      }
    case 'reopen':
      return {
        patch: {
          finished: false,
          status: 'working',
          phase: 'running',
          wake_mode: 'working',
          wait_since: 0,
          paused: false,
          ...(transition.model !== undefined
            ? {
                model: transition.model,
                desired_model: transition.model,
                applied_model: transition.model,
              }
            : {}),
        },
        unlockedBoardTools: false,
      }
    case 'mark_unlock_pending':
      return {
        patch: {
          board_tools_unlock_pending: true,
        },
        unlockedBoardTools: false,
      }
    case 'unlock_board_tools': {
      const unlockedBoardTools = capabilities.requiresBoardToolUnlock && !member.boardToolsUnlocked
      return {
        patch: {
          boardToolsUnlocked: unlockedBoardTools ? true : member.boardToolsUnlocked,
          board_tools_unlock_pending: false,
        },
        unlockedBoardTools,
      }
    }
    case 'complete_assignment':
      return {
        patch:
          member.status === 'working'
            ? {}
            : {
                wait_since: transition.briefSeq,
                wake_mode: 'mentions',
              },
        unlockedBoardTools: false,
      }
  }
}

export function memberWorkspacesOf(member: {
  readonly workspace: WorkspaceDescriptor | null
  readonly workspaces?: readonly WorkspaceDescriptor[] | undefined
}): readonly WorkspaceDescriptor[] {
  if (member.workspaces !== undefined && member.workspaces.length > 0) {
    return member.workspaces
  }
  return member.workspace !== null ? [member.workspace] : []
}

export function deriveMemberState(member: SwarmMemberRecord | null | undefined): SwarmMemberState {
  if (member === null || member === undefined) return 'stopped'
  if (member.killed) return 'killed'
  if (member.status === 'working' || member.status === 'starting') return 'working'
  if (member.status === 'stopped') return 'stopped'
  return 'waiting'
}

export function isMemberStarting(member: SwarmMemberRecord | null | undefined): boolean {
  return member !== null && member !== undefined && !member.killed && member.status === 'starting'
}

export function deriveForkSourceState(member: SwarmMemberRecord): ForkSourceState {
  const state = deriveMemberState(member)
  if (state === 'killed') return 'killed'
  if (state === 'stopped') return 'stopped'
  return 'active'
}

export function formatMemberParkedOn(member: SwarmMemberRecord | null | undefined): string {
  if (member?.manual_pause)
    return 'manual ' + member.manual_pause.state + ' (explicit resume required)'
  if (
    member === null ||
    member === undefined ||
    member.wake_mode === 'working' ||
    member.killed ||
    member.wait_since === 0
  ) {
    return ''
  }
  return `${member.wake_mode === 'anything' ? 'anything' : 'mentions'} after #${String(member.wait_since)}`
}

export function isMemberWakeBlocked(member: SwarmMemberRecord, boardFinished: boolean): boolean {
  if (member.killed || member.finished || member.manual_pause) return true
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
