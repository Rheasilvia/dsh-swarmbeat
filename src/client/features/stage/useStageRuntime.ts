import { useCallback, useEffect } from 'react'
import type { StageArtifactView } from '@shared'
import { useResolvedUiPreferences, useStageSwarmRuntime } from '@client/hooks/useUiPreferences'
import type { BoardTabRequest, SwarmBoardViewTab } from '@client/state/board-sync'
import {
  resolveStageHost,
  type StageHostMode,
  type StageSwarmRuntime,
  type UiPreferences,
  type UiPreferencesStore,
} from '@client/state/preferences'
import {
  activateStageHost,
  applyMediaPlayingToRuntime,
  applySelectArtifactToRuntime,
  applyToggleLiveToRuntime,
  reconcileStageRuntime,
} from './selection-state.ts'

export function resolveNonStagePriorTab(
  currentTab: SwarmBoardViewTab,
  storedPrior: SwarmBoardViewTab,
): SwarmBoardViewTab {
  if (currentTab !== 'stage') return currentTab
  return storedPrior !== 'stage' ? storedPrior : 'overview'
}

export interface UseStageRuntimeOptions {
  readonly swarmId: string | null
  readonly artifacts: readonly StageArtifactView[]
  readonly prefsStore?: UiPreferencesStore | undefined
  readonly tabRequest?: BoardTabRequest | undefined
}

export function useStageRuntime({
  swarmId,
  artifacts,
  prefsStore,
  tabRequest,
}: UseStageRuntimeOptions) {
  const [prefs, resolvedPrefsStore] = useResolvedUiPreferences(prefsStore)
  const runtime = useStageSwarmRuntime(resolvedPrefsStore, swarmId)

  const effectiveRuntime =
    swarmId !== null
      ? reconcileStageRuntime(runtime, artifacts, prefs.stage.liveFollow, tabRequest)
      : runtime

  const reconcileWithStore = useCallback(
    (cur: StageSwarmRuntime) =>
      reconcileStageRuntime(
        cur,
        artifacts,
        resolvedPrefsStore.getSnapshot().stage.liveFollow,
        tabRequest,
      ),
    [artifacts, resolvedPrefsStore, tabRequest],
  )

  useEffect(() => {
    if (swarmId === null || effectiveRuntime === runtime) return
    resolvedPrefsStore.updateStageRuntime(swarmId, reconcileWithStore)
  }, [effectiveRuntime, reconcileWithStore, resolvedPrefsStore, runtime, swarmId])

  const mutateRuntime = useCallback(
    (updater: (reconciled: StageSwarmRuntime) => StageSwarmRuntime): void => {
      if (swarmId === null) return
      resolvedPrefsStore.updateStageRuntime(swarmId, (cur) => updater(reconcileWithStore(cur)))
    },
    [reconcileWithStore, resolvedPrefsStore, swarmId],
  )

  const selectStageArtifact = useCallback(
    (artifactId: string) => mutateRuntime((cur) => applySelectArtifactToRuntime(cur, artifactId)),
    [mutateRuntime],
  )

  const toggleStageLive = useCallback(() => {
    let nextLive = true
    mutateRuntime((cur) => {
      const updated = applyToggleLiveToRuntime(cur, artifacts)
      nextLive = updated.followLive
      return updated
    })
    resolvedPrefsStore.setStagePrefs({ liveFollow: nextLive })
  }, [artifacts, mutateRuntime, resolvedPrefsStore])

  const setStageMediaPlaying = useCallback(
    (artifactId: string, playing: boolean) =>
      mutateRuntime((cur) => applyMediaPlayingToRuntime(cur, artifactId, playing)),
    [mutateRuntime],
  )

  return {
    prefs,
    resolvedPrefsStore,
    runtime,
    effectiveRuntime,
    mutateRuntime,
    selectStageArtifact,
    toggleStageLive,
    setStageMediaPlaying,
  }
}

