import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState, type KeyboardEvent } from 'react'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './OverviewUsageSummary.module.css'
import {
  formatCompactTokens,
  formatExactTokens,
  totalTokenCount,
  type OverallTokenUsageSummary,
  type WorkstreamTokenUsageSummary,
} from './usage-metrics.ts'

export type OverviewUsageSummaryProps =
  | {
      readonly variant: 'overall'
      readonly summary: OverallTokenUsageSummary
      readonly t: Translate<SwarmLocaleKey>
    }
  | {
      readonly variant: 'workstream'
      readonly summary: WorkstreamTokenUsageSummary
      readonly t: Translate<SwarmLocaleKey>
    }

function unavailableReason(
  summary: OverallTokenUsageSummary | WorkstreamTokenUsageSummary,
  t: Translate<SwarmLocaleKey>,
): string {
  if (!summary.available) return t('overview.usage.unavailableService')
  if (summary.migrationRequiredSessions > 0 && summary.unavailableSessions === 0) {
    return t('overview.usage.unavailableMigration')
  }
  return t('overview.usage.unavailableMembers')
}

export function OverviewUsageSummary(props: OverviewUsageSummaryProps) {
  const { variant, summary, t } = props
  const popoverId = useId()
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)

  const rowClass = cx(
    primitives['rowWrap'],
    css['usageRow'],
    css['usageWrap'],
    variant === 'overall' ? css['overallRow'] : css['workstreamRow'],
  )
  const testId =
    variant === 'overall' ? 'swarm-overview-overall-usage' : 'swarm-overview-workstream-usage'

  if (summary.available && summary.countedSessions === 0 && summary.loadingSessions > 0) {
    return (
      <div className={rowClass} data-testid={testId}>
        <output
          className={cx(primitives['tabular'], css['loadingText'])}
          aria-label={t('overview.usage.loading')}
        >
          …
        </output>
      </div>
    )
  }

  const isOpen = (hovered || focused) && !dismissed

  function handleMouseEnter(): void {
    setDismissed(false)
    setHovered(true)
  }

  function handleMouseLeave(): void {
    setHovered(false)
    setDismissed(false)
  }

  function handleFocus(): void {
    setDismissed(false)
    setFocused(true)
  }

  function handleBlur(): void {
    setFocused(false)
    setDismissed(false)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'Escape') {
      setDismissed(true)
    }
  }

  const reason =
    !summary.available || summary.countedSessions === 0 ? unavailableReason(summary, t) : null
  const isAvailable = reason === null
  const compactTotal = isAvailable ? formatCompactTokens(summary.totalTokens) : ''
  const cachePart =
    isAvailable && summary.cacheHitPercent !== null
      ? `${summary.cacheHitPercent}% ${t('overview.usage.cache')}`
      : '—'
  const triggerLabel = isAvailable
    ? `${compactTotal} ${t('overview.usage.tokens')} · ${cachePart}`
    : '—'
  const omittedCount =
    summary.unavailableSessions + summary.migrationRequiredSessions + summary.loadingSessions

  return (
    <div
      className={rowClass}
      data-testid={testId}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        type="button"
        className={cx(
          primitives['inlineRow'],
          primitives['tabular'],
          primitives['focusRing'],
          css['usageTrigger'],
          reason !== null ? css['unavailableTrigger'] : undefined,
        )}
        aria-label={reason !== null ? `${t('overview.usage.unavailable')}: ${reason}` : undefined}
        aria-expanded={isOpen}
        aria-describedby={isOpen ? popoverId : undefined}
        title={reason ?? undefined}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      >
        {triggerLabel}
      </button>
      {isAvailable && props.variant === 'workstream' && props.summary.shared ? (
        <span className={cx(primitives['pill'], css['badge'], css['sharedBadge'])}>
          {t('overview.usage.shared')}
        </span>
      ) : null}
      {isAvailable && summary.isPartial ? (
        <span className={cx(primitives['pill'], css['badge'], css['partialBadge'])}>
          {t('overview.usage.partial')}
        </span>
      ) : null}
      {isOpen ? (
        <div
          id={popoverId}
          role="tooltip"
          aria-label={isAvailable ? t('overview.usage.breakdownLabel') : undefined}
          className={css['popover']}
        >
          {reason !== null ? (
            reason
          ) : (
            <>
              <dl className={cx(primitives['tabular'], css['breakdownList'])}>
                <dt>{t('overview.usage.uncachedInput')}</dt>
                <dd>{formatExactTokens(summary.buckets.uncachedInputTokens)}</dd>
                <dt>{t('overview.usage.cacheRead')}</dt>
                <dd>{formatExactTokens(summary.buckets.cacheReadTokens)}</dd>
                <dt>{t('overview.usage.cacheWrite')}</dt>
                <dd>{formatExactTokens(summary.buckets.cacheWriteTokens)}</dd>
                <dt>{t('overview.usage.output')}</dt>
                <dd>{formatExactTokens(summary.buckets.outputTokens)}</dd>
              </dl>
              {props.variant === 'overall' ? (
                <dl className={cx(primitives['tabular'], css['breakdownList'], css['roleList'])}>
                  <dt>{t('overview.usage.roleCoordinator')}</dt>
                  <dd>{formatExactTokens(totalTokenCount(props.summary.roles.coordinator))}</dd>
                  <dt>{t('overview.usage.roleWorkers')}</dt>
                  <dd>{formatExactTokens(totalTokenCount(props.summary.roles.workers))}</dd>
                  <dt>{t('overview.usage.roleAuxiliary')}</dt>
                  <dd>{formatExactTokens(totalTokenCount(props.summary.roles.auxiliary))}</dd>
                </dl>
              ) : null}
              {props.variant === 'workstream' && props.summary.shared ? (
                <p className={css['popoverNote']}>
                  {`${t('overview.usage.sharedNote')} (${props.summary.sharedMembers
                    .map((name) => `@${name}`)
                    .join(', ')})`}
                </p>
              ) : null}
              {summary.isPartial ? (
                <p className={cx(primitives['tabular'], css['popoverNote'])}>
                  {`${t('overview.usage.skippedPrefix')}: ${String(omittedCount)}`}
                  {summary.migrationRequiredSessions > 0
                    ? ` · ${t('overview.usage.migrationPrefix')}: ${String(
                        summary.migrationRequiredSessions,
                      )}`
                    : ''}
                  {summary.loadingSessions > 0
                    ? ` · ${t('overview.usage.loadingPrefix')}: ${String(summary.loadingSessions)}`
                    : ''}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
