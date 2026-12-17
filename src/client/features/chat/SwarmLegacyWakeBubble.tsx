import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseBoardWakePayload } from '@client/domain/board-wake-parser'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { BoardWakeNotice } from '@client/components/BoardWakeNotice'
import { cx } from '@client/components/class-names'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmLegacyWakeBubble.module.css'

export interface SwarmLegacyWakeBubbleProps {
  readonly raw: string
  readonly interactive?: boolean
  readonly t?: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
}

export function SwarmLegacyWakeBubble({
  raw,
  interactive = false,
  t,
  onOpenBoard,
}: SwarmLegacyWakeBubbleProps) {
  const parsed = parseBoardWakePayload(raw)

  if (parsed === null) {
    return <span className={tokensCss['swarmTokens']}>{raw}</span>
  }

  if (!interactive) {
    return (
      <span
        data-testid="swarm-legacy-wake-inline"
        className={cx(tokensCss['swarmTokens'], css['inlineSummary'])}
      >
        {parsed.summary}
      </span>
    )
  }

  const boardLabel = t !== undefined ? t('chat.wakeOpenBoard') : 'Board'
  const showRawLabel = t !== undefined ? t('chat.wakeShowRaw') : 'Raw'
  const hideRawLabel = t !== undefined ? t('chat.wakeHideRaw') : 'Hide raw'

  return (
    <BoardWakeNotice
      parsed={parsed}
      rawBodyText={raw}
      summary={parsed.summary}
      surface="phrasing"
      testIdPrefix="swarm-legacy-wake"
      boardLabel={boardLabel}
      showRawLabel={showRawLabel}
      hideRawLabel={hideRawLabel}
      {...(onOpenBoard !== undefined ? { onOpenBoard } : {})}
    />
  )
}
