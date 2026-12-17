import { useCallback, useMemo, useState } from 'react'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  isCoordinatorMember,
  type DecoratedBoardMessage,
  type SwarmGraphSnapshot,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  NextStepIcon,
  PauseIcon,
  PlayIcon,
  PrevStepIcon,
  ToStartIcon,
} from '@client/components/SwarmIcons'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import type { UiPreferencesStore } from '@client/state/preferences'
import { SwarmGraphCanvas } from './SwarmGraphCanvas.tsx'
import { SwarmGraphInspector } from './SwarmGraphInspector.tsx'
import css from './SwarmGraphPanel.module.css'
import { SwarmHiveCanvas } from './SwarmHiveCanvas.tsx'
import { deriveHiveSummary, type HiveGroup } from './hive.ts'
import type { Point2D } from './layout.ts'
import { useGraphReplay } from './useGraphReplay.ts'

const EMPTY_DRAG_OFFSETS: Readonly<Record<string, Point2D>> = {}

export interface SwarmGraphPanelProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview?: SwarmOverviewView | null
  readonly prefsStore?: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly onJumpToBoardSeq?: (seq: number) => void
  readonly onFilterBoardAgent?: (agent: string) => void
}

export function SwarmGraphPanel({
  snapshot,
  messages,
  graph,
  overview = null,
  prefsStore,
  t,
  onJumpToBoardSeq,
  onFilterBoardAgent,
}: SwarmGraphPanelProps) {
  const swarmId = snapshot?.swarmId ?? null
  const [prevSwarmId, setPrevSwarmId] = useState<string | null>(swarmId)
  const [dragOffsets, setDragOffsets] =
    useState<Readonly<Record<string, Point2D>>>(EMPTY_DRAG_OFFSETS)

  if (prevSwarmId !== swarmId) {
    setPrevSwarmId(swarmId)
    if (Object.keys(dragOffsets).length > 0) {
      setDragOffsets(EMPTY_DRAG_OFFSETS)
    }
  }

  const moveNode = useCallback(
    (nodeId: string, offset: Point2D) => setDragOffsets((prev) => ({ ...prev, [nodeId]: offset })),
    [],
  )

  const resetDragOffsets = useCallback(() => setDragOffsets(EMPTY_DRAG_OFFSETS), [])

  const hasDragOffsets = Object.keys(dragOffsets).length > 0

  const {
    graphPrefs,
    updateGraphPrefs,
    isLive,
    isPlaying,
    isPaused,
    effectiveCursor,
    stepDelayMs,
    timeline,
    selectedNodeId,
    selectedEdge,
    selectedGroupId,
    selectedGroupTitle,
    previewPost,
    targetAgent,
    durationText,
    countPrefix,
    toStart,
    prevStep,
    nextStep,
    togglePlay,
    scrub,
    goLive,
    selectNode,
    selectEdge,
    selectGroup,
  } = useGraphReplay({
    snapshot,
    messages,
    graph,
    overview,
    ...(prefsStore !== undefined ? { prefsStore } : {}),
  })

  const isHiveMode = graphPrefs.viewMode === 'hive'
  const hiveSummary = useMemo(
    () =>
      deriveHiveSummary({
        snapshot,
        messages,
        fallbackGraph: graph,
        overview,
        cursorIndex: effectiveCursor,
      }),
    [effectiveCursor, graph, messages, overview, snapshot],
  )
  const handleSelectHiveGroup = useCallback(
    (group: HiveGroup) =>
      selectGroup({
        groupId: group.id,
        title: group.title,
        memberIds: group.members.map((member) => member.id),
      }),
    [selectGroup],
  )
  const inReplay = isPlaying || isPaused
  const signalDurationMs = inReplay ? Math.min(stepDelayMs, 1800) : 900
  const isGraphEmpty = isHiveMode
    ? hiveSummary.coordinatorId === null && hiveSummary.groups.length === 0
    : timeline.nodes.length === 0
  const currentAgentLower = timeline.currentPost?.agent.toLowerCase() ?? null
  const coordinatorSending =
    currentAgentLower !== null &&
    (currentAgentLower === hiveSummary.coordinatorId ||
      isCoordinatorMember(
        snapshot?.members.find((member) => member.name.toLowerCase() === currentAgentLower),
      ))

  return (
    <div
      className={cx(tokensCss['swarmTokens'], primitives['col'], primitives['minW0'], css['root'])}
      data-testid="swarm-graph-panel"
    >
      <div className={cx(primitives['row'], css['transportBar'])}>
        <button
          type="button"
          className={cx(
            primitives['inlineRow'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['transportBtn'],
          )}
          aria-label={t('graph.toStart')}
          title={t('graph.toStart')}
          disabled={effectiveCursor === 0}
          onClick={toStart}
        >
          <ToStartIcon />
        </button>

        <button
          type="button"
          className={cx(
            primitives['inlineRow'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['transportBtn'],
          )}
          aria-label={t('graph.prevStep')}
          title={t('graph.prevStep')}
          disabled={effectiveCursor === 0}
          onClick={prevStep}
        >
          <PrevStepIcon />
        </button>

        <button
          type="button"
          className={cx(
            primitives['inlineRow'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['transportBtn'],
          )}
          aria-label={isPlaying ? t('graph.pause') : t('graph.play')}
          title={isPlaying ? t('graph.pause') : t('graph.play')}
          disabled={messages.length === 0}
          onClick={togglePlay}
        >
          {isPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>

        <button
          type="button"
          className={cx(
            primitives['inlineRow'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['transportBtn'],
          )}
          aria-label={t('graph.nextStep')}
          title={t('graph.nextStep')}
          disabled={effectiveCursor >= messages.length}
          onClick={nextStep}
        >
          <NextStepIcon />
        </button>

        <input
          type="range"
          data-testid="swarm-graph-scrubber"
          className={cx(primitives['focusRing'], css['scrubber'])}
          aria-label={t('graph.scrubberLabel')}
          min={0}
          max={Math.max(0, messages.length)}
          value={effectiveCursor}
          onChange={(event) => scrub(Number(event.target.value))}
        />

        <button
          type="button"
          data-testid="swarm-graph-live"
          className={cx(
            primitives['pill'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['liveBtn'],
          )}
          aria-pressed={isLive}
          onClick={goLive}
        >
          <span className={cx(primitives['dot'], css['liveDot'])} aria-hidden="true" />
          <span>{t('graph.live')}</span>
        </button>
      </div>

      <div className={cx(primitives['rowWrap'], css['controlsRow'])}>
        <span
          className={cx(primitives['tabular'], css['statsText'])}
          data-testid="swarm-graph-stats"
        >
          {`${countPrefix} ${t('graph.postsOver')} ${durationText}`}
        </span>

        <div className={cx(primitives['rowWrap'], css['controlsGroup'])}>
          <fieldset
            aria-label={t('graph.modeLabel')}
            data-testid="swarm-graph-mode-toggle"
            className={cx(primitives['inlineRow'], css['modeSwitch'])}
          >
            <button
              type="button"
              data-testid="swarm-graph-mode-hive"
              aria-pressed={isHiveMode}
              className={cx(primitives['focusRing'], css['modeBtn'])}
              onClick={() => updateGraphPrefs({ viewMode: 'hive' })}
            >
              {t('graph.modeHive')}
            </button>
            <button
              type="button"
              data-testid="swarm-graph-mode-mentions"
              aria-pressed={!isHiveMode}
              className={cx(primitives['focusRing'], css['modeBtn'])}
              onClick={() => updateGraphPrefs({ viewMode: 'mentions' })}
            >
              {t('graph.modeMentions')}
            </button>
          </fieldset>

          {!isHiveMode ? (
            <>
              <button
                type="button"
                role="switch"
                aria-checked={graphPrefs.hideInactive}
                data-testid="swarm-graph-hide-inactive"
                className={cx(primitives['inlineRow'], primitives['focusRing'], css['switchBtn'])}
                onClick={() => updateGraphPrefs({ hideInactive: !graphPrefs.hideInactive })}
              >
                <span className={css['switchTrack']} aria-hidden="true">
                  <span className={css['switchThumb']} />
                </span>
                <span>{t('graph.hideInactive')}</span>
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={graphPrefs.expandAll}
                data-testid="swarm-graph-expand-all"
                className={cx(primitives['inlineRow'], primitives['focusRing'], css['switchBtn'])}
                onClick={() => updateGraphPrefs({ expandAll: !graphPrefs.expandAll })}
              >
                <span className={css['switchTrack']} aria-hidden="true">
                  <span className={css['switchThumb']} />
                </span>
                <span>{t('graph.expandAll')}</span>
              </button>

              <button
                type="button"
                data-testid="swarm-graph-reset-layout"
                className={cx(primitives['inlineRow'], primitives['focusRing'], css['resetBtn'])}
                disabled={!hasDragOffsets}
                onClick={resetDragOffsets}
              >
                {t('graph.resetLayout')}
              </button>
            </>
          ) : null}

          <select
            aria-label={t('graph.pacingLabel')}
            className={cx(primitives['focusRing'], css['miniSelect'])}
            value={graphPrefs.pacing}
            onChange={(event) => {
              const nextPacing = event.target.value
              if (nextPacing === 'even' || nextPacing === 'realtime') {
                updateGraphPrefs({ pacing: nextPacing })
              }
            }}
          >
            <option value="even">{t('graph.pacingEven')}</option>
            <option value="realtime">{t('graph.pacingRealtime')}</option>
          </select>

          <select
            aria-label={t('graph.speedLabel')}
            className={cx(primitives['focusRing'], css['miniSelect'])}
            value={String(graphPrefs.speed)}
            onChange={(event) => {
              const nextSpeed = Number(event.target.value)
              if (nextSpeed === 0.5 || nextSpeed === 1 || nextSpeed === 2 || nextSpeed === 4) {
                updateGraphPrefs({ speed: nextSpeed })
              }
            }}
          >
            <option value="0.5">0.5x</option>
            <option value="1">1x</option>
            <option value="2">2x</option>
            <option value="4">4x</option>
          </select>
        </div>
      </div>

      {isGraphEmpty ? (
        <div className={css['previewEmpty']}>{t('graph.empty')}</div>
      ) : isHiveMode ? (
        <SwarmHiveCanvas
          finished={snapshot?.finished ?? false}
          summary={hiveSummary}
          coordinatorSending={coordinatorSending}
          selectedNodeId={selectedNodeId}
          selectedGroupId={selectedGroupId}
          t={t}
          onSelectNode={selectNode}
          onSelectGroup={handleSelectHiveGroup}
        />
      ) : (
        <SwarmGraphCanvas
          swarmId={swarmId}
          timeline={timeline}
          dragOffsets={dragOffsets}
          signalDurationMs={signalDurationMs}
          paused={isPaused}
          fast={inReplay && (graphPrefs.speed === 4 || stepDelayMs < 300)}
          selectedNodeId={selectedNodeId}
          selectedEdge={selectedEdge}
          canvasLabel={t('graph.canvasLabel')}
          edgeLabelPrefix={t('graph.edgeLabel')}
          onMoveNode={moveNode}
          onSelectNode={selectNode}
          onSelectEdge={selectEdge}
        />
      )}

      <SwarmGraphInspector
        viewMode={graphPrefs.viewMode}
        selectedGroupTitle={isHiveMode ? selectedGroupTitle : null}
        previewPost={previewPost}
        targetAgent={targetAgent}
        allBroadcastCount={timeline.allBroadcastCount}
        expandAll={graphPrefs.expandAll}
        t={t}
        onToggleExpandAll={() => updateGraphPrefs({ expandAll: !graphPrefs.expandAll })}
        {...(onJumpToBoardSeq !== undefined ? { onJumpToBoardSeq } : {})}
        {...(onFilterBoardAgent !== undefined ? { onFilterBoardAgent } : {})}
      />
    </div>
  )
}
