import { SWARM_PROMPT_SUGGESTION_MAX_CHARS } from './constants.ts'

function replaceControlCharsWithSpace(raw: string): string {
  let out = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    out += code <= 0x1f || code === 0x7f ? ' ' : ch
  }
  return out
}

export function normalizePromptSuggestionText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const singleLine = replaceControlCharsWithSpace(raw).replace(/\s+/gu, ' ').trim()
  if (singleLine.length === 0) return undefined
  return Array.from(singleLine).slice(0, SWARM_PROMPT_SUGGESTION_MAX_CHARS).join('').trimEnd()
}
