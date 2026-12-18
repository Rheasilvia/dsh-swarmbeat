import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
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
import type { StageDocumentRenderers } from './StageDocumentViewer.tsx'
import { StageMediaSlot } from './StageMediaSlot.tsx'
import { StageMetaBar } from './StageMetaBar.tsx'
import { StageTabBar } from './StageTabBar.tsx'
import overviewCss from './SwarmOverviewPane.module.css'
import css from './SwarmStagePane.module.css'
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
  const [refreshState, setRefreshState] = useState<{ readonly id: string; readonly count: number }>(
    {
      id: '',
      count: 0,
    },
  )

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

  const pillBtn = cx(
    primitives['pill'],
    primitives['tabular'],
    primitives['focusRing'],
    overviewCss['subCardActionBtn'],
  )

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

  return (
    <div
      data-testid="swarm-stage-pane"
      data-compact={compact ? 'true' : undefined}
      className={cx(tokensCss['swarmTokens'], primitives['col'], primitives['minW0'], css['root'])}
    >
      <StageTabBar
        artifacts={stage.artifacts}
        active={active}
        unreadArtifactIds={stageSelection.unreadArtifactIds}
        followLive={stageSelection.followLive}
        playingArtifactId={stageSelection.playingArtifactId}
        compact={compact}
        baseId={baseId}
        t={t}
        selectStageArtifact={selectStageArtifact}
        toggleStageLive={toggleStageLive}
        onPopOutToPip={onPopOutToPip}
      />

      {!compact ? metaBar : null}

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
          refreshNonce={refreshNonce}
          {...(fetchImpl !== undefined ? { fetchImpl } : {})}
          {...(documentRenderers !== undefined ? { documentRenderers } : {})}
          setStageMediaPlaying={setStageMediaPlaying}
        />
      </div>

      {compact ? metaBar : null}
    </div>
  )
}
