import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useMemo } from 'react'
import type {
  DecoratedBoardMessage,
  SwarmMemberView,
  SwarmProjectionSnapshot,
} from '../../../../protocol/index.ts'
import { colorForBoardAgent } from '../../domain/board-wake-parser.ts'
import { deriveOverviewFromBoard } from '../../domain/derived-overview.ts'
import type { SwarmLocaleKey } from '../../domain/locales.ts'
import { canOpenWorkerChat, workstreamStateLocaleKey } from '../../domain/member-display.ts'
import type { BoardOverviewState } from '../../state/board-sync-types.ts'
import css from './SwarmOverviewPane.module.css'

export interface SwarmOverviewPaneProps {
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly overview: BoardOverviewState
  readonly knownSeqs: ReadonlySet<number>
  readonly t: Translate<SwarmLocaleKey>
  readonly onJumpSeq: (seq: number) => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

export function SwarmOverviewPane({
  snapshot,
  messages,
  overview,
  knownSeqs,
  t,
  onJumpSeq,
  onOpenWorkerChat,
}: SwarmOverviewPaneProps) {
  const headSeq = snapshot.head
  const isDerived = overview.status === 'empty'
  const headlineText = snapshot.finished
    ? t('overview.derivedHeadlineDone')
    : t('overview.derivedHeadlineActive')

  const effectiveOverview = useMemo(
    () =>
      overview.status === 'ready'
        ? overview.view
        : deriveOverviewFromBoard(snapshot, messages, headlineText),
    [headlineText, messages, overview, snapshot],
  )

  if (overview.status === 'error') {
    return (
      <div className={css['errorBox']} data-testid="swarm-overview-error" role="alert">
        <strong>{t('overview.error')}</strong>
        {overview.error.length > 0 ? <span>{`: ${overview.error}`}</span> : null}
      </div>
    )
  }

  if (overview.status === 'empty' && snapshot.members.length === 0 && messages.length === 0) {
    return (
      <div className={css['emptyBox']} data-testid="swarm-overview-empty">
        {t('overview.empty')}
      </div>
    )
  }

  return (
    <div className={css['overviewStack']}>
      {isDerived ? (
        <output className={css['derivedBanner']} data-testid="swarm-overview-derived">
          {t('overview.derivedBadge')}
        </output>
      ) : effectiveOverview.as_of_seq < headSeq ? (
        <output className={css['staleBanner']} data-testid="swarm-overview-stale">
          {`${t('overview.stale')} (#${String(effectiveOverview.as_of_seq)} < #${String(headSeq)})`}
        </output>
      ) : null}

      <article className={css['overviewCard']}>
        <div className={css['overviewHeader']}>
          <h3 className={css['overviewGoal']}>{effectiveOverview.goal.title}</h3>
          <span className={css['phasePill']}>
            {`${t('overview.phase')}: ${effectiveOverview.phase.label} (${String(effectiveOverview.phase.index)}/${String(effectiveOverview.phase.total)})`}
          </span>
        </div>
        <p className={css['overviewHeadline']}>{effectiveOverview.headline}</p>
        <p className={css['overviewSummary']}>{effectiveOverview.running_summary}</p>
        <div className={css['overviewAsOf']}>
          {`${t('overview.asOf')} #${String(effectiveOverview.as_of_seq)}`}
        </div>
      </article>

      {effectiveOverview.workstreams.length > 0 ? (
        <section className={css['overviewSection']} aria-label={t('overview.workstreams')}>
          <h4 className={css['sectionHeading']}>{t('overview.workstreams')}</h4>
          <div className={css['overviewGrid']}>
            {effectiveOverview.workstreams.map((ws) => {
              const normalizedTitle = ws.short.title.replace(/^@/u, '').toLowerCase()
              const matchedMember =
                snapshot.members.find(
                  (m) =>
                    m.name.toLowerCase() === normalizedTitle ||
                    `ws-${m.name.replace(/[^a-z0-9-]/gu, '-')}` === ws.id,
                ) ?? null
              const dotName = matchedMember?.name ?? (normalizedTitle || ws.id)
              const firstRefSeq = ws.refs
                .map((ref) => /^#(\d+)$/u.exec(ref)?.[1])
                .find((val): val is string => val !== undefined)
              const seqNum = firstRefSeq !== undefined ? Number(firstRefSeq) : null
              const validSeq = seqNum !== null && knownSeqs.has(seqNum) ? seqNum : null
              const canOpenChat =
                onOpenWorkerChat !== undefined &&
                matchedMember !== null &&
                canOpenWorkerChat(matchedMember)
              return (
                <article key={ws.id} className={css['subCard']}>
                  <div className={css['subCardHead']}>
                    <span className={css['subCardIdentity']}>
                      <span
                        className={css['agentDot']}
                        style={{ backgroundColor: colorForBoardAgent(dotName) }}
                        aria-hidden="true"
                      />
                      <strong className={css['subCardTitle']}>{ws.short.title}</strong>
                    </span>
                    <span className={css['statePill']} data-state={ws.state}>
                      {t(workstreamStateLocaleKey(ws.state))}
                    </span>
                  </div>
                  <p className={css['subCardBody']}>{ws.short.line}</p>
                  {validSeq !== null || canOpenChat ? (
                    <div className={css['subCardActions']}>
                      {validSeq !== null ? (
                        <button
                          type="button"
                          className={css['subCardActionBtn']}
                          onClick={() => onJumpSeq(validSeq)}
                        >
                          {`#${String(validSeq)}`}
                        </button>
                      ) : null}
                      {canOpenChat ? (
                        <button
                          type="button"
                          className={css['subCardActionBtn']}
                          onClick={() => onOpenWorkerChat(matchedMember)}
                        >
                          {t('overview.openChat')}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        </section>
      ) : null}

      {effectiveOverview.attention.length > 0 ? (
        <section className={css['overviewSection']} aria-label={t('overview.attention')}>
          <h4 className={css['sectionHeading']}>{t('overview.attention')}</h4>
          <div className={css['overviewGrid']}>
            {effectiveOverview.attention.map((item) => (
              <article key={item.id} className={css['subCard']}>
                <div className={css['subCardHead']}>
                  <strong className={css['subCardTitle']}>{item.short.title}</strong>
                  <span className={css['metaTag']}>{`${item.kind} · ${item.severity}`}</span>
                </div>
                <p className={css['subCardBody']}>{item.short.line}</p>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {effectiveOverview.milestones.length > 0 ? (
        <section className={css['overviewSection']} aria-label={t('overview.milestones')}>
          <h4 className={css['sectionHeading']}>{t('overview.milestones')}</h4>
          <ul className={css['simpleList']}>
            {effectiveOverview.milestones.map((ms) => (
              <li key={ms.id}>{ms.title}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {effectiveOverview.risks.length > 0 ? (
        <section className={css['overviewSection']} aria-label={t('overview.risks')}>
          <h4 className={css['sectionHeading']}>{t('overview.risks')}</h4>
          <ul className={css['simpleList']}>
            {effectiveOverview.risks.map((risk) => (
              <li key={risk.id}>{`${risk.title} (${risk.severity})`}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
