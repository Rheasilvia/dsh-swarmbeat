import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useState } from 'react'
import type { PostDeliveryDetail } from '@shared'
import { en, type SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import { useBoardState } from './BoardViewContext.tsx'
import css from './SwarmBoardPostRow.module.css'

export interface BoardDeliveryDrawerProps {
  readonly swarmId: string
  readonly seq: number
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch
}

function isPostDeliveryDetail(value: unknown): value is PostDeliveryDetail {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { seq?: unknown }).seq === 'number' &&
    typeof (value as { legacy?: unknown }).legacy === 'boolean' &&
    Array.isArray((value as { recipients?: unknown }).recipients) &&
    Array.isArray((value as { unresolved?: unknown }).unresolved)
  )
}

export function BoardDeliveryDrawer({ swarmId, seq, t, fetchImpl }: BoardDeliveryDrawerProps) {
  const { snapshot } = useBoardState()
  const resolvedFetch = fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
  const [state, setState] = useState<
    | { readonly kind: 'loading' }
    | { readonly kind: 'error' }
    | { readonly kind: 'ready'; readonly detail: PostDeliveryDetail }
  >(() => (resolvedFetch === undefined ? { kind: 'error' } : { kind: 'loading' }))

  useEffect(() => {
    if (resolvedFetch === undefined) return
    const controller = new AbortController()
    const url = `/api/agy-swarm/messages/delivery?swarmId=${encodeURIComponent(swarmId)}&seq=${String(seq)}`
    void resolvedFetch(url, { method: 'GET', signal: controller.signal })
      .then(async (resp) => {
        if (!resp.ok) throw new Error('delivery fetch failed')
        const data: unknown = await resp.json()
        if (controller.signal.aborted) return
        if (!isPostDeliveryDetail(data) || data.seq !== seq)
          throw new Error('invalid delivery payload')
        setState({ kind: 'ready', detail: data })
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ kind: 'error' })
      })
    return () => controller.abort()
  }, [resolvedFetch, seq, swarmId, snapshot])

  if (state.kind === 'loading') {
    return <div className={css['deliveryDrawer']}>{t('board.delivery.loading')}</div>
  }
  if (state.kind === 'error') {
    return <div className={css['deliveryDrawer']}>{t('board.delivery.error')}</div>
  }
  const { detail } = state
  const explain = (reason: string) => {
    const key = `board.delivery.reason.${reason}` as SwarmLocaleKey
    return Object.hasOwn(en, key) ? t(key) : reason
  }
  if (detail.legacy) {
    return <div className={css['deliveryDrawer']}>{t('board.delivery.legacy')}</div>
  }
  if (!detail.recipients.length && !detail.unresolved.length) {
    return <div className={css['deliveryDrawer']}>{t('board.delivery.empty')}</div>
  }
  return (
    <div className={cx(primitives['col'], css['deliveryDrawer'])}>
      {detail.unresolved.length > 0 ? (
        <div className={primitives['rowWrap']}>
          <span className={css['deliveryLabel']}>{t('board.delivery.unresolved')}</span>
          {detail.unresolved.map((token) => (
            <span key={token} className={cx(primitives['pill'], css['deliveryBadgeWarn'])}>
              {token}
            </span>
          ))}
        </div>
      ) : null}
      {detail.recipients.map((entry) => (
        <div key={entry.recipient} className={cx(primitives['rowWrap'], css['deliveryRow'])}>
          <span className={primitives['mono']}>{`@${entry.recipient}`}</span>
          <span className={cx(primitives['pill'], css['deliveryBadge'])} data-status={entry.status}>
            {t(`board.delivery.status.${entry.status}` as SwarmLocaleKey)}
          </span>
          <span className={cx(primitives['pill'], css['deliveryBadge'])}>
            {t(`board.delivery.read.${entry.read_status}` as SwarmLocaleKey)}
          </span>
          {entry.reason ? (
            <span className={css['deliveryReason']}>{explain(entry.reason)}</span>
          ) : null}
        </div>
      ))}
    </div>
  )
}
