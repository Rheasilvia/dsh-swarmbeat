import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import { colorForBoardAgent } from '@client/domain/board-wake-parser'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { canOpenWorkerChat, resolveMemberDisplayState } from '@client/domain/member-display'
import {
  deriveWorkerSurfaceSummary,
  resolveSwarmDisplayTitle,
} from '@client/domain/swarm-surface-state'
import { ChevronIcon } from '@client/components/SwarmIcons'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmSessionSection.module.css'

export interface SwarmSessionSectionProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
  readonly onDismissOverlay?: () => void
}

export function SwarmSessionSection({
  snapshot,
  t,
  onOpenBoard,
  onOpenWorkerChat,
  onDismissOverlay,
}: SwarmSessionSectionProps) {
  const detailsId = useId()
  const [expandedSwarmId, setExpandedSwarmId] = useState<string | null>(null)
  const summary = deriveWorkerSurfaceSummary(snapshot)

  if (snapshot === null || !summary.hasWorkersOrHistory) {
    return null
  }

  const expanded = expandedSwarmId === snapshot.swarmId
  const titleText = resolveSwarmDisplayTitle(snapshot, t('section.title'))
  const workers = snapshot.finished ? summary.allWorkers : summary.liveWorkers
  const dotState = snapshot.finished
    ? 'finished'
    : summary.counts.paused > 0
      ? 'attention'
      : 'active'

  return (
    <section
      className={`${tokensCss['swarmTokens']} ${css['panel']}`}
      data-testid="swarm-session-section"
      data-expanded={expanded ? 'true' : 'false'}
      aria-label={t('section.title')}
    >
      <div className={css['summaryRow']}>
        <button
          type="button"
          className={css['summaryToggle']}
          aria-expanded={expanded}
          aria-controls={detailsId}
          title={expanded ? t('section.collapse') : t('section.expand')}
          onClick={() => {
            setExpandedSwarmId((prev) => (prev === snapshot.swarmId ? null : snapshot.swarmId))
          }}
        >
          <ChevronIcon open={expanded} direction="right" className={css['chevron']} />
          <span className={css['dot']} data-state={dotState} aria-hidden="true" />
          <span className={css['swarmTitle']} title={titleText}>
            {titleText}
          </span>
          {snapshot.finished ? (
            <span className={css['statusBadge']} data-state="finished">
              {t('section.finished')}
            </span>
          ) : summary.counts.paused > 0 ? (
            <span className={css['statusBadge']} data-state="attention">
              {t('state.paused')}
            </span>
          ) : null}
        </button>

        {onOpenBoard !== undefined ? (
          <button
            type="button"
            className={css['boardButton']}
            onClick={() => {
              onOpenBoard()
              onDismissOverlay?.()
            }}
          >
            {t('section.boardButton')}
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div id={detailsId} className={css['details']} data-testid="swarm-session-details">
          {workers.length === 0 ? (
            <p className={css['emptyHint']}>{t('section.noLiveWorkers')}</p>
          ) : (
            <ul className={css['workerList']} aria-label={t('board.tabs.members')}>
              {workers.map((member) => {
                const displayState = resolveMemberDisplayState(member)
                const canOpen = onOpenWorkerChat !== undefined && canOpenWorkerChat(member)
                return (
                  <li key={member.name} className={css['workerRow']} data-state={displayState}>
                    <span
                      className={css['workerDot']}
                      style={{ backgroundColor: colorForBoardAgent(member.name) }}
                      aria-hidden="true"
                    />
                    {canOpen ? (
                      <button
                        type="button"
                        className={css['workerLink']}
                        title={`${t('dock.openWorker')}: @${member.name}`}
                        onClick={() => {
                          onOpenWorkerChat(member)
                          onDismissOverlay?.()
                        }}
                      >
                        {`@${member.name}`}
                      </button>
                    ) : (
                      <span className={css['workerName']}>{`@${member.name}`}</span>
                    )}
                    <span className={css['workerState']}>{t(`state.${displayState}`)}</span>
                  </li>
                )
              })}
            </ul>
          )}

          <dl className={css['counts']}>
            <div className={css['countItem']}>
              <dt className={css['countLabel']}>{t('section.live')}</dt>
              <dd className={css['countValue']}>{summary.counts.live}</dd>
            </div>
            <div className={css['countItem']}>
              <dt className={css['countLabel']}>{t('section.working')}</dt>
              <dd className={css['countValue']}>{summary.counts.working}</dd>
            </div>
            <div className={css['countItem']}>
              <dt className={css['countLabel']}>{t('section.waiting')}</dt>
              <dd className={css['countValue']}>{summary.counts.waiting}</dd>
            </div>
            <div className={css['countItem']}>
              <dt className={css['countLabel']}>{t('section.head')}</dt>
              <dd className={css['countValue']}>{`#${String(snapshot.head)}`}</dd>
            </div>
          </dl>
        </div>
      ) : null}
    </section>
  )
}
