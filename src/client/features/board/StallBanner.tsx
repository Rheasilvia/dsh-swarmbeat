import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmMonitorMode, SwarmStallAlert } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmBoardTab.module.css'

export interface StallBannerProps {
  readonly mode?: SwarmMonitorMode | undefined
  readonly alert?: SwarmStallAlert | null | undefined
  readonly statusNote?: string | null | undefined
  readonly t: Translate<SwarmLocaleKey>
}

export function StallBanner({ mode, alert, statusNote, t }: StallBannerProps) {
  if (alert != null) {
    const mins =
      alert.idle_ms !== undefined ? Math.max(0, Math.round(alert.idle_ms / 60_000)) : null
    return (
      <output
        className={cx(primitives['row'], primitives['shrink0'], css['syncBanner'])}
        data-testid="swarm-stall-banner"
        data-mode={mode ?? 'passive'}
      >
        <span>
          {`${t('monitor.stallLabel')}: ${alert.reason}`}
          {mins !== null ? (
            <span className={primitives['tabular']}>{` (${String(mins)}m)`}</span>
          ) : null}
        </span>
      </output>
    )
  }
  if (statusNote != null && statusNote.length > 0) {
    return (
      <output
        className={cx(primitives['row'], primitives['shrink0'], css['syncBanner'])}
        data-testid="swarm-monitor-note"
        data-mode={mode ?? 'active'}
      >
        <span>{statusNote}</span>
      </output>
    )
  }
  return null
}
