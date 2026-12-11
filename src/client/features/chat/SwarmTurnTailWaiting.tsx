import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { deriveWorkerSurfaceSummary } from '@client/domain/swarm-surface-state'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmTurnTailWaiting.module.css'

export interface SwarmTurnTailWaitingProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly isLatestTurn: boolean
  readonly sessionRunning: boolean
  readonly t: Translate<SwarmLocaleKey>
}

export function SwarmTurnTailWaiting({
  snapshot,
  isLatestTurn,
  sessionRunning,
  t,
}: SwarmTurnTailWaitingProps) {
  if (!isLatestTurn || sessionRunning) return null
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (!summary.coordinatorWaitingForWorkers) return null

  const shownNames = summary.workingWorkers.slice(0, 3).map((member) => `@${member.name}`)
  const remaining = summary.workingWorkers.length - shownNames.length
  const workerSummary =
    remaining > 0
      ? `${shownNames.join(', ')} +${String(remaining)} ${t('chat.turnTail.moreWorkers')}`
      : shownNames.join(', ')

  return (
    <output
      className={`${tokensCss['swarmTokens']} ${css['root']}`}
      data-testid="swarm-turn-tail-waiting"
      aria-live="polite"
    >
      <span className={css['glyph']}>
        <SwarmGlyph size={14} strokeWidth={1.5} />
      </span>
      <span className={css['text']}>{`${t('chat.turnTail.workersRunning')}${workerSummary}…`}</span>
    </output>
  )
}
