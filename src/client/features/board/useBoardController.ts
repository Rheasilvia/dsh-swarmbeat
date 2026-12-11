import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { SwarmMemberView } from '@shared'
import {
  annotateBoardMessages,
  buildLatestPostByAgentMap,
  deriveBoardAuthors,
  deriveBoardChannels,
  type BoardQuickFilter,
} from '@client/domain/board-filter'
import type {
  BoardSyncState,
  BoardTabRequest,
  SwarmBoardViewTab,
} from '@client/state/board-sync/types'
import { useResolvedUiPreferences } from '@client/hooks/useUiPreferences'
import type { UiPreferencesStore } from '@client/state/preferences/store'
import { boardViewReducer, INITIAL_BOARD_VIEW_STATE } from './board-view-reducer.ts'
import type { BoardViewActions, BoardViewState } from './BoardViewContext.tsx'

export type ReadyBoardSyncState = Extract<BoardSyncState, { readonly status: 'ready' }>

export interface UseBoardControllerOptions {
  readonly syncState: ReadyBoardSyncState
  readonly initialTab: SwarmBoardViewTab
  readonly prefsStore?: UiPreferencesStore
  readonly onRetry?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

export interface BoardControllerResult {
  readonly activeTab: SwarmBoardViewTab
  readonly selectTab: (tab: SwarmBoardViewTab) => void
  readonly state: BoardViewState
  readonly actions: BoardViewActions
}

export function useBoardController({
  syncState,
  initialTab,
  prefsStore,
  onRetry,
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
    (channel: string): void => dispatch({ type: 'setChannelFilter', channel }),
    [],
  )
  const setQuickFilter = useCallback(
    (quick: BoardQuickFilter): void => dispatch({ type: 'setQuickFilter', quick }),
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
  const annotatedMessages = useMemo(() => annotateBoardMessages(messages), [messages])
  const latestPostByAgent = useMemo(() => buildLatestPostByAgentMap(messages), [messages])

  const state = useMemo<BoardViewState>(
    () => ({
      swarmId: syncState.swarmId,
      snapshot,
      messages,
      overview,
      annotatedMessages,
      channels,
      authors,
      knownSeqs,
      latestPostByAgent,
      activeTab,
      channelFilter: viewState.channelFilter,
      quickFilter: viewState.quickFilter,
      searchQuery: viewState.searchQuery,
      follow,
      highlightedSeq: viewState.highlightedSeq,
      expandedSeqs: viewState.expandedSeqs,
    }),
    [
      activeTab,
      annotatedMessages,
      authors,
      channels,
      follow,
      knownSeqs,
      latestPostByAgent,
      messages,
      overview,
      snapshot,
      syncState.swarmId,
      viewState,
    ],
  )

  const actions = useMemo<BoardViewActions>(
    () => ({
      selectTab,
      setChannelFilter,
      setQuickFilter,
      toggleQuickFilter,
      setSearchQuery,
      toggleFollow,
      toggleExpandedSeq,
      jumpSeq,
      filterAgent,
      getInitialScrollOffset,
      setScrollOffset,
      ...(onRetry !== undefined ? { onRetry } : {}),
      ...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {}),
    }),
    [
      filterAgent,
      getInitialScrollOffset,
      jumpSeq,
      onOpenWorkerChat,
      onRetry,
      selectTab,
      setChannelFilter,
      setQuickFilter,
      setScrollOffset,
      setSearchQuery,
      toggleExpandedSeq,
      toggleFollow,
      toggleQuickFilter,
    ],
  )

  return {
    activeTab,
    selectTab,
    state,
    actions,
  }
}
