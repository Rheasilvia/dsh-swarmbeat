import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { SwarmMemberView } from '@shared'
import type { SessionTokenUsageSnapshot } from '@client/domain/token-usage'
import { useResolvedUiPreferences } from '@client/hooks/useUiPreferences'
import type { BoardSyncState, BoardTabRequest, SwarmBoardViewTab } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import type { BoardViewActions, BoardViewState } from './BoardViewContext.tsx'
import {
  annotateBoardMessages,
  buildLatestPostByAgentMap,
  deriveBoardAuthors,
  deriveBoardChannels,
  isQuickFilterEqual,
  type BoardChannelFilter,
  type BoardQuickFilter,
} from './filter.ts'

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

interface BoardViewLocalState {
  readonly channelFilter: BoardChannelFilter
  readonly quickFilter: BoardQuickFilter
  readonly searchQuery: string
  readonly highlightedSeq: number | null
  readonly expandedSeqs: ReadonlySet<number>
  readonly milestonesSwarmId: string | null
  readonly milestonesSectionCollapsed: boolean
  readonly expandedMilestoneIds: ReadonlySet<string>
}

type BoardViewCommand =
  | { readonly type: 'setChannelFilter'; readonly channel: BoardChannelFilter }
  | { readonly type: 'toggleQuickFilter'; readonly quick: BoardQuickFilter }
  | { readonly type: 'setSearchQuery'; readonly query: string }
  | { readonly type: 'clearHighlight' }
  | { readonly type: 'toggleExpandedSeq'; readonly seq: number }
  | { readonly type: 'toggleMilestonesSection'; readonly swarmId: string }
  | { readonly type: 'toggleExpandedMilestone'; readonly id: string; readonly swarmId: string }
  | { readonly type: 'resetMilestonesForSwarm'; readonly swarmId: string }
  | { readonly type: 'jumpSeq'; readonly seq: number }
  | { readonly type: 'filterAgent'; readonly agent: string }

const ALL_QUICK_FILTER: BoardQuickFilter = { kind: 'all' }
const EMPTY_MILESTONE_IDS: ReadonlySet<string> = new Set<string>()

const INITIAL_BOARD_VIEW_STATE: BoardViewLocalState = {
  channelFilter: { kind: 'all' },
  quickFilter: ALL_QUICK_FILTER,
  searchQuery: '',
  highlightedSeq: null,
  expandedSeqs: new Set<number>(),
  milestonesSwarmId: null,
  milestonesSectionCollapsed: false,
  expandedMilestoneIds: EMPTY_MILESTONE_IDS,
}

function boardViewReducer(
  state: BoardViewLocalState,
  command: BoardViewCommand,
): BoardViewLocalState {
  switch (command.type) {
    case 'setChannelFilter':
      return { ...state, channelFilter: command.channel }
    case 'toggleQuickFilter': {
      if (command.quick.kind === 'all') {
        return { ...state, quickFilter: { kind: 'all' } }
      }
      return {
        ...state,
        quickFilter: isQuickFilterEqual(state.quickFilter, command.quick)
          ? { kind: 'all' }
          : command.quick,
      }
    }
    case 'setSearchQuery':
      return { ...state, searchQuery: command.query, highlightedSeq: null }
    case 'clearHighlight':
      return state.highlightedSeq === null ? state : { ...state, highlightedSeq: null }
    case 'toggleExpandedSeq': {
      const next = new Set(state.expandedSeqs)
      if (next.has(command.seq)) next.delete(command.seq)
      else next.add(command.seq)
      return { ...state, expandedSeqs: next }
    }
    case 'toggleMilestonesSection': {
      const isSameSwarm = state.milestonesSwarmId === command.swarmId
      const currentCollapsed = isSameSwarm ? state.milestonesSectionCollapsed : false
      const currentExpanded = isSameSwarm ? state.expandedMilestoneIds : EMPTY_MILESTONE_IDS
      return {
        ...state,
        milestonesSwarmId: command.swarmId,
        milestonesSectionCollapsed: !currentCollapsed,
        expandedMilestoneIds: currentExpanded,
      }
    }
    case 'toggleExpandedMilestone': {
      const isSameSwarm = state.milestonesSwarmId === command.swarmId
      const currentCollapsed = isSameSwarm ? state.milestonesSectionCollapsed : false
      const currentExpanded = isSameSwarm ? state.expandedMilestoneIds : EMPTY_MILESTONE_IDS
      const next = new Set(currentExpanded)
      if (next.has(command.id)) next.delete(command.id)
      else next.add(command.id)
      return {
        ...state,
        milestonesSwarmId: command.swarmId,
        milestonesSectionCollapsed: currentCollapsed,
        expandedMilestoneIds: next,
      }
    }
    case 'resetMilestonesForSwarm':
      return state.milestonesSwarmId === command.swarmId
        ? state
        : {
            ...state,
            milestonesSwarmId: command.swarmId,
            milestonesSectionCollapsed: false,
            expandedMilestoneIds: EMPTY_MILESTONE_IDS,
          }
    case 'jumpSeq':
      return {
        ...state,
        channelFilter: { kind: 'all' },
        quickFilter: { kind: 'all' },
        searchQuery: '',
        highlightedSeq: command.seq,
      }
    case 'filterAgent':
      return {
        ...state,
        channelFilter: { kind: 'all' },
        quickFilter: { kind: 'agent', agent: command.agent },
        searchQuery: '',
        highlightedSeq: null,
      }
  }
}

export function useBoardController({
  syncState,
  initialTab,
  prefsStore,
  sessionUsage,
  onOpenWorkerChat,
}: UseBoardControllerOptions): BoardControllerResult {
  const { snapshot, messages, overview } = syncState.data
  const tabRequest: BoardTabRequest | undefined = syncState.tabRequest
  const [prefs, resolvedPrefsStore] = useResolvedUiPreferences(prefsStore)
  const [viewState, dispatch] = useReducer(boardViewReducer, INITIAL_BOARD_VIEW_STATE)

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
    if (viewState.milestonesSwarmId !== syncState.swarmId) {
      dispatch({ type: 'resetMilestonesForSwarm', swarmId: syncState.swarmId })
    }
  }, [syncState.swarmId, viewState.milestonesSwarmId])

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

  const milestonesSectionCollapsed =
    viewState.milestonesSwarmId === syncState.swarmId ? viewState.milestonesSectionCollapsed : false
  const expandedMilestoneIds =
    viewState.milestonesSwarmId === syncState.swarmId
      ? viewState.expandedMilestoneIds
      : EMPTY_MILESTONE_IDS

  const state = useMemo<BoardViewState>(
    () => ({
      snapshot,
      messages,
      overview,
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
      overview,
      sessionUsage,
      snapshot,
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
      ...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {}),
    }),
    [
      getInitialScrollOffset,
      jumpSeq,
      onOpenWorkerChat,
      setChannelFilter,
      setScrollOffset,
      setSearchQuery,
      toggleExpandedMilestone,
      toggleExpandedSeq,
      toggleFollow,
      toggleMilestonesSection,
      toggleQuickFilter,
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
