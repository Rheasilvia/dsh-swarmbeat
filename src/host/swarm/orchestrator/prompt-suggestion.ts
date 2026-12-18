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
