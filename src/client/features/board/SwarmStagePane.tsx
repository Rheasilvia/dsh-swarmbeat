import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  isAllowedStageLoopbackUrl,
  normalizeStageLoopbackUrl,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmProjectionSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import { useOptionalBoardActions, useOptionalBoardState } from './BoardViewContext.tsx'
import { StageBrowserRail } from './StageBrowserRail.tsx'
import type { StageDocumentRenderers } from './StageDocumentViewer.tsx'
import { StageMediaSlot } from './StageMediaSlot.tsx'
import { StageMetaBar } from './StageMetaBar.tsx'
import { StageSiblingStrip } from './StageSiblingStrip.tsx'
import { StageTabBar } from './StageTabBar.tsx'
import { StageTopBar } from './StageTopBar.tsx'
import overviewCss from './SwarmOverviewPane.module.css'
import css from './SwarmStagePane.module.css'
import {
  groupStageArtifacts,
  INITIAL_STAGE_BROWSER_FILTER,
  listStageSiblings,
  resolveStageStepState,
  STAGE_BROWSER_AUTO_OPEN_COUNT,
  STAGE_BROWSER_NARROW_PX,
  type StageBrowserFilter,
} from './stage-browser.ts'
import type { StageSelectionState } from './stage-state.ts'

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

export type { StageDocumentRenderers }

export interface SwarmStagePaneProps {
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly documentRenderers?: StageDocumentRenderers | undefined
  readonly stageModel?: SwarmStagePaneModel | undefined
  readonly compact?: boolean | undefined
  readonly onPopOutToPip?: (() => void) | undefined
  readonly onReferenceArtifact?: ((artifact: StageArtifactView) => void) | undefined
}

