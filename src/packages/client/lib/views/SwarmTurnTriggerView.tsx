import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
import type { SwarmLocaleKey } from '#client/domain/locales'
import {
  resolveTurnTriggerViewModel,
  type TurnTriggerNodeData,
} from '#client/domain/turn-trigger-view-model'
import { BoardWakeNotice } from '#client/primitives/BoardWakeNotice'
import { ChevronIcon } from '#client/primitives/SwarmIcons'
import tokensCss from '#client/primitives/tokens.module.css'
import css from './SwarmTurnTriggerView.module.css'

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
        className={`${tokensCss['swarmTokens']} ${css['continuation']}`}
        data-generation-continuation=""
      >
        <span>{t(model.titleKey)}</span>
      </div>
    )
  }

  return (
    <section className={`${tokensCss['swarmTokens']} ${css['fallbackCard']}`} data-turn-trigger="">
      <button
        type="button"
        className={css['fallbackHeader']}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={css['fallbackTitle']}>{t(model.titleKey)}</span>
        {model.clock.length > 0 ? (
          <time className={css['compactTime']} dateTime={model.iso}>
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
