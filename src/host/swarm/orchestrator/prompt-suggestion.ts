import type { Board } from '@host/board'
import { getRoleCapabilities, normalizePromptSuggestionText, type SwarmMemberRecord } from '@shared'

function nowIso(): string {
  return new Date().toISOString()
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
    board.setPromptSuggestion({ text: suggestPrompt, seq, updatedAt: nowIso() })
    return
  }
  if (options?.clearWhenMissing === true) {
    board.setPromptSuggestion(null)
  }
}
