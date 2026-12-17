import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { canOpenWorkerChat, resolveMemberDisplayState } from '@client/domain/member-display'
import {
  deriveWorkerSurfaceSummary,
  resolveSwarmDisplayTitle,
} from '@client/domain/swarm-surface-state'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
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
      className={cx(tokensCss['swarmTokens'], primitives['shrink0'], css['root'])}
      data-testid="swarm-status-bar"
      aria-label={`${titleText} (${t('board.status.running')})`}
    >
      <div className={cx(primitives['col'], css['body'])}>
        <div className={cx(primitives['row'], primitives['minW0'], css['topRow'])}>
          <span className={cx(primitives['shrink0'], css['pulseDot'])} aria-hidden="true" />
          <div className={cx(primitives['rowWrap'], primitives['grow'], css['titleGroup'])}>
            <span className={cx(primitives['ellipsis'], css['title'])}>{titleText}</span>
            <span
              className={cx(
                primitives['pill'],
                primitives['shrink0'],
                primitives['tabular'],
                css['countPill'],
              )}
            >
              {`${String(summary.counts.working)}/${String(summary.counts.live)} ${t('dock.runningCount')}`}
            </span>
            {summary.coordinatorWaitingForWorkers ? (
              <span
                className={cx(
                  primitives['pill'],
                  primitives['shrink0'],
                  primitives['tabular'],
                  css['waitingPill'],
                )}
              >
                {t('dock.coordinatorWaiting')}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className={cx(primitives['shrink0'], primitives['focusRing'], css['openBoardButton'])}
            onClick={onOpenBoard}
          >
            {t('section.openBoard')}
          </button>
        </div>

        <div className={cx(primitives['rowWrap'], primitives['minW0'], css['bottomRow'])}>
          <div className={cx(primitives['rowWrap'], css['workers'])}>
            {summary.liveWorkers.map((member) => {
              const canOpen = onOpenWorkerChat !== undefined && canOpenWorkerChat(member)
              const displayState = resolveMemberDisplayState(member)
              const stateLabel = t(`state.${displayState}`)
              if (canOpen) {
                return (
                  <button
                    key={member.name}
                    type="button"
                    className={cx(
                      primitives['pill'],
                      primitives['mono'],
                      primitives['focusRing'],
                      css['workerButton'],
                    )}
                    data-state={displayState}
                    title={`${t('dock.openWorker')}: @${member.name}`}
                    onClick={() => onOpenWorkerChat(member)}
                  >
                    <span className={cx(primitives['dot'], css['workerDot'])} aria-hidden="true" />
                    <span>{`@${member.name}`}</span>
                    <span className={css['workerStateText']}>{stateLabel}</span>
                  </button>
                )
              }
              return (
                <span
                  key={member.name}
                  className={cx(primitives['pill'], primitives['mono'], css['workerBadge'])}
                  data-state={displayState}
                >
                  <span className={cx(primitives['dot'], css['workerDot'])} aria-hidden="true" />
                  <span>{`@${member.name}`}</span>
                  <span className={css['workerStateText']}>{stateLabel}</span>
                </span>
              )
            })}
          </div>

          <span className={cx(primitives['minW0'], primitives['ellipsis'], css['latestLine'])}>
            {latestPost !== null
              ? `${t('dock.latestPrefix')} #${String(latestPost.seq)} @${latestPost.agent}: ${latestPost.preview}`
              : t('dock.noPosts')}
          </span>
        </div>
      </div>
    </section>
  )
}
