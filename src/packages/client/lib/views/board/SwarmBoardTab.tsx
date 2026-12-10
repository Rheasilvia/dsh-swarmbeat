import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { SwarmMemberView } from '../../../../protocol/index.ts'
import {
  annotateBoardMessages,
  buildLatestPostByAgentMap,
  deriveBoardAuthors,
  deriveBoardChannels,
} from '../../domain/board-filter.ts'
import type { SwarmLocaleKey } from '../../domain/locales.ts'
import type {
  BoardSyncState,
  BoardTabRequest,
  SwarmBoardViewTab,
} from '../../state/board-sync-types.ts'
import {
  useOptionalUiPreferences,
  type UiPreferencesStore,
} from '../../state/ui-preferences-store.ts'
import { SwarmGraphPanel } from '../graph/SwarmGraphPanel.tsx'
import { SwarmBoardFeed, type BoardQuickFilterToken } from './SwarmBoardFeed.tsx'
import css from './SwarmBoardTab.module.css'
import { SwarmMembersPane } from './SwarmMembersPane.tsx'
import { SwarmOverviewPane } from './SwarmOverviewPane.tsx'

export type { SwarmBoardViewTab }

export interface SwarmBoardTabProps {
  readonly syncState: BoardSyncState
  readonly initialTab?: SwarmBoardViewTab
  readonly prefsStore?: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly onRetry?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

const TAB_ORDER: readonly SwarmBoardViewTab[] = ['board', 'members', 'graph', 'overview']

export function SwarmBoardTab({
  syncState,
  initialTab = 'board',
  prefsStore,
  t,
  onRetry,
  onOpenWorkerChat,
}: SwarmBoardTabProps) {
  if (syncState.status === 'idle') {
    return (
      <section className={css['root']} aria-label={t('board.title')}>
        <output className={css['syncStateBox']} data-testid="swarm-board-idle">
          {t('board.empty')}
        </output>
      </section>
    )
  }

  if (syncState.status === 'loading') {
    return (
      <section className={css['root']} aria-label={t('board.title')} aria-busy="true">
        <output className={css['syncStateBox']} data-testid="swarm-board-loading">
          {t('board.sync.loading')}
        </output>
      </section>
    )
  }

  if (syncState.status === 'error') {
    return (
      <section className={css['root']} aria-label={t('board.title')}>
        <div className={css['syncErrorBox']} role="alert" data-testid="swarm-board-error">
          <strong>{t('board.sync.errorTitle')}</strong>
          <span>{syncState.error.message}</span>
          {onRetry !== undefined ? (
            <button type="button" className={css['syncRetryButton']} onClick={onRetry}>
              {t('board.sync.retry')}
            </button>
          ) : null}
        </div>
      </section>
    )
  }

  return (
    <SwarmBoardReadyView
      syncState={syncState}
      initialTab={initialTab}
      {...(prefsStore !== undefined ? { prefsStore } : {})}
      t={t}
      {...(onRetry !== undefined ? { onRetry } : {})}
      {...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {})}
    />
  )
}

interface SwarmBoardReadyViewProps {
  readonly syncState: Extract<BoardSyncState, { readonly status: 'ready' }>
  readonly initialTab: SwarmBoardViewTab
  readonly prefsStore?: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly onRetry?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

function SwarmBoardReadyView({
  syncState,
  initialTab,
  prefsStore,
  t,
  onRetry,
  onOpenWorkerChat,
}: SwarmBoardReadyViewProps) {
  const { snapshot, messages, graph, overview } = syncState.data
  const tabRequest: BoardTabRequest | undefined = syncState.tabRequest
  const prefs = useOptionalUiPreferences(prefsStore)
  const baseId = useId()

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
  const getInitialScrollOffset = useCallback(() => scrollOffsetRef.current, [])

  const follow = prefs !== null ? prefs.board.follow : localFollow
  const setFollow = (nextFollow: boolean): void => {
    if (nextFollow) {
      setHighlightedSeq(null)
    }
    if (prefsStore !== undefined) {
      prefsStore.setBoardFollow(nextFollow)
    } else {
      setLocalFollow(nextFollow)
    }
  }

  const tabRefs = useRef<Partial<Record<SwarmBoardViewTab, HTMLButtonElement | null>>>({})

  const knownSeqs = useMemo(() => new Set(messages.map((msg) => msg.seq)), [messages])
  const channels = useMemo(() => deriveBoardChannels(snapshot, messages), [messages, snapshot])
  const authors = useMemo(() => deriveBoardAuthors(messages), [messages])
  const annotatedMessages = useMemo(() => annotateBoardMessages(messages), [messages])
  const latestPostByAgent = useMemo(() => buildLatestPostByAgentMap(messages), [messages])

  const handleJumpSeq = useCallback(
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

  function handleFilterAgent(agent: string): void {
    setChannelFilter('__all__')
    setSearchQuery('')
    setHighlightedSeq(null)
    setQuickFilter(`agent:${agent}`)
    selectTab('board')
  }

  const toggleExpandedSeq = useCallback((seq: number): void => {
    setExpandedSeqs((prev) => {
      const next = new Set(prev)
      if (next.has(seq)) next.delete(seq)
      else next.add(seq)
      return next
    })
  }, [])

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number): void {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % TAB_ORDER.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + TAB_ORDER.length) % TAB_ORDER.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = TAB_ORDER.length - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    const targetTab = TAB_ORDER[nextIndex]
    if (targetTab === undefined) return
    selectTab(targetTab)
    tabRefs.current[targetTab]?.focus()
  }

