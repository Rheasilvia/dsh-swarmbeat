import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useId, useRef, type KeyboardEvent } from 'react'
import type { SwarmMemberView } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveSwarmDisplayTitle } from '@client/domain/swarm-surface-state'
import type { SessionTokenUsageSnapshot } from '@client/domain/token-usage'
import { cx } from '@client/components/class-names'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import type { BoardSyncState, SwarmBoardViewTab } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import { SwarmGraphPanel } from '@client/features/graph/SwarmGraphPanel'
import { BoardViewProvider } from './BoardViewContext.tsx'
import { SwarmBoardFeed } from './SwarmBoardFeed.tsx'
import css from './SwarmBoardTab.module.css'
import { SwarmMembersPane } from './SwarmMembersPane.tsx'
import { SwarmOverviewPane } from './SwarmOverviewPane.tsx'
import { SwarmStagePane } from './SwarmStagePane.tsx'
import { useBoardController, type ReadyBoardSyncState } from './useBoardController.ts'

export type { SwarmBoardViewTab }

export interface SwarmBoardTabProps {
  readonly syncState: BoardSyncState
  readonly initialTab?: SwarmBoardViewTab
  readonly prefsStore?: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly sessionUsage?: SessionTokenUsageSnapshot
  readonly onOverviewActiveChange?: (active: boolean) => void
  readonly onRetry?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

const TAB_ORDER: readonly SwarmBoardViewTab[] = ['board', 'members', 'graph', 'overview', 'stage']

export function SwarmBoardTab({
  syncState,
  initialTab = 'board',
  prefsStore,
  t,
  sessionUsage,
  onOverviewActiveChange,
  onRetry,
  onOpenWorkerChat,
}: SwarmBoardTabProps) {
  const rootClass = cx(
    tokensCss['swarmTokens'],
    primitives['col'],
    primitives['minW0'],
    css['root'],
  )

  if (syncState.status === 'idle') {
    return (
      <section className={rootClass} aria-label={t('board.title')}>
        <output
          className={cx(primitives['emptyBox'], css['syncStateBox'])}
          data-testid="swarm-board-idle"
        >
          {t('board.empty')}
        </output>
      </section>
    )
  }

  if (syncState.status === 'loading') {
    return (
      <section className={rootClass} aria-label={t('board.title')} aria-busy="true">
        <output
          className={cx(primitives['emptyBox'], css['syncStateBox'])}
          data-testid="swarm-board-loading"
        >
          {t('board.sync.loading')}
        </output>
      </section>
    )
  }

  if (syncState.status === 'error') {
    return (
      <section className={rootClass} aria-label={t('board.title')}>
        <div
          className={cx(primitives['col'], css['syncErrorBox'])}
          role="alert"
          data-testid="swarm-board-error"
        >
          <strong>{t('board.sync.errorTitle')}</strong>
          <span>{syncState.error.message}</span>
          {onRetry !== undefined ? (
            <button
              type="button"
              className={cx(primitives['pill'], primitives['focusRing'], css['syncRetryButton'])}
              onClick={onRetry}
            >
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
      {...(sessionUsage !== undefined ? { sessionUsage } : {})}
      {...(onOverviewActiveChange !== undefined ? { onOverviewActiveChange } : {})}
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
  readonly sessionUsage?: SessionTokenUsageSnapshot
  readonly onOverviewActiveChange?: (active: boolean) => void
  readonly onRetry?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

function SwarmBoardReadyView({
  syncState,
  initialTab,
  prefsStore,
  t,
  sessionUsage,
  onOverviewActiveChange,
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
    ...(sessionUsage !== undefined ? { sessionUsage } : {}),
    ...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {}),
  })

  useEffect(() => {
    onOverviewActiveChange?.(activeTab === 'overview')
    return () => {
      onOverviewActiveChange?.(false)
    }
  }, [activeTab, onOverviewActiveChange])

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
  const stageTabCount = syncState.data.stage.artifacts.length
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
        className={cx(
          tokensCss['swarmTokens'],
          primitives['col'],
          primitives['minW0'],
          css['root'],
        )}
        aria-label={t('board.title')}
      >
        <header
          className={cx(
            primitives['row'],
            primitives['shrink0'],
            primitives['minW0'],
            css['header'],
          )}
        >
          <div className={primitives['grow']}>
            <h2 className={cx(primitives['ellipsis'], css['title'])} title={titleText}>
              {titleText}
            </h2>
          </div>
          <div className={cx(primitives['row'], primitives['shrink0'], css['headerMeta'])}>
            <output
              className={cx(primitives['pill'], primitives['tabular'], css['statusBadge'])}
              data-finished={snapshot.finished ? 'true' : 'false'}
            >
              <span className={cx(primitives['dot'], css['statusDot'])} aria-hidden="true" />
              <span>{statusLabel}</span>
            </output>
            <span className={cx(primitives['pill'], primitives['tabular'], css['headPill'])}>
              {`#${String(headSeq)}`}
            </span>
          </div>
        </header>

        {showSyncBanner ? (
          <output
            className={cx(primitives['row'], primitives['shrink0'], css['syncBanner'])}
            data-testid="swarm-board-sync-banner"
            data-stream={syncState.stream.status}
            data-degraded={syncState.stream.degraded ? 'true' : 'false'}
          >
            <span>{syncBannerText}</span>
            {onRetry !== undefined ? (
              <button
                type="button"
                className={cx(primitives['pill'], primitives['focusRing'], css['syncBannerButton'])}
                onClick={onRetry}
              >
                {t('board.sync.retry')}
              </button>
            ) : null}
          </output>
        ) : null}

        <div
          className={cx(
            primitives['row'],
            primitives['shrink0'],
            primitives['minW0'],
            css['tablist'],
          )}
          role="tablist"
          aria-label={t('board.title')}
        >
          {TAB_ORDER.map((tabId, index) => {
            const selected = activeTab === tabId
            const label = t(`board.tabs.${tabId}`)
            const count =
              tabId === 'board'
                ? messages.length
                : tabId === 'members'
                  ? memberTabCount
                  : tabId === 'stage' && stageTabCount > 0
                    ? stageTabCount
                    : null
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
                className={cx(
                  primitives['inlineRow'],
                  primitives['shrink0'],
                  primitives['focusRingInset'],
                  css['tabButton'],
                )}
                onClick={() => selectTab(tabId)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
              >
                <span>{label}</span>
                {count !== null ? (
                  <span className={cx(primitives['tabular'], css['tabCount'])}>
                    {String(count)}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>

        <div
          id={`${baseId}-panel-board`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-board`}
          hidden={activeTab !== 'board'}
          className={cx(primitives['col'], primitives['grow'], css['panel'])}
        >
          {activeTab === 'board' ? <SwarmBoardFeed t={t} /> : null}
        </div>

        <div
          id={`${baseId}-panel-members`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-members`}
          hidden={activeTab !== 'members'}
          className={cx(primitives['col'], primitives['grow'], css['panel'])}
        >
          {activeTab === 'members' ? (
            <div className={cx(primitives['grow'], css['panelScroll'])}>
              <SwarmMembersPane t={t} />
            </div>
          ) : null}
        </div>

        <div
          id={`${baseId}-panel-graph`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-graph`}
          hidden={activeTab !== 'graph'}
          className={cx(primitives['col'], primitives['grow'], css['panel'])}
        >
          {activeTab === 'graph' ? (
            <div className={cx(primitives['grow'], css['panelScroll'])}>
              <SwarmGraphPanel
                snapshot={snapshot}
                messages={messages}
                graph={graph}
                overview={
                  syncState.data.overview.status === 'ready' ? syncState.data.overview.view : null
                }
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
          className={cx(primitives['col'], primitives['grow'], css['panel'])}
        >
          {activeTab === 'overview' ? (
            <div className={cx(primitives['grow'], css['panelScroll'])}>
              <SwarmOverviewPane t={t} />
            </div>
          ) : null}
        </div>

        <div
          id={`${baseId}-panel-stage`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-stage`}
          hidden={activeTab !== 'stage'}
          className={cx(primitives['col'], primitives['grow'], css['panel'])}
        >
          {activeTab === 'stage' ? (
            <div className={cx(primitives['col'], primitives['grow'], css['panelScroll'])}>
              <SlotErrorBoundary
                fallbackText={t('slot.errorFallback')}
                retryLabel={t('slot.retry')}
                resetKeys={[snapshot.swarmId, state.stageSelection.selectedArtifactId ?? 'none']}
              >
                <SwarmStagePane t={t} />
              </SlotErrorBoundary>
            </div>
          ) : null}
        </div>
      </section>
    </BoardViewProvider>
  )
}
