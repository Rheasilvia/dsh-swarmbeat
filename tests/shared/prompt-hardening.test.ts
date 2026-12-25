import { describe, expect, it } from 'vitest'
import {
  normalizePromptSuggestionText,
  SWARM_PROMPT_SUGGESTION_MAX_CHARS,
  SWARM_PROMPT_VARIANTS,
} from '@shared'
import { assembleSystemPrompt } from '@shared/prompts'

describe('prompt hardening and role-scoped stage isolation', () => {
  it('slices prompt suggestions by Unicode code points without splitting surrogate pairs', () => {
    const rockets = '🚀'.repeat(SWARM_PROMPT_SUGGESTION_MAX_CHARS + 5)
    const normalizedRockets = normalizePromptSuggestionText(rockets)
    expect(normalizedRockets).toBeDefined()
    expect(Array.from(normalizedRockets!)).toHaveLength(SWARM_PROMPT_SUGGESTION_MAX_CHARS)
    expect(normalizedRockets).toBe('🚀'.repeat(SWARM_PROMPT_SUGGESTION_MAX_CHARS))
    expect(normalizedRockets!.includes('\uFFFD')).toBe(false)

    const boundaryMix = `${'a'.repeat(SWARM_PROMPT_SUGGESTION_MAX_CHARS - 1)}🧪tail`
    const normalizedMix = normalizePromptSuggestionText(boundaryMix)
    expect(normalizedMix).toBe(`${'a'.repeat(SWARM_PROMPT_SUGGESTION_MAX_CHARS - 1)}🧪`)
    expect(Array.from(normalizedMix!)).toHaveLength(SWARM_PROMPT_SUGGESTION_MAX_CHARS)
    const lastCodeUnit = normalizedMix!.charCodeAt(normalizedMix!.length - 1)
    expect(lastCodeUnit).toBeGreaterThanOrEqual(0xdc00)
    expect(lastCodeUnit).toBeLessThanOrEqual(0xdfff)
  })

  it('isolates coordinator and worker stage_artifact guidance and turn-1 dispatch discipline across all variants', () => {
    for (const variant of SWARM_PROMPT_VARIANTS) {
      const coord = assembleSystemPrompt({
        role: 'coordinator',
        name: 'coordinator',
        variant,
      })
      expect(coord.fullText, `coord:${variant}`).toContain('stage_artifact')
      expect(coord.fullText, `coord:${variant}`).toMatch(/instruct workers/i)
      expect(coord.fullText, `coord:${variant}`).toMatch(/integrated deliverable/i)
      expect(coord.fullText, `coord:${variant}`).toContain('.pdf')
      expect(coord.fullText, `coord:${variant}`).toContain('.md')
      expect(coord.fullText, `coord:${variant}`).toContain('.csv')
      expect(coord.fullText, `coord:${variant}`).toContain('.mmd')
      expect(coord.fullText, `coord:${variant}`).toMatch(
        /unlocks? `post_message`, `read_board`, `swarm_wait`,? and `stage_artifact`/i,
      )
      expect(coord.fullText, `coord:${variant}`).toMatch(
        /(?:never|do not)[\s\S]{0,90}poll[\s\S]{0,20}`?swarm\{action:"status"\}`?/i,
      )
      expect(coord.fullText, variant).toMatch(/planned[\s\S]{0,120}add[\s\S]{0,180}turn/i)
      expect(coord.fullText, variant).toMatch(/partial_failure[\s\S]{0,80}missing/i)
      expect(coord.fullText, variant).not.toMatch(/after (?:your |the )?first `add`.*stop calling/i)

      const worker = assembleSystemPrompt({
        role: 'worker',
        name: 'builder',
        variant,
      })
      expect(worker.fullText, `worker:${variant}`).toContain('stage_artifact')
      expect(worker.fullText, `worker:${variant}`).toMatch(/hot-reload/i)
      expect(worker.fullText, `worker:${variant}`).not.toMatch(/when delegating/i)
      expect(worker.fullText, `worker:${variant}`).not.toMatch(/instruct workers/i)
      expect(worker.fullText, `worker:${variant}`).not.toMatch(/integrated deliverable/i)
      expect(worker.fullText, `worker:${variant}`).not.toMatch(/before closing if none/i)

      for (const observerRole of ['monitor', 'narrator'] as const) {
        const observer = assembleSystemPrompt({
          role: observerRole,
          name: observerRole,
          variant,
          ...(observerRole === 'narrator' ? { overviewFile: '/tmp/view.json' } : {}),
        })
        expect(observer.fullText, `${observerRole}:${variant}`).not.toContain('stage_artifact')
      }
    }
  })
})
