import { SWARM_MEMBER_PHASES } from './constants.ts'
import { getRoleCapabilities, isMonitorMember, isNarratorMember } from './roles.ts'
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
  readonly retired?: boolean
  readonly retired_at?: string
  readonly retired_seq?: number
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
  | { readonly type: 'retire'; readonly retiredAt: string; readonly retiredSeq: number }
  | { readonly type: 'finish'; readonly waitSince: number }
  | { readonly type: 'reopen'; readonly model?: string }
  | { readonly type: 'mark_unlock_pending' }
  | { readonly type: 'unlock_board_tools' }
  | { readonly type: 'complete_assignment'; readonly briefSeq: number }

export interface MemberTransitionResult {
  readonly patch: MemberLifecyclePatch
  readonly unlockedBoardTools: boolean
}

const WORKING_PATCH: MemberLifecyclePatch = {
  status: 'working',
  phase: 'running',
  wake_mode: 'working',
  wait_since: 0,
}

const STOPPED_DEAD_PATCH: MemberLifecyclePatch = {
  status: 'stopped',
  wake_mode: 'working',
  wait_since: 0,
  paused: false,
}

const PAUSED_PATCH: MemberLifecyclePatch = {
  status: 'waiting',
  phase: 'paused',
  paused: true,
  wake_mode: 'mentions',
}

function modelPatch(model: string): MemberLifecyclePatch {
  return { model, desired_model: model, applied_model: model }
}

function transitionResult(
  patch: MemberLifecyclePatch,
  unlockedBoardTools = false,
): MemberTransitionResult {
  return { patch, unlockedBoardTools }
}

