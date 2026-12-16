import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { deriveWorkerSurfaceSummary } from '@client/domain/swarm-surface-state'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmTurnTailWaiting.module.css'
import { useWaitingElapsed } from './useWaitingElapsed.ts'

export interface SwarmTurnTailWaitingProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly isLatestTurn: boolean
  readonly sessionRunning: boolean
  readonly waitingSince?: number | undefined
  readonly t: Translate<SwarmLocaleKey>
}

export function SwarmTurnTailWaiting({
  snapshot,
  isLatestTurn,
  sessionRunning,
  waitingSince,
  t,
}: SwarmTurnTailWaitingProps) {
  const summary = isLatestTurn && !sessionRunning ? deriveWorkerSurfaceSummary(snapshot) : null
  const activeSummary = summary?.coordinatorWaitingForWorkers ? summary : null
  const elapsed = useWaitingElapsed(activeSummary !== null ? waitingSince : undefined)
  if (activeSummary === null) return null

  const shownNames = activeSummary.workingWorkers.slice(0, 3).map((member) => `@${member.name}`)
  const remaining = activeSummary.workingWorkers.length - shownNames.length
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
        <SwarmGlyph size={14} />
      </span>
      <span className={css['text']}>{`${t('chat.turnTail.workersRunning')}${workerSummary}…`}</span>
      {elapsed !== null ? (
        <span className={css['elapsed']} data-testid="swarm-turn-tail-elapsed" aria-hidden="true">
          {elapsed}
        </span>
      ) : null}
    </output>
  )
}
