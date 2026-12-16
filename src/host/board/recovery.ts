import { isCoordinatorMember } from '@shared'
import { nowIso } from './fs-store.ts'
import type { MutableMemberRecord } from './types.ts'

export function recoverRosterOnMount(
  membersMap: Map<string, MutableMemberRecord>,
  finished: boolean,
): boolean {
  if (finished || membersMap.size === 0) return false
  let mutated = false
  let hasWorkerRecord = false
  const now = nowIso()

  for (const member of membersMap.values()) {
    if (!isCoordinatorMember(member)) {
      hasWorkerRecord = true
      if (!member.killed) {
        if (
          member.status !== 'stopped' ||
          member.phase !== 'stopped' ||
          member.wake_mode !== 'mentions' ||
          member.wait_since !== 0 ||
          member.paused
        ) {
          member.status = 'stopped'
          member.phase = 'stopped'
          member.wake_mode = 'mentions'
          member.wait_since = 0
          member.paused = false
          member.updated_at = now
          mutated = true
        }
      }
    }
  }

  const coord = membersMap.get('coordinator')
  if (coord !== undefined && !coord.killed) {
    const shouldUnlock = hasWorkerRecord || coord.board_tools_unlock_pending === true
    if (shouldUnlock && (!coord.boardToolsUnlocked || coord.board_tools_unlock_pending === true)) {
      coord.boardToolsUnlocked = true
      coord.board_tools_unlock_pending = false
      coord.updated_at = now
      mutated = true
    }
  }

  return mutated
}
