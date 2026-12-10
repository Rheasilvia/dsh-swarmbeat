import type { SwarmMemberView, SwarmOverviewView } from '../../../protocol/index.ts'
import type { SwarmLocaleKey } from './locales.ts'

export type MemberDisplayState =
  'starting' | 'working' | 'waiting' | 'stopped' | 'killed' | 'paused' | 'done'

export type SwarmWorkstreamState = SwarmOverviewView['workstreams'][number]['state']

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

export function workerChatResourceUri(sessionId: string): string {
  return `dsh-resource://subagentchat/session/${sessionId}`
}

export function workstreamStateLocaleKey(state: SwarmWorkstreamState): SwarmLocaleKey {
  switch (state) {
    case 'active':
      return 'workstream.active'
    case 'queued':
      return 'workstream.queued'
    case 'blocked':
      return 'workstream.blocked'
    case 'review':
      return 'workstream.review'
    case 'done':
      return 'workstream.done'
    case 'failed':
      return 'workstream.failed'
  }
}
