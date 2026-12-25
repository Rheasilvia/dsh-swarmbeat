import { useCallback, useEffect, useMemo, useReducer } from 'react'
import type {
  DecoratedBoardMessage,
  SwarmGraphSnapshot,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
  TaskBoardSnapshot,
} from '@shared'
import { useResolvedUiPreferences } from '@client/hooks/useUiPreferences'
import type { GraphUiPreferences, UiPreferencesStore } from '@client/state/preferences'
import {
  clampCursor,
  graphReplayReducer,
  INITIAL_REPLAY_STATE,
  type SelectedGraphEdgeKey,
  type SelectedHiveGroup,
} from './replay-state.ts'
import {
  computeReplayStepDelayMs,
  deriveGraphTimeline,
  formatDurationSpan,
  type GraphTimelineEdge,
  type GraphTimelineSnapshot,
} from './replay-timeline.ts'

export type { SelectedGraphEdgeKey, SelectedHiveGroup }

export interface UseGraphReplayOptions {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview?: SwarmOverviewView | null
  readonly tasks?: TaskBoardSnapshot | null | undefined
  readonly prefsStore?: UiPreferencesStore
}

export interface UseGraphReplayResult {
  readonly graphPrefs: GraphUiPreferences
  readonly updateGraphPrefs: (patch: Partial<GraphUiPreferences>) => void
  readonly isLive: boolean
  readonly isPlaying: boolean
  readonly isPaused: boolean
  readonly effectiveCursor: number
  readonly stepDelayMs: number
  readonly timeline: GraphTimelineSnapshot
  readonly selectedNodeId: string | null
  readonly selectedEdge: SelectedGraphEdgeKey | null
  readonly selectedGroupId: string | null
  readonly selectedGroupTitle: string | null
  readonly selectedGroupThreadId: string | null
  readonly selectedGroupSubtitle: string | null
  readonly previewPost: DecoratedBoardMessage | null
  readonly targetAgent: string | null
  readonly durationText: string
  readonly countPrefix: string
  readonly toStart: () => void
  readonly prevStep: () => void
  readonly nextStep: () => void
  readonly togglePlay: () => void
  readonly scrub: (cursor: number) => void
  readonly goLive: () => void
  readonly selectNode: (nodeId: string) => void
  readonly selectEdge: (edge: GraphTimelineEdge) => void
  readonly selectGroup: (group: SelectedHiveGroup) => void
}

export function useGraphReplay({
  snapshot,
  messages,
  graph,
  overview = null,
  tasks = null,
  prefsStore,
}: UseGraphReplayOptions): UseGraphReplayResult {
  const [replayState, dispatch] = useReducer(graphReplayReducer, INITIAL_REPLAY_STATE)
  const [prefs, resolvedPrefsStore] = useResolvedUiPreferences(prefsStore)

  const graphPrefs = prefs.graph
  const updateGraphPrefs = useCallback(
    (patch: Partial<GraphUiPreferences>) => {
      resolvedPrefsStore.setGraphPrefs(patch)
    },
    [resolvedPrefsStore],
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
  const isPaused =
    replayState.playback.kind === 'scrub' && replayState.playback.paused && !isPlaying

  const stepDelayMs = computeReplayStepDelayMs(
    messages,
    effectiveCursor,
    graphPrefs.pacing,
    graphPrefs.speed,
  )
  useEffect(() => {
    if (!isPlaying) return
    const timer = setTimeout(() => {
      dispatch({ type: 'tickAdvance', totalPosts: messages.length })
    }, stepDelayMs)

    return () => clearTimeout(timer)
  }, [effectiveCursor, isPlaying, messages.length, stepDelayMs])

  const timeline = useMemo(
    () =>
      deriveGraphTimeline({
        snapshot,
        messages,
        fallbackGraph: graph,
        cursorIndex: effectiveCursor,
        hideInactive: graphPrefs.hideInactive,
        expandAll: graphPrefs.expandAll,
        overview,
        tasks,
      }),
    [
      effectiveCursor,
      graph,
      graphPrefs.expandAll,
      graphPrefs.hideInactive,
      messages,
      overview,
      snapshot,
      tasks,
    ],
  )

  const selectedNodeId = replayState.selection.kind === 'node' ? replayState.selection.nodeId : null
  const selectedEdge = replayState.selection.kind === 'edge' ? replayState.selection.edge : null
  const selectedGroup = replayState.selection.kind === 'group' ? replayState.selection.group : null
  const activeGroup = graphPrefs.viewMode === 'hive' ? selectedGroup : null
  const selectedGroupId = activeGroup?.groupId ?? null
  const selectedGroupTitle = activeGroup?.title ?? null
  const selectedGroupThreadId = activeGroup?.threadId ?? null
  const selectedGroupSubtitle = activeGroup?.subtitle ?? null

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
    if (activeGroup !== null) {
      if (activeGroup.threadId !== undefined) {
        for (let idx = visibleSlice.length - 1; idx >= 0; idx -= 1) {
          const candidate = visibleSlice[idx]
          if (candidate !== undefined && candidate.thread_id === activeGroup.threadId) {
            return candidate
          }
        }
      }
      const memberSet = new Set(activeGroup.memberIds.map((id) => id.toLowerCase()))
      for (let idx = visibleSlice.length - 1; idx >= 0; idx -= 1) {
        const candidate = visibleSlice[idx]
        if (candidate !== undefined && memberSet.has(candidate.agent.toLowerCase())) {
          return candidate
        }
      }
      return null
    }
    return timeline.currentPost
  }, [
    activeGroup,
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
  const nextStep = useCallback(
    () => dispatch({ type: 'nextStep', totalPosts: messages.length }),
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
  const selectGroup = useCallback(
    (group: SelectedHiveGroup) => dispatch({ type: 'toggleGroup', group }),
    [],
  )

  const durationText = formatDurationSpan(timeline.spanMs)
  const countPrefix =
    isLive || effectiveCursor === timeline.totalPosts
      ? String(timeline.visiblePostCount)
      : `${String(timeline.visiblePostCount)}/${String(timeline.totalPosts)}`

  const selectedNodeDisplayName =
    selectedNodeId !== null
      ? (timeline.nodes.find((node) => node.id === selectedNodeId)?.displayName ?? selectedNodeId)
      : null
  const singleGroupMember =
    activeGroup !== null && activeGroup.memberIds.length === 1
      ? (activeGroup.memberIds[0] ?? null)
      : null
  const singleGroupDisplayName =
    singleGroupMember !== null
      ? (timeline.nodes.find((node) => node.id === singleGroupMember)?.displayName ??
        singleGroupMember)
      : null
  const targetAgent =
    activeGroup !== null
      ? singleGroupDisplayName
      : (selectedNodeDisplayName ?? previewPost?.agent ?? null)

  return {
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
  }
}
