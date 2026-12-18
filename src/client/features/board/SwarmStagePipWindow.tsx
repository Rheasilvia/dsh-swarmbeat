import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { StageArtifactView } from '@shared'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import type { BoardSyncState } from '@client/state/board-sync'
import type { StagePipGeometry, UiPreferencesStore } from '@client/state/preferences'
import css from './SwarmStagePipWindow.module.css'
import { SwarmStagePane, type SwarmStagePaneModel } from './SwarmStagePane.tsx'
import { renderPipButton, SwarmStagePipChip, type PipButtonSpec } from './SwarmStagePipChip.tsx'
import {
  clampPipGeometry,
  EXPANDED_PIP_SIZE,
  formatPipZoomPercent,
  PIP_ZOOM_STEP_SCALE,
  toPipCssVars,
} from './pip-geometry.ts'
import {
  activateStageHost,
  pickLatestStageArtifactId,
  runtimeToStageSelection,
} from './stage-state.ts'
import { usePipManipulation } from './usePipManipulation.ts'
import { useStageRuntime } from './useStageRuntime.ts'

export interface SwarmStagePipWindowProps {
  readonly syncState: BoardSyncState
  readonly prefsStore?: UiPreferencesStore | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly containerWidth?: number | undefined
  readonly onDockToBoardTab?: (() => void) | undefined
}

const EMPTY_ARTIFACTS: readonly StageArtifactView[] = []
const EMPTY_SEQS: ReadonlySet<number> = new Set()

