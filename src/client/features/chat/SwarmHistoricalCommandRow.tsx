import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import { SwarmCommandPill } from './SwarmCommandPill.tsx'
import css from './SwarmHistoricalCommandRow.module.css'

export interface SwarmHistoricalCommandRowProps {
  readonly raw: string
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard: () => void
}

export function SwarmHistoricalCommandRow({ raw, t, onOpenBoard }: SwarmHistoricalCommandRowProps) {
  return (
    <div className={cx(tokensCss['swarmTokens'], primitives['inlineRow'], css['row'])}>
      <SwarmCommandPill raw={raw} interactive t={t} onOpenBoard={onOpenBoard} />
    </div>
  )
}
