import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '#protocol'
import { colorForBoardAgent } from '#client/domain/board-wake-parser'
import type { SwarmLocaleKey } from '#client/domain/locales'
import { canOpenWorkerChat, resolveMemberDisplayState } from '#client/domain/member-display'
import { ChevronIcon } from '#client/primitives/SwarmIcons'
import tokensCss from '#client/primitives/tokens.module.css'
import {
  useOptionalUiPreferences,
  type RunPanelPhaseKey,
  type UiPreferencesStore,
} from '#client/state/ui-preferences-store'
import css from './SwarmRunPanel.module.css'

export interface SwarmRunPanelProps {
  readonly snapshot: SwarmProjectionSnapshot
  readonly prefsStore?: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
  readonly onOpenGraph?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

export function SwarmRunPanel({
  snapshot,
  prefsStore,
  t,
  onOpenBoard,
  onOpenGraph,
  onOpenWorkerChat,
}: SwarmRunPanelProps) {
  const bodyId = useId()
  const prefs = useOptionalUiPreferences(prefsStore)
  const hasAttention = snapshot.members.some((member) => member.paused)
  const phaseKey: RunPanelPhaseKey = snapshot.finished
    ? 'finished'
    : hasAttention
      ? 'attention'
      : 'running'
  const defaultOpen = phaseKey !== 'finished'
  const [localOverride, setLocalOverride] = useState<{
    readonly phaseKey: RunPanelPhaseKey
    readonly open: boolean
  } | null>(null)
  const effectiveOverride =
    prefsStore !== undefined
      ? (prefs?.swarms[snapshot.swarmId]?.runPanelOverride ?? null)
      : localOverride
  const open =
    effectiveOverride !== null && effectiveOverride.phaseKey === phaseKey
      ? effectiveOverride.open
      : defaultOpen

  const workers = snapshot.members.filter((member) => member.role !== 'coordinator')
  const orderedWorkers = [
    ...workers.filter((member) => !member.killed),
    ...workers.filter((member) => member.killed),
  ]

  const statusLabel = snapshot.finished
    ? t('board.status.finished')
    : hasAttention
      ? t('runPanel.attention')
      : snapshot.counts.working > 0
        ? t('board.status.running')
        : t('board.status.waiting')

  const liveWorkersCount = workers.filter((member) => !member.killed).length
  const workingWorkersCount = workers.filter(
    (member) => !member.killed && member.state === 'working',
  ).length
  const workersUnit = workers.length === 1 ? t('runPanel.worker') : t('runPanel.workers')
  const summaryMeta = snapshot.finished
    ? `${String(workers.length)} ${workersUnit} · #${String(snapshot.head)}`
    : workingWorkersCount > 0
      ? `${String(workingWorkersCount)}/${String(Math.max(1, liveWorkersCount))} ${t('runPanel.running')}`
      : `${String(workers.length)} ${workersUnit}`

  const titleText = snapshot.title || t('board.title')

  return (
    <section
      className={`${tokensCss['swarmTokens']} ${css['root']}`}
      data-testid="swarm-run-panel"
      data-phase={phaseKey}
      data-open={open ? 'true' : 'false'}
      aria-label={titleText}
    >
      <div className={css['header']}>
        <button
          type="button"
          className={css['toggleButton']}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => {
            const nextOverride = { phaseKey, open: !open }
            if (prefsStore !== undefined) {
              prefsStore.setRunPanelOverride(snapshot.swarmId, nextOverride)
            } else {
              setLocalOverride(nextOverride)
            }
          }}
        >
          <ChevronIcon open={open} direction="right" className={css['chevronColor']} />
          <span
            className={css['phaseDot']}
            data-phase={phaseKey}
            data-working={snapshot.counts.working > 0 ? 'true' : 'false'}
            aria-hidden="true"
          />
          <span className={css['title']} title={titleText}>
            {titleText}
          </span>
          <span className={css['metaSummary']}>{summaryMeta}</span>
          <span className={css['statusTag']} data-phase={phaseKey}>
            {statusLabel}
          </span>
        </button>

        <div className={css['actions']}>
          {onOpenGraph !== undefined ? (
            <button
              type="button"
              data-testid="swarm-run-open-graph"
              className={css['actionButton']}
              onClick={onOpenGraph}
            >
              {t('runPanel.openGraph')}
            </button>
          ) : null}
          {onOpenBoard !== undefined ? (
            <button
              type="button"
              data-testid="swarm-run-open-board"
              className={css['actionButton']}
              onClick={onOpenBoard}
            >
              {t('runPanel.openBoard')}
            </button>
          ) : null}
        </div>
      </div>

      {open ? (
        <div id={bodyId} className={css['body']} data-testid="swarm-run-members">
          {orderedWorkers.length === 0 ? (
            <div className={css['emptyRow']}>{t('runPanel.emptyMembers')}</div>
          ) : (
            <div className={css['memberList']}>
              {orderedWorkers.map((member) => {
                const badgeState = resolveMemberDisplayState(member)
                const canOpen = onOpenWorkerChat !== undefined && canOpenWorkerChat(member)
                return (
                  <div
                    key={member.name}
                    className={css['memberRow']}
                    data-testid={`swarm-run-member-${member.name}`}
                    data-killed={member.killed ? 'true' : 'false'}
                  >
                    <span
                      className={css['memberDot']}
                      style={{ backgroundColor: colorForBoardAgent(member.name) }}
                      aria-hidden="true"
                    />
                    {canOpen ? (
                      <button
                        type="button"
                        className={css['memberLink']}
                        onClick={() => onOpenWorkerChat(member)}
                      >
                        {`@${member.name}`}
                      </button>
                    ) : (
                      <span className={css['memberName']}>{`@${member.name}`}</span>
                    )}
                    {member.role !== 'worker' ? (
                      <span className={css['roleTag']}>{member.role}</span>
                    ) : null}
                    <span className={css['memberTail']}>
                      {member.read > 0 ? (
                        <span className={css['memberCursor']}>{`#${String(member.read)}`}</span>
                      ) : null}
                      <span className={css['memberState']} data-state={badgeState}>
                        {t(`state.${badgeState}`)}
                      </span>
                    </span>
                  </div>
                )
              })}
            </div>
          )}

          {snapshot.latest_post !== undefined && snapshot.latest_post !== null ? (
            <div className={css['latestLine']}>
              <span className={css['latestSeq']}>{`#${String(snapshot.latest_post.seq)}`}</span>
              <span className={css['latestAgent']}>{`@${snapshot.latest_post.agent}`}</span>
              <span className={css['latestPreview']}>{snapshot.latest_post.preview}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
