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
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import { StageBrowserRail } from '@client/features/stage/chrome/StageBrowserRail'
import type {
  StageCodeMetaActions,
  StageCodeRendererInput,
  StageCodeScrollNavigation,
  StageDocumentRenderers,
} from '@client/features/stage/viewers/StageDocumentViewer'
import { StageMediaSlot } from '@client/features/stage/viewers/StageMediaSlot'
import { StageMetaBar } from '@client/features/stage/chrome/StageMetaBar'
import { StageSiblingStrip } from '@client/features/stage/chrome/StageSiblingStrip'
import { StageTabBar } from '@client/features/stage/chrome/StageTabBar'
import { StageTopBar } from '@client/features/stage/chrome/StageTopBar'
import css from './SwarmStagePane.module.css'
import {
  groupStageArtifacts,
  INITIAL_STAGE_BROWSER_FILTER,
  listStageSiblings,
  resolveStageStepState,
  STAGE_BROWSER_AUTO_OPEN_COUNT,
  STAGE_BROWSER_NARROW_PX,
  type StageBrowserFilter,
} from '@client/features/stage/artifacts/browser'
import type { StageSelectionState } from './selection.ts'

export interface SwarmStagePaneModel {
  readonly snapshot: SwarmProjectionSnapshot
  readonly stage: StageSnapshot
  readonly stageSelection: StageSelectionState
  readonly knownSeqs: ReadonlySet<number>
  readonly selectStageArtifact: (artifactId: string) => void
  readonly toggleStageLive: () => void
  readonly setStageMediaPlaying: (artifactId: string, playing: boolean) => void
  readonly jumpSeq?: (seq: number) => void
  readonly stageBrowserOverride?: { readonly swarmId: string; readonly open: boolean } | null
  readonly setStageBrowserOpen?: (open: boolean) => void
}

export type { StageCodeRendererInput, StageCodeScrollNavigation, StageDocumentRenderers }

export interface SwarmStagePaneProps {
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly documentRenderers?: StageDocumentRenderers | undefined
  readonly stageModel: SwarmStagePaneModel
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
  const baseId = useId()
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null)
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  const [narrow, setNarrow] = useState(false)
  const { snapshot, knownSeqs, stage, stageSelection } = stageModel
  const { selectStageArtifact, setStageMediaPlaying, toggleStageLive, jumpSeq } = stageModel
  const [filterState, setFilterState] = useState<{
    readonly swarmId: string
    readonly value: StageBrowserFilter
  }>(() => ({ swarmId: snapshot.swarmId, value: INITIAL_STAGE_BROWSER_FILTER }))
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
  const [codeWrap, setCodeWrap] = useState(false)
  const [codeMeta, setCodeMeta] = useState<StageCodeMetaActions | null>(null)
  const toggleCodeWrap = useCallback(() => setCodeWrap((prev) => !prev), [])

  if (filterState.swarmId !== snapshot.swarmId) {
    setFilterState({ swarmId: snapshot.swarmId, value: INITIAL_STAGE_BROWSER_FILTER })
  }
  const filter =
    filterState.swarmId === snapshot.swarmId ? filterState.value : INITIAL_STAGE_BROWSER_FILTER
  const setFilter = useCallback(
    (value: StageBrowserFilter) => setFilterState({ swarmId: snapshot.swarmId, value }),
    [snapshot.swarmId],
  )
  const externalSetBrowserOpen = stageModel.setStageBrowserOpen
  const browserOverride =
    externalSetBrowserOpen !== undefined
      ? (stageModel.stageBrowserOverride ?? null)
      : localBrowserOverride
  const setBrowserOpen = useCallback(
    (open: boolean) => {
      if (externalSetBrowserOpen !== undefined) {
        externalSetBrowserOpen(open)
      } else {
        setLocalBrowserOverride({ swarmId: snapshot.swarmId, open })
      }
    },
    [externalSetBrowserOpen, snapshot.swarmId],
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

  const rootCls = cx(tokensCss['swarmTokens'], primitives['col'], primitives['minW0'], css['root'])
  const panelCls = cx(primitives['col'], primitives['grow'], primitives['minW0'], css['panel'])
  const pillBtn = cx(
    primitives['pill'],
    primitives['tabular'],
    primitives['focusRing'],
    primitives['subCardActionBtn'],
  )

  if (active === null) {
    return (
      <div
        ref={setRootEl}
        data-stage-host="pane"
        data-compact={compact ? 'true' : undefined}
        className={rootCls}
      >
        {onPopOutToPip !== undefined ? (
          <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['emptyActions'])}>
            <button
              type="button"
              data-stage-pip-trigger="board"
              className={pillBtn}
              onClick={onPopOutToPip}
            >
              {t('stage.popOutToPip')}
            </button>
          </div>
        ) : null}
        <output className={cx(tokensCss['swarmTokens'], primitives['emptyBox'])}>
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
  const activeCodeMeta = codeMeta !== null && codeMeta.artifactId === active.id ? codeMeta : null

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
      showCodeWrap={activeCodeMeta?.showWrap === true}
      codeWrap={codeWrap}
      onToggleCodeWrap={toggleCodeWrap}
      fallbackCopyText={activeCodeMeta?.getCopyText ?? null}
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
      codeWrap={codeWrap}
      onToggleCodeWrap={toggleCodeWrap}
      onCodeMetaChange={setCodeMeta}
      t={t}
      refreshNonce={refreshNonce}
      {...(fetchImpl !== undefined ? { fetchImpl } : {})}
      {...(documentRenderers !== undefined ? { documentRenderers } : {})}
      setStageMediaPlaying={setStageMediaPlaying}
    />
  )

  if (compact) {
    return (
      <div ref={setRootEl} data-stage-host="pane" data-compact="true" className={rootCls}>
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
          className={panelCls}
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
    <div ref={setRootEl} data-stage-host="pane" className={rootCls}>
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

          <section id={`${baseId}-panel`} aria-labelledby={titleId} className={panelCls}>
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
