import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { StageArtifactView } from '@shared'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import type { BoardSyncState } from '@client/state/board-sync'
import { resolveStageHost, type UiPreferencesStore } from '@client/state/preferences'
import css from './SwarmStagePipWindow.module.css'
import {
  SwarmStagePane,
  type StageDocumentRenderers,
  type SwarmStagePaneModel,
} from '@client/features/stage/SwarmStagePane'
import { renderPipButton, SwarmStagePipChip, type PipButtonSpec } from './SwarmStagePipChip.tsx'
import {
  formatPipZoomPercent,
  PIP_ZOOM_STEP_SCALE,
  toPipAnchorVars,
  toPipCssVars,
} from './geometry.ts'
import { hasStageMessageType } from '@client/features/stage/artifacts/url'
import {
  activateStageHost,
  pickLatestStageArtifactId,
  runtimeToStageSelection,
} from '@client/features/stage/selection-state'
import { usePipManipulation } from './usePipManipulation.ts'
import { useStageRuntime } from '@client/features/stage/useStageRuntime'

export interface SwarmStagePipWindowProps {
  readonly syncState: BoardSyncState
  readonly prefsStore?: UiPreferencesStore | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly documentRenderers?: StageDocumentRenderers | undefined
  readonly containerWidth?: number | undefined
  readonly onDockToBoardTab?: (() => void) | undefined
  readonly onReferenceArtifact?: ((artifact: StageArtifactView) => void) | undefined
}

const EMPTY_ARTIFACTS: readonly StageArtifactView[] = []
const EMPTY_SEQS: ReadonlySet<number> = new Set()
const NARROW_PIP_HEADER_MAX_WIDTH = 320

