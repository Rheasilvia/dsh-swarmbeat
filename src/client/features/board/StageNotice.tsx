import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ReactNode } from 'react'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { useClipboardCopy } from '@client/hooks/useClipboardCopy'
import overviewCss from './SwarmOverviewPane.module.css'
import css from './SwarmStagePane.module.css'
import { buildStageContentUrl } from './stage-content-url.ts'

const STAGE_STATUS_META = {
  released: ['released', 'stage.released', 0],
  missing: ['missing', 'stage.missing', 1],
  error: ['error', 'stage.loadError', 1],
  blocked: ['blocked', 'stage.blockedUrl', 1],
  localhostOffline: ['localhost-offline', 'stage.localhostOffline', 1],
  offline3d: ['3d-offline', 'stage.offline3d', 0],
  error3d: ['3d-error', 'stage.error3d', 1],
  offlineMermaid: ['mermaid-offline', 'stage.offlineMermaid', 0],
  errorMermaid: ['mermaid-error', 'stage.errorMermaid', 1],
} as const satisfies Record<string, readonly [string, SwarmLocaleKey, 0 | 1]>

export type StageNoticeKind = keyof typeof STAGE_STATUS_META

export function buildVersionedStageUrl(
  swarmId: string,
  artifactId: string,
  revision: number,
  nonce: number,
): string {
  const base = buildStageContentUrl({ swarmId, artifactId, revision })
  return nonce > 0 ? `${base}&r=${String(nonce)}` : base
}

export function StageCopyButton({
  dataTestId,
  idleKey,
  getText,
  t,
  className,
  withTitle = false,
}: {
  readonly dataTestId: string
  readonly idleKey: SwarmLocaleKey
  readonly getText: () => string
  readonly t: Translate<SwarmLocaleKey>
  readonly className?: string | undefined
  readonly withTitle?: boolean | undefined
}) {
  const { status, copy } = useClipboardCopy()
  const liveText =
    status === 'copied' ? t('stage.copied') : status === 'failed' ? t('stage.copyFailed') : ''
  const label = liveText.length > 0 ? liveText : t(idleKey)
  return (
    <>
      <button
        type="button"
        data-testid={dataTestId}
        aria-label={withTitle ? label : undefined}
        title={withTitle ? label : undefined}
        className={className}
        onClick={() => copy(getText())}
      >
        {label}
      </button>
      <output aria-live="polite" className={primitives['srOnly']}>
        {liveText}
      </output>
    </>
  )
}

export async function runStageFetch(
  fetchFn: typeof fetch,
  url: string,
  signal: AbortSignal,
  onFailure: (status: 'released' | 'missing' | 'error') => void,
  onResponse: (resp: Response) => Promise<void>,
  init?: RequestInit,
): Promise<void> {
  try {
    const resp = await fetchFn(url, { method: 'GET', cache: 'no-store', signal, ...init })
    if (signal.aborted) return
    await onResponse(resp)
  } catch {
    if (!signal.aborted) onFailure('error')
  }
}

export function resolveStageHttpErrorStatus(status: number): 'released' | 'missing' | 'error' {
  return status === 410 ? 'released' : status === 404 ? 'missing' : 'error'
}

export function StageLoadingNotice({ t }: { readonly t: Translate<SwarmLocaleKey> }) {
  return (
    <output data-testid="swarm-stage-loading" aria-busy="true" className={primitives['emptyBox']}>
      {t('stage.loading')}
    </output>
  )
}

export function StageDownloadLink({
  href,
  target,
  t,
  className,
}: {
  readonly href: string
  readonly target: string
  readonly t: Translate<SwarmLocaleKey>
  readonly className?: string | undefined
}) {
  const clean = target.trim().replaceAll('\\', '/')
  const name = clean.slice(clean.lastIndexOf('/') + 1)
  return (
    <a
      href={href}
      download={name}
      data-testid="swarm-stage-download"
      className={cx(
        primitives['pill'],
        primitives['focusRing'],
        overviewCss['subCardActionBtn'],
        className,
      )}
    >
      {t('stage.download')}
    </a>
  )
}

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
      role={isAlert ? 'alert' : 'status'}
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
