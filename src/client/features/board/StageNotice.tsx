import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReactNode } from 'react'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import overviewCss from './SwarmOverviewPane.module.css'
import css from './SwarmStagePane.module.css'

const STAGE_STATUS_META = {
  released: ['released', 'stage.released', 0],
  missing: ['missing', 'stage.missing', 1],
  error: ['error', 'stage.loadError', 1],
  blocked: ['blocked', 'stage.blockedUrl', 1],
  localhostOffline: ['localhost-offline', 'stage.localhostOffline', 1],
  offline3d: ['3d-offline', 'stage.offline3d', 0],
  offlineMermaid: ['mermaid-offline', 'stage.offlineMermaid', 0],
} as const satisfies Record<string, readonly [string, SwarmLocaleKey, 0 | 1]>

export type StageNoticeKind = keyof typeof STAGE_STATUS_META

export function resolveStageProbeFetch(fetchImpl?: typeof fetch): typeof fetch | undefined {
  return (
    fetchImpl ??
    (/jsdom/i.test(globalThis.navigator?.userAgent ?? '') ? undefined : globalThis.fetch)
  )
}

export function StageStatusNotice({
  kind,
  target,
  t,
  onRetry,
  children,
}: {
  readonly kind: StageNoticeKind
  readonly target: string
  readonly t: Translate<SwarmLocaleKey>
  readonly onRetry?: (() => void) | undefined
  readonly children?: ReactNode | undefined
}) {
  const [suffix, titleKey, isAlert] = STAGE_STATUS_META[kind]
  return (
    <div
      role={isAlert ? 'alert' : undefined}
      data-testid={`swarm-stage-${suffix}`}
      className={cx(primitives['col'], overviewCss['subCard'], css['notice'])}
    >
      <strong>{t(titleKey)}</strong>
      <code className={cx(primitives['mono'], css['pathCode'])}>{target}</code>
      {onRetry !== undefined ? (
        <button
          type="button"
          data-testid="swarm-stage-retry"
          className={cx(
            primitives['pill'],
            primitives['focusRing'],
            overviewCss['subCardActionBtn'],
          )}
          onClick={onRetry}
        >
          {t('slot.retry')}
        </button>
      ) : null}
      {children}
    </div>
  )
}