export function SwarmStagePipWindow({
  syncState,
  prefsStore,
  t,
  fetchImpl,
  documentRenderers,
  containerWidth,
  onDockToBoardTab,
  onReferenceArtifact,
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

  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    if (swarmId === null || tabRequest?.tab !== 'stage') return
    if (tabRequest.nonce === runtime.lastTabRequestNonce) return
    activateStageHost(
      resolvedPrefsStore,
      swarmId,
      'board-tab',
      { lastTabRequestNonce: tabRequest.nonce },
      'stage',
    )
  }, [resolvedPrefsStore, runtime.lastTabRequestNonce, swarmId, tabRequest])

  const pendingBoardStageTabRequest =
    tabRequest?.tab === 'stage' && tabRequest.nonce !== runtime.lastTabRequestNonce
  const visible =
    syncState.status === 'ready' &&
    swarmId !== null &&
    artifacts.length > 0 &&
    resolveStageHost(prefs, swarmId) === 'pip' &&
    effectiveRuntime.open &&
    !pendingBoardStageTabRequest

  const savedGeometry = prefs.stage.pipGeometry
  const pipTitleLabel = t('stage.pipTitle')
  const exitMaximized = useCallback(() => setMaximized(false), [])

  const {
    attachWindowRef,
    zoomLabelRef,
    windowElement,
    effectiveGeometry,
    anchorInset,
    chipAnchorInset,
    behindSessionPanel,
    isNarrow,
    narrowExpanded,
    setNarrowExpanded,
    scheduleFocusRestore,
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
    savedGeometry,
    containerWidth,
    pipTitleLabel,
    onExitMaximized: exitMaximized,
  })

  useEffect(() => {
    if (!visible || !maximized || effectiveRuntime.minimized) return undefined
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        document.querySelector(
          '[role="dialog"][aria-modal="true"], [data-session-panel="overlay"]:not([data-session-panel-motion="exit"])',
        ) !== null
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setMaximized(false)
    }
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (!hasStageMessageType(event.data, 'swarm-stage-escape') || windowElement === null) return
      const iframes = windowElement.querySelectorAll('iframe')
      if (Array.from(iframes).some((frame) => frame.contentWindow === event.source)) {
        setMaximized(false)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('message', onMessage)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('message', onMessage)
    }
  }, [effectiveRuntime.minimized, maximized, visible, windowElement])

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
    setMaximized(false)
    activateStageHost(resolvedPrefsStore, swarmId, 'board-tab')
    onDockToBoardTab?.()
  }

  const handleMinimize = (): void => {
    scheduleFocusRestore('chip')
    setNarrowExpanded(false)
    setMaximized(false)
    mutateRuntime((cur) => ({ ...cur, minimized: true, playingArtifactId: null }))
  }

  const handleClose = (): void => {
    scheduleFocusRestore('close')
    setNarrowExpanded(false)
    setMaximized(false)
    mutateRuntime((cur) => ({
      ...cur,
      open: false,
      minimized: false,
      userClosed: true,
      playingArtifactId: null,
    }))
  }

  const handleRestoreFromChip = (): void => {
    scheduleFocusRestore('window')
    if (isNarrow) setNarrowExpanded(true)
    mutateRuntime((cur) => ({ ...cur, open: true, minimized: false, userClosed: false }))
  }

  if (effectiveRuntime.minimized || (!maximized && isNarrow && !narrowExpanded)) {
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
        style={toPipAnchorVars(chipAnchorInset) as CSSProperties}
        t={t}
        onRestore={handleRestoreFromChip}
        onDock={handleDock}
        onClose={handleClose}
      />
    )
  }

  const pipStyle = toPipCssVars(effectiveGeometry, anchorInset) as CSSProperties
  const narrowPip = !maximized && effectiveGeometry.width <= NARROW_PIP_HEADER_MAX_WIDTH
  const hasOffset = effectiveGeometry.offsetX !== 0 || effectiveGeometry.offsetY !== 0
  const buttons: readonly PipButtonSpec[] = [
    ...(hasOffset && !maximized && !narrowPip
      ? ([
          [
            'swarm-stage-pip-reset',
            t('stage.pipReset'),
            t('stage.pipReset'),
            () => resolvedPrefsStore.setStagePipGeometry({ offsetX: 0, offsetY: 0 }),
            false,
            undefined,
            true,
          ],
        ] satisfies readonly PipButtonSpec[])
      : []),
    ...(!maximized && !narrowPip
      ? ([
          [
            'swarm-stage-pip-zoom-out',
            t('stage.pipZoomOut'),
            '−',
            () => stepZoom(-PIP_ZOOM_STEP_SCALE),
            false,
            undefined,
            true,
          ],
          [
            'swarm-stage-pip-zoom-in',
            t('stage.pipZoomIn'),
            '+',
            () => stepZoom(PIP_ZOOM_STEP_SCALE),
            false,
            undefined,
            true,
          ],
        ] satisfies readonly PipButtonSpec[])
      : []),
    [
      'swarm-stage-pip-expand',
      maximized ? t('stage.pipRestore') : t('stage.pipMaximize'),
      maximized ? '⤡' : '⤢',
      () => setMaximized((prev) => !prev),
      false,
      maximized,
      undefined,
      'expand',
    ],
    ['swarm-stage-pip-dock', t('stage.pipDock'), t('stage.pipDock'), handleDock, true],
    [
      'swarm-stage-pip-minimize',
      t('stage.pipMinimize'),
      '—',
      handleMinimize,
      undefined,
      undefined,
      undefined,
      'minimize',
    ],
    ['swarm-stage-pip-close', t('stage.pipClose'), '×', handleClose],
  ]

  const handleReferenceArtifact =
    onReferenceArtifact !== undefined
      ? (artifact: StageArtifactView): void => {
          setMaximized(false)
          onReferenceArtifact(artifact)
        }
      : undefined

  const manipulationHandlers = {
    onPointerMove: moveManipulation,
    onPointerUp: endManipulation,
    onPointerCancel: endManipulation,
    onLostPointerCapture: endManipulation,
  }

  return (
    <section
      ref={attachWindowRef}
      aria-label={pipTitleLabel}
      data-stage-host="pip"
      data-compact={isNarrow ? 'true' : 'false'}
      data-narrow-pip={narrowPip ? 'true' : undefined}
      data-maximized={maximized ? 'true' : undefined}
      data-behind-session-panel={behindSessionPanel ? 'true' : undefined}
      style={pipStyle}
      className={cx(tokensCss['swarmTokens'], primitives['col'], css['pipAnchored'])}
    >
      <div
        className={cx(primitives['row'], css['dragHandleBar'])}
        onPointerDown={maximized ? undefined : beginDrag}
        {...manipulationHandlers}
        onDoubleClick={(event) => {
          if (event.target instanceof Element && event.target.closest('button') !== null) return
          setMaximized((prev) => !prev)
        }}
      >
        <span className={cx(primitives['inlineRow'], primitives['minW0'], css['dragGripWrap'])}>
          <span aria-hidden="true" className={css['gripGlyph']}>
            ⠿
          </span>
          <span ref={zoomLabelRef} className={cx(primitives['tabular'], css['dragGrip'])}>
            {maximized
              ? `${pipTitleLabel} · ${t('stage.pipMaxBadge')}`
              : `${pipTitleLabel} · ${String(formatPipZoomPercent(effectiveGeometry.width))}%`}
          </span>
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
          <SwarmStagePane
            t={t}
            stageModel={stageModel}
            compact={!maximized}
            fetchImpl={fetchImpl}
            documentRenderers={documentRenderers}
            onReferenceArtifact={handleReferenceArtifact}
          />
        </SlotErrorBoundary>
      </div>

      {!maximized
        ? (['bl', 'br'] as const).map((dir) => (
            <div
              key={dir}
              aria-hidden="true"
              title={t('stage.pipResize')}
              className={css[dir === 'bl' ? 'resizeGripBL' : 'resizeGripBR']}
              onPointerDown={(event) => beginResize(dir, event)}
              {...manipulationHandlers}
            />
          ))
        : null}
    </section>
  )
}
