import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useMemo, useState } from 'react'
import type { TaskBoardSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  canOpenWorkerChat,
  colorForBoardAgent,
  resolveMemberDisplayRole,
} from '@client/domain/member-display'
import {
  aggregateOverallTokenUsage,
  aggregateWorkstreamTokenUsage,
  findSharedWorkstreamOwners,
} from './usage-metrics.ts'
import { matchWorkstreamOwners } from '@client/domain/workstream-owners'
import { reconcileOverviewWithSnapshot } from '@client/domain/workstream-state'
import { renderBoardMarkdown } from '@client/components/BoardMarkdown'
import { MemberAvatar, MemberIdentityTag } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import { HostTaskOverview } from './HostTaskOverview.tsx'
import { OverviewUsageSummary } from './OverviewUsageSummary.tsx'
import { SwarmMilestonesTimeline } from './SwarmMilestonesTimeline.tsx'
import { SwarmReelGallery } from './SwarmReelGallery.tsx'
import css from './SwarmOverviewPane.module.css'
import {
  deriveOverviewFromBoard,
  workstreamStateLocaleKey,
  type OverviewPaneActions,
  type OverviewPaneState,
} from './snapshot-summary.ts'

export type { OverviewPaneActions, OverviewPaneState }

export interface SwarmOverviewPaneProps {
  readonly state: OverviewPaneState
  readonly actions: OverviewPaneActions
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly tasks?: TaskBoardSnapshot | null | undefined
}

