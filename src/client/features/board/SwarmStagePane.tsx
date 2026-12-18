import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useRef, type KeyboardEvent } from 'react'
import {
  isAllowedStageLoopbackUrl,
  normalizeStageLoopbackUrl,
  type StageSnapshot,
  type SwarmProjectionSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayRole } from '@client/domain/member-display'
import { MemberIdentityTag } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import { useOptionalBoardActions, useOptionalBoardState } from './BoardViewContext.tsx'
import { StageMediaSlot } from './StageMediaSlot.tsx'
import overviewCss from './SwarmOverviewPane.module.css'
import css from './SwarmStagePane.module.css'
import { buildStageContentUrl } from './stage-content-url.ts'
import type { StageSelectionState } from './stage-state.ts'
import { useStageTabStrip } from './useStageTabStrip.ts'

export interface SwarmStagePaneModel {
  readonly snapshot: SwarmProjectionSnapshot
  readonly stage: StageSnapshot
  readonly stageSelection: StageSelectionState
  readonly knownSeqs: ReadonlySet<number>
  readonly selectStageArtifact: (artifactId: string) => void
  readonly toggleStageLive: () => void
  readonly setStageMediaPlaying: (artifactId: string, playing: boolean) => void
  readonly jumpSeq?: (seq: number) => void
}

export interface SwarmStagePaneProps {
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly stageModel?: SwarmStagePaneModel | undefined
  readonly compact?: boolean | undefined
  readonly onPopOutToPip?: (() => void) | undefined
}