export function resolveBoardTabContext(
  swarmId: string,
  initialTab: SwarmBoardViewTab,
  prefs: UiPreferences,
  lastTabRequestNonce: number | null,
  hasExplicitPrefsStore: boolean,
  tabRequest?: BoardTabRequest,
): {
  readonly requestKey: string
  readonly stageHost: StageHostMode
  readonly rawPersistedTab: SwarmBoardViewTab | undefined
  readonly fallbackTab: SwarmBoardViewTab
} {
  const activeTabRequest =
    tabRequest !== undefined && tabRequest.nonce !== lastTabRequestNonce ? tabRequest : undefined
  const requestKey =
    tabRequest !== undefined
      ? `req:${swarmId}:${tabRequest.tab}:${String(tabRequest.nonce)}`
      : `init:${swarmId}:${initialTab}`
  const stageHost = resolveStageHost(prefs, swarmId)
  const rawPersistedTab = prefs.swarms[swarmId]?.activeTab
  const persistedTab =
    rawPersistedTab === 'stage' && stageHost === 'pip' ? 'overview' : rawPersistedTab
  const rawFallback = activeTabRequest?.tab ?? persistedTab ?? initialTab
  const fallbackTab =
    stageHost === 'pip' &&
    rawFallback === 'stage' &&
    (hasExplicitPrefsStore || activeTabRequest !== undefined)
      ? 'overview'
      : rawFallback
  return { requestKey, stageHost, rawPersistedTab, fallbackTab }
}

export function syncBoardStageTabState(
  swarmId: string,
  tabRequest: BoardTabRequest | undefined,
  activeTab: SwarmBoardViewTab,
  host: 'pip' | 'board-tab',
  rawPersistedTab: SwarmBoardViewTab | undefined,
  lastHandledRequestKeyRef: { current: string | null },
  lastNonStageTabRef: { readonly current: SwarmBoardViewTab },
  resolvedPrefsStore: UiPreferencesStore,
  lastTabRequestNonce: number | null,
): void {
  if (
    tabRequest !== undefined &&
    tabRequest.nonce !== lastTabRequestNonce &&
    tabRequest.nonce !== resolvedPrefsStore.getStageRuntime(swarmId).lastTabRequestNonce
  ) {
    const nextKey = `${swarmId}:${String(tabRequest.nonce)}`
    if (lastHandledRequestKeyRef.current !== nextKey) {
      lastHandledRequestKeyRef.current = nextKey
      if (tabRequest.tab === 'stage') {
        const prior = resolveNonStagePriorTab(
          lastNonStageTabRef.current,
          resolvedPrefsStore.getStageRuntime(swarmId).priorBoardTab,
        )
        activateStageHost(
          resolvedPrefsStore,
          swarmId,
          'board-tab',
          {
            priorBoardTab: prior,
            lastTabRequestNonce: tabRequest.nonce,
          },
          'stage',
        )
        return
      }
      resolvedPrefsStore.commitStageTransition({
        swarmId,
        activeTab: tabRequest.tab,
        runtimeUpdater: (cur) => {
          const nextPlaying = host === 'board-tab' ? null : cur.playingArtifactId
          return cur.playingArtifactId === nextPlaying &&
            cur.lastTabRequestNonce === tabRequest.nonce
            ? cur
            : {
                ...cur,
                playingArtifactId: nextPlaying,
                lastTabRequestNonce: tabRequest.nonce,
              }
        },
      })
      return
    }
  }
  if (
    activeTab === 'stage' &&
    (resolveStageHost(resolvedPrefsStore.getSnapshot(), swarmId) !== 'board-tab' ||
      !resolvedPrefsStore.getStageRuntime(swarmId).open)
  ) {
    activateStageHost(resolvedPrefsStore, swarmId, 'board-tab', undefined, 'stage')
  } else if (activeTab === 'stage' && rawPersistedTab !== 'stage') {
    resolvedPrefsStore.setSwarmActiveTab(swarmId, 'stage')
  } else if (host === 'pip' && rawPersistedTab === 'stage' && activeTab !== 'stage') {
    resolvedPrefsStore.setSwarmActiveTab(swarmId, activeTab)
  }
}