  const headSeq = snapshot.head
  const statusLabel = snapshot.finished
    ? t('board.status.finished')
    : snapshot.counts.working > 0
      ? t('board.status.running')
      : t('board.status.waiting')

  const memberTabCount = snapshot.members.length
  const titleText = snapshot.title || t('board.title')

  const showSyncBanner =
    syncState.stream.status === 'reconnecting' ||
    syncState.stream.degraded ||
    syncState.refreshError !== undefined
  const syncBannerText =
    syncState.stream.status === 'reconnecting'
      ? t('board.sync.reconnecting')
      : syncState.refreshError !== undefined
        ? syncState.refreshError.message
        : t('board.sync.degraded')

  return (
    <section className={css['root']} aria-label={t('board.title')}>
      <header className={css['header']}>
        <div className={css['titleBlock']}>
          <h2 className={css['title']} title={titleText}>
            {titleText}
          </h2>
        </div>
        <div className={css['headerMeta']}>
          <output
            className={css['statusBadge']}
            data-finished={snapshot.finished ? 'true' : 'false'}
          >
            <span className={css['statusDot']} aria-hidden="true" />
            <span>{statusLabel}</span>
          </output>
          <span className={css['headPill']}>{`#${String(headSeq)}`}</span>
        </div>
      </header>

      {showSyncBanner ? (
        <output
          className={css['syncBanner']}
          data-testid="swarm-board-sync-banner"
          data-stream={syncState.stream.status}
          data-degraded={syncState.stream.degraded ? 'true' : 'false'}
        >
          <span>{syncBannerText}</span>
          {onRetry !== undefined ? (
            <button type="button" className={css['syncBannerButton']} onClick={onRetry}>
              {t('board.sync.retry')}
            </button>
          ) : null}
        </output>
      ) : null}

      <div className={css['tablist']} role="tablist" aria-label={t('board.title')}>
        {TAB_ORDER.map((tabId, index) => {
          const selected = activeTab === tabId
          const label = t(`board.tabs.${tabId}`)
          const count =
            tabId === 'board' ? messages.length : tabId === 'members' ? memberTabCount : null
          return (
            <button
              key={tabId}
              ref={(el) => {
                tabRefs.current[tabId] = el
              }}
              id={`${baseId}-tab-${tabId}`}
              type="button"
              role="tab"
              aria-label={label}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${tabId}`}
              tabIndex={selected ? 0 : -1}
              className={css['tabButton']}
              onClick={() => selectTab(tabId)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              <span>{label}</span>
              {count !== null ? <span className={css['tabCount']}>{String(count)}</span> : null}
            </button>
          )
        })}
      </div>

      <div
        id={`${baseId}-panel-board`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-board`}
        hidden={activeTab !== 'board'}
        className={css['panel']}
      >
        {activeTab === 'board' ? (
          <SwarmBoardFeed
            annotatedMessages={annotatedMessages}
            totalMessageCount={messages.length}
            channels={channels}
            authors={authors}
            knownSeqs={knownSeqs}
            channelFilter={channelFilter}
            quickFilter={quickFilter}
            searchQuery={searchQuery}
            follow={follow}
            highlightedSeq={highlightedSeq}
            expandedSeqs={expandedSeqs}
            getInitialScrollOffset={getInitialScrollOffset}
            t={t}
            onScrollOffsetChange={(offset) => {
              scrollOffsetRef.current = offset
            }}
            onChannelFilterChange={setChannelFilter}
            onQuickFilterChange={setQuickFilter}
            onSearchQueryChange={(nextQuery) => {
              setHighlightedSeq(null)
              setSearchQuery(nextQuery)
            }}
            onToggleFollow={() => setFollow(!follow)}
            onToggleExpandedSeq={toggleExpandedSeq}
            onJumpSeq={handleJumpSeq}
          />
        ) : null}
      </div>

      <div
        id={`${baseId}-panel-members`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-members`}
        hidden={activeTab !== 'members'}
        className={css['panel']}
      >
        {activeTab === 'members' ? (
          <div className={css['panelScroll']}>
            <SwarmMembersPane
              snapshot={snapshot}
              latestPostByAgent={latestPostByAgent}
              t={t}
              {...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {})}
            />
          </div>
        ) : null}
      </div>

      <div
        id={`${baseId}-panel-graph`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-graph`}
        hidden={activeTab !== 'graph'}
        className={css['panel']}
      >
        {activeTab === 'graph' ? (
          <div className={css['panelScroll']}>
            <SwarmGraphPanel
              snapshot={snapshot}
              messages={messages}
              graph={graph}
              {...(prefsStore !== undefined ? { prefsStore } : {})}
              t={t}
              onJumpToBoardSeq={handleJumpSeq}
              onFilterBoardAgent={handleFilterAgent}
            />
          </div>
        ) : null}
      </div>

      <div
        id={`${baseId}-panel-overview`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-overview`}
        hidden={activeTab !== 'overview'}
        className={css['panel']}
      >
        {activeTab === 'overview' ? (
          <div className={css['panelScroll']}>
            <SwarmOverviewPane
              snapshot={snapshot}
              messages={messages}
              overview={overview}
              knownSeqs={knownSeqs}
              t={t}
              onJumpSeq={handleJumpSeq}
              {...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {})}
            />
          </div>
        ) : null}
      </div>
    </section>
  )
}
