import type { Board } from '@host/board'
import {
  deriveMemberState,
  isAuxiliaryMember,
  isCoordinatorMember,
  isNarratorMember,
  parseMentions,
  type SwarmMemberRecord,
} from '@shared'

const USER_FEEDBACK_PREFIX = /^\s*@[a-z0-9_-]+\s+user feedback(?:\s*\(default\))?:/iu

export function buildCoordinatorIdleParkNote(board: Board): string | undefined {
  const members = board.allMembers()
  const liveWorkers = members.filter(
    (member) => !member.killed && !isCoordinatorMember(member) && !isAuxiliaryMember(member),
  )
  if (liveWorkers.some((member) => deriveMemberState(member) === 'working')) {
    return undefined
  }
  if (liveWorkers.length && liveWorkers.every((m) => m.manual_pause))
    return 'All task workers are manually held. Wait for explicit instructions. A mention will not resume a held member.'
  const narrators = members.filter((member) => !member.killed && isNarratorMember(member))
  const narratorLabels = narrators.map((member) => `@${member.name}`).join(', ')
  return narrators.length > 0
    ? `Parked with 0 running task workers; read-only ${narratorLabels} cannot call post_message and will never wake you. Post unaddressed [done] if finished, @mention/add a worker for more work, or end your turn if waiting for the user.`
    : 'Parked with 0 running task workers; nobody in the swarm will wake you automatically. Post unaddressed [done] if finished, @mention/add a worker for more work, or end your turn if waiting for the user.'
}

export function collectReadOnlyMentionWarning(
  board: Board,
  actor: SwarmMemberRecord,
  text: string,
): string | null {
  if (isNarratorMember(actor) || USER_FEEDBACK_PREFIX.test(text)) {
    return null
  }
  const narratorRoster = board
    .allMembers()
    .filter((member) => !member.killed && isNarratorMember(member))
    .map((member) => member.name)
  if (narratorRoster.length === 0) {
    return null
  }
  const parsed = parseMentions(text, { roster: narratorRoster, channels: [] })
  if (parsed.names.length === 0) {
    return null
  }
  return `@${parsed.names[0]!} is read-only (cannot call post_message or post [done]) and updates view.json automatically; do not wait for a board reply from it.`
}
