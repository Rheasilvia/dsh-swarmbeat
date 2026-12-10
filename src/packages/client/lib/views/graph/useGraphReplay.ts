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
import type { SelectedGraphEdgeKey } from './SwarmGraphCanvas.tsx'

export type PlaybackState =
  | { readonly kind: 'live' }
  | { readonly kind: 'scrub'; readonly cursor: number; readonly playing: boolean }

export type SelectionState =
  | { readonly kind: 'none' }
  | { readonly kind: 'node'; readonly nodeId: string }
  | { readonly kind: 'edge'; readonly edge: SelectedGraphEdgeKey }

export interface GraphReplayState {
  readonly playback: PlaybackState
  readonly selection: SelectionState
}

export type GraphReplayAction =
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

const DEFAULT_LOCAL_GRAPH_PREFS: GraphUiPreferences = {
  hideInactive: false,
  expandAll: false,
  pacing: 'even',
  speed: 1,
}

function clampCursor(value: number, totalPosts: number): number {
  return Math.max(0, Math.min(totalPosts, value))
}

export function graphReplayReducer(
  state: GraphReplayState,
  action: GraphReplayAction,
): GraphReplayState {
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
