import { useCallback, useMemo } from 'react'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  isCoordinatorMember,
  type BoardEventRecord,
  type DecoratedBoardMessage,
  type SwarmGraphSnapshot,
  type SwarmOverviewView,
  type SwarmProjectionSnapshot,
  type TaskBoardSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { reconcileOverviewWithSnapshot } from '@client/domain/workstream-state'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import { useCanvasLayoutState } from '@client/hooks/useCanvasViewport'
import type { UiPreferencesStore } from '@client/state/preferences'
import { GraphTransportBar } from './GraphTransportBar.tsx'
import { SwarmGraphCanvas } from './SwarmGraphCanvas.tsx'
import { SwarmGraphInspector } from './SwarmGraphInspector.tsx'
import css from './SwarmGraphPanel.module.css'
import { SwarmHiveCanvas } from './SwarmHiveCanvas.tsx'
import { deriveHiveSummary, type HiveGroup } from './hive.ts'
import { useGraphReplay } from './useGraphReplay.ts'
import { useHistoricalReplay } from './useHistoricalReplay.ts'

export interface SwarmGraphPanelProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview?: SwarmOverviewView | null
  readonly tasks?: TaskBoardSnapshot | null | undefined
  readonly prefsStore?: UiPreferencesStore
  readonly eventsOverride?: readonly BoardEventRecord[] | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly t: Translate<SwarmLocaleKey>
  readonly onJumpToBoardSeq?: (seq: number) => void
  readonly onFilterBoardAgent?: (agent: string) => void
  readonly onFilterBoardThread?: (threadId: string) => void
}

export function SwarmGraphPanel({
  snapshot,
  messages,
  graph,
  overview = null,
  tasks = null,
  prefsStore,
  eventsOverride,
  fetchImpl,
  t,
  onJumpToBoardSeq,
  onFilterBoardAgent,
  onFilterBoardThread,
}: SwarmGraphPanelProps) {
  const swarmId = snapshot?.swarmId ?? null
  const effectiveOverview = useMemo(
    () =>
      overview !== null && snapshot !== null
        ? reconcileOverviewWithSnapshot(overview, snapshot, messages)
        : overview,
    [messages, overview, snapshot],
  )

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
    selectedGroupThreadId,
    selectedGroupSubtitle,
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
    overview: effectiveOverview,
    tasks,
    ...(prefsStore !== undefined ? { prefsStore } : {}),
  })

  const { dragOffsets, viewport, canResetLayout, moveNode, setViewport, resetLayout } =
    useCanvasLayoutState(swarmId, graphPrefs.viewMode)

  const isHiveMode = graphPrefs.viewMode === 'hive'
  const cursorSeq =
    effectiveCursor > 0 ? (messages[effectiveCursor - 1]?.seq ?? effectiveCursor) : 0
  const totalSeq = snapshot?.head ?? messages[messages.length - 1]?.seq ?? messages.length
  const historicalCut = useHistoricalReplay({
    swarmId,
    isLive,
    targetBoardSeq: cursorSeq,
    eventsOverride,
    fetchImpl,
  })
  const historicalTasks = useMemo(
    () =>
      !isLive && historicalCut !== null && !historicalCut.historyIncomplete
        ? {
            swarmId: swarmId ?? '',
            version: 0,
            eventHead: historicalCut.eventSeq,
            goal: historicalCut.goal,
            threads: [...historicalCut.threads],
            tasks: [...historicalCut.tasks],
            submissions: [...historicalCut.submissions],
            verdicts: [...historicalCut.verdicts],
          }
        : null,
    [historicalCut, isLive, swarmId],
  )
  const hiveSummary = useMemo(
    () =>
      deriveHiveSummary({
        snapshot,
        messages,
        fallbackGraph: graph,
        overview: effectiveOverview,
        cursorIndex: effectiveCursor,
        tasks: isLive ? tasks : historicalTasks,
      }),
    [effectiveCursor, effectiveOverview, graph, historicalTasks, isLive, messages, snapshot, tasks],
  )
  const handleSelectHiveGroup = useCallback(
    (group: HiveGroup) =>
      selectGroup({
        groupId: group.id,
        title: group.title,
        memberIds: group.members.map((member) => member.id),
        threadId: group.threadId,
        subtitle: group.threadGoal,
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
      <GraphTransportBar
        effectiveCursor={effectiveCursor}
        maxCursor={messages.length}
        isPlaying={isPlaying}
        isLive={isLive}
        cursorSeq={cursorSeq}
        totalSeq={totalSeq}
        cut={historicalCut}
        t={t}
        onToStart={toStart}
        onPrevStep={prevStep}
        onTogglePlay={togglePlay}
        onNextStep={nextStep}
        onScrub={scrub}
        onGoLive={goLive}
      />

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
              className={cx(primitives['inlineRow'], primitives['focusRing'], css['modeBtn'])}
              onClick={() => updateGraphPrefs({ viewMode: 'hive' })}
            >
              {t('graph.modeHive')}
            </button>
            <button
              type="button"
              data-testid="swarm-graph-mode-mentions"
              aria-pressed={!isHiveMode}
              className={cx(primitives['inlineRow'], primitives['focusRing'], css['modeBtn'])}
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
                disabled={!canResetLayout}
                onClick={resetLayout}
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
          swarmId={swarmId}
          finished={snapshot?.finished ?? false}
          summary={hiveSummary}
          coordinatorSending={coordinatorSending}
          selectedNodeId={selectedNodeId}
          selectedGroupId={selectedGroupId}
          viewport={viewport}
          t={t}
          onViewportChange={setViewport}
          onSelectNode={selectNode}
          onSelectGroup={handleSelectHiveGroup}
        />
      ) : (
        <SwarmGraphCanvas
          swarmId={swarmId}
          timeline={timeline}
          dragOffsets={dragOffsets}
          viewport={viewport}
          signalDurationMs={signalDurationMs}
          paused={isPaused}
          fast={inReplay && (graphPrefs.speed === 4 || stepDelayMs < 300)}
          selectedNodeId={selectedNodeId}
          selectedEdge={selectedEdge}
          t={t}
          onViewportChange={setViewport}
          onMoveNode={moveNode}
          onSelectNode={selectNode}
          onSelectEdge={selectEdge}
        />
      )}

      <SwarmGraphInspector
        viewMode={graphPrefs.viewMode}
        selectedGroupTitle={isHiveMode ? selectedGroupTitle : null}
        selectedGroupThreadId={isHiveMode ? selectedGroupThreadId : null}
        selectedGroupSubtitle={isHiveMode ? selectedGroupSubtitle : null}
        previewPost={previewPost}
        targetAgent={targetAgent}
        allBroadcastCount={timeline.allBroadcastCount}
        expandAll={graphPrefs.expandAll}
        t={t}
        onToggleExpandAll={() => updateGraphPrefs({ expandAll: !graphPrefs.expandAll })}
        {...(onJumpToBoardSeq !== undefined ? { onJumpToBoardSeq } : {})}
        {...(onFilterBoardAgent !== undefined ? { onFilterBoardAgent } : {})}
        {...(onFilterBoardThread !== undefined ? { onFilterBoardThread } : {})}
      />
    </div>
  )
}
