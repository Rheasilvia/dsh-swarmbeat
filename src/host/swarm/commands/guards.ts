import type { Board } from '@host/board'
import {
  deriveMemberState,
  getRoleCapabilities,
  isAuxiliaryMember,
  isCoordinatorMember,
  isNarratorMember,
  normalizePromptSuggestionText,
  parseMentions,
  type SwarmMemberRecord,
} from '@shared'

const USER_FEEDBACK_PREFIX = /^\s*@[a-z0-9_-]+\s+user feedback(?:\s*\(default\))?:/iu

export function buildCoordinatorIdleParkNote(board: Board, blocking = false): string | undefined {
  const members = board.allMembers()
  const liveWorkers = members.filter(
    (member) => !member.killed && !isCoordinatorMember(member) && !isAuxiliaryMember(member),
  )
  if (liveWorkers.some((member) => deriveMemberState(member) === 'working')) {
    return undefined
  }
  if (liveWorkers.length && liveWorkers.every((m) => m.manual_pause)) {
    return blocking
      ? undefined
      : 'All task workers are manually held. Wait for explicit instructions. A mention will not resume a held member.'
  }
  if (blocking) {
    const idle = liveWorkers.map((m) => `@${m.name}`).join(', ')
    return `0 running task workers${idle ? ` (idle: ${idle})` : ''}; dispatch via @name or add, or post unaddressed [done].`
  }
  const narrators = members.filter((member) => !member.killed && isNarratorMember(member))
  const detail =
    narrators.length > 0
      ? `read-only ${narrators.map((m) => `@${m.name}`).join(', ')} cannot call post_message and will never wake you`
      : 'nobody in the swarm will wake you automatically'
  return `Parked with 0 running task workers; ${detail}. Post unaddressed [done] if finished, @mention/add a worker for more work, or end your turn if waiting for the user.`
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

export function resolveCoordinatorSuggestPrompt(
  actor: SwarmMemberRecord,
  suggestPrompt: string | null | undefined,
): string | undefined {
  if (!getRoleCapabilities(actor).canSuggestPrompt) {
    if (suggestPrompt !== undefined && suggestPrompt !== null) {
      throw new Error('only the coordinator can set suggest_prompt')
    }
    return undefined
  }
  return normalizePromptSuggestionText(suggestPrompt)
}

export interface DeferredParkSnapshot {
  readonly active: boolean
  readonly mentionsOnly: boolean
  readonly suggestPrompt: string | null
  readonly boardSeq: number | null
}

export function resolveDeferredSuggestPrompt(
  deferred: Pick<DeferredParkSnapshot, 'suggestPrompt' | 'boardSeq'>,
  targetSeq: number,
): string | null {
  if (deferred.suggestPrompt === null) return null
  return deferred.boardSeq === null || deferred.boardSeq === targetSeq
    ? deferred.suggestPrompt
    : null
}

export function applyDeferredTurnSuggestPrompt(
  board: Board,
  actor: SwarmMemberRecord,
  deferred: Pick<DeferredParkSnapshot, 'suggestPrompt' | 'boardSeq'>,
  waitSince: number,
  turnSetSuggestPrompt: boolean,
): void {
  const valid = resolveDeferredSuggestPrompt(deferred, waitSince)
  if (valid !== null) {
    applyCoordinatorSuggestPrompt(board, actor, valid, waitSince)
  } else if (!turnSetSuggestPrompt) {
    applyCoordinatorSuggestPrompt(board, actor, null, waitSince, { clearWhenMissing: true })
  }
}

export function applyCoordinatorSuggestPrompt(
  board: Board,
  actor: SwarmMemberRecord,
  suggestPrompt: string | null | undefined,
  seq: number,
  options?: { readonly clearWhenMissing?: boolean },
): void {
  if (!getRoleCapabilities(actor).canSuggestPrompt) {
    return
  }
  if (suggestPrompt !== undefined && suggestPrompt !== null) {
    board.setPromptSuggestion({ text: suggestPrompt, seq, updatedAt: new Date().toISOString() })
    return
  }
  if (options?.clearWhenMissing === true) {
    board.setPromptSuggestion(null)
  }
}
