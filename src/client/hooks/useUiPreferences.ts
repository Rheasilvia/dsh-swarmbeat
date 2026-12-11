import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  createUiPreferencesStore,
  type UiPreferences,
  type UiPreferencesStore,
} from '@client/state/preferences/store'
import { createMemoryStorageAdapter } from '@client/state/preferences/versioned-storage'

export function useUiPreferences(store: UiPreferencesStore): UiPreferences {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store])
  const getSnapshot = useCallback(() => store.getSnapshot(), [store])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useResolvedUiPreferencesStore(store?: UiPreferencesStore): UiPreferencesStore {
  const [fallbackStore, setFallbackStore] = useState<UiPreferencesStore | null>(() =>
    store === undefined
      ? createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
      : null,
  )

  if (store === undefined && fallbackStore === null) {
    setFallbackStore(createUiPreferencesStore({ storage: createMemoryStorageAdapter() }))
  }

  useEffect(() => {
    if (store !== undefined || fallbackStore === null) return
    return () => {
      fallbackStore.dispose()
    }
  }, [fallbackStore, store])

  return (
    store ?? fallbackStore ?? createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
  )
}

export function useResolvedUiPreferences(
  store?: UiPreferencesStore,
): readonly [UiPreferences, UiPreferencesStore] {
  const resolved = useResolvedUiPreferencesStore(store)
  const prefs = useUiPreferences(resolved)
  return [prefs, resolved]
}
