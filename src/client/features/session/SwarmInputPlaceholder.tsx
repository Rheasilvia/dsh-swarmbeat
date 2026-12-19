import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  DecoratedBoardMessage,
  StageSnapshot,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  resolvePromptSuggestion,
  type PromptSuggestionSessionDismissal,
} from '@client/domain/prompt-suggestion'
import { deriveWorkerSurfaceSummary } from '@client/domain/swarm-surface-state'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmInputPlaceholder.module.css'

export interface SwarmInputPlaceholderProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly t: Translate<SwarmLocaleKey>
  readonly dismissal?: PromptSuggestionSessionDismissal | null | undefined
  readonly messages?: readonly DecoratedBoardMessage[] | undefined
  readonly overview?: SwarmOverviewView | null | undefined
  readonly stage?: StageSnapshot | null | undefined
}

type InputPlaceholderMode = 'none' | 'workers-running' | 'coordinator-working'

function resolveInputPlaceholderMode(
  snapshot: SwarmProjectionSnapshot | null,
): InputPlaceholderMode {
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (!summary.hasActiveLiveWorkers) return 'none'
  return summary.coordinatorWaitingForWorkers ? 'workers-running' : 'coordinator-working'
}

export function SwarmInputPlaceholder({
  snapshot,
  t,
  dismissal,
  messages,
  overview,
  stage,
}: SwarmInputPlaceholderProps) {
  const suggestion = resolvePromptSuggestion(snapshot, dismissal, { messages, overview, stage, t })
  if (suggestion !== null) {
    return (
      <span
        data-testid="swarm-input-placeholder"
        data-mode="suggestion"
        data-origin={suggestion.origin}
        data-seq={String(suggestion.seq)}
        className={cx(
          tokensCss['swarmTokens'],
          primitives['inlineRow'],
          primitives['minW0'],
          css['suggestion'],
        )}
      >
        <span data-testid="swarm-input-suggestion-text" className={primitives['ellipsis']}>
          {suggestion.text}
        </span>
        <kbd
          aria-hidden="true"
          className={cx(primitives['shrink0'], primitives['mono'], css['keycap'])}
        >
          Tab
        </kbd>
        <span className={primitives['srOnly']}>{`, ${t('input.placeholder.suggestionHint')}`}</span>
      </span>
    )
  }

  const mode = resolveInputPlaceholderMode(snapshot)
  if (mode === 'none') return null
  return (
    <span data-testid="swarm-input-placeholder" data-mode={mode}>
      {mode === 'workers-running'
        ? t('input.placeholder.workersRunning')
        : t('input.placeholder.coordinatorWorking')}
    </span>
  )
}
