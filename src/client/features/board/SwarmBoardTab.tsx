import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useRef, type KeyboardEvent } from 'react'
import type { SwarmMemberView } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveSwarmDisplayTitle } from '@client/domain/swarm-surface-state'
import tokensCss from '@client/components/tokens.module.css'
import type { BoardSyncState, SwarmBoardViewTab } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import { SwarmGraphPanel } from '@client/features/graph/SwarmGraphPanel'
import { BoardViewProvider } from './BoardViewContext.tsx'
import { SwarmBoardFeed } from './SwarmBoardFeed.tsx'
import css from './SwarmBoardTab.module.css'
import { SwarmMembersPane } from './SwarmMembersPane.tsx'
import { SwarmOverviewPane } from './SwarmOverviewPane.tsx'
import { useBoardController, type ReadyBoardSyncState } from './useBoardController.ts'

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
  const rootClass = `${tokensCss['swarmTokens']} ${css['root']}`

  if (syncState.status === 'idle') {
    return (
      <section className={rootClass} aria-label={t('board.title')}>
        <output className={css['syncStateBox']} data-testid="swarm-board-idle">
          {t('board.empty')}
        </output>
      </section>
    )
  }

  if (syncState.status === 'loading') {
    return (
      <section className={rootClass} aria-label={t('board.title')} aria-busy="true">
        <output className={css['syncStateBox']} data-testid="swarm-board-loading">
          {t('board.sync.loading')}
        </output>
      </section>
    )
  }

  if (syncState.status === 'error') {
    return (
      <section className={rootClass} aria-label={t('board.title')}>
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
  readonly syncState: ReadyBoardSyncState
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
  const { snapshot, messages, graph } = syncState.data
  const baseId = useId()
  const tabRefs = useRef<Partial<Record<SwarmBoardViewTab, HTMLButtonElement | null>>>({})

  const { activeTab, selectTab, filterAgent, state, actions } = useBoardController({
    syncState,
    initialTab,
    ...(prefsStore !== undefined ? { prefsStore } : {}),
    ...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {}),
  })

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
  const titleText = resolveSwarmDisplayTitle(snapshot, t('board.title'))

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
    <BoardViewProvider state={state} actions={actions}>
      <section
        className={`${tokensCss['swarmTokens']} ${css['root']}`}
        aria-label={t('board.title')}
      >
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
          {activeTab === 'board' ? <SwarmBoardFeed t={t} /> : null}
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
              <SwarmMembersPane t={t} />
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
                onJumpToBoardSeq={actions.jumpSeq}
                onFilterBoardAgent={filterAgent}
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
              <SwarmOverviewPane t={t} />
            </div>
          ) : null}
        </div>
      </section>
    </BoardViewProvider>
  )
}
