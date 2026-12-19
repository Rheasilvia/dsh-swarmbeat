import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  canOpenWorkerChat,
  colorForBoardAgent,
  resolveMemberDisplayState,
} from '@client/domain/member-display'
import {
  deriveWorkerSurfaceSummary,
  resolveSwarmDisplayTitle,
} from '@client/domain/swarm-surface-state'
import { ChevronIcon } from '@client/components/SwarmIcons'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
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
      className={cx(tokensCss['swarmTokens'], primitives['col'], primitives['minW0'], css['panel'])}
      data-testid="swarm-session-section"
      data-expanded={expanded ? 'true' : 'false'}
      aria-label={t('section.title')}
    >
      <div className={cx(primitives['row'], primitives['minW0'], css['summaryRow'])}>
        <button
          type="button"
          className={cx(
            primitives['row'],
            primitives['grow'],
            primitives['focusRingTight'],
            css['summaryToggle'],
          )}
          aria-expanded={expanded}
          aria-controls={detailsId}
          title={expanded ? t('section.collapse') : t('section.expand')}
          onClick={() => {
            setExpandedSwarmId((prev) => (prev === snapshot.swarmId ? null : snapshot.swarmId))
          }}
        >
          <ChevronIcon
            open={expanded}
            direction="right"
            className={cx(primitives['shrink0'], css['chevron'])}
          />
          <span
            className={cx(primitives['dot'], css['dot'])}
            data-state={dotState}
            aria-hidden="true"
          />
          <span
            className={cx(primitives['grow'], primitives['ellipsis'], css['swarmTitle'])}
            title={titleText}
          >
            {titleText}
          </span>
          {snapshot.finished ? (
            <span
              className={cx(primitives['pill'], primitives['shrink0'], css['statusBadge'])}
              data-state="finished"
            >
              {t('section.finished')}
            </span>
          ) : summary.counts.paused > 0 ? (
            <span
              className={cx(primitives['pill'], primitives['shrink0'], css['statusBadge'])}
              data-state="attention"
            >
              {summary.pausedWorkers.some((m) => m.pauseState === 'unconfirmed')
                ? t('state.unconfirmed')
                : summary.pausedWorkers.some((m) => m.pauseState === 'stopping')
                  ? t('state.stopping')
                  : t('state.paused')}
            </span>
          ) : null}
        </button>

        {onOpenBoard !== undefined ? (
          <button
            type="button"
            className={cx(primitives['shrink0'], primitives['focusRingTight'], css['boardButton'])}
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
        <div
          id={detailsId}
          className={cx(primitives['col'], primitives['minW0'], css['details'])}
          data-testid="swarm-session-details"
        >
          {workers.length === 0 ? (
            <p className={css['emptyHint']}>{t('section.noLiveWorkers')}</p>
          ) : (
            <ul
              className={cx(primitives['col'], css['workerList'])}
              aria-label={t('board.tabs.members')}
            >
              {workers.map((member) => {
                const displayState = resolveMemberDisplayState(member)
                const canOpen = onOpenWorkerChat !== undefined && canOpenWorkerChat(member)
                return (
                  <li
                    key={member.name}
                    className={cx(primitives['row'], primitives['minW0'], css['workerRow'])}
                    data-state={displayState}
                  >
                    <span
                      className={primitives['dot']}
                      style={{ backgroundColor: colorForBoardAgent(member.name) }}
                      aria-hidden="true"
                    />
                    {canOpen ? (
                      <button
                        type="button"
                        className={cx(
                          primitives['grow'],
                          primitives['ellipsis'],
                          primitives['mono'],
                          primitives['focusRingTight'],
                          css['workerLink'],
                        )}
                        title={`${t('dock.openWorker')}: @${member.name}`}
                        onClick={() => {
                          onOpenWorkerChat(member)
                          onDismissOverlay?.()
                        }}
                      >
                        {`@${member.name}`}
                      </button>
                    ) : (
                      <span
                        className={cx(
                          primitives['grow'],
                          primitives['ellipsis'],
                          primitives['mono'],
                          css['workerName'],
                        )}
                      >
                        {`@${member.name}`}
                      </span>
                    )}
                    <span className={cx(primitives['shrink0'], css['workerState'])}>
                      {t(`state.${displayState}`)}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}

          <dl className={cx(primitives['rowWrap'], css['counts'])}>
            <div className={cx(primitives['inlineRow'], primitives['minW0'], css['countItem'])}>
              <dt className={css['countLabel']}>{t('section.live')}</dt>
              <dd className={cx(primitives['tabular'], css['countValue'])}>
                {summary.counts.live}
              </dd>
            </div>
            <div className={cx(primitives['inlineRow'], primitives['minW0'], css['countItem'])}>
              <dt className={css['countLabel']}>{t('section.working')}</dt>
              <dd className={cx(primitives['tabular'], css['countValue'])}>
                {summary.counts.working}
              </dd>
            </div>
            <div className={cx(primitives['inlineRow'], primitives['minW0'], css['countItem'])}>
              <dt className={css['countLabel']}>{t('section.waiting')}</dt>
              <dd className={cx(primitives['tabular'], css['countValue'])}>
                {summary.counts.waiting}
              </dd>
            </div>
            <div className={cx(primitives['inlineRow'], primitives['minW0'], css['countItem'])}>
              <dt className={css['countLabel']}>{t('section.head')}</dt>
              <dd className={cx(primitives['tabular'], css['countValue'])}>
                {`#${String(snapshot.head)}`}
              </dd>
            </div>
          </dl>
        </div>
      ) : null}
    </section>
  )
}