export function applyMemberLifecycleTransition(
  member: SwarmMemberRecord,
  transition: MemberLifecycleTransition,
): MemberTransitionResult {
  if (member.killed && transition.type !== 'kill') {
    throw new Error(`member ${JSON.stringify(member.name)} has been killed`)
  }
  if (member.retired === true && transition.type !== 'retire') {
    throw new Error(`member ${JSON.stringify(member.name)} has been retired`)
  }
  if (
    member.manual_pause &&
    !['hold', 'release_hold', 'kill', 'stop', 'finish'].includes(transition.type)
  )
    return transitionResult({})
  const capabilities = getRoleCapabilities(member)
  switch (transition.type) {
    case 'start_turn': {
      const pendingUnlock = member.board_tools_unlock_pending === true
      const unlockedBoardTools =
        capabilities.requiresBoardToolUnlock && pendingUnlock && !member.boardToolsUnlocked
      return transitionResult(
        {
          ...WORKING_PATCH,
          paused: false,
          boardToolsUnlocked: unlockedBoardTools ? true : member.boardToolsUnlocked,
          board_tools_unlock_pending:
            unlockedBoardTools || member.boardToolsUnlocked ? false : pendingUnlock,
        },
        unlockedBoardTools,
      )
    }
    case 'park':
      return transitionResult({
        status: 'waiting',
        phase: 'waiting',
        wake_mode: resolveWaitMode(member, transition.mentionsOnly),
        wait_since: transition.since,
        paused: false,
      })
    case 'block_park':
      return transitionResult(WORKING_PATCH)
    case 'release_hold':
    case 'resume_working':
    case 'wake':
      return transitionResult({
        ...(transition.type === 'release_hold' ? { manual_pause: null } : {}),
        ...WORKING_PATCH,
        paused: false,
      })
    case 'hold':
    case 'pause_quota':
      return transitionResult({
        ...(transition.type === 'hold' ? { manual_pause: transition.pause } : {}),
        ...PAUSED_PATCH,
        wait_since: transition.type === 'hold' ? member.last_read_seq : transition.waitSince,
      })
    case 'set_paused':
      if (transition.paused) {
        return transitionResult({
          ...PAUSED_PATCH,
          ...(transition.waitSince !== undefined ? { wait_since: transition.waitSince } : {}),
        })
      }
      return transitionResult({
        paused: false,
        phase: member.status === 'working' ? 'running' : 'waiting',
      })
    case 'fail_turn':
      return transitionResult({
        status: 'waiting',
        phase: 'failed',
        wake_mode: 'mentions',
        wait_since: transition.waitSince,
      })
    case 'switch_model':
      return transitionResult({
        ...modelPatch(transition.model),
        paused: false,
        status: transition.isSelf ? member.status : 'waiting',
        phase: member.paused ? 'running' : transition.isSelf ? member.phase : 'waiting',
        wake_mode: transition.isSelf ? member.wake_mode : 'mentions',
        wait_since: transition.isSelf ? member.wait_since : transition.head,
      })
    case 'stop':
      return transitionResult({
        ...(transition.clearManualPause && member.manual_pause ? { manual_pause: null } : {}),
        status: 'stopped',
        phase: 'stopped',
        wake_mode: 'mentions',
        wait_since: transition.waitSince,
        paused: transition.clearManualPause ? false : Boolean(member.manual_pause),
      })
    case 'kill':
      return transitionResult({
        ...(member.manual_pause ? { manual_pause: null } : {}),
        killed: true,
        ...STOPPED_DEAD_PATCH,
        phase: 'killed',
      })
    case 'retire':
      if (member.retired === true) return transitionResult({})
      return transitionResult({
        retired: true,
        retired_at: transition.retiredAt,
        retired_seq: transition.retiredSeq,
        ...STOPPED_DEAD_PATCH,
        phase: 'stopped',
      })
    case 'finish':
      return transitionResult({
        finished: true,
        status: 'waiting',
        phase: 'done',
        wake_mode: 'mentions',
        wait_since: transition.waitSince,
        paused: false,
      })
    case 'reopen':
      return transitionResult({
        finished: false,
        ...WORKING_PATCH,
        paused: false,
        ...(transition.model !== undefined ? modelPatch(transition.model) : {}),
      })
    case 'mark_unlock_pending':
      return transitionResult({ board_tools_unlock_pending: true })
    case 'unlock_board_tools': {
      const unlockedBoardTools = capabilities.requiresBoardToolUnlock && !member.boardToolsUnlocked
      return transitionResult(
        {
          boardToolsUnlocked: unlockedBoardTools ? true : member.boardToolsUnlocked,
          board_tools_unlock_pending: false,
        },
        unlockedBoardTools,
      )
    }
    case 'complete_assignment':
      return transitionResult(
        member.status === 'working'
          ? {}
          : {
              wait_since: transition.briefSeq,
              wake_mode: 'mentions',
            },
      )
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

export function resolveWaitMode(
  member: SwarmMemberRecord,
  mentionsOnly = member.wake_mode !== 'anything',
): 'mentions' | 'anything' {
  return mentionsOnly || isMonitorMember(member) ? 'mentions' : 'anything'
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
  return `${resolveWaitMode(member)} after #${String(member.wait_since)}`
}

export function isMemberWakeBlocked(member: SwarmMemberRecord, boardFinished: boolean): boolean {
  if (member.killed || member.retired === true || member.finished || member.manual_pause) {
    return true
  }
  return boardFinished && !getRoleCapabilities(member).wakeableAfterFinish
}

export function listensToBoardActivity(member: SwarmMemberRecord): boolean {
  if (deriveMemberState(member) === 'stopped') return false
  return (
    resolveWaitMode(member) === 'anything' ||
    (isNarratorMember(member) && (member.wake_mode === 'working' || member.paused))
  )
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
    if (checks.concernsMember(!listensToBoardActivity(member)) && post.seq > member.wait_since) {
      return { action: 'schedule_wake', reason: 'board_moved', triggerSeq: post.seq }
    }
    return { action: 'ignore' }
  }
  if (member.wake_mode === 'working') {
    return { action: 'ignore' }
  }
  const mentionsOnly = !listensToBoardActivity(member)
  if (!checks.concernsMember(mentionsOnly)) {
    return { action: 'ignore' }
  }
  if (post.seq > member.wait_since) {
    return {
      action: 'schedule_wake',
      reason: mentionsOnly ? 'mention' : 'anything',
      triggerSeq: post.seq,
    }
  }
  if (post.seq > member.last_read_seq) {
    return { action: 'missed_doorbell', waitSince: member.wait_since }
  }
  return { action: 'ignore' }
}
