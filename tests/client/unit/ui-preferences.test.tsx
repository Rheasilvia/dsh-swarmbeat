import { act, cleanup, render, screen } from '@testing-library/react'
import { StrictMode, useEffect, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  createMemoryStorageAdapter,
  createUiPreferencesStore,
  createVersionedStorageStore,
  UI_PREFS_STORAGE_KEY,
  useResolvedUiPreferences,
  useUiPreferences,
  type StorageAdapter,
  type UiPreferencesStore,
} from '@client/prefs'
import {
  createPlaygroundPreferencesStore,
  PLAYGROUND_PREFS_STORAGE_KEY,
  resolvePlaygroundTheme,
  usePlaygroundPreferences,
  type PlaygroundPreferencesStore,
} from '@client/preview'

function PrefsHarness({ store }: { readonly store: UiPreferencesStore }) {
  const prefs = useUiPreferences(store)
  return (
    <div data-testid="prefs-harness">
      {`${prefs.graph.pacing}:${String(prefs.graph.speed)}:${String(prefs.board.follow)}:${prefs.swarms['s1']?.activeTab ?? 'none'}`}
    </div>
  )
}

function PlaygroundPrefsHarness({ store }: { readonly store: PlaygroundPreferencesStore }) {
  const prefs = usePlaygroundPreferences(store)
  return (
    <div data-testid="pg-prefs-harness">
      {`${prefs.locale}:${prefs.scenario}:${prefs.syncMode}:${String(prefs.theme)}`}
    </div>
  )
}

