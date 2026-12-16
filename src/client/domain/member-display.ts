import { isVerifierName, type SwarmMemberRole, type SwarmMemberView } from '@shared'

export type MemberDisplayRole = SwarmMemberRole | 'verifier'

export type MemberDisplayState =
  'starting' | 'working' | 'waiting' | 'stopped' | 'killed' | 'paused' | 'done'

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

const SYSTEM_AGENT_COLOR = '#d97706'

export function colorForBoardAgent(name: string): string {
  if (name === 'system') return SYSTEM_AGENT_COLOR
  let hash = 0
  for (const ch of name) {
    hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  }
  return AGENT_COLORS[hash % AGENT_COLORS.length] ?? '#6b84ff'
}

export function resolveMemberDisplayRole(
  member: Pick<SwarmMemberView, 'name' | 'role'>,
): MemberDisplayRole {
  if (member.role === 'worker' && isVerifierName(member.name)) {
    return 'verifier'
  }
  return member.role
}

export function resolveMemberDisplayState(
  member: Pick<SwarmMemberView, 'finished' | 'paused' | 'killed' | 'state'>,
): MemberDisplayState {
  if (member.finished) return 'done'
  if (member.paused) return 'paused'
  if (member.killed) return 'killed'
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