function fileBasename(target: string): string {
  const clean = target.trim().replaceAll('\\', '/')
  const idx = clean.lastIndexOf('/')
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

export function SwarmStagePane({
  t,
  fetchImpl,
  stageModel,
  compact = false,
  onPopOutToPip,
}: SwarmStagePaneProps) {
  const boardState = useOptionalBoardState()
  const boardActions = useOptionalBoardActions()
  const baseId = useId()
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const resolvedState = stageModel ?? boardState
  const resolvedActions = stageModel ?? boardActions
  if (resolvedState === null || resolvedActions === null) {
    throw new Error('Missing SwarmStagePane context')
  }

  const { snapshot, knownSeqs, stage, stageSelection } = resolvedState
  const { selectStageArtifact, setStageMediaPlaying, toggleStageLive } = resolvedActions
  const jumpSeq = resolvedActions.jumpSeq
  const active =
    stage.artifacts.find((item) => item.id === stageSelection.selectedArtifactId) ??
    stage.artifacts[0] ??
    null
  const { listRef, canScrollLeft, canScrollRight, scrollStep } = useStageTabStrip({
    activeId: active?.id ?? null,
    tabCount: stage.artifacts.length,
    tabRefs,
  })

  const pillBtn = cx(
    primitives['pill'],
    primitives['tabular'],
    primitives['focusRing'],
    overviewCss['subCardActionBtn'],
  )

  const popOutButton =
    onPopOutToPip !== undefined ? (
      <button
        type="button"
        data-testid="swarm-stage-pop-out"
        className={pillBtn}
        onClick={onPopOutToPip}
      >
        {t('stage.popOutToPip')}
      </button>
    ) : null

  if (active === null) {
    return (
      <div
        data-testid="swarm-stage-pane"
        data-compact={compact ? 'true' : undefined}
        className={cx(
          tokensCss['swarmTokens'],
          primitives['col'],
          primitives['minW0'],
          css['root'],
        )}
      >
        {popOutButton !== null ? (
          <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['emptyActions'])}>
            {popOutButton}
          </div>
        ) : null}
        <output
          className={cx(tokensCss['swarmTokens'], primitives['emptyBox'])}
          data-testid="swarm-stage-empty"
        >
          <div>{t('stage.emptyTitle')}</div>
          <div>{t('stage.emptyHint')}</div>
        </output>
      </div>
    )
  }

  const owner =
    snapshot.members.find((m) => m.name.toLowerCase() === active.member.toLowerCase()) ?? null
  const safeUrl =
    active.kind === 'localhost' && isAllowedStageLoopbackUrl(active.target)
      ? normalizeStageLoopbackUrl(active.target)
      : null

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const count = stage.artifacts.length
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % count
        : event.key === 'ArrowLeft'
          ? (index - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : null
    if (next === null) return
    event.preventDefault()
    const target = stage.artifacts[next]
    if (target === undefined) return
    selectStageArtifact(target.id)
    tabRefs.current[target.id]?.focus()
  }

  return (
    <div
      data-testid="swarm-stage-pane"
      data-compact={compact ? 'true' : undefined}
      className={cx(tokensCss['swarmTokens'], primitives['col'], primitives['minW0'], css['root'])}
    >
      <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['bar'])}>
        <div
          className={cx(
            primitives['row'],
            primitives['grow'],
            primitives['minW0'],
            css['tabStrip'],
          )}
        >
          {canScrollLeft ? (
            <button
              type="button"
              data-testid="swarm-stage-tabs-prev"
              aria-label={t('stage.scrollTabsLeft')}
              title={t('stage.scrollTabsLeft')}
              className={cx(
                primitives['inlineRow'],
                primitives['shrink0'],
                primitives['focusRing'],
                css['tabScrollBtn'],
              )}
              onClick={() => scrollStep(-1)}
            >
              ‹
            </button>
          ) : null}
          <div
            ref={listRef}
            className={cx(primitives['row'], primitives['grow'], primitives['minW0'], css['tabs'])}
            role="tablist"
            aria-label={t('stage.tabsLabel')}
            data-fade-left={canScrollLeft ? 'true' : undefined}
            data-fade-right={canScrollRight ? 'true' : undefined}
          >
            {stage.artifacts.map((artifact, index) => {
              const selected = artifact.id === active.id
              const unread = !selected && stageSelection.unreadArtifactIds.has(artifact.id)
              return (
                <button
                  key={artifact.id}
                  ref={(el) => {
                    tabRefs.current[artifact.id] = el
                  }}
                  id={`${baseId}-tab-${artifact.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`${baseId}-panel`}
                  tabIndex={selected ? 0 : -1}
                  title={`${artifact.title} · v${String(artifact.revision)}`}
                  data-testid="swarm-stage-artifact-tab"
                  data-artifact-id={artifact.id}
                  data-unread={unread ? 'true' : 'false'}
                  className={cx(primitives['inlineRow'], primitives['focusRingInset'], css['tab'])}
                  onClick={() => selectStageArtifact(artifact.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                >
                  {unread ? (
                    <span className={cx(primitives['dot'], css['unreadDot'])} aria-hidden="true" />
                  ) : null}
                  <span>{artifact.title}</span>
                  <span className={primitives['tabular']}>{`v${String(artifact.revision)}`}</span>
                </button>
              )
            })}
          </div>
          {canScrollRight ? (
            <button
              type="button"
              data-testid="swarm-stage-tabs-next"
              aria-label={t('stage.scrollTabsRight')}
              title={t('stage.scrollTabsRight')}
              className={cx(
                primitives['inlineRow'],
                primitives['shrink0'],
                primitives['focusRing'],
                css['tabScrollBtn'],
              )}
              onClick={() => scrollStep(1)}
            >
              ›
            </button>
          ) : null}
        </div>

        <div className={cx(primitives['row'], primitives['shrink0'], css['tabs'])}>
          {stageSelection.playingArtifactId !== null ? (
            <span
              data-testid="swarm-stage-playing-locked"
              className={cx(primitives['pill'], overviewCss['metaTag'], css['playingBadge'])}
            >
              {t('stage.playingLocked')}
            </span>
          ) : null}
          <button
            type="button"
            aria-pressed={stageSelection.followLive}
            data-testid="swarm-stage-live-toggle"
            className={cx(pillBtn, css['liveBtn'])}
            onClick={toggleStageLive}
          >
            {stageSelection.followLive ? t('stage.live') : t('stage.pinned')}
          </button>
          {popOutButton}
        </div>
      </div>

      <div
        className={cx(
          primitives['rowWrap'],
          primitives['shrink0'],
          overviewCss['subCard'],
          css['bar'],
        )}
      >
        <div className={cx(primitives['rowWrap'], primitives['minW0'], css['tabs'])}>
          <MemberIdentityTag
            memberRole={owner !== null ? resolveMemberDisplayRole(owner) : 'worker'}
            name={active.member}
            size={20}
            killed={owner?.killed ?? false}
          />
          <span className={cx(primitives['pill'], overviewCss['metaTag'])}>
            {active.kind === 'localhost'
              ? t('stage.kindPreview')
              : `${t('stage.kindArtifact')} · ${active.kind}`}
          </span>
          <span className={cx(primitives['pill'], primitives['tabular'], overviewCss['metaTag'])}>
            {`v${String(active.revision)}`}
          </span>
        </div>

        <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['tabs'])}>
          {active.seq > 0 && knownSeqs.has(active.seq) && jumpSeq !== undefined ? (
            <button type="button" className={pillBtn} onClick={() => jumpSeq(active.seq)}>
              {`#${String(active.seq)}`}
            </button>
          ) : null}
          {safeUrl !== null && !active.workspaceReleased ? (
            <a href={safeUrl} target="_blank" rel="noopener noreferrer" className={pillBtn}>
              {t('stage.openExternal')}
            </a>
          ) : null}
          {active.kind !== 'localhost' && !active.workspaceReleased ? (
            <a
              href={buildStageContentUrl({
                swarmId: snapshot.swarmId,
                artifactId: active.id,
                revision: active.revision,
              })}
              download={fileBasename(active.target)}
              className={cx(pillBtn, css['actionLink'])}
            >
              {t('stage.download')}
            </a>
          ) : null}
        </div>
      </div>

      <div
        id={`${baseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${active.id}`}
        className={cx(primitives['col'], primitives['grow'], primitives['minW0'], css['panel'])}
      >
        <StageMediaSlot
          swarmId={snapshot.swarmId}
          active={active}
          artifacts={stage.artifacts}
          playingArtifactId={stageSelection.playingArtifactId}
          safeLoopbackUrl={safeUrl}
          compact={compact}
          t={t}
          {...(fetchImpl !== undefined ? { fetchImpl } : {})}
          setStageMediaPlaying={setStageMediaPlaying}
        />
      </div>
    </div>
  )
}
