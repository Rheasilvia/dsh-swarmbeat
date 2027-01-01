import type { Board } from '@host/board'
import {
  deriveMemberState,
  getRoleCapabilities,
  isAuxiliaryMember,
  isCoordinatorMember,
  isNarratorMember,
  normalizePromptSuggestionText,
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
    return `0 running task workers${idle ? ` (idle: ${idle})` : ''}. If waiting for the user, end your turn. For new work address a worker via post_message or add one. To close the swarm post unaddressed [done].`
  }
  const narrators = members.filter((member) => !member.killed && isNarratorMember(member))
  const detail =
    narrators.length > 0
      ? `read-only ${narrators.map((m) => `@${m.name}`).join(', ')} cannot call post_message and will never wake you`
      : 'nobody in the swarm will wake you automatically'
  return `Parked with 0 running task workers. ${detail}. To stay active, end your turn if waiting for the user. For more work address or add a worker. Post unaddressed [done] only to close the swarm.`
}

export function collectReadOnlyMentionWarning(
  board: Board,
  actor: SwarmMemberRecord,
  text: string,
  recipients: readonly string[],
): string | null {
  if (isNarratorMember(actor) || USER_FEEDBACK_PREFIX.test(text)) {
    return null
  }
  const narrator = recipients.find((name) => {
    const target = board.member(name)
    return target && !target.killed && isNarratorMember(target)
  })
  if (!narrator) return null
  return `@${narrator} is read-only (cannot call post_message or post [done]) and updates view.json automatically; do not wait for a board reply from it.`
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
