import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import type { BoardSearchDirection, SwarmMemberView } from '@shared'
import type { SessionTokenUsageSnapshot } from '@client/domain/token-usage'
import type { BoardSyncState, BoardTabRequest, SwarmBoardViewTab } from '@client/state/board-sync'
import {
  resolveStageHost,
  type StageHostMode,
  type UiPreferencesStore,
} from '@client/state/preferences'
import type { BoardViewActions, BoardViewState } from './BoardViewContext.tsx'
import {
  ALL_QUICK_FILTER,
  boardViewReducer,
  INITIAL_BOARD_VIEW_STATE,
  resolveMilestonesForSwarm,
} from './view-reducer.ts'
import {
  annotateBoardMessages,
  buildLatestPostByAgentMap,
  deriveBoardAuthors,
  deriveBoardChannels,
  type BoardChannelFilter,
  type BoardQuickFilter,
} from './feed-filter.ts'
import {
  activateStageHost,
  clearStagePlayingArtifact,
  runtimeToStageSelection,
} from '@client/features/stage/selection-state'
import {
  resolveBoardTabContext,
  resolveNonStagePriorTab,
  syncBoardStageTabState,
  useStageRuntime,
} from '@client/features/stage/useStageRuntime'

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
  readonly stageHost: StageHostMode
  readonly selectTab: (tab: SwarmBoardViewTab) => void
  readonly filterAgent: (agent: string) => void
  readonly focusThread: (threadId: string) => void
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
  const [viewState, dispatch] = useReducer(boardViewReducer, INITIAL_BOARD_VIEW_STATE)
  const stageRuntime = useStageRuntime({
    swarmId: syncState.swarmId,
    artifacts: stage.artifacts,
    prefsStore,
    tabRequest,
  })
  const { prefs, resolvedPrefsStore, effectiveRuntime } = stageRuntime
  const { selectStageArtifact, toggleStageLive, setStageMediaPlaying } = stageRuntime
  const { requestKey, stageHost, rawPersistedTab, fallbackTab } = resolveBoardTabContext(
    syncState.swarmId,
    initialTab,
    prefs,
    effectiveRuntime.lastTabRequestNonce,
    prefsStore !== undefined,
    tabRequest,
  )

  const [prevPropTab, setPrevPropTab] = useState(initialTab)
  const [prevHostState, setPrevHostState] = useState<{
    readonly swarmId: string
    readonly host: StageHostMode
  }>(() => ({ swarmId: syncState.swarmId, host: stageHost }))
  const [tabSelection, setTabSelection] = useState<{
    readonly base: string
    readonly tab: SwarmBoardViewTab
  }>(() => ({ base: requestKey, tab: fallbackTab }))

  if (initialTab !== prevPropTab) {
    setPrevPropTab(initialTab)
    if (!(stageHost === 'pip' && initialTab === 'stage' && prefsStore !== undefined)) {
      setTabSelection({ base: requestKey, tab: initialTab })
    }
  }

  let activeTab = tabSelection.base === requestKey ? tabSelection.tab : fallbackTab
  if (prevHostState.swarmId !== syncState.swarmId) {
    setPrevHostState({ swarmId: syncState.swarmId, host: stageHost })
  } else if (stageHost !== prevHostState.host) {
    setPrevHostState({ swarmId: syncState.swarmId, host: stageHost })
    if (stageHost === 'pip' && activeTab === 'stage') {
      const targetTab =
        effectiveRuntime.priorBoardTab !== 'stage' ? effectiveRuntime.priorBoardTab : 'overview'
      setTabSelection({ base: requestKey, tab: targetTab })
      activeTab = targetTab
    } else if (stageHost === 'board-tab' && effectiveRuntime.open && activeTab !== 'stage') {
      setTabSelection({ base: requestKey, tab: 'stage' })
      activeTab = 'stage'
    }
  }

  const prevMediaSwarmRef = useRef<string>(syncState.swarmId)
  useEffect(() => {
    const prevSwarmId = prevMediaSwarmRef.current
    prevMediaSwarmRef.current = syncState.swarmId
    if (prevSwarmId !== syncState.swarmId)
      clearStagePlayingArtifact(resolvedPrefsStore, prevSwarmId)
  }, [resolvedPrefsStore, syncState.swarmId])

  const activeTabRef = useRef<SwarmBoardViewTab>(activeTab)
  const lastNonStageTabRef = useRef<SwarmBoardViewTab>(
    activeTab !== 'stage' ? activeTab : effectiveRuntime.priorBoardTab,
  )
  const lastHandledRequestKeyRef = useRef<string | null>(null)
  const prevSwarmForTabRef = useRef<string>(syncState.swarmId)

  useLayoutEffect(() => {
    if (prevSwarmForTabRef.current !== syncState.swarmId) {
      prevSwarmForTabRef.current = syncState.swarmId
      lastNonStageTabRef.current = activeTab !== 'stage' ? activeTab : 'overview'
    } else if (activeTab !== 'stage') {
      lastNonStageTabRef.current = activeTab
    }
    activeTabRef.current = activeTab
  }, [activeTab, syncState.swarmId])

  useEffect(() => {
    syncBoardStageTabState(
      syncState.swarmId,
      tabRequest,
      activeTab,
      stageHost,
      rawPersistedTab,
      lastHandledRequestKeyRef,
      lastNonStageTabRef,
      resolvedPrefsStore,
      effectiveRuntime.lastTabRequestNonce,
    )
  }, [
    activeTab,
    effectiveRuntime.lastTabRequestNonce,
    rawPersistedTab,
    resolvedPrefsStore,
    stageHost,
    syncState.swarmId,
    tabRequest,
  ])

  const selectTab = useCallback(
    (tab: SwarmBoardViewTab): void => {
      setTabSelection({ base: requestKey, tab })
      if (tab === 'stage') {
        const prior = resolveNonStagePriorTab(
          activeTabRef.current,
          resolvedPrefsStore.getStageRuntime(syncState.swarmId).priorBoardTab,
        )
        activateStageHost(
          resolvedPrefsStore,
          syncState.swarmId,
          'board-tab',
          { priorBoardTab: prior },
          'stage',
        )
        return
      }
      resolvedPrefsStore.commitStageTransition({
        swarmId: syncState.swarmId,
        activeTab: tab,
        runtimeUpdater: (cur) => {
          const isBoardStage =
            activeTabRef.current === 'stage' &&
            resolveStageHost(resolvedPrefsStore.getSnapshot(), syncState.swarmId) === 'board-tab'
          return !isBoardStage || cur.playingArtifactId === null
            ? cur
            : { ...cur, playingArtifactId: null }
        },
      })
    },
    [requestKey, resolvedPrefsStore, syncState.swarmId],
  )

  const scrollOffsetRef = useRef(0)
  const getInitialScrollOffset = useCallback(() => scrollOffsetRef.current, [])
  const setScrollOffset = useCallback((offset: number) => {
    scrollOffsetRef.current = offset
  }, [])
  const toggleFollow = useCallback((): void => {
    const nextFollow = !resolvedPrefsStore.getSnapshot().board.follow
    if (nextFollow) dispatch({ type: 'clearHighlight' })
    resolvedPrefsStore.setBoardFollow(nextFollow)
  }, [resolvedPrefsStore])
  const boardFilters = useMemo(
    () => ({
      setChannelFilter: (channel: BoardChannelFilter) =>
        dispatch({ type: 'setChannelFilter', channel }),
      toggleQuickFilter: (quick: BoardQuickFilter) =>
        dispatch({ type: 'toggleQuickFilter', quick }),
      setMemberDirection: (direction: BoardSearchDirection) =>
        dispatch({ type: 'setMemberDirection', direction }),
      setThreadFilter: (threadId: string | null) => dispatch({ type: 'setThreadFilter', threadId }),
      setSearchQuery: (query: string) => dispatch({ type: 'setSearchQuery', query }),
      toggleExpandedSeq: (seq: number) => dispatch({ type: 'toggleExpandedSeq', seq }),
      toggleMilestonesSection: () =>
        dispatch({ type: 'toggleMilestonesSection', swarmId: syncState.swarmId }),
      toggleExpandedMilestone: (id: string) =>
        dispatch({ type: 'toggleExpandedMilestone', id, swarmId: syncState.swarmId }),
      setStageBrowserOpen: (open: boolean) =>
        dispatch({ type: 'setStageBrowserOpen', swarmId: syncState.swarmId, open }),
    }),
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
  const focusThread = useCallback(
    (threadId: string): void => {
      dispatch({ type: 'focusThread', threadId })
      selectTab('board')
    },
    [selectTab],
  )

  const openStageArtifact = useCallback(
    (artifactId: string): void => {
      selectStageArtifact(artifactId)
      selectTab('stage')
    },
    [selectStageArtifact, selectTab],
  )

  const openStageBrowser = useCallback((): void => {
    dispatch({ type: 'requestStageBrowserOpen', swarmId: syncState.swarmId })
    selectTab('stage')
  }, [selectTab, syncState.swarmId])

  const popOutStageToPip = useCallback((): void => {
    const targetTab = resolveNonStagePriorTab(
      'stage',
      resolvedPrefsStore.getStageRuntime(syncState.swarmId).priorBoardTab,
    )
    setTabSelection({ base: requestKey, tab: targetTab })
    activateStageHost(resolvedPrefsStore, syncState.swarmId, 'pip', undefined, targetTab)
  }, [requestKey, resolvedPrefsStore, syncState.swarmId])

  const stageSelection = useMemo(
    () => runtimeToStageSelection(syncState.swarmId, effectiveRuntime),
    [effectiveRuntime, syncState.swarmId],
  )
  const knownSeqs = useMemo(() => new Set(messages.map((msg) => msg.seq)), [messages])
  const channels = useMemo(() => deriveBoardChannels(snapshot, messages), [messages, snapshot])
  const authors = useMemo(() => deriveBoardAuthors(messages, snapshot), [messages, snapshot])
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
  const state = useMemo<BoardViewState>(
    () => ({
      snapshot,
      messages,
      overview,
      stage,
      stageSelection,
      annotatedMessages,
      channels,
      authors,
      knownSeqs,
      latestPostByAgent,
      channelFilter: viewState.channelFilter,
      quickFilter: effectiveQuickFilter,
      threadFilter: viewState.threadFilter,
      memberDirection: viewState.memberDirection,
      searchQuery: viewState.searchQuery,
      follow: prefs.board.follow,
      highlightedSeq: viewState.highlightedSeq,
      expandedSeqs: viewState.expandedSeqs,
      milestonesSectionCollapsed: resolvedMilestones.sectionCollapsed,
      expandedMilestoneIds: resolvedMilestones.expandedIds,
      stageBrowserOpenRequestNonce: viewState.stageBrowserOpenRequestNonce,
      stageBrowserOverride: viewState.stageBrowserOverride,
      ...(sessionUsage !== undefined ? { sessionUsage } : {}),
    }),
    [
      annotatedMessages,
      authors,
      channels,
      effectiveQuickFilter,
      knownSeqs,
      latestPostByAgent,
      messages,
      overview,
      prefs.board.follow,
      resolvedMilestones,
      sessionUsage,
      snapshot,
      stage,
      stageSelection,
      viewState,
    ],
  )

  const actions = useMemo<BoardViewActions>(
    () => ({
      ...boardFilters,
      toggleFollow,
      focusThread,
      jumpSeq,
      getInitialScrollOffset,
      setScrollOffset,
      selectStageArtifact,
      toggleStageLive,
      setStageMediaPlaying,
      openStageArtifact,
      openStageBrowser,
      popOutStageToPip,
      ...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {}),
    }),
    [
      boardFilters,
      focusThread,
      getInitialScrollOffset,
      jumpSeq,
      onOpenWorkerChat,
      openStageArtifact,
      openStageBrowser,
      popOutStageToPip,
      selectStageArtifact,
      setScrollOffset,
      setStageMediaPlaying,
      toggleFollow,
      toggleStageLive,
    ],
  )

  return { activeTab, stageHost, selectTab, filterAgent, focusThread, state, actions }
}
