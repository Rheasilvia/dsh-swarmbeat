import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  createMemoryStorageAdapter,
  createUiPreferencesStore,
  type StageSwarmRuntime,
  type UiPreferences,
  type UiPreferencesStore,
} from '@client/state/preferences'

export function useUiPreferences(store: UiPreferencesStore): UiPreferences {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store])
  const getSnapshot = useCallback(() => store.getSnapshot(), [store])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useStageSwarmRuntime(
  store: UiPreferencesStore,
  swarmId: string | null,
): StageSwarmRuntime {
  const targetId = swarmId ?? ''
  const subscribe = useCallback(
    (listener: () => void) => store.subscribeStageRuntime(listener),
    [store],
  )
  const getSnapshot = useCallback(() => store.getStageRuntime(targetId), [store, targetId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useResolvedUiPreferencesStore(store?: UiPreferencesStore): UiPreferencesStore {
  const [fallbackStore] = useState<UiPreferencesStore>(() =>
    createUiPreferencesStore({ storage: createMemoryStorageAdapter() }),
  )

  useEffect(() => () => fallbackStore.dispose(), [fallbackStore])

  return store ?? fallbackStore
}

export function useResolvedUiPreferences(
  store?: UiPreferencesStore,
): readonly [UiPreferences, UiPreferencesStore] {
  const resolved = useResolvedUiPreferencesStore(store)
  const prefs = useUiPreferences(resolved)
  return [prefs, resolved]
}
