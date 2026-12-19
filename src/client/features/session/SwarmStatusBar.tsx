import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  formatStageRevision,
  type StageSnapshot,
  type SwarmMemberView,
  type SwarmProjectionSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { canOpenWorkerChat, resolveMemberDisplayState } from '@client/domain/member-display'
import {
  deriveWorkerSurfaceSummary,
  resolveSwarmDisplayTitle,
} from '@client/domain/swarm-surface-state'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import type { StageHostMode } from '@client/state/preferences'
import css from './SwarmStatusBar.module.css'

export interface SwarmStatusBarProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
  readonly stage?: StageSnapshot | null | undefined
  readonly stageHost?: StageHostMode | undefined
  readonly stageOpen?: boolean | undefined
  readonly stageMinimized?: boolean | undefined
  readonly selectedStageArtifactId?: string | null | undefined
  readonly onOpenStagePip?: (() => void) | undefined
  readonly onOpenStageBoard?: (() => void) | undefined
}

export function SwarmStatusBar({
  snapshot,
  t,
  onOpenBoard,
  onOpenWorkerChat,
  stage,
  stageHost = 'pip',
  stageOpen = false,
  stageMinimized = false,
  selectedStageArtifactId,
  onOpenStagePip,
  onOpenStageBoard,
}: SwarmStatusBarProps) {
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (snapshot === null || !summary.hasActiveLiveWorkers) return null

  const titleText = resolveSwarmDisplayTitle(snapshot, t('section.title'))
  const latestPost = snapshot.latest_post ?? null
  const artifacts = stage?.artifacts ?? []
  const activeArtifact =
    !snapshot.finished && artifacts.length > 0
      ? ((selectedStageArtifactId != null
          ? artifacts.find((item) => item.id === selectedStageArtifactId)
          : undefined) ?? artifacts.reduce((a, b) => (b.updatedAt >= a.updatedAt ? b : a)))
      : null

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

        {activeArtifact !== null ? (
          <div
            className={cx(primitives['row'], primitives['minW0'], css['stageRow'])}
            data-testid="swarm-status-stage-indicator"
          >
            <span className={cx(primitives['pill'], primitives['shrink0'], css['countPill'])}>
              {t('board.tabs.stage')}
            </span>
            <span className={cx(primitives['grow'], primitives['ellipsis'], css['stageTitle'])}>
              {`${activeArtifact.title} · ${formatStageRevision(activeArtifact.revision)}` +
                (activeArtifact.source === 'refresh' ? ' · ' + t('stage.updated') : '')}
            </span>
            {artifacts.length > 1 ? (
              <span
                className={cx(
                  primitives['pill'],
                  primitives['shrink0'],
                  primitives['tabular'],
                  css['countPill'],
                )}
              >
                {String(artifacts.length)}
              </span>
            ) : null}
            <div
              className={cx(primitives['inlineRow'], primitives['shrink0'], css['stageActions'])}
            >
              {(
                [
                  [
                    onOpenStagePip,
                    'swarm-status-stage-pip',
                    stageOpen && !stageMinimized && stageHost === 'pip',
                    t('stage.pipTitle'),
                  ],
                  [
                    onOpenStageBoard,
                    'swarm-status-stage-board',
                    stageOpen && stageHost === 'board-tab',
                    t('status.stageBoard'),
                  ],
                ] as const
              ).map(([handler, testId, pressed, label]) =>
                handler !== undefined ? (
                  <button
                    key={testId}
                    type="button"
                    data-testid={testId}
                    aria-pressed={pressed}
                    className={cx(primitives['focusRing'], css['stageSwitchBtn'])}
                    onClick={handler}
                  >
                    {label}
                  </button>
                ) : null,
              )}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