describe('versioned UI preferences store', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('hydrates defaults, persists updates across instances, and preserves Object.is stability', () => {
    const storage = createMemoryStorageAdapter()
    const store1 = createUiPreferencesStore({ storage })
    const initialSnap = store1.getSnapshot()

    expect(store1.getSnapshot()).toBe(initialSnap)
    expect(initialSnap).toEqual({
      graph: { hideInactive: false, expandAll: false, pacing: 'even', speed: 1 },
      board: { follow: true },
      swarms: {},
      swarmOrder: [],
    })

    store1.setGraphPrefs({ hideInactive: true, expandAll: true, pacing: 'realtime', speed: 2 })
    store1.setBoardFollow(false)
    store1.setSwarmActiveTab('s1', 'graph')
    store1.setRunPanelOverride('s1', { phaseKey: 'finished', open: true })

    const updatedSnap = store1.getSnapshot()
    expect(store1.getSnapshot()).toBe(updatedSnap)
    store1.setBoardFollow(false)
    expect(store1.getSnapshot()).toBe(updatedSnap)

    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeTruthy()
    store1.dispose()

    const store2 = createUiPreferencesStore({ storage })
    expect(store2.getSnapshot()).toEqual({
      graph: { hideInactive: true, expandAll: true, pacing: 'realtime', speed: 2 },
      board: { follow: false },
      swarms: {
        s1: {
          activeTab: 'graph',
          runPanelOverride: { phaseKey: 'finished', open: true },
        },
      },
      swarmOrder: ['s1'],
    })

    store2.reset()
    expect(store2.getSnapshot().board.follow).toBe(true)
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull()
    store2.dispose()
  })

  it('falls back safely on corrupt JSON, invalid schema, unknown version, and quota write errors', () => {
    const corruptStorage = createMemoryStorageAdapter({
      [UI_PREFS_STORAGE_KEY]: '{not-valid-json',
    })
    const fromCorrupt = createUiPreferencesStore({ storage: corruptStorage })
    expect(fromCorrupt.getSnapshot().graph.speed).toBe(1)
    fromCorrupt.dispose()

    const invalidShapeStorage = createMemoryStorageAdapter({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        data: { graph: { speed: 99 }, board: { follow: 'yes' } },
      }),
    })
    const fromInvalid = createUiPreferencesStore({ storage: invalidShapeStorage })
    expect(fromInvalid.getSnapshot().graph.speed).toBe(1)
    expect(fromInvalid.getSnapshot().board.follow).toBe(true)
    fromInvalid.dispose()

    const oldVersionStorage = createMemoryStorageAdapter({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        version: 0,
        data: { follow: false },
      }),
    })
    const withoutMigrate = createUiPreferencesStore({ storage: oldVersionStorage })
    expect(withoutMigrate.getSnapshot().board.follow).toBe(true)
    withoutMigrate.dispose()

    const TestSchema = z.object({ count: z.number().int() })
    const migrated = createVersionedStorageStore({
      key: 'test-key',
      version: 2,
      schema: TestSchema,
      defaults: () => ({ count: 0 }),
      migrate: (rawVersion, rawData) => {
        if (
          rawVersion === 1 &&
          typeof rawData === 'object' &&
          rawData !== null &&
          'legacyCount' in rawData &&
          typeof rawData.legacyCount === 'number'
        ) {
          return { count: rawData.legacyCount }
        }
        return null
      },
      storage: createMemoryStorageAdapter({
        'test-key': JSON.stringify({ version: 1, data: { legacyCount: 42 } }),
      }),
    })
    expect(migrated.getSnapshot()).toEqual({ count: 42 })
    migrated.dispose()

    const throwingStorage: StorageAdapter = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    const resilient = createUiPreferencesStore({ storage: throwingStorage })
    expect(() => {
      resilient.setBoardFollow(false)
      resilient.reset()
    }).not.toThrow()
    resilient.dispose()
  })

  it('enforces bounded LRU=16 per-swarm eviction and touches recency on updates', () => {
    const storage = createMemoryStorageAdapter()
    const store = createUiPreferencesStore({ storage })

    for (let i = 1; i <= 16; i += 1) {
      store.setSwarmActiveTab(`swarm-${String(i)}`, 'board')
    }
    expect(store.getSnapshot().swarmOrder).toHaveLength(16)

    store.setSwarmActiveTab('swarm-1', 'graph')
    store.setSwarmActiveTab('swarm-17', 'members')

    const snap = store.getSnapshot()
    expect(snap.swarmOrder).toHaveLength(16)
    expect(snap.swarms['swarm-1']?.activeTab).toBe('graph')
    expect(snap.swarms['swarm-17']?.activeTab).toBe('members')
    expect(snap.swarms['swarm-2']).toBeUndefined()

    store.setRunPanelOverride('swarm-1', null)
    expect(store.getSnapshot().swarms['swarm-1']?.runPanelOverride).toBeUndefined()
    store.dispose()

    const oversized: Record<string, { readonly activeTab: 'board' }> = {}
    const oversizedOrder: string[] = []
    for (let i = 1; i <= 20; i += 1) {
      const id = `legacy-${String(i)}`
      oversized[id] = { activeTab: 'board' }
      oversizedOrder.push(id)
    }
    const hydrated = createUiPreferencesStore({
      storage: createMemoryStorageAdapter({
        [UI_PREFS_STORAGE_KEY]: JSON.stringify({
          version: 1,
          data: {
            graph: { hideInactive: false, expandAll: false, pacing: 'even', speed: 1 },
            board: { follow: true },
            swarms: oversized,
            swarmOrder: oversizedOrder,
          },
        }),
      }),
    })
    expect(hydrated.getSnapshot().swarmOrder).toHaveLength(16)
    expect(hydrated.getSnapshot().swarms['legacy-1']).toBeUndefined()
    expect(hydrated.getSnapshot().swarms['legacy-20']?.activeTab).toBe('board')
    hydrated.dispose()
  })

  it('syncs external cross-tab storage updates via useUiPreferences and stops after dispose', () => {
    const storage = createMemoryStorageAdapter()
    const store = createUiPreferencesStore({ storage })

    render(<PrefsHarness store={store} />)
    expect(screen.getByTestId('prefs-harness')).toHaveTextContent('even:1:true:none')

    act(() => {
      storage.simulateExternalSet(
        UI_PREFS_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          data: {
            graph: { hideInactive: false, expandAll: false, pacing: 'realtime', speed: 4 },
            board: { follow: false },
            swarms: { s1: { activeTab: 'overview' } },
            swarmOrder: ['s1'],
          },
        }),
      )
    })

    expect(screen.getByTestId('prefs-harness')).toHaveTextContent('realtime:4:false:overview')

    store.dispose()
    const beforeDisposedExternal = store.getSnapshot()
    storage.simulateExternalSet(UI_PREFS_STORAGE_KEY, null)
    expect(store.getSnapshot()).toBe(beforeDisposedExternal)
  })

  it('isolates playground preferences and falls back to prefers-color-scheme when theme is null', () => {
    const fakeWinDark = {
      matchMedia: (query: string) => ({ matches: query.includes('dark') }),
    } as unknown as Window
    const fakeWinLight = {
      matchMedia: () => ({ matches: false }),
    } as unknown as Window

    expect(resolvePlaygroundTheme(null, fakeWinDark)).toBe('dark')
    expect(resolvePlaygroundTheme(null, fakeWinLight)).toBe('light')
    expect(resolvePlaygroundTheme('light', fakeWinDark)).toBe('light')

    const storage = createMemoryStorageAdapter()
    const pgStore = createPlaygroundPreferencesStore({ storage })
    render(<PlaygroundPrefsHarness store={pgStore} />)
    expect(screen.getByTestId('pg-prefs-harness')).toHaveTextContent('zh:default:ready:null')

    act(() => {
      pgStore.update((prev) => ({
        ...prev,
        locale: 'en',
        scenario: 'fork',
        theme: 'dark',
        boardTab: 'graph',
      }))
    })

    expect(screen.getByTestId('pg-prefs-harness')).toHaveTextContent('en:fork:ready:dark')
    const rawSaved = storage.getItem(PLAYGROUND_PREFS_STORAGE_KEY)
    expect(rawSaved).toContain('"boardTab":"graph"')
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull()
    pgStore.dispose()
  })

  it('survives React StrictMode cleanup and remount when stores are retained by useState', async () => {
    const storage = createMemoryStorageAdapter()

    function StrictModeHarness() {
      const [store] = useState(() => createUiPreferencesStore({ storage }))
      const prefs = useUiPreferences(store)
      useEffect(() => {
        return () => store.dispose()
      }, [store])
      return (
        <button
          type="button"
          data-testid="strict-toggle"
          onClick={() => store.setBoardFollow(!prefs.board.follow)}
        >
          {String(prefs.board.follow)}
        </button>
      )
    }

    render(
      <StrictMode>
        <StrictModeHarness />
      </StrictMode>,
    )

    expect(screen.getByTestId('strict-toggle')).toHaveTextContent('true')
    act(() => {
      screen.getByTestId('strict-toggle').click()
    })
    expect(screen.getByTestId('strict-toggle')).toHaveTextContent('false')

    act(() => {
      storage.simulateExternalSet(
        UI_PREFS_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          data: {
            graph: { hideInactive: false, expandAll: false, pacing: 'even', speed: 1 },
            board: { follow: true },
            swarms: {},
            swarmOrder: [],
          },
        }),
      )
    })
    expect(screen.getByTestId('strict-toggle')).toHaveTextContent('true')
  })

  it('resolves ephemeral memory fallback with per-swarm isolation in standalone StrictMode', () => {
    function StandaloneHarness({ swarmId }: { readonly swarmId: string }) {
      const [prefs, store] = useResolvedUiPreferences(undefined)
      const override = prefs.swarms[swarmId]?.runPanelOverride
      return (
        <button
          type="button"
          data-testid="standalone-override"
          onClick={() => store.setRunPanelOverride(swarmId, { phaseKey: 'running', open: false })}
        >
          {override !== undefined ? `${swarmId}:${String(override.open)}` : `${swarmId}:default`}
        </button>
      )
    }

    const { rerender } = render(
      <StrictMode>
        <StandaloneHarness swarmId="swarm-a" />
      </StrictMode>,
    )
    expect(screen.getByTestId('standalone-override')).toHaveTextContent('swarm-a:default')
    act(() => {
      screen.getByTestId('standalone-override').click()
    })
    expect(screen.getByTestId('standalone-override')).toHaveTextContent('swarm-a:false')

    rerender(
      <StrictMode>
        <StandaloneHarness swarmId="swarm-b" />
      </StrictMode>,
    )
    expect(screen.getByTestId('standalone-override')).toHaveTextContent('swarm-b:default')
  })
})