export function SwarmStagePipWindow({
  syncState,
  prefsStore,
  t,
  fetchImpl,
  containerWidth,
  onDockToBoardTab,
}: SwarmStagePipWindowProps) {
  const swarmId = syncState.status === 'ready' ? syncState.swarmId : null
  const stage = syncState.status === 'ready' ? syncState.data.stage : null
  const artifacts = stage?.artifacts ?? EMPTY_ARTIFACTS
  const tabRequest = syncState.status === 'ready' ? syncState.tabRequest : undefined

  const {
    prefs,
    resolvedPrefsStore,
    runtime,
    effectiveRuntime,
    mutateRuntime,
    selectStageArtifact,
    toggleStageLive,
    setStageMediaPlaying,
  } = useStageRuntime({
    swarmId,
    artifacts,
    prefsStore,
    tabRequest,
  })

  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (swarmId === null || tabRequest?.tab !== 'stage') return
    if (tabRequest.nonce === runtime.lastTabRequestNonce) return
    activateStageHost(resolvedPrefsStore, swarmId, 'board-tab', {
      lastTabRequestNonce: tabRequest.nonce,
    })
  }, [resolvedPrefsStore, runtime.lastTabRequestNonce, swarmId, tabRequest])

  const pendingBoardStageTabRequest =
    tabRequest?.tab === 'stage' && tabRequest.nonce !== runtime.lastTabRequestNonce
  const visible =
    syncState.status === 'ready' &&
    swarmId !== null &&
    artifacts.length > 0 &&
    prefs.stage.host === 'pip' &&
    effectiveRuntime.open &&
    !pendingBoardStageTabRequest

  const savedGeometry = prefs.stage.pipGeometry
  const effectiveGeometry: StagePipGeometry = clampPipGeometry(
    expanded ? { ...savedGeometry, ...EXPANDED_PIP_SIZE } : savedGeometry,
  )

  const pipTitleLabel = t('stage.pipTitle')
  const exitExpanded = useCallback(() => setExpanded(false), [])
  const {
    attachWindowRef,
    attachZoomLabelRef,
    isNarrow,
    narrowExpanded,
    setNarrowExpanded,
    stepZoom,
    beginDrag,
    beginResize,
    moveManipulation,
    endManipulation,
  } = usePipManipulation({
    prefsStore: resolvedPrefsStore,
    swarmId,
    visible,
    minimized: effectiveRuntime.minimized,
    effectiveGeometry,
    containerWidth,
    pipTitleLabel,
    onExitExpanded: exitExpanded,
  })

  const stageModel = useMemo<SwarmStagePaneModel | null>(() => {
    if (syncState.status !== 'ready' || swarmId === null) return null
    return {
      snapshot: syncState.data.snapshot,
      stage: syncState.data.stage,
      stageSelection: runtimeToStageSelection(swarmId, effectiveRuntime),
      knownSeqs: EMPTY_SEQS,
      selectStageArtifact,
      toggleStageLive,
      setStageMediaPlaying,
    }
  }, [
    effectiveRuntime,
    selectStageArtifact,
    setStageMediaPlaying,
    swarmId,
    syncState,
    toggleStageLive,
  ])

  if (!visible || swarmId === null || stageModel === null) return null

  const handleDock = (): void => {
    setNarrowExpanded(false)
    activateStageHost(resolvedPrefsStore, swarmId, 'board-tab')
    onDockToBoardTab?.()
  }

  const handleMinimize = (): void => {
    setNarrowExpanded(false)
    mutateRuntime((cur) => ({ ...cur, minimized: true, playingArtifactId: null }))
  }

  const handleClose = (): void => {
    setNarrowExpanded(false)
    setExpanded(false)
    mutateRuntime((cur) => ({
      ...cur,
      open: false,
      minimized: false,
      userClosed: true,
      playingArtifactId: null,
    }))
  }

  const handleRestoreFromChip = (): void => {
    if (isNarrow) setNarrowExpanded(true)
    mutateRuntime((cur) => ({ ...cur, open: true, minimized: false, userClosed: false }))
  }

  if (effectiveRuntime.minimized || (isNarrow && !narrowExpanded)) {
    const activeArtifact =
      artifacts.find((item) => item.id === effectiveRuntime.selectedArtifactId) ??
      artifacts.find((item) => item.id === pickLatestStageArtifactId(artifacts)) ??
      artifacts[0]!
    return (
      <SwarmStagePipChip
        chipRef={attachWindowRef}
        activeArtifact={activeArtifact}
        artifactCount={artifacts.length}
        compact={isNarrow}
        t={t}
        onRestore={handleRestoreFromChip}
        onDock={handleDock}
        onClose={handleClose}
      />
    )
  }

  const pipStyle = toPipCssVars(effectiveGeometry) as CSSProperties

  const hasOffset = effectiveGeometry.offsetX !== 0 || effectiveGeometry.offsetY !== 0
  const buttons: readonly PipButtonSpec[] = [
    ...(hasOffset
      ? ([
          [
            'swarm-stage-pip-reset',
            t('stage.pipReset'),
            t('stage.pipReset'),
            () => resolvedPrefsStore.setStagePipGeometry({ offsetX: 0, offsetY: 0 }),
          ],
        ] satisfies readonly PipButtonSpec[])
      : []),
    ['swarm-stage-pip-zoom-out', t('stage.pipZoomOut'), '−', () => stepZoom(-PIP_ZOOM_STEP_SCALE)],
    ['swarm-stage-pip-zoom-in', t('stage.pipZoomIn'), '+', () => stepZoom(PIP_ZOOM_STEP_SCALE)],
    [
      'swarm-stage-pip-expand',
      expanded ? t('stage.pipRestore') : t('stage.pipExpand'),
      expanded ? '⤡' : '⤢',
      () => setExpanded((prev) => !prev),
      false,
      expanded,
    ],
    ['swarm-stage-pip-dock', t('stage.pipDock'), t('stage.pipDock'), handleDock, true],
    ['swarm-stage-pip-minimize', t('stage.pipMinimize'), '—', handleMinimize],
    ['swarm-stage-pip-close', t('stage.pipClose'), '×', handleClose],
  ]

  return (
    <section
      ref={attachWindowRef}
      aria-label={pipTitleLabel}
      data-testid="swarm-stage-pip-window"
      data-compact={isNarrow ? 'true' : 'false'}
      style={pipStyle}
      className={cx(tokensCss['swarmTokens'], primitives['col'], css['pipAnchored'])}
    >
      <div
        data-testid="swarm-stage-pip-header"
        className={cx(primitives['row'], css['dragHandleBar'])}
        onPointerDown={beginDrag}
        onPointerMove={moveManipulation}
        onPointerUp={endManipulation}
        onPointerCancel={endManipulation}
      >
        <span ref={attachZoomLabelRef} className={cx(primitives['tabular'], css['dragGrip'])}>
          {`⠿ ${pipTitleLabel} · ${String(formatPipZoomPercent(effectiveGeometry.width))}%`}
        </span>
        <div className={cx(primitives['inlineRow'], css['pipActions'])}>
          {buttons.map(renderPipButton)}
        </div>
      </div>

      <div className={cx(primitives['col'], primitives['grow'], css['pipBody'])}>
        <div className={css['iframeShield']} aria-hidden="true" />
        <SlotErrorBoundary
          fallbackText={t('slot.errorFallback')}
          retryLabel={t('slot.retry')}
          resetKeys={[swarmId, effectiveRuntime.selectedArtifactId ?? 'none']}
        >
          <SwarmStagePane t={t} stageModel={stageModel} compact fetchImpl={fetchImpl} />
        </SlotErrorBoundary>
      </div>

      {(['bl', 'br'] as const).map((dir) => (
        <div
          key={dir}
          data-testid={`swarm-stage-pip-resize-${dir}`}
          title={t('stage.pipResize')}
          className={css[dir === 'bl' ? 'resizeGripBL' : 'resizeGripBR']}
          onPointerDown={(event) => beginResize(dir, event)}
          onPointerMove={moveManipulation}
          onPointerUp={endManipulation}
          onPointerCancel={endManipulation}
        />
      ))}
    </section>
  )
}
