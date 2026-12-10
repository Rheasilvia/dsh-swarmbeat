import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react'
import type {
  DecoratedBoardMessage,
  SwarmGraphSnapshot,
  SwarmProjectionSnapshot,
} from '../../../../protocol/index.ts'
import {
  computeReplayStepDelayMs,
  deriveGraphTimeline,
  formatDurationSpan,
  type GraphTimelineEdge,
} from '../../domain/graph-timeline.ts'
import type { SwarmLocaleKey } from '../../domain/locales.ts'
import { PauseIcon, PlayIcon, PrevStepIcon, ToStartIcon } from '../../primitives/SwarmIcons.tsx'
import {
  useOptionalUiPreferences,
  type GraphUiPreferences,
  type UiPreferencesStore,
} from '../../state/ui-preferences-store.ts'
import { SwarmGraphCanvas, type SelectedGraphEdgeKey } from './SwarmGraphCanvas.tsx'
import css from './SwarmGraphPanel.module.css'

export interface SwarmGraphPanelProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly prefsStore?: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly onJumpToBoardSeq?: (seq: number) => void
  readonly onFilterBoardAgent?: (agent: string) => void
}

type PlaybackState =
  | { readonly kind: 'live' }
  | { readonly kind: 'scrub'; readonly cursor: number; readonly playing: boolean }

type SelectionState =
  | { readonly kind: 'none' }
  | { readonly kind: 'node'; readonly nodeId: string }
  | { readonly kind: 'edge'; readonly edge: SelectedGraphEdgeKey }

interface GraphReplayState {
  readonly playback: PlaybackState
  readonly selection: SelectionState
}

type GraphReplayAction =
  | { readonly type: 'toStart' }
  | { readonly type: 'prevStep'; readonly totalPosts: number }
  | { readonly type: 'togglePlay'; readonly totalPosts: number }
  | { readonly type: 'tickAdvance'; readonly totalPosts: number }
  | { readonly type: 'scrub'; readonly cursor: number }
  | { readonly type: 'goLive' }
  | { readonly type: 'toggleNode'; readonly nodeId: string }
  | { readonly type: 'toggleEdge'; readonly edge: SelectedGraphEdgeKey }

const INITIAL_REPLAY_STATE: GraphReplayState = {
  playback: { kind: 'live' },
  selection: { kind: 'none' },
}

function clampCursor(value: number, totalPosts: number): number {
  return Math.max(0, Math.min(totalPosts, value))
}

function graphReplayReducer(state: GraphReplayState, action: GraphReplayAction): GraphReplayState {
  switch (action.type) {
    case 'toStart':
      return {
        ...state,
        playback: { kind: 'scrub', cursor: 0, playing: false },
      }
    case 'prevStep': {
      const current =
        state.playback.kind === 'live'
          ? action.totalPosts
          : clampCursor(state.playback.cursor, action.totalPosts)
      return {
        ...state,
        playback: { kind: 'scrub', cursor: Math.max(0, current - 1), playing: false },
      }
    }
    case 'togglePlay': {
      if (action.totalPosts === 0) return state
      if (state.playback.kind === 'live') {
        return {
          ...state,
          playback: { kind: 'scrub', cursor: 0, playing: true },
        }
      }
      const current = clampCursor(state.playback.cursor, action.totalPosts)
      if (state.playback.playing && current < action.totalPosts) {
        return {
          ...state,
          playback: { kind: 'scrub', cursor: current, playing: false },
        }
      }
      return {
        ...state,
        playback: {
          kind: 'scrub',
          cursor: current >= action.totalPosts ? 0 : current,
          playing: true,
        },
      }
    }
    case 'tickAdvance': {
      if (state.playback.kind !== 'scrub' || !state.playback.playing) return state
      const nextCursor = clampCursor(state.playback.cursor, action.totalPosts) + 1
      if (nextCursor >= action.totalPosts) {
        return {
          ...state,
          playback: { kind: 'live' },
        }
      }
      return {
        ...state,
        playback: { kind: 'scrub', cursor: nextCursor, playing: true },
      }
    }
    case 'scrub':
      return {
        ...state,
        playback: { kind: 'scrub', cursor: action.cursor, playing: false },
      }
    case 'goLive':
      return {
        ...state,
        playback: { kind: 'live' },
      }
    case 'toggleNode':
      return {
        ...state,
        selection:
          state.selection.kind === 'node' && state.selection.nodeId === action.nodeId
            ? { kind: 'none' }
            : { kind: 'node', nodeId: action.nodeId },
      }
    case 'toggleEdge':
      return {
        ...state,
        selection:
          state.selection.kind === 'edge' &&
          state.selection.edge.from === action.edge.from &&
          state.selection.edge.to === action.edge.to &&
          state.selection.edge.kind === action.edge.kind
            ? { kind: 'none' }
            : { kind: 'edge', edge: action.edge },
      }
  }
}

