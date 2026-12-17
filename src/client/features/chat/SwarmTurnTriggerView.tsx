import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { BoardWakeNotice } from '@client/components/BoardWakeNotice'
import { ChevronIcon } from '@client/components/SwarmIcons'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmTurnTriggerView.module.css'
import { resolveTurnTriggerViewModel, type TurnTriggerNodeData } from './turn-trigger-view-model.ts'

export type SwarmTurnTriggerNodeData = TurnTriggerNodeData

export interface SwarmTurnTriggerViewProps {
  readonly node: { readonly data: SwarmTurnTriggerNodeData }
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
}

export function SwarmTurnTriggerView({ node, t, onOpenBoard }: SwarmTurnTriggerViewProps) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const model = resolveTurnTriggerViewModel(node.data, t('chat.wakeTitle'))

  if (model.kind === 'board-wake') {
    return (
      <BoardWakeNotice
        parsed={model.parsed}
        rawBodyText={model.bodyText}
        summary={model.summary}
        surface="block"
        testIdPrefix="swarm-board-wake"
        clock={model.clock}
        {...(model.iso !== undefined ? { iso: model.iso } : {})}
        boardLabel={t('chat.wakeOpenBoard')}
        showRawLabel={t('chat.wakeShowRaw')}
        hideRawLabel={t('chat.wakeHideRaw')}
        {...(onOpenBoard !== undefined ? { onOpenBoard } : {})}
      />
    )
  }

  if (model.kind === 'compact') {
    return (
      <div
        className={cx(tokensCss['swarmTokens'], primitives['row'], css['continuation'])}
        data-generation-continuation=""
      >
        <span>{t(model.titleKey)}</span>
      </div>
    )
  }

  return (
    <section
      className={cx(tokensCss['swarmTokens'], primitives['minW0'], css['fallbackCard'])}
      data-turn-trigger=""
    >
      <button
        type="button"
        className={cx(primitives['row'], primitives['focusRingInset'], css['fallbackHeader'])}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={cx(primitives['grow'], css['fallbackTitle'])}>{t(model.titleKey)}</span>
        {model.clock.length > 0 ? (
          <time
            className={cx(primitives['shrink0'], primitives['tabular'], css['compactTime'])}
            dateTime={model.iso}
          >
            {model.clock}
          </time>
        ) : null}
        <ChevronIcon open={open} direction="down" />
      </button>
      {open ? (
        <div id={bodyId} className={css['fallbackBody']}>
          <p className={css['fallbackExplanation']}>{t('chat.trigger.explanation')}</p>
          <pre className={css['fallbackPre']}>{model.bodyText}</pre>
        </div>
      ) : null}
    </section>
  )
}
