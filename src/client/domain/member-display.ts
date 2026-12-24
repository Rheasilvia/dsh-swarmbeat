import { isVerifierName, type SwarmMemberRole, type SwarmMemberView } from '@shared'

export type MemberDisplayRole = SwarmMemberRole | 'verifier'

export type MemberDisplayState =
  | 'starting'
  | 'working'
  | 'waiting'
  | 'stopped'
  | 'killed'
  | 'paused'
  | 'stopping'
  | 'unconfirmed'
  | 'retired'
  | 'failed'
  | 'done'

const AGENT_COLORS = [
  '#6b84ff',
  '#14b8a6',
  '#f59e0b',
  '#a78bfa',
  '#f43f5e',
  '#38bdf8',
  '#22c55e',
  '#c084fc',
] as const

const COORDINATOR_AGENT_COLOR = '#f59e0b'
const SYSTEM_AGENT_COLOR = '#d97706'

export interface MemberColorScale {
  readonly accent: string
  readonly tintBg: string
  readonly tintBorder: string
}

export function colorForBoardAgent(name: string): string {
  const normalized = name.trim().toLowerCase()
  if (normalized === 'coordinator') return COORDINATOR_AGENT_COLOR
  if (normalized === 'system') return SYSTEM_AGENT_COLOR
  let hash = 0
  for (const ch of normalized) {
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  }
  return AGENT_COLORS[hash % AGENT_COLORS.length] ?? '#6b84ff'
}

export function colorScaleForMember(name: string): MemberColorScale {
  const accent = colorForBoardAgent(name)
  return {
    accent,
    tintBg: `color-mix(in srgb, ${accent} 18%, transparent)`,
    tintBorder: `color-mix(in srgb, ${accent} 42%, transparent)`,
  }
}

export function resolveMemberDisplayRole(
  member: Pick<SwarmMemberView, 'name' | 'role'> & {
    readonly duty?: SwarmMemberView['duty'] | undefined
    readonly public_role?: SwarmMemberView['public_role'] | undefined
  },
): MemberDisplayRole {
  if (
    member.role === 'worker' &&
    (member.public_role === 'verifier' || member.duty === 'verifier')
  ) {
    return 'verifier'
  }
  if (member.role === 'worker' && isVerifierName(member.name)) {
    return 'verifier'
  }
  return member.role
}

export function resolveBoardAuthorAppearance(
  agent: string,
  membersByLowerName: ReadonlyMap<
    string,
    Pick<SwarmMemberView, 'name' | 'role' | 'killed' | 'duty' | 'public_role'>
  >,
): { readonly displayRole: MemberDisplayRole; readonly killed: boolean } {
  const normalized = agent.trim().toLowerCase()
  const member = membersByLowerName.get(normalized)
  if (member !== undefined) {
    return {
      displayRole: resolveMemberDisplayRole(member),
      killed: member.killed,
    }
  }
  if (normalized === 'coordinator') {
    return { displayRole: 'coordinator', killed: false }
  }
  if (isVerifierName(normalized)) {
    return { displayRole: 'verifier', killed: false }
  }
  return { displayRole: 'worker', killed: false }
}

export function isHeldOrPausedDisplayState(state: MemberDisplayState): boolean {
  return state === 'paused' || state === 'stopping' || state === 'unconfirmed'
}

export function resolveMemberDisplayState(
  member: Pick<SwarmMemberView, 'finished' | 'paused' | 'killed' | 'state'> & {
    readonly retired?: SwarmMemberView['retired'] | undefined
    readonly phase?: SwarmMemberView['phase'] | undefined
    readonly pauseState?: SwarmMemberView['pauseState'] | undefined
  },
): MemberDisplayState {
  if (member.finished) return 'done'
  if (member.killed) return 'killed'
  if (member.retired === true) return 'retired'
  if (member.pauseState) return member.pauseState
  if (member.paused) return 'paused'
  if (member.phase === 'failed') return 'failed'
  return member.state
}

export function canOpenWorkerChat(
  member: Pick<SwarmMemberView, 'role' | 'dsh_session_id'> | null | undefined,
): member is Pick<SwarmMemberView, 'role'> & { readonly dsh_session_id: string } {
  return (
    member !== null &&
    member !== undefined &&
    member.role !== 'coordinator' &&
    typeof member.dsh_session_id === 'string' &&
    member.dsh_session_id.length > 0
  )
}
