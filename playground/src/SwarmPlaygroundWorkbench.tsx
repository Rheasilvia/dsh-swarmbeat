import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SwarmMemberView } from '@shared'
import type { BoardSyncState, BoardTabRequest, SwarmBoardViewTab } from '@client/sync'
import {
  createMemoryStorageAdapter,
  createUiPreferencesStore,
  resolveStageHost,
  useStageSwarmRuntime,
  useUiPreferences,
  type UiPreferencesStore,
} from '@client/prefs'
import { SwarmBoardTab, type StageDocumentRenderers, type SwarmLocaleKey } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES, type PreviewScenarioId } from '@fixtures/swarm-scenarios'
import { createPlaygroundDocumentRenderers } from './PlaygroundCodeViewer.tsx'
import { SwarmPlaygroundChatColumn } from './SwarmPlaygroundChatColumn.tsx'
import { SwarmPlaygroundHeader } from './SwarmPlaygroundHeader.tsx'
import css from './SwarmPlaygroundWorkbench.module.css'
import { createPlaygroundTranslator, type PlaygroundLocale } from './locales.ts'
import {
  createPlaygroundPreferencesStore,
  usePlaygroundPreferences,
  type PlaygroundOverviewPresetMode,
  type PlaygroundPreferencesStore,
  type PlaygroundSyncPresetMode,
} from './preferences.ts'
import {
  buildFixtureWakePayload,
  buildPreviewOverviewState,
  buildPreviewSessionUsage,
  buildPreviewStageSnapshot,
  buildPreviewSyncState,
  createPlaygroundStageFetch,
  createPreviewWaitingSince,
  createWaitingPreviewSnapshot,
} from './preview-state.ts'

export type PreviewLocale = PlaygroundLocale
export type OverviewPresetMode = PlaygroundOverviewPresetMode
export type SyncPresetMode = PlaygroundSyncPresetMode

export interface SwarmPlaygroundWorkbenchProps {
  readonly initialLocale?: PreviewLocale
  readonly initialScenario?: PreviewScenarioId
  readonly theme?: 'light' | 'dark'
  readonly playgroundPrefsStore?: PlaygroundPreferencesStore
  readonly uiPrefsStore?: UiPreferencesStore
  readonly onToggleTheme?: () => void
}

function useFallbackStore<T extends { dispose(): void }>(
  provided: T | undefined,
  create: () => T,
): T {
  const [fallback] = useState<T>(create)
  useEffect(() => () => fallback.dispose(), [fallback])
  return provided ?? fallback
}

