import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { SwarmMemberView } from '@shared'
import type { SessionTokenUsageSnapshot } from '@client/domain/token-usage'
import { useResolvedUiPreferences } from '@client/hooks/useUiPreferences'
import type { BoardSyncState, BoardTabRequest, SwarmBoardViewTab } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import type { BoardViewActions, BoardViewState } from './BoardViewContext.tsx'
import {
  ALL_QUICK_FILTER,
  boardViewReducer,
  INITIAL_BOARD_VIEW_STATE,
  resolveMilestonesForSwarm,
} from './controller-reducer.ts'
import {
  annotateBoardMessages,
  buildLatestPostByAgentMap,
  deriveBoardAuthors,
  deriveBoardChannels,
  type BoardChannelFilter,
  type BoardQuickFilter,
} from './filter.ts'
import {
  applySelectStageArtifact,
  applySetStageMediaPlaying,
  applyToggleStageLive,
  createInitialStageSelectionState,
  reconcileStageSelection,
  type StageSelectionState,
} from './stage-state.ts'

export type ReadyBoardSyncState = Extract<BoardSyncState, { readonly status: 'ready' }>

export interface UseBoardControllerOptions {
  readonly syncState: ReadyBoardSyncState
  readonly initialTab: SwarmBoardViewTab
  readonly prefsStore?: UiPreferencesStore
  readonly sessionUsage?: SessionTokenUsageSnapshot
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

export interface BoardControllerResult {
  readonly activeTab: SwarmBoardViewTab
  readonly selectTab: (tab: SwarmBoardViewTab) => void
  readonly filterAgent: (agent: string) => void
  readonly state: BoardViewState
  readonly actions: BoardViewActions
}

export function useBoardController({
  syncState,
  initialTab,
  prefsStore,
  sessionUsage,
  onOpenWorkerChat,
}: UseBoardControllerOptions): BoardControllerResult {
  const { snapshot, messages, overview, stage } = syncState.data
  const tabRequest: BoardTabRequest | undefined = syncState.tabRequest
  const [prefs, resolvedPrefsStore] = useResolvedUiPreferences(prefsStore)
  const [viewState, dispatch] = useReducer(boardViewReducer, INITIAL_BOARD_VIEW_STATE)
  const [stageSelection, setStageSelection] = useState<StageSelectionState>(() =>
    createInitialStageSelectionState(syncState.swarmId, stage.artifacts, tabRequest),
  )

  const nextStageSelection = reconcileStageSelection(
    stageSelection,
    syncState.swarmId,
    stage.artifacts,
    tabRequest,
  )
  if (nextStageSelection !== stageSelection) {
    setStageSelection(nextStageSelection)
  }

  const requestKey =
    tabRequest !== undefined
      ? `req:${syncState.swarmId}:${tabRequest.tab}:${String(tabRequest.nonce)}`
      : `init:${syncState.swarmId}:${initialTab}`
  const persistedTab = prefs.swarms[syncState.swarmId]?.activeTab
  const fallbackTab = tabRequest?.tab ?? persistedTab ?? initialTab

  const [prevPropTab, setPrevPropTab] = useState(initialTab)
  const [tabSelection, setTabSelection] = useState<{
    readonly base: string
    readonly tab: SwarmBoardViewTab
  }>(() => ({ base: requestKey, tab: fallbackTab }))

  if (initialTab !== prevPropTab) {
    setPrevPropTab(initialTab)
    setTabSelection({ base: requestKey, tab: initialTab })
  }

  const activeTab = tabSelection.base === requestKey ? tabSelection.tab : fallbackTab
  const lastHandledRequestKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (tabRequest === undefined) return
    const nextKey = `${syncState.swarmId}:${String(tabRequest.nonce)}`
    if (lastHandledRequestKeyRef.current !== nextKey) {
      lastHandledRequestKeyRef.current = nextKey
      resolvedPrefsStore.setSwarmActiveTab(syncState.swarmId, tabRequest.tab)
    }
  }, [resolvedPrefsStore, syncState.swarmId, tabRequest])

  const selectTab = useCallback(
    (tab: SwarmBoardViewTab): void => {
      setTabSelection({ base: requestKey, tab })
      resolvedPrefsStore.setSwarmActiveTab(syncState.swarmId, tab)
    },
    [requestKey, resolvedPrefsStore, syncState.swarmId],
  )

  const scrollOffsetRef = useRef(0)
  const follow = prefs.board.follow

  const getInitialScrollOffset = useCallback(() => scrollOffsetRef.current, [])
  const setScrollOffset = useCallback((offset: number) => {
    scrollOffsetRef.current = offset
  }, [])

  const toggleFollow = useCallback((): void => {
    const nextFollow = !resolvedPrefsStore.getSnapshot().board.follow
    if (nextFollow) {
      dispatch({ type: 'clearHighlight' })
    }
    resolvedPrefsStore.setBoardFollow(nextFollow)
  }, [resolvedPrefsStore])

  const setChannelFilter = useCallback(
    (channel: BoardChannelFilter): void => dispatch({ type: 'setChannelFilter', channel }),
    [],
  )
  const toggleQuickFilter = useCallback(
    (quick: BoardQuickFilter): void => dispatch({ type: 'toggleQuickFilter', quick }),
    [],
  )
  const setSearchQuery = useCallback(
    (query: string): void => dispatch({ type: 'setSearchQuery', query }),
    [],
  )
  const toggleExpandedSeq = useCallback(
    (seq: number): void => dispatch({ type: 'toggleExpandedSeq', seq }),
    [],
  )
  const toggleMilestonesSection = useCallback(
    (): void => dispatch({ type: 'toggleMilestonesSection', swarmId: syncState.swarmId }),
    [syncState.swarmId],
  )
  const toggleExpandedMilestone = useCallback(
    (id: string): void =>
      dispatch({ type: 'toggleExpandedMilestone', id, swarmId: syncState.swarmId }),
    [syncState.swarmId],
  )

  useEffect(() => {
    if (viewState.milestones.swarmId !== syncState.swarmId) {
      dispatch({ type: 'resetMilestonesForSwarm', swarmId: syncState.swarmId })
    }
  }, [syncState.swarmId, viewState.milestones.swarmId])

  const jumpSeq = useCallback(
    (seq: number): void => {
      dispatch({ type: 'jumpSeq', seq })
      resolvedPrefsStore.setBoardFollow(false)
      selectTab('board')
    },
    [resolvedPrefsStore, selectTab],
  )

  const filterAgent = useCallback(
    (agent: string): void => {
      dispatch({ type: 'filterAgent', agent })
      selectTab('board')
    },
    [selectTab],
  )

  const selectStageArtifact = useCallback((artifactId: string): void => {
    setStageSelection((prev) => applySelectStageArtifact(prev, artifactId))
  }, [])

  const toggleStageLive = useCallback((): void => {
    setStageSelection((prev) => applyToggleStageLive(prev, stage.artifacts))
  }, [stage.artifacts])

  const setStageMediaPlaying = useCallback((artifactId: string, playing: boolean): void => {
    setStageSelection((prev) => applySetStageMediaPlaying(prev, artifactId, playing))
  }, [])

  const openStageArtifact = useCallback(
    (artifactId: string): void => {
      setStageSelection((prev) => applySelectStageArtifact(prev, artifactId))
      selectTab('stage')
    },
    [selectTab],
  )

  const knownSeqs = useMemo(() => new Set(messages.map((msg) => msg.seq)), [messages])
  const channels = useMemo(() => deriveBoardChannels(snapshot, messages), [messages, snapshot])
  const authors = useMemo(() => deriveBoardAuthors(messages), [messages])
  const membersByLowerName = useMemo(
    () => new Map(snapshot.members.map((member) => [member.name.toLowerCase(), member])),
    [snapshot.members],
  )
  const annotatedMessages = useMemo(
    () => annotateBoardMessages(messages, membersByLowerName),
    [membersByLowerName, messages],
  )
  const latestPostByAgent = useMemo(() => buildLatestPostByAgentMap(messages), [messages])
  const hasCheckpointPosts = useMemo(
    () => annotatedMessages.some((item) => item.statusTag === '[checkpoint]'),
    [annotatedMessages],
  )
  const effectiveQuickFilter: BoardQuickFilter =
    viewState.quickFilter.kind === 'checkpoint' && !hasCheckpointPosts
      ? ALL_QUICK_FILTER
      : viewState.quickFilter

  useEffect(() => {
    if (viewState.quickFilter.kind === 'checkpoint' && !hasCheckpointPosts) {
      dispatch({ type: 'toggleQuickFilter', quick: ALL_QUICK_FILTER })
    }
  }, [hasCheckpointPosts, viewState.quickFilter.kind])

  const resolvedMilestones = resolveMilestonesForSwarm(viewState, syncState.swarmId)
  const milestonesSectionCollapsed = resolvedMilestones.sectionCollapsed
  const expandedMilestoneIds = resolvedMilestones.expandedIds

  const state = useMemo<BoardViewState>(
    () => ({
      snapshot,
      messages,
      overview,
      stage,
      stageSelection: nextStageSelection,
      annotatedMessages,
      channels,
      authors,
      knownSeqs,
      latestPostByAgent,
      channelFilter: viewState.channelFilter,
      quickFilter: effectiveQuickFilter,
      searchQuery: viewState.searchQuery,
      follow,
      highlightedSeq: viewState.highlightedSeq,
      expandedSeqs: viewState.expandedSeqs,
      milestonesSectionCollapsed,
      expandedMilestoneIds,
      ...(sessionUsage !== undefined ? { sessionUsage } : {}),
    }),
    [
      annotatedMessages,
      authors,
      channels,
      effectiveQuickFilter,
      expandedMilestoneIds,
      follow,
      knownSeqs,
      latestPostByAgent,
      messages,
      milestonesSectionCollapsed,
      nextStageSelection,
      overview,
      sessionUsage,
      snapshot,
      stage,
      viewState.channelFilter,
      viewState.expandedSeqs,
      viewState.highlightedSeq,
      viewState.searchQuery,
    ],
  )

  const actions = useMemo<BoardViewActions>(
    () => ({
      setChannelFilter,
      toggleQuickFilter,
      setSearchQuery,
      toggleFollow,
      toggleExpandedSeq,
      toggleMilestonesSection,
      toggleExpandedMilestone,
      jumpSeq,
      getInitialScrollOffset,
      setScrollOffset,
      selectStageArtifact,
      toggleStageLive,
      setStageMediaPlaying,
      openStageArtifact,
      ...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {}),
    }),
    [
      getInitialScrollOffset,
      jumpSeq,
      onOpenWorkerChat,
      openStageArtifact,
      selectStageArtifact,
      setChannelFilter,
      setScrollOffset,
      setSearchQuery,
      setStageMediaPlaying,
      toggleExpandedMilestone,
      toggleExpandedSeq,
      toggleFollow,
      toggleMilestonesSection,
      toggleQuickFilter,
      toggleStageLive,
    ],
  )

  return {
    activeTab,
    selectTab,
    filterAgent,
    state,
    actions,
  }
}
