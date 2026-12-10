import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SwarmMemberView } from '#protocol'
import {
  annotateBoardMessages,
  buildLatestPostByAgentMap,
  deriveBoardAuthors,
  deriveBoardChannels,
} from '#client/domain/board-filter'
import type {
  BoardSyncState,
  BoardTabRequest,
  SwarmBoardViewTab,
} from '#client/state/board-sync-types'
import {
  useOptionalUiPreferences,
  type UiPreferencesStore,
} from '#client/state/ui-preferences-store'
import type {
  BoardQuickFilterToken,
  BoardViewActions,
  BoardViewState,
} from './BoardViewContext.tsx'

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
  const prefs = useOptionalUiPreferences(prefsStore)

  const requestKey =
    tabRequest !== undefined
      ? `req:${syncState.swarmId}:${tabRequest.tab}:${String(tabRequest.nonce)}`
      : `init:${syncState.swarmId}:${initialTab}`
  const persistedTab = prefs?.swarms[syncState.swarmId]?.activeTab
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
    if (tabRequest === undefined || prefsStore === undefined) return
    const nextKey = `${syncState.swarmId}:${String(tabRequest.nonce)}`
    if (lastHandledRequestKeyRef.current !== nextKey) {
      lastHandledRequestKeyRef.current = nextKey
      prefsStore.setSwarmActiveTab(syncState.swarmId, tabRequest.tab)
    }
  }, [prefsStore, syncState.swarmId, tabRequest])

  const selectTab = useCallback(
    (tab: SwarmBoardViewTab): void => {
      setTabSelection({ base: requestKey, tab })
      prefsStore?.setSwarmActiveTab(syncState.swarmId, tab)
    },
    [prefsStore, requestKey, syncState.swarmId],
  )

  const [searchQuery, setSearchQuery] = useState('')
  const [channelFilter, setChannelFilter] = useState('__all__')
  const [quickFilter, setQuickFilter] = useState<BoardQuickFilterToken>('__all__')
  const [expandedSeqs, setExpandedSeqs] = useState<ReadonlySet<number>>(() => new Set())
  const [localFollow, setLocalFollow] = useState(true)
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null)
  const scrollOffsetRef = useRef(0)
  const follow = prefs !== null ? prefs.board.follow : localFollow
  const followRef = useRef(follow)

  useEffect(() => {
    followRef.current = follow
  }, [follow])

  const getInitialScrollOffset = useCallback(() => scrollOffsetRef.current, [])
  const setScrollOffset = useCallback((offset: number) => {
    scrollOffsetRef.current = offset
  }, [])

  const toggleFollow = useCallback((): void => {
    const nextFollow = !followRef.current
    if (nextFollow) {
      setHighlightedSeq(null)
    }
    if (prefsStore !== undefined) {
      prefsStore.setBoardFollow(nextFollow)
    } else {
      setLocalFollow(nextFollow)
    }
  }, [prefsStore])

  const handleSearchQueryChange = useCallback((nextQuery: string): void => {
    setHighlightedSeq(null)
    setSearchQuery(nextQuery)
  }, [])

  const knownSeqs = useMemo(() => new Set(messages.map((msg) => msg.seq)), [messages])
  const channels = useMemo(() => deriveBoardChannels(snapshot, messages), [messages, snapshot])
  const authors = useMemo(() => deriveBoardAuthors(messages), [messages])
  const annotatedMessages = useMemo(() => annotateBoardMessages(messages), [messages])
  const latestPostByAgent = useMemo(() => buildLatestPostByAgentMap(messages), [messages])

  const jumpSeq = useCallback(
    (seq: number): void => {
      setChannelFilter('__all__')
      setQuickFilter('__all__')
      setSearchQuery('')
      if (prefsStore !== undefined) {
        prefsStore.setBoardFollow(false)
      } else {
        setLocalFollow(false)
      }
      setHighlightedSeq(seq)
      selectTab('board')
    },
    [prefsStore, selectTab],
  )

  const filterAgent = useCallback(
    (agent: string): void => {
      setChannelFilter('__all__')
      setSearchQuery('')
      setHighlightedSeq(null)
      setQuickFilter(`agent:${agent}`)
      selectTab('board')
    },
    [selectTab],
  )

  const toggleExpandedSeq = useCallback((seq: number): void => {
    setExpandedSeqs((prev) => {
      const next = new Set(prev)
      if (next.has(seq)) next.delete(seq)
      else next.add(seq)
      return next
    })
  }, [])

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
      channelFilter,
      quickFilter,
      searchQuery,
      follow,
      highlightedSeq,
      expandedSeqs,
    }),
    [
      activeTab,
      annotatedMessages,
      authors,
      channelFilter,
      channels,
      expandedSeqs,
      follow,
      highlightedSeq,
      knownSeqs,
      latestPostByAgent,
      messages,
      overview,
      quickFilter,
      searchQuery,
      snapshot,
      syncState.swarmId,
    ],
  )

  const actions = useMemo<BoardViewActions>(
    () => ({
      selectTab,
      setChannelFilter,
      setQuickFilter,
      setSearchQuery: handleSearchQueryChange,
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
      handleSearchQueryChange,
      jumpSeq,
      onOpenWorkerChat,
      onRetry,
      selectTab,
      setScrollOffset,
      toggleExpandedSeq,
      toggleFollow,
    ],
  )

  return {
    activeTab,
    selectTab,
    state,
    actions,
  }
}
