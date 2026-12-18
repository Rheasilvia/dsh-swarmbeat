import { useCallback, useEffect } from 'react'
import type { StageArtifactView } from '@shared'
import { useResolvedUiPreferences, useStageSwarmRuntime } from '@client/hooks/useUiPreferences'
import type { BoardTabRequest, SwarmBoardViewTab } from '@client/state/board-sync'
import {
  resolveStageHost,
  type StageSwarmRuntime,
  type UiPreferencesStore,
} from '@client/state/preferences'
import {
  activateStageHost,
  applyMediaPlayingToRuntime,
  applySelectArtifactToRuntime,
  applyToggleLiveToRuntime,
  reconcileStageRuntime,
} from './stage-state.ts'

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

export function syncBoardStageTabState(
  swarmId: string,
  tabRequest: BoardTabRequest | undefined,
  activeTab: SwarmBoardViewTab,
  host: 'pip' | 'board-tab',
  rawPersistedTab: SwarmBoardViewTab | undefined,
  lastHandledRequestKeyRef: { current: string | null },
  lastNonStageTabRef: { readonly current: SwarmBoardViewTab },
  resolvedPrefsStore: UiPreferencesStore,
  mutateRuntime: (updater: (reconciled: StageSwarmRuntime) => StageSwarmRuntime) => void,
): void {
  if (tabRequest !== undefined) {
    const nextKey = `${swarmId}:${String(tabRequest.nonce)}`
    if (lastHandledRequestKeyRef.current !== nextKey) {
      lastHandledRequestKeyRef.current = nextKey
      resolvedPrefsStore.setSwarmActiveTab(swarmId, tabRequest.tab)
      if (tabRequest.tab === 'stage') {
        const prior = resolveNonStagePriorTab(lastNonStageTabRef.current, 'overview')
        activateStageHost(resolvedPrefsStore, swarmId, 'board-tab', {
          priorBoardTab: prior,
          lastTabRequestNonce: tabRequest.nonce,
        })
        return
      }
      if (resolveStageHost(resolvedPrefsStore.getSnapshot(), swarmId) === 'board-tab') {
        mutateRuntime((cur) =>
          cur.playingArtifactId === null && cur.lastTabRequestNonce === tabRequest.nonce
            ? cur
            : { ...cur, playingArtifactId: null, lastTabRequestNonce: tabRequest.nonce },
        )
      }
      return
    }
  }
  if (
    activeTab === 'stage' &&
    (resolveStageHost(resolvedPrefsStore.getSnapshot(), swarmId) !== 'board-tab' ||
      !resolvedPrefsStore.getStageRuntime(swarmId).open)
  ) {
    activateStageHost(resolvedPrefsStore, swarmId, 'board-tab')
  } else if (activeTab === 'stage' && rawPersistedTab !== 'stage') {
    resolvedPrefsStore.setSwarmActiveTab(swarmId, 'stage')
  } else if (host === 'pip' && rawPersistedTab === 'stage' && activeTab !== 'stage') {
    resolvedPrefsStore.setSwarmActiveTab(swarmId, activeTab)
  }
}
