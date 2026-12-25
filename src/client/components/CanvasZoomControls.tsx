import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  CANVAS_ZOOM_MAX,
  CANVAS_ZOOM_MIN,
  type CanvasZoomControlsState,
} from '@client/domain/canvas-viewport'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from './class-names.ts'
import tokensCss from './tokens.module.css'
import primitives from './primitives.module.css'
import css from './CanvasZoomControls.module.css'

export interface CanvasZoomControlsProps {
  readonly controls: CanvasZoomControlsState
  readonly t: Translate<SwarmLocaleKey>
}

export function CanvasZoomControls({ controls, t }: CanvasZoomControlsProps) {
  const { zoom, isTransformed, zoomIn, zoomOut, reset } = controls
  const pct = `${String(Math.round(zoom * 100))}%`
  const resetLabel = t('graph.zoomReset')

  return (
    <fieldset
      aria-label={t('graph.zoomControlsLabel')}
      data-testid="swarm-graph-zoom-controls"
      className={cx(tokensCss['swarmTokens'], primitives['inlineRow'], css['controls'])}
    >
      <button
        type="button"
        data-testid="swarm-graph-zoom-out"
        aria-label={t('graph.zoomOut')}
        title={t('graph.zoomOut')}
        disabled={zoom <= CANVAS_ZOOM_MIN}
        className={cx(primitives['inlineRow'], primitives['focusRingInset'], css['btn'])}
        onClick={zoomOut}
      >
        <span aria-hidden="true">−</span>
      </button>
      <button
        type="button"
        data-testid="swarm-graph-zoom-reset"
        aria-label={`${resetLabel} (${pct})`}
        title={resetLabel}
        disabled={!isTransformed}
        className={cx(
          primitives['inlineRow'],
          primitives['tabular'],
          primitives['focusRingInset'],
          css['resetBtn'],
        )}
        onClick={reset}
      >
        {pct}
      </button>
      <button
        type="button"
        data-testid="swarm-graph-zoom-in"
        aria-label={t('graph.zoomIn')}
        title={t('graph.zoomIn')}
        disabled={zoom >= CANVAS_ZOOM_MAX}
        className={cx(primitives['inlineRow'], primitives['focusRingInset'], css['btn'])}
        onClick={zoomIn}
      >
        <span aria-hidden="true">+</span>
      </button>
    </fieldset>
  )
}
