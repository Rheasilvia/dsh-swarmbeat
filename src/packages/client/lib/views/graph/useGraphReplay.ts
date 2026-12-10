import { useCallback, useEffect, useMemo, useReducer, useState } from 'react'
import type { DecoratedBoardMessage, SwarmGraphSnapshot, SwarmProjectionSnapshot } from '#protocol'
import {
  computeReplayStepDelayMs,
  deriveGraphTimeline,
  formatDurationSpan,
  type GraphTimelineEdge,
  type GraphTimelineSnapshot,
} from '#client/domain/graph-timeline'
import {
  useOptionalUiPreferences,
  type GraphUiPreferences,
  type UiPreferencesStore,
} from '#client/state/ui-preferences-store'
import {
  clampCursor,
  graphReplayReducer,
  INITIAL_REPLAY_STATE,
  type SelectedGraphEdgeKey,
} from './graph-replay-reducer.ts'

const DEFAULT_LOCAL_GRAPH_PREFS: GraphUiPreferences = {
  hideInactive: false,
  expandAll: false,
  pacing: 'even',
  speed: 1,
}

export interface UseGraphReplayOptions {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly prefsStore?: UiPreferencesStore
}

export interface UseGraphReplayResult {
  readonly graphPrefs: GraphUiPreferences
  readonly updateGraphPrefs: (patch: Partial<GraphUiPreferences>) => void
  readonly isLive: boolean
  readonly isPlaying: boolean
  readonly effectiveCursor: number
  readonly timeline: GraphTimelineSnapshot
  readonly selectedNodeId: string | null
  readonly selectedEdge: SelectedGraphEdgeKey | null
  readonly previewPost: DecoratedBoardMessage | null
  readonly targetAgent: string | null
  readonly durationText: string
  readonly countPrefix: string
  readonly toStart: () => void
  readonly prevStep: () => void
  readonly togglePlay: () => void
  readonly scrub: (cursor: number) => void
  readonly goLive: () => void
  readonly selectNode: (nodeId: string) => void
  readonly selectEdge: (edge: GraphTimelineEdge) => void
}

export function useGraphReplay({
  snapshot,
  messages,
  graph,
  prefsStore,
}: UseGraphReplayOptions): UseGraphReplayResult {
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

  const toStart = useCallback(() => dispatch({ type: 'toStart' }), [])
  const prevStep = useCallback(
    () => dispatch({ type: 'prevStep', totalPosts: messages.length }),
    [messages.length],
  )
  const togglePlay = useCallback(
    () => dispatch({ type: 'togglePlay', totalPosts: messages.length }),
    [messages.length],
  )
  const scrub = useCallback((cursor: number) => dispatch({ type: 'scrub', cursor }), [])
  const goLive = useCallback(() => dispatch({ type: 'goLive' }), [])
  const selectNode = useCallback((nodeId: string) => dispatch({ type: 'toggleNode', nodeId }), [])
  const selectEdge = useCallback((edge: GraphTimelineEdge) => {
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

  return {
    graphPrefs,
    updateGraphPrefs,
    isLive,
    isPlaying,
    effectiveCursor,
    timeline,
    selectedNodeId,
    selectedEdge,
    previewPost,
    targetAgent,
    durationText,
    countPrefix,
    toStart,
    prevStep,
    togglePlay,
    scrub,
    goLive,
    selectNode,
    selectEdge,
  }
}
