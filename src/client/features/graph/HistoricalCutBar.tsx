import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReconstructedBoardCut } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmGraphPanel.module.css'

export interface HistoricalCutBarProps {
  readonly cursorSeq: number
  readonly totalSeq: number
  readonly cut: ReconstructedBoardCut | null
  readonly t: Translate<SwarmLocaleKey>
  readonly onGoLive: () => void
}

export function HistoricalCutBar({ cursorSeq, totalSeq, cut, t, onGoLive }: HistoricalCutBarProps) {
  const firstTask = cut !== null && !cut.historyIncomplete ? cut.tasks[0] : undefined
  return (
    <output
      className={cx(primitives['rowWrap'], css['cutBar'])}
      data-testid="swarm-historical-cut-bar"
    >
      <span className={cx(primitives['tabular'], css['cutText'])}>
        {t('graph.viewingCut')
          .replace('{seq}', String(cursorSeq))
          .replace('{total}', String(totalSeq))}
      </span>
      {cut?.historyIncomplete ? (
        <span className={cx(primitives['pill'], css['cutWarn'])}>
          {t('graph.incompleteHistory')}
        </span>
      ) : firstTask !== undefined ? (
        <span className={cx(primitives['pill'], css['cutMeta'])}>
          {`${firstTask.title} · ${firstTask.owner ?? '—'} · ${firstTask.state}`}
        </span>
      ) : null}
      <button
        type="button"
        className={cx(primitives['pill'], primitives['focusRing'], css['resetBtn'])}
        onClick={onGoLive}
      >
        {t('graph.returnToLive')}
      </button>
    </output>
  )
}