export function SwarmOverviewPane({ state, actions, t, fetchImpl, tasks }: SwarmOverviewPaneProps) {
  const { snapshot, messages, annotatedMessages, overview, stage, knownSeqs, latestPostByAgent } =
    state
  const { jumpSeq, focusThread, onOpenWorkerChat } = actions
  const reelNode = (
    <SwarmReelGallery
      snapshot={snapshot}
      knownSeqs={knownSeqs}
      stage={stage}
      onJumpSeq={jumpSeq}
      onOpenStageArtifact={actions.openStageArtifact}
      onOpenStageBrowser={actions.openStageBrowser}
      t={t}
      {...(fetchImpl !== undefined ? { fetchImpl } : {})}
    />
  )
  const [narratorOpen, setNarratorOpen] = useState(false)
  const headSeq = snapshot.head
  const isDerived = overview.status === 'empty'
  const headlineText = t(
    snapshot.finished ? 'overview.derivedHeadlineDone' : 'overview.derivedHeadlineActive',
  )
  const effectiveOverview = useMemo(
    () =>
      overview.status === 'ready'
        ? reconcileOverviewWithSnapshot(overview.view, snapshot, messages)
        : deriveOverviewFromBoard(snapshot, messages, headlineText, latestPostByAgent),
    [headlineText, latestPostByAgent, messages, overview, snapshot],
  )
  const overallUsage = useMemo(
    () =>
      state.sessionUsage !== undefined
        ? aggregateOverallTokenUsage(snapshot.members, snapshot.swarmId, state.sessionUsage)
        : null,
    [state.sessionUsage, snapshot.members, snapshot.swarmId],
  )
  const sharedOwners = useMemo(
    () =>
      state.sessionUsage !== undefined
        ? findSharedWorkstreamOwners(effectiveOverview.workstreams, snapshot.members)
        : new Set<string>(),
    [effectiveOverview.workstreams, state.sessionUsage, snapshot.members],
  )
  const hasHostTasks = tasks !== undefined && tasks !== null && tasks.tasks.length > 0

  if (overview.status === 'error' && !hasHostTasks) {
    return (
      <div className={css['errorBox']} role="alert">
        <strong>{t('overview.error')}</strong>
        {overview.error.length > 0 ? <span>{`: ${overview.error}`}</span> : null}
      </div>
    )
  }

  if (
    !hasHostTasks &&
    overview.status === 'empty' &&
    snapshot.members.length === 0 &&
    messages.length === 0 &&
    stage.artifacts.length === 0
  ) {
    return <div className={primitives['emptyBox']}>{t('overview.empty')}</div>
  }

  return (
    <div className={cx(primitives['col'], primitives['minW0'], css['overviewStack'])}>
      {hasHostTasks ? (
        <>
          <HostTaskOverview
            tasks={tasks}
            t={t}
            knownSeqs={knownSeqs}
            onJumpSeq={jumpSeq}
            members={snapshot.members}
            messages={messages}
            onFocusThread={focusThread}
          />
          {overallUsage !== null ? (
            <OverviewUsageSummary variant="overall" summary={overallUsage} t={t} />
          ) : null}
          {reelNode}
        </>
      ) : null}

      <section
        className={cx(primitives['col'], primitives['minW0'], css['overviewStack'])}
        aria-label={hasHostTasks ? t('tasks.narratorTitle') : undefined}
      >
        {hasHostTasks ? (
          <button
            type="button"
            aria-expanded={narratorOpen}
            className={cx(primitives['row'], primitives['focusRing'], css['narratorToggle'])}
            onClick={() => setNarratorOpen((prev) => !prev)}
          >
            <span aria-hidden="true">{narratorOpen ? '▾' : '▸'}</span>
            <span className={css['sectionHeading']}>{t('tasks.narratorTitle')}</span>
            {overview.status === 'ready' ? (
              <span
                className={cx(
                  primitives['pill'],
                  primitives['tabular'],
                  effectiveOverview.as_of_seq < headSeq
                    ? css['narratorStale']
                    : primitives['metaTag'],
                )}
              >
                {`#${String(effectiveOverview.as_of_seq)}`}
              </span>
            ) : null}
          </button>
        ) : null}
        {hasHostTasks && !narratorOpen ? null : overview.status === 'error' ? (
          <div className={css['errorBox']} role="alert">
            <strong>{t('overview.error')}</strong>
            {overview.error.length > 0 ? <span>{`: ${overview.error}`}</span> : null}
          </div>
        ) : (
          <>
            {isDerived ? (
              <output className={css['derivedBanner']}>{t('overview.derivedBadge')}</output>
            ) : effectiveOverview.as_of_seq < headSeq ? (
              <output className={css['staleBanner']}>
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
              {!hasHostTasks && overallUsage !== null ? (
                <OverviewUsageSummary variant="overall" summary={overallUsage} t={t} />
              ) : null}
              <div className={cx(primitives['tabular'], css['overviewAsOf'])}>
                {`${t('overview.asOf')} #${String(effectiveOverview.as_of_seq)}`}
              </div>
            </article>

            {!hasHostTasks ? reelNode : null}

            {effectiveOverview.workstreams.length > 0 ? (
              <section
                className={cx(primitives['col'], primitives['minW0'], css['overviewSection'])}
                aria-label={t('overview.workstreams')}
              >
                <h4 className={css['sectionHeading']}>{t('overview.workstreams')}</h4>
                <div className={cx(primitives['minW0'], css['overviewGrid'])}>
                  {effectiveOverview.workstreams.map((ws) => {
                    const matchedOwners = matchWorkstreamOwners(ws, snapshot.members)
                    const singleOwner =
                      matchedOwners.length === 1 ? (matchedOwners[0] ?? null) : null
                    const normalizedTitle = ws.short.title.trim().replace(/^@/u, '').toLowerCase()
                    const showOwnerTags =
                      matchedOwners.length > 1 ||
                      (singleOwner !== null && normalizedTitle !== singleOwner.name.toLowerCase())
                    const dotName = ws.owners?.[0] ?? (normalizedTitle || ws.id)
                    const firstRefSeq = ws.refs
                      .map((ref) => /^#(\d+)$/u.exec(ref)?.[1])
                      .find((val): val is string => val !== undefined)
                    const seqNum = firstRefSeq !== undefined ? Number(firstRefSeq) : null
                    const validSeq = seqNum !== null && knownSeqs.has(seqNum) ? seqNum : null
                    const canOpenChat =
                      onOpenWorkerChat !== undefined &&
                      singleOwner !== null &&
                      canOpenWorkerChat(singleOwner)
                    const isSingleOwnerHandle = singleOwner !== null && !showOwnerTags
                    const workstreamUsage =
                      state.sessionUsage !== undefined && matchedOwners.length > 0
                        ? aggregateWorkstreamTokenUsage(
                            matchedOwners,
                            snapshot.swarmId,
                            state.sessionUsage,
                            sharedOwners,
                          )
                        : null
                    return (
                      <article
                        key={ws.id}
                        className={cx(
                          primitives['col'],
                          primitives['minW0'],
                          primitives['subCard'],
                        )}
                      >
                        <div className={cx(primitives['row'], css['subCardHead'])}>
                          <span
                            className={cx(
                              primitives['inlineRow'],
                              primitives['minW0'],
                              css['subCardIdentity'],
                            )}
                          >
                            {isSingleOwnerHandle ? (
                              <MemberAvatar
                                memberRole={resolveMemberDisplayRole(singleOwner)}
                                name={singleOwner.name}
                                size={24}
                                killed={singleOwner.killed}
                              />
                            ) : matchedOwners.length === 0 ? (
                              <span
                                className={primitives['dot']}
                                style={{ backgroundColor: colorForBoardAgent(dotName) }}
                                aria-hidden="true"
                              />
                            ) : null}
                            <strong
                              className={cx(
                                primitives['minW0'],
                                primitives['ellipsis'],
                                isSingleOwnerHandle ? primitives['mono'] : undefined,
                                css['subCardTitle'],
                              )}
                            >
                              {ws.short.title}
                            </strong>
                          </span>
                          <span
                            className={cx(
                              primitives['pill'],
                              primitives['shrink0'],
                              css['statePill'],
                            )}
                            data-state={ws.state}
                          >
                            {t(workstreamStateLocaleKey(ws.state))}
                          </span>
                        </div>
                        <div className={css['subCardBody']}>
                          {renderBoardMarkdown(ws.short.line, { asPhrasing: true })}
                        </div>
                        {showOwnerTags ? (
                          <div className={cx(primitives['rowWrap'], css['subCardOwners'])}>
                            {matchedOwners.map((owner) => (
                              <MemberIdentityTag
                                key={owner.name}
                                memberRole={resolveMemberDisplayRole(owner)}
                                name={owner.name}
                                size={20}
                                killed={owner.killed}
                              />
                            ))}
                          </div>
                        ) : null}
                        {workstreamUsage !== null ? (
                          <OverviewUsageSummary
                            variant="workstream"
                            summary={workstreamUsage}
                            t={t}
                          />
                        ) : null}
                        {validSeq !== null || canOpenChat ? (
                          <div className={cx(primitives['rowWrap'], css['subCardActions'])}>
                            {validSeq !== null ? (
                              <button
                                type="button"
                                className={cx(
                                  primitives['inlineRow'],
                                  primitives['pill'],
                                  primitives['tabular'],
                                  primitives['focusRing'],
                                  primitives['subCardActionBtn'],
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
                                  primitives['inlineRow'],
                                  primitives['pill'],
                                  primitives['tabular'],
                                  primitives['focusRing'],
                                  primitives['subCardActionBtn'],
                                )}
                                onClick={() => onOpenWorkerChat(singleOwner)}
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
                    <article
                      key={item.id}
                      className={cx(primitives['minW0'], primitives['subCard'])}
                    >
                      <div className={cx(primitives['row'], css['subCardHead'])}>
                        <strong className={css['subCardTitle']}>{item.short.title}</strong>
                        <span className={cx(primitives['pill'], primitives['metaTag'])}>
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
              <SwarmMilestonesTimeline
                milestones={effectiveOverview.milestones}
                annotatedMessages={annotatedMessages}
                members={snapshot.members}
                knownSeqs={knownSeqs}
                collapsed={state.milestonesSectionCollapsed}
                expandedIds={state.expandedMilestoneIds}
                onToggleSection={actions.toggleMilestonesSection}
                onToggleExpanded={actions.toggleExpandedMilestone}
                onJumpSeq={jumpSeq}
                t={t}
              />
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
          </>
        )}
      </section>
    </div>
  )
}
