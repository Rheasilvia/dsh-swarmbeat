import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { StageArtifactView, SwarmMemberView, TaskBoardSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveSwarmDisplayTitle } from '@client/domain/swarm-surface-state'
import type { SessionTokenUsageSnapshot } from '@client/domain/token-usage'
import { cx } from '@client/components/class-names'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import {
  SWARM_BOARD_VIEW_TABS,
  type BoardSyncState,
  type SwarmBoardViewTab,
} from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import { SwarmGraphPanel } from '@client/features/graph/SwarmGraphPanel'
import { renderSyncFallback } from './BoardSyncFallback.tsx'
import { BoardViewProvider } from './BoardViewContext.tsx'
import { StallDisclosurePanel, StallHeaderTrigger } from './StallBanner.tsx'
import { SwarmBoardFeed } from './SwarmBoardFeed.tsx'
import css from './SwarmBoardTab.module.css'
import { SwarmMembersPane } from './SwarmMembersPane.tsx'
import { SwarmOverviewPane } from './SwarmOverviewPane.tsx'
import { SwarmStagePane, type StageDocumentRenderers } from './SwarmStagePane.tsx'
import { useBoardTasks } from './useBoardTasks.ts'
import { useBoardController, type ReadyBoardSyncState } from './useBoardController.ts'
import { useSyncBannerText } from './useReconnectBannerGrace.ts'

export type { SwarmBoardViewTab }

export interface SwarmBoardTabProps {
  readonly syncState: BoardSyncState
  readonly initialTab?: SwarmBoardViewTab
  readonly prefsStore?: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly sessionUsage?: SessionTokenUsageSnapshot
  readonly fetchImpl?: typeof fetch
  readonly tasksOverride?: TaskBoardSnapshot | null
  readonly documentRenderers?: StageDocumentRenderers | undefined
  readonly onOverviewActiveChange?: (active: boolean) => void
  readonly onRetry?: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
  readonly onReferenceArtifact?: ((artifact: StageArtifactView) => void) | undefined
}

export function SwarmBoardTab(props: SwarmBoardTabProps) {
  const { syncState, initialTab = 'overview', t, onRetry, ...rest } = props
  const rootClass = cx(
    tokensCss['swarmTokens'],
    primitives['col'],
    primitives['minW0'],
    css['root'],
  )
  if (syncState.status !== 'ready') {
    return renderSyncFallback(syncState, t, rootClass, onRetry)
  }
  return (
    <SwarmBoardReadyView
      syncState={syncState}
      initialTab={initialTab}
      t={t}
      {...(onRetry !== undefined ? { onRetry } : {})}
      {...rest}
    />
  )
}

type SwarmBoardReadyViewProps = Omit<SwarmBoardTabProps, 'syncState' | 'initialTab'> & {
  readonly syncState: ReadyBoardSyncState
  readonly initialTab: SwarmBoardViewTab
}