export function SwarmPlaygroundWorkbench({
  initialLocale = 'zh',
  initialScenario = 'default',
  theme = 'light',
  playgroundPrefsStore,
  uiPrefsStore,
  onToggleTheme,
}: SwarmPlaygroundWorkbenchProps) {
  const activePgStore = useFallbackStore(playgroundPrefsStore, () =>
    createPlaygroundPreferencesStore({
      storage: createMemoryStorageAdapter(),
      defaults: { locale: initialLocale, scenario: initialScenario },
    }),
  )
  const activeUiStore = useFallbackStore(uiPrefsStore, () =>
    createUiPreferencesStore({ storage: createMemoryStorageAdapter() }),
  )

  const pgPrefs = usePlaygroundPreferences(activePgStore)
  const uiPrefs = useUiPreferences(activeUiStore)
  const [openedChat, setOpenedChat] = useState<SwarmMemberView | null>(null)
  const [turnProcessOpen, setTurnProcessOpen] = useState(false)
  const [previewWaitingSince] = useState(createPreviewWaitingSince)
  const [tabRequest, setTabRequest] = useState<BoardTabRequest | undefined>(undefined)
  const tabNonceRef = useRef(0)

  const { locale, scenario, overviewMode, syncMode, boardTab } = pgPrefs

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale
    }
  }, [locale])

  const pt = useMemo(() => createPlaygroundTranslator(locale), [locale])
  const t = pt as Translate<SwarmLocaleKey>
  const fixture = SWARM_SCENARIO_FIXTURES[scenario]
  const stageRuntime = useStageSwarmRuntime(activeUiStore, fixture.snapshot.swarmId)
  const sampleOverviewError = pt('playground.overviewSampleError')
  const stageSnapshot = useMemo(() => buildPreviewStageSnapshot(fixture), [fixture])
  const stageFetch = useMemo(() => createPlaygroundStageFetch(), [])
  const documentRenderers: StageDocumentRenderers = useMemo(
    () => createPlaygroundDocumentRenderers(t),
    [t],
  )

  const syncState: BoardSyncState = useMemo(() => {
    const overviewState = buildPreviewOverviewState(fixture, overviewMode, sampleOverviewError)
    return buildPreviewSyncState(fixture, overviewState, syncMode, stageSnapshot, tabRequest)
  }, [fixture, overviewMode, sampleOverviewError, stageSnapshot, syncMode, tabRequest])

  useEffect(() => {
    if (
      syncState.status === 'ready' &&
      syncState.data.stage.artifacts.length > 0 &&
      uiPrefs.stage.autoOpenStage &&
      !stageRuntime.open &&
      !stageRuntime.userClosed
    ) {
      activeUiStore.updateStageRuntime(fixture.snapshot.swarmId, (cur) =>
        cur.open || cur.userClosed ? cur : { ...cur, open: true },
      )
    }
  }, [
    activeUiStore,
    fixture.snapshot.swarmId,
    stageRuntime.open,
    stageRuntime.userClosed,
    syncState,
    uiPrefs.stage.autoOpenStage,
  ])

  const sessionUsage = useMemo(
    () => buildPreviewSessionUsage(fixture, syncMode),
    [fixture, syncMode],
  )

  const waitingSnapshot = useMemo(
    () => createWaitingPreviewSnapshot(fixture.snapshot),
    [fixture.snapshot],
  )
  const wakePayload = useMemo(() => buildFixtureWakePayload(fixture.snapshot), [fixture.snapshot])

  const selectBoardTab = useCallback(
    (nextTab: SwarmBoardViewTab): void => {
      const swarmId = SWARM_SCENARIO_FIXTURES[scenario].snapshot.swarmId
      tabNonceRef.current += 1
      setTabRequest({ tab: nextTab, nonce: tabNonceRef.current })
      activeUiStore.setSwarmActiveTab(swarmId, nextTab)
      activePgStore.update((prev) =>
        prev.boardTab === nextTab ? prev : { ...prev, boardTab: nextTab },
      )
    },
    [activePgStore, activeUiStore, scenario],
  )

  const handleOpenBoard = useCallback(() => selectBoardTab('overview'), [selectBoardTab])
  const handleOpenStagePip = useCallback(() => {
    const swarmId = SWARM_SCENARIO_FIXTURES[scenario].snapshot.swarmId
    activeUiStore.setSwarmStageHost(swarmId, 'pip')
    activeUiStore.updateStageRuntime(swarmId, (cur) => ({
      ...cur,
      open: true,
      minimized: false,
      userClosed: false,
    }))
  }, [activeUiStore, scenario])

  const handleDockStageToBoard = useCallback(() => {
    const swarmId = SWARM_SCENARIO_FIXTURES[scenario].snapshot.swarmId
    tabNonceRef.current += 1
    activeUiStore.setSwarmStageHost(swarmId, 'board-tab')
    activeUiStore.updateStageRuntime(swarmId, (cur) => ({
      ...cur,
      open: true,
      minimized: false,
      userClosed: false,
    }))
    activeUiStore.setSwarmActiveTab(swarmId, 'stage')
    setTabRequest({ tab: 'stage', nonce: tabNonceRef.current })
  }, [activeUiStore, scenario])

  const handleToggleLocale = useCallback(
    () =>
      activePgStore.update((prev) => ({
        ...prev,
        locale: prev.locale === 'zh' ? 'en' : 'zh',
      })),
    [activePgStore],
  )
  const handleSelectScenario = useCallback(
    (id: PreviewScenarioId) => {
      activePgStore.update((prev) => ({ ...prev, scenario: id }))
      setTabRequest(undefined)
      setOpenedChat(null)
    },
    [activePgStore],
  )
  const handleSelectSyncMode = useCallback(
    (mode: PlaygroundSyncPresetMode) => {
      activePgStore.update((prev) => ({ ...prev, syncMode: mode }))
    },
    [activePgStore],
  )
  const handleSelectOverviewMode = useCallback(
    (mode: PlaygroundOverviewPresetMode) => {
      const targetSwarmId = SWARM_SCENARIO_FIXTURES[scenario].snapshot.swarmId
      tabNonceRef.current += 1
      setTabRequest({ tab: 'overview', nonce: tabNonceRef.current })
      activeUiStore.setSwarmActiveTab(targetSwarmId, 'overview')
      activePgStore.update((prev) => ({
        ...prev,
        overviewMode: mode,
        boardTab: 'overview',
      }))
    },
    [activePgStore, activeUiStore, scenario],
  )
  const handleRetry = useCallback(
    () => activePgStore.update((prev) => ({ ...prev, syncMode: 'ready' })),
    [activePgStore],
  )

  return (
    <div className={css['root']}>
      <SwarmPlaygroundHeader
        scenario={scenario}
        syncMode={syncMode}
        overviewMode={overviewMode}
        theme={theme}
        pt={pt}
        onToggleLocale={handleToggleLocale}
        {...(onToggleTheme !== undefined ? { onToggleTheme } : {})}
        onSelectScenario={handleSelectScenario}
        onSelectSyncMode={handleSelectSyncMode}
        onSelectOverviewMode={handleSelectOverviewMode}
      />

      {openedChat !== null ? (
        <output className={css['chatNotice']}>
          {`${pt('playground.chatOpened')} @${openedChat.name} (${openedChat.dsh_session_id ?? ''})`}
        </output>
      ) : null}

      <div className={css['grid']}>
        <SwarmPlaygroundChatColumn
          snapshot={fixture.snapshot}
          waitingSnapshot={waitingSnapshot}
          syncState={syncState}
          uiPrefsStore={activeUiStore}
          stage={stageSnapshot}
          stageHost={resolveStageHost(uiPrefs, fixture.snapshot.swarmId)}
          stageOpen={stageRuntime.open}
          stageMinimized={stageRuntime.minimized}
          selectedStageArtifactId={stageRuntime.selectedArtifactId}
          stageFetch={stageFetch}
          documentRenderers={documentRenderers}
          wakePayload={wakePayload}
          previewWaitingSince={previewWaitingSince}
          turnProcessOpen={turnProcessOpen}
          t={t}
          pt={pt}
          onSetTurnProcessOpen={setTurnProcessOpen}
          onOpenBoard={handleOpenBoard}
          onOpenStagePip={handleOpenStagePip}
          onDockStageToBoard={handleDockStageToBoard}
          onOpenWorkerChat={setOpenedChat}
        />
        <div className={css['boardBox']}>
          <SwarmBoardTab
            syncState={syncState}
            initialTab={boardTab}
            prefsStore={activeUiStore}
            t={t}
            sessionUsage={sessionUsage}
            fetchImpl={stageFetch}
            documentRenderers={documentRenderers}
            onRetry={handleRetry}
            onOpenWorkerChat={setOpenedChat}
          />
        </div>
      </div>
    </div>
  )
}
