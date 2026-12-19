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
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmPromptFillButton.module.css'

export interface SwarmPromptFillButtonProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly dismissal?: PromptSuggestionSessionDismissal | null | undefined
  readonly messages?: readonly DecoratedBoardMessage[] | undefined
  readonly overview?: SwarmOverviewView | null | undefined
  readonly stage?: StageSnapshot | null | undefined
  readonly canAccept: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly onFill: (text: string) => void
}

export function SwarmPromptFillButton({
  snapshot,
  dismissal,
  messages,
  overview,
  stage,
  canAccept,
  t,
  onFill,
}: SwarmPromptFillButtonProps) {
  const suggestion = canAccept
    ? resolvePromptSuggestion(snapshot, dismissal, { messages, overview, stage, t })
    : null
  if (suggestion === null) {
    return null
  }
  return (
    <button
      type="button"
      data-testid="swarm-prompt-fill"
      aria-label={`${t('input.placeholder.fillActionLabel')}${suggestion.text}`}
      className={cx(
        tokensCss['swarmTokens'],
        primitives['inlineRow'],
        primitives['pill'],
        primitives['shrink0'],
        primitives['focusRingTight'],
        css['fillButton'],
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onFill(suggestion.text)}
    >
      <span>{t('input.placeholder.fillAction')}</span>
      <kbd aria-hidden="true" className={cx(primitives['mono'], css['keycap'])}>
        Tab
      </kbd>
    </button>
  )
}
