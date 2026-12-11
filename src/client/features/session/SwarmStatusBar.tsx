import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { canOpenWorkerChat, resolveMemberDisplayState } from '@client/domain/member-display'
import {
  deriveWorkerSurfaceSummary,
  resolveSwarmDisplayTitle,
} from '@client/domain/swarm-surface-state'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmStatusBar.module.css'

export interface SwarmStatusBarProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

export function SwarmStatusBar({
  snapshot,
  t,
  onOpenBoard,
  onOpenWorkerChat,
}: SwarmStatusBarProps) {
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (snapshot === null || !summary.hasActiveLiveWorkers) return null

  const titleText = resolveSwarmDisplayTitle(snapshot, t('section.title'))
  const latestPost = snapshot.latest_post ?? null

  return (
    <section
      className={`${tokensCss['swarmTokens']} ${css['root']}`}
      data-testid="swarm-status-bar"
      aria-label={`${titleText} (${t('board.status.running')})`}
    >
      <div className={css['body']}>
        <div className={css['topRow']}>
          <span className={css['pulseDot']} aria-hidden="true" />
          <div className={css['titleGroup']}>
            <span className={css['title']}>{titleText}</span>
            <span className={css['countPill']}>
              {`${String(summary.counts.working)}/${String(summary.counts.live)} ${t('dock.runningCount')}`}
            </span>
            {summary.coordinatorWaitingForWorkers ? (
              <span className={css['waitingPill']}>{t('dock.coordinatorWaiting')}</span>
            ) : null}
          </div>
          <button type="button" className={css['openBoardButton']} onClick={onOpenBoard}>
            {t('section.openBoard')}
          </button>
        </div>

        <div className={css['bottomRow']}>
          <div className={css['workers']}>
            {summary.liveWorkers.map((member) => {
              const canOpen = onOpenWorkerChat !== undefined && canOpenWorkerChat(member)
              const displayState = resolveMemberDisplayState(member)
              const stateLabel = t(`state.${displayState}`)
              if (canOpen) {
                return (
                  <button
                    key={member.name}
                    type="button"
                    className={css['workerButton']}
                    data-state={displayState}
                    title={`${t('dock.openWorker')}: @${member.name}`}
                    onClick={() => onOpenWorkerChat(member)}
                  >
                    <span className={css['workerDot']} aria-hidden="true" />
                    <span>{`@${member.name}`}</span>
                    <span className={css['workerStateText']}>{stateLabel}</span>
                  </button>
                )
              }
              return (
                <span key={member.name} className={css['workerBadge']} data-state={displayState}>
                  <span className={css['workerDot']} aria-hidden="true" />
                  <span>{`@${member.name}`}</span>
                  <span className={css['workerStateText']}>{stateLabel}</span>
                </span>
              )
            })}
          </div>

          <span className={css['latestLine']}>
            {latestPost !== null
              ? `${t('dock.latestPrefix')} #${String(latestPost.seq)} @${latestPost.agent}: ${latestPost.preview}`
              : t('dock.noPosts')}
          </span>
        </div>
      </div>
    </section>
  )
}
