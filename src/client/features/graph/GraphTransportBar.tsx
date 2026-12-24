import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReconstructedBoardCut } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  NextStepIcon,
  PauseIcon,
  PlayIcon,
  PrevStepIcon,
  ToStartIcon,
} from '@client/components/SwarmIcons'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmGraphPanel.module.css'

export interface GraphTransportBarProps {
  readonly effectiveCursor: number
  readonly maxCursor: number
  readonly isPlaying: boolean
  readonly isLive: boolean
  readonly cursorSeq?: number | undefined
  readonly totalSeq?: number | undefined
  readonly cut?: ReconstructedBoardCut | null | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly onToStart: () => void
  readonly onPrevStep: () => void
  readonly onTogglePlay: () => void
  readonly onNextStep: () => void
  readonly onScrub: (value: number) => void
  readonly onGoLive: () => void
}

export function GraphTransportBar({
  effectiveCursor,
  maxCursor,
  isPlaying,
  isLive,
  cursorSeq,
  totalSeq,
  cut,
  t,
  onToStart,
  onPrevStep,
  onTogglePlay,
  onNextStep,
  onScrub,
  onGoLive,
}: GraphTransportBarProps) {
  const btnCls = cx(
    primitives['inlineRow'],
    primitives['shrink0'],
    primitives['focusRing'],
    css['transportBtn'],
  )
  const seqVal = cursorSeq ?? effectiveCursor
  const totalVal = totalSeq ?? maxCursor
  return (
    <div className={cx(primitives['row'], css['transportBar'])}>
      <button
        type="button"
        className={btnCls}
        aria-label={t('graph.toStart')}
        title={t('graph.toStart')}
        disabled={effectiveCursor === 0}
        onClick={onToStart}
      >
        <ToStartIcon />
      </button>
      <button
        type="button"
        className={btnCls}
        aria-label={t('graph.prevStep')}
        title={t('graph.prevStep')}
        disabled={effectiveCursor === 0}
        onClick={onPrevStep}
      >
        <PrevStepIcon />
      </button>
      <button
        type="button"
        className={btnCls}
        aria-label={isPlaying ? t('graph.pause') : t('graph.play')}
        title={isPlaying ? t('graph.pause') : t('graph.play')}
        disabled={maxCursor === 0}
        onClick={onTogglePlay}
      >
        {isPlaying ? <PauseIcon /> : <PlayIcon />}
      </button>
      <button
        type="button"
        className={btnCls}
        aria-label={t('graph.nextStep')}
        title={t('graph.nextStep')}
        disabled={effectiveCursor >= maxCursor}
        onClick={onNextStep}
      >
        <NextStepIcon />
      </button>
      <input
        type="range"
        data-testid="swarm-graph-scrubber"
        className={cx(primitives['focusRing'], css['scrubber'])}
        aria-label={t('graph.scrubberLabel')}
        min={0}
        max={Math.max(0, maxCursor)}
        value={effectiveCursor}
        onChange={(event) => onScrub(Number(event.target.value))}
      />
      {!isLive ? (
        <output
          data-testid="swarm-historical-cut-bar"
          className={cx(primitives['inlineRow'], primitives['shrink0'], css['cutInline'])}
          title={t('graph.viewingCut')
            .replace('{seq}', String(seqVal))
            .replace('{total}', String(totalVal))}
        >
          <span className={cx(primitives['tabular'], css['cutSeq'])}>
            {`#${String(seqVal)}/${String(totalVal)}`}
          </span>
          {cut?.historyIncomplete ? (
            <span className={cx(primitives['pill'], css['cutWarn'])}>
              {t('graph.incompleteHistory')}
            </span>
          ) : null}
        </output>
      ) : null}
      <button
        type="button"
        data-testid="swarm-graph-live"
        className={cx(
          primitives['pill'],
          primitives['shrink0'],
          primitives['focusRing'],
          css['liveBtn'],
        )}
        aria-pressed={isLive}
        onClick={onGoLive}
      >
        {isLive ? (
          <>
            <span className={cx(primitives['dot'], css['liveDot'])} aria-hidden="true" />
            <span>{t('graph.live')}</span>
          </>
        ) : (
          <span>{t('graph.returnToLive')}</span>
        )}
      </button>
    </div>
  )
}