function summarizeInlineText(text: string, maxLen = 96): string {
  const clean = text.replace(/\s+/gu, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

const DEFAULT_LOCAL_GRAPH_PREFS: GraphUiPreferences = {
  hideInactive: false,
  expandAll: false,
  pacing: 'even',
  speed: 1,
}

export function SwarmGraphPanel({
  snapshot,
  messages,
  graph,
  prefsStore,
  t,
  onJumpToBoardSeq,
  onFilterBoardAgent,
}: SwarmGraphPanelProps) {
  const [replayState, dispatch] = useReducer(graphReplayReducer, INITIAL_REPLAY_STATE)
  const prefs = useOptionalUiPreferences(prefsStore)
  const [localPrefs, setLocalPrefs] = useState<GraphUiPreferences>(DEFAULT_LOCAL_GRAPH_PREFS)

  const graphPrefs = prefs !== null ? prefs.graph : localPrefs
  const updateGraphPrefs = useCallback(
    (patch: Partial<GraphUiPreferences>) => {
      if (prefsStore !== undefined) {
        prefsStore.setGraphPrefs(patch)
      } else {
        setLocalPrefs((prev) => ({ ...prev, ...patch }))
      }
    },
    [prefsStore],
  )

  const isLive = replayState.playback.kind === 'live'
  const effectiveCursor =
    replayState.playback.kind === 'live'
      ? messages.length
      : clampCursor(replayState.playback.cursor, messages.length)
  const isPlaying =
    replayState.playback.kind === 'scrub' &&
    replayState.playback.playing &&
    messages.length > 0 &&
    effectiveCursor < messages.length

  useEffect(() => {
    if (!isPlaying) return
    const delay = computeReplayStepDelayMs(
      messages,
      effectiveCursor,
      graphPrefs.pacing,
      graphPrefs.speed,
    )
    const timer = setTimeout(() => {
      dispatch({ type: 'tickAdvance', totalPosts: messages.length })
    }, delay)

    return () => clearTimeout(timer)
  }, [effectiveCursor, graphPrefs.pacing, graphPrefs.speed, isPlaying, messages])

  const timeline = useMemo(
    () =>
      deriveGraphTimeline({
        snapshot,
        messages,
        fallbackGraph: graph,
        cursorIndex: effectiveCursor,
        hideInactive: graphPrefs.hideInactive,
        expandAll: graphPrefs.expandAll,
      }),
    [effectiveCursor, graph, graphPrefs.expandAll, graphPrefs.hideInactive, messages, snapshot],
  )

  const selectedNodeId = replayState.selection.kind === 'node' ? replayState.selection.nodeId : null
  const selectedEdge = replayState.selection.kind === 'edge' ? replayState.selection.edge : null

  const previewPost = useMemo(() => {
    const visibleSlice = messages.slice(0, effectiveCursor)
    if (selectedEdge !== null) {
      const matchedEdge = timeline.edges.find(
        (edge) =>
          edge.from === selectedEdge.from &&
          edge.to === selectedEdge.to &&
          edge.kind === selectedEdge.kind,
      )
      if (matchedEdge !== undefined && matchedEdge.latestSeq > 0) {
        return visibleSlice.find((msg) => msg.seq === matchedEdge.latestSeq) ?? timeline.currentPost
      }
    }
    if (selectedNodeId !== null) {
      for (let idx = visibleSlice.length - 1; idx >= 0; idx -= 1) {
        const candidate = visibleSlice[idx]
        if (candidate !== undefined && candidate.agent.toLowerCase() === selectedNodeId) {
          return candidate
        }
      }
    }
    return timeline.currentPost
  }, [
    effectiveCursor,
    messages,
    selectedEdge,
    selectedNodeId,
    timeline.currentPost,
    timeline.edges,
  ])

  const handleSelectNode = useCallback((nodeId: string) => {
    dispatch({ type: 'toggleNode', nodeId })
  }, [])

  const handleSelectEdge = useCallback((edge: GraphTimelineEdge) => {
    dispatch({
      type: 'toggleEdge',
      edge: { from: edge.from, to: edge.to, kind: edge.kind },
    })
  }, [])

  const durationText = formatDurationSpan(timeline.spanMs)
  const countPrefix =
    isLive || effectiveCursor === timeline.totalPosts
      ? String(timeline.visiblePostCount)
      : `${String(timeline.visiblePostCount)}/${String(timeline.totalPosts)}`

  const selectedNodeDisplayName =
    selectedNodeId !== null
      ? (timeline.nodes.find((node) => node.id === selectedNodeId)?.displayName ?? selectedNodeId)
      : null
  const targetAgent = selectedNodeDisplayName ?? previewPost?.agent ?? null

  return (
    <div className={css['root']} data-testid="swarm-graph-panel">
      <div className={css['transportBar']}>
        <button
          type="button"
          className={css['transportBtn']}
          aria-label={t('graph.toStart')}
          title={t('graph.toStart')}
          disabled={effectiveCursor === 0}
          onClick={() => dispatch({ type: 'toStart' })}
        >
          <ToStartIcon />
        </button>

        <button
          type="button"
          className={css['transportBtn']}
          aria-label={t('graph.prevStep')}
          title={t('graph.prevStep')}
          disabled={effectiveCursor === 0}
          onClick={() => dispatch({ type: 'prevStep', totalPosts: messages.length })}
        >
          <PrevStepIcon />
        </button>

        <button
          type="button"
          className={css['transportBtn']}
          aria-label={isPlaying ? t('graph.pause') : t('graph.play')}
          title={isPlaying ? t('graph.pause') : t('graph.play')}
          disabled={messages.length === 0}
          onClick={() => dispatch({ type: 'togglePlay', totalPosts: messages.length })}
        >
          {isPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>

        <input
          type="range"
          data-testid="swarm-graph-scrubber"
          className={css['scrubber']}
          aria-label={t('graph.scrubberLabel')}
          min={0}
          max={Math.max(0, messages.length)}
          value={effectiveCursor}
          onChange={(event) => dispatch({ type: 'scrub', cursor: Number(event.target.value) })}
        />

        <button
          type="button"
          data-testid="swarm-graph-live"
          className={css['liveBtn']}
          aria-pressed={isLive}
          onClick={() => dispatch({ type: 'goLive' })}
        >
          <span className={css['liveDot']} aria-hidden="true" />
          <span>{t('graph.live')}</span>
        </button>
      </div>

      <div className={css['controlsRow']}>
        <span className={css['statsText']} data-testid="swarm-graph-stats">
          {`${countPrefix} ${t('graph.postsOver')} ${durationText}`}
        </span>

        <div className={css['controlsGroup']}>
          <button
            type="button"
            role="switch"
            aria-checked={graphPrefs.hideInactive}
            data-testid="swarm-graph-hide-inactive"
            className={css['switchBtn']}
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
            className={css['switchBtn']}
            onClick={() => updateGraphPrefs({ expandAll: !graphPrefs.expandAll })}
          >
            <span className={css['switchTrack']} aria-hidden="true">
              <span className={css['switchThumb']} />
            </span>
            <span>{t('graph.expandAll')}</span>
          </button>

          <select
            aria-label={t('graph.pacingLabel')}
            className={css['miniSelect']}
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
            className={css['miniSelect']}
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

      {timeline.nodes.length === 0 ? (
        <div className={css['previewEmpty']}>{t('graph.empty')}</div>
      ) : (
        <SwarmGraphCanvas
          nodes={timeline.nodes}
          edges={timeline.edges}
          selectedNodeId={selectedNodeId}
          selectedEdge={selectedEdge}
          canvasLabel={t('graph.canvasLabel')}
          edgeLabelPrefix={t('graph.edgeLabel')}
          onSelectNode={handleSelectNode}
          onSelectEdge={handleSelectEdge}
        />
      )}

      <div className={css['previewBar']} data-testid="swarm-graph-preview">
        {previewPost !== null ? (
          <>
            <span className={css['previewMeta']}>
              {`#${String(previewPost.seq)} @${previewPost.agent}`}
            </span>
            <span className={css['previewText']}>{summarizeInlineText(previewPost.text)}</span>
            {onFilterBoardAgent !== undefined && targetAgent !== null ? (
              <button
                type="button"
                data-testid="swarm-graph-filter-agent"
                className={css['filterAgentButton']}
                onClick={() => onFilterBoardAgent(targetAgent)}
              >
                {`${t('graph.filterAgent')} @${targetAgent}`}
              </button>
            ) : null}
            {onJumpToBoardSeq !== undefined ? (
              <button
                type="button"
                className={css['jumpButton']}
                onClick={() => onJumpToBoardSeq(previewPost.seq)}
              >
                {`${t('board.jumpTo')} #${String(previewPost.seq)}`}
              </button>
            ) : null}
          </>
        ) : (
          <span className={css['previewEmpty']}>{t('graph.noPreview')}</span>
        )}
      </div>

      <footer className={css['legendBar']}>
        <div className={css['legendItems']}>
          <span className={css['legendItem']}>{`→ ${t('graph.legendMention')}`}</span>
          <span className={css['legendItem']}>
            <span className={css['legendDashedLine']} aria-hidden="true" />
            <span>{t('graph.legendAll')}</span>
          </span>
          <span className={css['legendItem']}>
            <span className={css['legendDashedPill']} aria-hidden="true" />
            <span>{t('graph.legendNoMention')}</span>
          </span>
        </div>

        {timeline.allBroadcastCount > 0 ? (
          <div className={css['allSummaryRow']}>
            <button
              type="button"
              data-testid="swarm-graph-all-badge"
              className={css['allBadge']}
              aria-pressed={graphPrefs.expandAll}
              onClick={() => updateGraphPrefs({ expandAll: !graphPrefs.expandAll })}
            >
              {`@all ${String(timeline.allBroadcastCount)}`}
            </button>
            <span>{t('graph.allBadgeHint')}</span>
          </div>
        ) : null}
      </footer>
    </div>
  )
}
