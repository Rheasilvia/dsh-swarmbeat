import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useMemo } from 'react'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { canOpenWorkerChat, colorForBoardAgent } from '@client/domain/member-display'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import { useBoardActions, useBoardState } from './BoardViewContext.tsx'
import css from './SwarmOverviewPane.module.css'
import {
  deriveOverviewFromBoard,
  workstreamIdForMember,
  workstreamStateLocaleKey,
} from './derived-overview.ts'

export interface SwarmOverviewPaneProps {
  readonly t: Translate<SwarmLocaleKey>
}

export function SwarmOverviewPane({ t }: SwarmOverviewPaneProps) {
  const { snapshot, messages, overview, knownSeqs, latestPostByAgent } = useBoardState()
  const { jumpSeq, onOpenWorkerChat } = useBoardActions()
  const headSeq = snapshot.head
  const isDerived = overview.status === 'empty'
  const headlineText = snapshot.finished
    ? t('overview.derivedHeadlineDone')
    : t('overview.derivedHeadlineActive')

  const effectiveOverview = useMemo(
    () =>
      overview.status === 'ready'
        ? overview.view
        : deriveOverviewFromBoard(snapshot, messages, headlineText, latestPostByAgent),
    [headlineText, latestPostByAgent, messages, overview, snapshot],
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
      <div className={primitives['emptyBox']} data-testid="swarm-overview-empty">
        {t('overview.empty')}
      </div>
    )
  }

  return (
    <div className={cx(primitives['col'], primitives['minW0'], css['overviewStack'])}>
      {isDerived ? (
        <output className={css['derivedBanner']} data-testid="swarm-overview-derived">
          {t('overview.derivedBadge')}
        </output>
      ) : effectiveOverview.as_of_seq < headSeq ? (
        <output className={css['staleBanner']} data-testid="swarm-overview-stale">
          {`${t('overview.stale')} (#${String(effectiveOverview.as_of_seq)} < #${String(headSeq)})`}
        </output>
      ) : null}

      <article className={cx(primitives['minW0'], css['overviewCard'])}>
        <div className={cx(primitives['rowWrap'], css['overviewHeader'])}>
          <h3 className={css['overviewGoal']}>{effectiveOverview.goal.title}</h3>
          <span className={cx(primitives['pill'], css['phasePill'])}>
            {`${t('overview.phase')}: ${effectiveOverview.phase.label} (${String(effectiveOverview.phase.index)}/${String(effectiveOverview.phase.total)})`}
          </span>
        </div>
        <p className={css['overviewHeadline']}>{effectiveOverview.headline}</p>
        <p className={css['overviewSummary']}>{effectiveOverview.running_summary}</p>
        <div className={cx(primitives['tabular'], css['overviewAsOf'])}>
          {`${t('overview.asOf')} #${String(effectiveOverview.as_of_seq)}`}
        </div>
      </article>

      {effectiveOverview.workstreams.length > 0 ? (
        <section
          className={cx(primitives['col'], primitives['minW0'], css['overviewSection'])}
          aria-label={t('overview.workstreams')}
        >
          <h4 className={css['sectionHeading']}>{t('overview.workstreams')}</h4>
          <div className={cx(primitives['minW0'], css['overviewGrid'])}>
            {effectiveOverview.workstreams.map((ws) => {
              const normalizedTitle = ws.short.title.replace(/^@/u, '').toLowerCase()
              const matchedMember =
                snapshot.members.find(
                  (m) =>
                    m.name.toLowerCase() === normalizedTitle ||
                    workstreamIdForMember(m.name) === ws.id,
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
                <article key={ws.id} className={cx(primitives['minW0'], css['subCard'])}>
                  <div className={cx(primitives['row'], css['subCardHead'])}>
                    <span
                      className={cx(
                        primitives['inlineRow'],
                        primitives['minW0'],
                        css['subCardIdentity'],
                      )}
                    >
                      <span
                        className={primitives['dot']}
                        style={{ backgroundColor: colorForBoardAgent(dotName) }}
                        aria-hidden="true"
                      />
                      <strong className={css['subCardTitle']}>{ws.short.title}</strong>
                    </span>
                    <span
                      className={cx(primitives['pill'], css['statePill'])}
                      data-state={ws.state}
                    >
                      {t(workstreamStateLocaleKey(ws.state))}
                    </span>
                  </div>
                  <p className={css['subCardBody']}>{ws.short.line}</p>
                  {validSeq !== null || canOpenChat ? (
                    <div className={cx(primitives['rowWrap'], css['subCardActions'])}>
                      {validSeq !== null ? (
                        <button
                          type="button"
                          className={cx(
                            primitives['pill'],
                            primitives['tabular'],
                            primitives['focusRing'],
                            css['subCardActionBtn'],
                          )}
                          onClick={() => jumpSeq(validSeq)}
                        >
                          {`#${String(validSeq)}`}
                        </button>
                      ) : null}
                      {canOpenChat ? (
                        <button
                          type="button"
                          className={cx(
                            primitives['pill'],
                            primitives['tabular'],
                            primitives['focusRing'],
                            css['subCardActionBtn'],
                          )}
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
        <section
          className={cx(primitives['col'], primitives['minW0'], css['overviewSection'])}
          aria-label={t('overview.attention')}
        >
          <h4 className={css['sectionHeading']}>{t('overview.attention')}</h4>
          <div className={cx(primitives['minW0'], css['overviewGrid'])}>
            {effectiveOverview.attention.map((item) => (
              <article key={item.id} className={cx(primitives['minW0'], css['subCard'])}>
                <div className={cx(primitives['row'], css['subCardHead'])}>
                  <strong className={css['subCardTitle']}>{item.short.title}</strong>
                  <span className={cx(primitives['pill'], css['metaTag'])}>
                    {`${item.kind} · ${item.severity}`}
                  </span>
                </div>
                <p className={css['subCardBody']}>{item.short.line}</p>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {effectiveOverview.milestones.length > 0 ? (
        <section
          className={cx(primitives['col'], primitives['minW0'], css['overviewSection'])}
          aria-label={t('overview.milestones')}
        >
          <h4 className={css['sectionHeading']}>{t('overview.milestones')}</h4>
          <ul className={css['simpleList']}>
            {effectiveOverview.milestones.map((ms) => (
              <li key={ms.id}>{ms.title}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {effectiveOverview.risks.length > 0 ? (
        <section
          className={cx(primitives['col'], primitives['minW0'], css['overviewSection'])}
          aria-label={t('overview.risks')}
        >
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