export function SwarmStagePane({
  t,
  fetchImpl,
  documentRenderers,
  stageModel,
  compact = false,
  onPopOutToPip,
  onReferenceArtifact,
}: SwarmStagePaneProps) {
  const boardState = useOptionalBoardState()
  const boardActions = useOptionalBoardActions()
  const baseId = useId()
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null)
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  const [narrow, setNarrow] = useState(false)
  const resolvedState = stageModel ?? boardState
  const resolvedActions = stageModel ?? boardActions
  const currentSwarmId = resolvedState?.snapshot.swarmId ?? ''
  const [filterState, setFilterState] = useState<{
    readonly swarmId: string
    readonly value: StageBrowserFilter
  }>(() => ({ swarmId: currentSwarmId, value: INITIAL_STAGE_BROWSER_FILTER }))
  const [localBrowserOverride, setLocalBrowserOverride] = useState<{
    readonly swarmId: string
    readonly open: boolean
  } | null>(null)
  const [refreshState, setRefreshState] = useState<{ readonly id: string; readonly count: number }>(
    {
      id: '',
      count: 0,
    },
  )

  if (resolvedState === null || resolvedActions === null) {
    throw new Error('Missing SwarmStagePane context')
  }

  const { snapshot, knownSeqs, stage, stageSelection } = resolvedState
  const { selectStageArtifact, setStageMediaPlaying, toggleStageLive } = resolvedActions
  const jumpSeq = resolvedActions.jumpSeq
  if (filterState.swarmId !== snapshot.swarmId) {
    setFilterState({ swarmId: snapshot.swarmId, value: INITIAL_STAGE_BROWSER_FILTER })
  }
  const filter =
    filterState.swarmId === snapshot.swarmId ? filterState.value : INITIAL_STAGE_BROWSER_FILTER
  const setFilter = useCallback(
    (value: StageBrowserFilter) => setFilterState({ swarmId: snapshot.swarmId, value }),
    [snapshot.swarmId],
  )
  const useBoardBrowser = stageModel === undefined && boardState !== null && boardActions !== null
  const browserOverride = useBoardBrowser ? boardState.stageBrowserOverride : localBrowserOverride
  const setBrowserOpen = useCallback(
    (open: boolean) => {
      if (useBoardBrowser) {
        boardActions.setStageBrowserOpen(open)
      } else {
        setLocalBrowserOverride({ swarmId: snapshot.swarmId, open })
      }
    },
    [boardActions, snapshot.swarmId, useBoardBrowser],
  )

  useEffect(() => {
    if (compact || rootEl === null || typeof ResizeObserver === 'undefined') return undefined
    const sync = (width: number): void => {
      if (width > 0) setNarrow(width < STAGE_BROWSER_NARROW_PX)
    }
    sync(rootEl.getBoundingClientRect().width)
    const observer = new ResizeObserver((entries) => {
      sync(entries[0]?.contentRect.width ?? rootEl.getBoundingClientRect().width)
    })
    observer.observe(rootEl)
    return () => observer.disconnect()
  }, [compact, rootEl])

  const active =
    stage.artifacts.find((item) => item.id === stageSelection.selectedArtifactId) ??
    stage.artifacts[0] ??
    null

  const grouped = useMemo(
    () => (compact ? null : groupStageArtifacts(stage.artifacts, filter)),
    [compact, filter, stage.artifacts],
  )
  const siblings = useMemo(
    () => (compact || active === null ? [] : listStageSiblings(stage.artifacts, active)),
    [active, compact, stage.artifacts],
  )
  const closeBrowser = useCallback(() => {
    setBrowserOpen(false)
    toggleBtnRef.current?.focus()
  }, [setBrowserOpen])

  const pillBtn = cx(
    primitives['pill'],
    primitives['tabular'],
    primitives['focusRing'],
    overviewCss['subCardActionBtn'],
  )

  if (active === null) {
    return (
      <div
        ref={setRootEl}
        data-testid="swarm-stage-pane"
        data-compact={compact ? 'true' : undefined}
        className={cx(
          tokensCss['swarmTokens'],
          primitives['col'],
          primitives['minW0'],
          css['root'],
        )}
      >
        {onPopOutToPip !== undefined ? (
          <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['emptyActions'])}>
            <button
              type="button"
              data-testid="swarm-stage-pop-out"
              className={pillBtn}
              onClick={onPopOutToPip}
            >
              {t('stage.popOutToPip')}
            </button>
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
  const refreshNonce = refreshState.id === active.id ? refreshState.count : 0

  const metaBar = (
    <StageMetaBar
      swarmId={snapshot.swarmId}
      active={active}
      owner={owner}
      safeUrl={safeUrl}
      compact={compact}
      knownSeqs={knownSeqs}
      t={t}
      jumpSeq={jumpSeq}
      onRefresh={() =>
        setRefreshState((cur) => ({
          id: active.id,
          count: cur.id === active.id ? cur.count + 1 : 1,
        }))
      }
      onReferenceArtifact={onReferenceArtifact}
    />
  )

  const mediaSlot = (
    <StageMediaSlot
      swarmId={snapshot.swarmId}
      active={active}
      artifacts={stage.artifacts}
      playingArtifactId={stageSelection.playingArtifactId}
      safeLoopbackUrl={safeUrl}
      compact={compact}
      t={t}
      refreshNonce={refreshNonce}
      {...(fetchImpl !== undefined ? { fetchImpl } : {})}
      {...(documentRenderers !== undefined ? { documentRenderers } : {})}
      setStageMediaPlaying={setStageMediaPlaying}
    />
  )

  if (compact) {
    return (
      <div
        ref={setRootEl}
        data-testid="swarm-stage-pane"
        data-compact="true"
        className={cx(
          tokensCss['swarmTokens'],
          primitives['col'],
          primitives['minW0'],
          css['root'],
        )}
      >
        <StageTabBar
          artifacts={stage.artifacts}
          active={active}
          unreadArtifactIds={stageSelection.unreadArtifactIds}
          followLive={stageSelection.followLive}
          playingArtifactId={stageSelection.playingArtifactId}
          compact
          baseId={baseId}
          t={t}
          selectStageArtifact={selectStageArtifact}
          toggleStageLive={toggleStageLive}
          onPopOutToPip={onPopOutToPip}
        />

        <div
          id={`${baseId}-panel`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${active.id}`}
          className={cx(primitives['col'], primitives['grow'], primitives['minW0'], css['panel'])}
        >
          {mediaSlot}
        </div>

        {metaBar}
      </div>
    )
  }

  const railId = `${baseId}-browser-rail`
  const titleId = `${baseId}-active-title`
  const browserOpen =
    browserOverride !== null && browserOverride.swarmId === snapshot.swarmId
      ? browserOverride.open
      : !narrow && stage.artifacts.length > STAGE_BROWSER_AUTO_OPEN_COUNT
  if (grouped === null) {
    return null
  }
  const stepState = resolveStageStepState(stage.artifacts, grouped.matchedItems, active.id)

  return (
    <div
      ref={setRootEl}
      data-testid="swarm-stage-pane"
      className={cx(tokensCss['swarmTokens'], primitives['col'], primitives['minW0'], css['root'])}
    >
      <div className={cx(primitives['row'], primitives['minW0'], css['browserLayout'])}>
        {browserOpen ? (
          <StageBrowserRail
            key={snapshot.swarmId}
            id={railId}
            swarmId={snapshot.swarmId}
            totalCount={stage.artifacts.length}
            grouped={grouped}
            active={active}
            unreadArtifactIds={stageSelection.unreadArtifactIds}
            filter={filter}
            narrow={narrow}
            baseId={baseId}
            t={t}
            fetchImpl={fetchImpl}
            onChangeFilter={setFilter}
            onSelectArtifact={selectStageArtifact}
            onClose={closeBrowser}
          />
        ) : null}

        <div
          className={cx(primitives['col'], primitives['grow'], primitives['minW0'], css['mainCol'])}
        >
          <StageTopBar
            active={active}
            titleId={titleId}
            railId={railId}
            browserOpen={browserOpen}
            followLive={stageSelection.followLive}
            playingArtifactId={stageSelection.playingArtifactId}
            stepState={stepState}
            toggleBtnRef={toggleBtnRef}
            t={t}
            onToggleBrowser={() => setBrowserOpen(!browserOpen)}
            onSelectArtifact={selectStageArtifact}
            onToggleLive={toggleStageLive}
            onPopOutToPip={onPopOutToPip}
          />

          {metaBar}

          <section
            id={`${baseId}-panel`}
            aria-labelledby={titleId}
            className={cx(primitives['col'], primitives['grow'], primitives['minW0'], css['panel'])}
          >
            {mediaSlot}
          </section>

          <StageSiblingStrip
            swarmId={snapshot.swarmId}
            active={active}
            siblings={siblings}
            t={t}
            fetchImpl={fetchImpl}
            onSelectArtifact={selectStageArtifact}
          />
        </div>
      </div>
    </div>
  )
}