function SwarmBoardReadyView({
  syncState,
  initialTab,
  prefsStore,
  t,
  sessionUsage,
  fetchImpl,
  tasksOverride,
  documentRenderers,
  onOverviewActiveChange,
  onRetry,
  onOpenWorkerChat,
  onReferenceArtifact,
}: SwarmBoardReadyViewProps) {
  const { snapshot, messages, graph } = syncState.data
  const tasks = useBoardTasks({
    swarmId: snapshot.swarmId,
    taskVersion: snapshot.task_version,
    streamStatus: syncState.stream.status,
    tasksOverride,
    fetchImpl,
  })
  const baseId = useId()
  const [openStallKey, setOpenStallKey] = useState<string | null>(null)
  const tabRefs = useRef<Partial<Record<SwarmBoardViewTab, HTMLButtonElement | null>>>({})

  const { activeTab, stageHost, selectTab, filterAgent, focusThread, state, actions } =
    useBoardController({
      syncState,
      initialTab,
      ...(prefsStore !== undefined ? { prefsStore } : {}),
      ...(sessionUsage !== undefined ? { sessionUsage } : {}),
      ...(onOpenWorkerChat !== undefined ? { onOpenWorkerChat } : {}),
    })

  const stallKey =
    snapshot.stall_alert != null
      ? `${snapshot.swarmId}:a:${snapshot.stall_alert.incident_key}`
      : snapshot.monitor_status_note
        ? `${snapshot.swarmId}:n:${snapshot.monitor_status_note}`
        : null
  const stallOpen = stallKey !== null && openStallKey === stallKey
  const toggleStall = () => setOpenStallKey((prev) => (prev === stallKey ? null : stallKey))

  useEffect(() => {
    onOverviewActiveChange?.(activeTab === 'overview')
    return () => {
      onOverviewActiveChange?.(false)
    }
  }, [activeTab, onOverviewActiveChange])

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number): void {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % SWARM_BOARD_VIEW_TABS.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + SWARM_BOARD_VIEW_TABS.length) % SWARM_BOARD_VIEW_TABS.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = SWARM_BOARD_VIEW_TABS.length - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    const targetTab = SWARM_BOARD_VIEW_TABS[nextIndex]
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

  const syncBannerText = useSyncBannerText(syncState, snapshot.swarmId, t)

  const panelClass = cx(primitives['col'], primitives['grow'], css['panel'])
  const scrollClass = cx(primitives['grow'], css['panelScroll'])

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
            <StallHeaderTrigger
              mode={snapshot.monitor_mode}
              alert={snapshot.stall_alert}
              statusNote={snapshot.monitor_status_note}
              open={stallOpen}
              t={t}
              onToggle={toggleStall}
            />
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

        <StallDisclosurePanel
          mode={snapshot.monitor_mode}
          alert={snapshot.stall_alert}
          statusNote={snapshot.monitor_status_note}
          open={stallOpen}
          knownSeqs={state.knownSeqs}
          onJumpSeq={actions.jumpSeq}
        />

        {syncBannerText !== null ? (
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
          {SWARM_BOARD_VIEW_TABS.map((tabId, index) => {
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
          id={`${baseId}-panel-overview`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-overview`}
          hidden={activeTab !== 'overview'}
          className={panelClass}
        >
          {activeTab === 'overview' ? (
            <div className={scrollClass}>
              <SwarmOverviewPane
                t={t}
                tasks={tasks}
                {...(fetchImpl !== undefined ? { fetchImpl } : {})}
              />
            </div>
          ) : null}
        </div>

        <div
          id={`${baseId}-panel-board`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-board`}
          hidden={activeTab !== 'board'}
          className={panelClass}
        >
          {activeTab === 'board' ? (
            <SwarmBoardFeed
              t={t}
              threads={tasks?.threads}
              {...(fetchImpl !== undefined ? { fetchImpl } : {})}
            />
          ) : null}
        </div>

        <div
          id={`${baseId}-panel-stage`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-stage`}
          hidden={activeTab !== 'stage'}
          data-browser-open-nonce={
            state.stageBrowserOpenRequestNonce > 0
              ? String(state.stageBrowserOpenRequestNonce)
              : undefined
          }
          className={panelClass}
        >
          {activeTab === 'stage' && stageHost === 'board-tab' ? (
            <div className={cx(primitives['col'], scrollClass)}>
              <SlotErrorBoundary
                fallbackText={t('slot.errorFallback')}
                retryLabel={t('slot.retry')}
                resetKeys={[snapshot.swarmId, state.stageSelection.selectedArtifactId ?? 'none']}
              >
                <SwarmStagePane
                  t={t}
                  onPopOutToPip={actions.popOutStageToPip}
                  onReferenceArtifact={onReferenceArtifact}
                  {...(fetchImpl !== undefined ? { fetchImpl } : {})}
                  {...(documentRenderers !== undefined ? { documentRenderers } : {})}
                />
              </SlotErrorBoundary>
            </div>
          ) : null}
        </div>

        <div
          id={`${baseId}-panel-graph`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-graph`}
          hidden={activeTab !== 'graph'}
          className={panelClass}
        >
          {activeTab === 'graph' ? (
            <div className={scrollClass}>
              <SwarmGraphPanel
                snapshot={snapshot}
                messages={messages}
                graph={graph}
                tasks={tasks}
                overview={
                  syncState.data.overview.status === 'ready' ? syncState.data.overview.view : null
                }
                {...(prefsStore !== undefined ? { prefsStore } : {})}
                {...(fetchImpl !== undefined ? { fetchImpl } : {})}
                t={t}
                onJumpToBoardSeq={actions.jumpSeq}
                onFilterBoardAgent={filterAgent}
                onFilterBoardThread={focusThread}
              />
            </div>
          ) : null}
        </div>

        <div
          id={`${baseId}-panel-members`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-members`}
          hidden={activeTab !== 'members'}
          className={panelClass}
        >
          {activeTab === 'members' ? (
            <div className={scrollClass}>
              <SwarmMembersPane t={t} />
            </div>
          ) : null}
        </div>
      </section>
    </BoardViewProvider>
  )
}
