import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmMonitorMode, SwarmStallAlert } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import p from '@client/components/primitives.module.css'
import css from './SwarmBoardTab.module.css'

export interface StallHeaderTriggerProps {
  readonly mode?: SwarmMonitorMode | undefined
  readonly alert?: SwarmStallAlert | null | undefined
  readonly statusNote?: string | null | undefined
  readonly open: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly onToggle: () => void
}

export interface StallDisclosurePanelProps {
  readonly mode?: SwarmMonitorMode | undefined
  readonly alert?: SwarmStallAlert | null | undefined
  readonly statusNote?: string | null | undefined
  readonly open: boolean
  readonly knownSeqs: ReadonlySet<number>
  readonly onJumpSeq: (seq: number) => void
}

export function StallHeaderTrigger({
  mode,
  alert,
  statusNote,
  open,
  t,
  onToggle,
}: StallHeaderTriggerProps) {
  if (alert == null && !statusNote) return null
  const isAlert = alert != null
  const mins =
    isAlert && alert.idle_ms !== undefined ? Math.max(0, Math.round(alert.idle_ms / 60_000)) : null
  return (
    <button
      type="button"
      aria-expanded={open}
      className={cx(
        p['pill'],
        p['focusRing'],
        isAlert ? cx(p['tabular'], css['stallCapsule']) : css['noteCapsule'],
      )}
      data-testid={isAlert ? 'swarm-stall-banner' : 'swarm-monitor-note'}
      data-mode={mode ?? (isAlert ? 'passive' : 'active')}
      onClick={onToggle}
    >
      {isAlert ? <span className={cx(p['dot'], css['statusDot'])} aria-hidden="true" /> : null}
      <span>
        {isAlert
          ? `${t('monitor.stallLabel')}${mins !== null ? ` · ${String(mins)}m` : ''}`
          : t('monitor.noteLabel')}
      </span>
    </button>
  )
}

export function StallDisclosurePanel({
  mode,
  alert,
  statusNote,
  open,
  knownSeqs,
  onJumpSeq,
}: StallDisclosurePanelProps) {
  if (!open || (alert == null && !statusNote)) return null
  const isAlert = alert != null
  const canJump = isAlert && alert.board_seq > 0 && knownSeqs.has(alert.board_seq)
  return (
    <output
      className={cx(p['row'], p['shrink0'], css[isAlert ? 'syncBanner' : 'noteBanner'])}
      data-testid={isAlert ? 'swarm-stall-disclosure' : 'swarm-monitor-note-disclosure'}
      data-mode={mode ?? (isAlert ? 'passive' : 'active')}
    >
      <span>{isAlert ? alert.reason : statusNote}</span>
      {canJump ? (
        <button
          type="button"
          className={cx(p['pill'], p['tabular'], p['focusRing'], css['syncBannerButton'])}
          onClick={() => onJumpSeq(alert.board_seq)}
        >
          {`#${String(alert.board_seq)}`}
        </button>
      ) : null}
    </output>
  )
}
