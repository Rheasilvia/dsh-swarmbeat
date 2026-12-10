import { useCallback, useSyncExternalStore } from 'react'
import { z } from 'zod'
import type { SwarmBoardViewTab } from '#client/state/board-sync-types'
import {
  createVersionedStorageStore,
  type StorageAdapter,
  type VersionedStorageStore,
} from '#client/state/versioned-storage'
import type { PreviewScenarioId } from './fixtures.ts'
import type { PlaygroundLocale } from './playground-locales.ts'

export const PLAYGROUND_PREFS_STORAGE_KEY = 'dsh-agy-swarm:playground-prefs:v1'
export const PLAYGROUND_PREFS_VERSION = 1

export type PlaygroundThemeSetting = 'light' | 'dark' | null
export type PlaygroundOverviewPresetMode = 'live' | 'stale' | 'empty' | 'error'
export type PlaygroundSyncPresetMode = 'ready' | 'loading' | 'error' | 'reconnecting' | 'degraded'

export interface PlaygroundPreferences {
  readonly theme: PlaygroundThemeSetting
  readonly locale: PlaygroundLocale
  readonly scenario: PreviewScenarioId
  readonly overviewMode: PlaygroundOverviewPresetMode
  readonly syncMode: PlaygroundSyncPresetMode
  readonly boardTab: SwarmBoardViewTab
}

export interface PlaygroundPreferencesStoreOptions {
  readonly storage?: StorageAdapter
  readonly defaults?: Partial<PlaygroundPreferences>
}

export type PlaygroundPreferencesStore = VersionedStorageStore<PlaygroundPreferences>

const PlaygroundPreferencesSchema: z.ZodType<PlaygroundPreferences> = z.object({
  theme: z.enum(['light', 'dark']).nullable(),
  locale: z.enum(['en', 'zh']),
  scenario: z.enum(['default', 'fork', 'quota', 'stall']),
  overviewMode: z.enum(['live', 'stale', 'empty', 'error']),
  syncMode: z.enum(['ready', 'loading', 'error', 'reconnecting', 'degraded']),
  boardTab: z.enum(['board', 'members', 'graph', 'overview']),
})

export function detectSystemTheme(targetWindow?: Window): 'light' | 'dark' {
  const win =
    targetWindow ?? (typeof globalThis.window !== 'undefined' ? globalThis.window : undefined)
  if (win !== undefined && typeof win.matchMedia === 'function') {
    return win.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

export function resolvePlaygroundTheme(
  setting: PlaygroundThemeSetting,
  targetWindow?: Window,
): 'light' | 'dark' {
  return setting ?? detectSystemTheme(targetWindow)
}

export function createPlaygroundPreferencesStore(
  options: PlaygroundPreferencesStoreOptions = {},
): PlaygroundPreferencesStore {
  return createVersionedStorageStore({
    key: PLAYGROUND_PREFS_STORAGE_KEY,
    version: PLAYGROUND_PREFS_VERSION,
    schema: PlaygroundPreferencesSchema,
    defaults: () => ({
      theme: options.defaults?.theme ?? null,
      locale: options.defaults?.locale ?? 'zh',
      scenario: options.defaults?.scenario ?? 'default',
      overviewMode: options.defaults?.overviewMode ?? 'live',
      syncMode: options.defaults?.syncMode ?? 'ready',
      boardTab: options.defaults?.boardTab ?? 'board',
    }),
    ...(options.storage !== undefined ? { storage: options.storage } : {}),
  })
}

export function usePlaygroundPreferences(store: PlaygroundPreferencesStore): PlaygroundPreferences {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store])
  const getSnapshot = useCallback(() => store.getSnapshot(), [store])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
