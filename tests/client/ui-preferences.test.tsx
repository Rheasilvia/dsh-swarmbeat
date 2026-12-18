import { act, cleanup, render, screen } from '@testing-library/react'
import { StrictMode, useEffect, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  createMemoryStorageAdapter,
  createUiPreferencesStore,
  createVersionedStorageStore,
  DEFAULT_PIP_GEOMETRY,
  DEFAULT_STAGE_UI_PREFERENCES,
  UI_PREFS_STORAGE_KEY,
  useResolvedUiPreferences,
  useStageSwarmRuntime,
  useUiPreferences,
  type StorageAdapter,
  type UiPreferencesStore,
} from '@client/prefs'

function PrefsHarness({ store }: { readonly store: UiPreferencesStore }) {
  const prefs = useUiPreferences(store)
  return (
    <div data-testid="prefs-harness">
      {`${prefs.graph.pacing}:${String(prefs.graph.speed)}:${String(prefs.board.follow)}:${prefs.swarms['s1']?.activeTab ?? 'none'}`}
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
      graph: {
        viewMode: 'mentions',
        hideInactive: false,
        expandAll: false,
        pacing: 'even',
        speed: 1,
      },
      board: { follow: true },
      stage: DEFAULT_STAGE_UI_PREFERENCES,
      swarms: {},
      swarmOrder: [],
    })

    store1.setGraphPrefs({ hideInactive: true, expandAll: true, pacing: 'realtime', speed: 2 })
    store1.setBoardFollow(false)
    store1.setSwarmActiveTab('s1', 'graph')

    const updatedSnap = store1.getSnapshot()
    expect(store1.getSnapshot()).toBe(updatedSnap)
    store1.setBoardFollow(false)
    expect(store1.getSnapshot()).toBe(updatedSnap)

    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeTruthy()
    store1.dispose()

    const store2 = createUiPreferencesStore({ storage })
    expect(store2.getSnapshot()).toEqual({
      graph: {
        viewMode: 'mentions',
        hideInactive: true,
        expandAll: true,
        pacing: 'realtime',
        speed: 2,
      },
      board: { follow: false },
      stage: DEFAULT_STAGE_UI_PREFERENCES,
      swarms: {
        s1: {
          activeTab: 'graph',
        },
      },
      swarmOrder: ['s1'],
    })

    store2.reset()
    expect(store2.getSnapshot().board.follow).toBe(true)
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull()
    store2.dispose()
  })

  it('persists graph viewMode, hydrates legacy v1 records missing viewMode, and rejects invalid viewMode', () => {
    const storage = createMemoryStorageAdapter()
    const store1 = createUiPreferencesStore({ storage })
    expect(store1.getSnapshot().graph.viewMode).toBe('mentions')

    store1.setGraphPrefs({ viewMode: 'hive' })
    const hiveSnap = store1.getSnapshot()
    expect(hiveSnap.graph.viewMode).toBe('hive')
    store1.setGraphPrefs({ viewMode: 'hive' })
    expect(store1.getSnapshot()).toBe(hiveSnap)
    store1.dispose()

    const store2 = createUiPreferencesStore({ storage })
    expect(store2.getSnapshot().graph.viewMode).toBe('hive')
    store2.setGraphPrefs({ viewMode: 'mentions' })
    expect(store2.getSnapshot().graph.viewMode).toBe('mentions')
    store2.dispose()

    const legacyV1Storage = createMemoryStorageAdapter({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        data: {
          graph: { hideInactive: true, expandAll: true, pacing: 'realtime', speed: 4 },
          board: { follow: false },
          swarms: { s1: { activeTab: 'overview' } },
          swarmOrder: ['s1'],
        },
      }),
    })
    const fromLegacyV1 = createUiPreferencesStore({ storage: legacyV1Storage })
    expect(fromLegacyV1.getSnapshot()).toEqual({
      graph: {
        viewMode: 'mentions',
        hideInactive: true,
        expandAll: true,
        pacing: 'realtime',
        speed: 4,
      },
      board: { follow: false },
      stage: DEFAULT_STAGE_UI_PREFERENCES,
      swarms: { s1: { activeTab: 'overview' } },
      swarmOrder: ['s1'],
    })
    fromLegacyV1.dispose()

    const invalidModeStorage = createMemoryStorageAdapter({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        data: {
          graph: {
            viewMode: 'invalid-mode',
            hideInactive: true,
            expandAll: true,
            pacing: 'realtime',
            speed: 2,
          },
          board: { follow: false },
          swarms: {},
          swarmOrder: [],
        },
      }),
    })
    const fromInvalidMode = createUiPreferencesStore({ storage: invalidModeStorage })
    expect(fromInvalidMode.getSnapshot()).toEqual({
      graph: {
        viewMode: 'mentions',
        hideInactive: false,
        expandAll: false,
        pacing: 'even',
        speed: 1,
      },
      board: { follow: true },
      stage: DEFAULT_STAGE_UI_PREFERENCES,
      swarms: {},
      swarmOrder: [],
    })
    fromInvalidMode.dispose()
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
    store.dispose()

    const legacyStorage = createMemoryStorageAdapter({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        data: {
          graph: { hideInactive: false, expandAll: false, pacing: 'even', speed: 1 },
          board: { follow: true },
          swarms: {
            'swarm-1': {
              activeTab: 'graph',
              runPanelOverride: { phaseKey: 'finished', open: true },
            },
          },
          swarmOrder: ['swarm-1'],
        },
      }),
    })
    const fromLegacy = createUiPreferencesStore({ storage: legacyStorage })
    expect(fromLegacy.getSnapshot().swarms['swarm-1']).toEqual({ activeTab: 'graph' })
    fromLegacy.dispose()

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

  it('resolves ephemeral memory fallback across StrictMode mount and defined-to-undefined transitions', () => {
    const errorSpy = vi.spyOn(console, 'error')
    const explicitStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    explicitStore.setSwarmActiveTab('swarm-a', 'members')

    function StandaloneHarness({
      swarmId,
      storeProp,
    }: {
      readonly swarmId: string
      readonly storeProp?: UiPreferencesStore
    }) {
      const [prefs, store] = useResolvedUiPreferences(storeProp)
      const activeTab = prefs.swarms[swarmId]?.activeTab
      return (
        <button
          type="button"
          data-testid="standalone-tab"
          onClick={() => store.setSwarmActiveTab(swarmId, 'graph')}
        >
          {activeTab !== undefined ? `${swarmId}:${activeTab}` : `${swarmId}:default`}
        </button>
      )
    }

    const { rerender, unmount } = render(
      <StrictMode>
        <StandaloneHarness swarmId="swarm-a" storeProp={explicitStore} />
      </StrictMode>,
    )
    expect(screen.getByTestId('standalone-tab')).toHaveTextContent('swarm-a:members')

    rerender(
      <StrictMode>
        <StandaloneHarness swarmId="swarm-a" />
      </StrictMode>,
    )
    expect(errorSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('standalone-tab')).toHaveTextContent('swarm-a:default')

    act(() => {
      screen.getByTestId('standalone-tab').click()
    })
    expect(screen.getByTestId('standalone-tab')).toHaveTextContent('swarm-a:graph')
    expect(explicitStore.getSnapshot().swarms['swarm-a']?.activeTab).toBe('members')

    rerender(
      <StrictMode>
        <StandaloneHarness swarmId="swarm-b" />
      </StrictMode>,
    )
    expect(screen.getByTestId('standalone-tab')).toHaveTextContent('swarm-b:default')
    unmount()
    explicitStore.dispose()
  })

  it('persists stage preferences and clamped pipGeometry, hydrates legacy v1 without stage, and isolates ephemeral runtime from storage', () => {
    const storage = createMemoryStorageAdapter()
    const store1 = createUiPreferencesStore({ storage })
    expect(store1.getSnapshot().stage).toEqual({
      host: 'pip',
      pipGeometry: DEFAULT_PIP_GEOMETRY,
      autoOpenStage: true,
      liveFollow: true,
    })

    store1.setStagePrefs({ host: 'board-tab', autoOpenStage: false, liveFollow: false })
    const afterPrefs = store1.getSnapshot()
    store1.setStagePrefs({ host: 'board-tab', autoOpenStage: false, liveFollow: false })
    expect(store1.getSnapshot()).toBe(afterPrefs)

    store1.setStagePipGeometry({ width: 120, height: 900, offsetX: -45.6, offsetY: 18.2 })
    expect(store1.getSnapshot().stage.pipGeometry).toEqual({
      width: 260,
      height: 760,
      offsetX: -46,
      offsetY: 18,
    })
    store1.setStagePipGeometry({ width: 1200, height: 100, offsetX: -0.1, offsetY: 0 })
    expect(store1.getSnapshot().stage.pipGeometry).toEqual({
      width: 960,
      height: 204,
      offsetX: 0,
      offsetY: 0,
    })
    store1.dispose()

    const store2 = createUiPreferencesStore({ storage })
    expect(store2.getSnapshot().stage).toEqual({
      host: 'board-tab',
      pipGeometry: { width: 960, height: 204, offsetX: 0, offsetY: 0 },
      autoOpenStage: false,
      liveFollow: false,
    })
    store2.dispose()

    const legacyV1NoStage = createMemoryStorageAdapter({
      [UI_PREFS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        data: {
          graph: {
            viewMode: 'hive',
            hideInactive: false,
            expandAll: false,
            pacing: 'even',
            speed: 2,
          },
          board: { follow: true },
          swarms: {},
          swarmOrder: [],
        },
      }),
    })
    const fromLegacy = createUiPreferencesStore({ storage: legacyV1NoStage })
    expect(fromLegacy.getSnapshot().stage).toEqual(DEFAULT_STAGE_UI_PREFERENCES)
    fromLegacy.dispose()

    const isolatedStorage = createMemoryStorageAdapter()
    const runtimeStore = createUiPreferencesStore({ storage: isolatedStorage })
    function RuntimeHarness({ swarmId }: { readonly swarmId: string }) {
      const runtime = useStageSwarmRuntime(runtimeStore, swarmId)
      return (
        <div data-testid="runtime-harness">
          {`${String(runtime.open)}:${String(runtime.minimized)}:${runtime.selectedArtifactId ?? 'none'}`}
        </div>
      )
    }

    render(<RuntimeHarness swarmId="swarm-runtime" />)
    expect(screen.getByTestId('runtime-harness')).toHaveTextContent('false:false:none')
    const stableBefore = runtimeStore.getStageRuntime('swarm-runtime')
    expect(runtimeStore.getStageRuntime('swarm-runtime')).toBe(stableBefore)

    act(() => {
      runtimeStore.updateStageRuntime('swarm-runtime', (cur) => ({
        ...cur,
        playingArtifactId: 'art-1',
        lastTabRequestNonce: 9,
      }))
    })
    expect(isolatedStorage.getItem(UI_PREFS_STORAGE_KEY)).toBeNull()

    act(() => {
      runtimeStore.setSwarmStageHost('swarm-runtime', 'board-tab')
      runtimeStore.updateStageRuntime('swarm-runtime', (cur) => ({
        ...cur,
        open: true,
        minimized: true,
        selectedArtifactId: 'art-1',
      }))
    })
    expect(screen.getByTestId('runtime-harness')).toHaveTextContent('true:true:art-1')
    expect(isolatedStorage.getItem(UI_PREFS_STORAGE_KEY)).toBeTruthy()
    expect(runtimeStore.getSnapshot().stage.host).toBe('pip')
    expect(runtimeStore.getSnapshot().swarms['swarm-runtime']?.stageHost).toBe('board-tab')
    expect(runtimeStore.getStageRuntime('other-swarm').open).toBe(false)

    runtimeStore.dispose()

    const reloadedStore = createUiPreferencesStore({ storage: isolatedStorage })
    expect(reloadedStore.getSnapshot().swarms['swarm-runtime']).toEqual({
      stageHost: 'board-tab',
      stageOpen: true,
      stageMinimized: true,
      selectedArtifactId: 'art-1',
    })
    const reloadedStable = reloadedStore.getStageRuntime('swarm-runtime')
    expect(reloadedStore.getStageRuntime('swarm-runtime')).toBe(reloadedStable)
    expect(reloadedStable).toMatchObject({
      open: true,
      minimized: true,
      userClosed: false,
      selectedArtifactId: 'art-1',
      playingArtifactId: null,
      initialized: false,
    })

    act(() => {
      reloadedStore.updateStageRuntime('swarm-runtime', (cur) => ({
        ...cur,
        open: false,
        minimized: false,
        userClosed: true,
      }))
    })
    reloadedStore.dispose()

    const closedReloadStore = createUiPreferencesStore({ storage: isolatedStorage })
    expect(closedReloadStore.getStageRuntime('swarm-runtime')).toMatchObject({
      open: false,
      minimized: false,
      userClosed: true,
      selectedArtifactId: 'art-1',
    })
    act(() => {
      closedReloadStore.reset()
    })
    expect(closedReloadStore.getStageRuntime('swarm-runtime').open).toBe(false)
    closedReloadStore.dispose()
  })

  it('commits stage host, activeTab, and runtime in a single storage write and notifies stageRuntimeListeners on external storage changes', () => {
    const baseStorage = createMemoryStorageAdapter()
    const setItemSpy = vi.fn((key: string, value: string) => baseStorage.setItem(key, value))
    const trackedStorage: StorageAdapter = {
      getItem: (key) => baseStorage.getItem(key),
      setItem: setItemSpy,
      removeItem: (key) => baseStorage.removeItem(key),
      ...(baseStorage.subscribeExternalChange !== undefined
        ? {
            subscribeExternalChange: (key, listener) =>
              baseStorage.subscribeExternalChange!(key, listener),
          }
        : {}),
    }
    const store = createUiPreferencesStore({ storage: trackedStorage })

    function ExternalRuntimeHarness({ swarmId }: { readonly swarmId: string }) {
      const runtime = useStageSwarmRuntime(store, swarmId)
      return (
        <div data-testid="external-stage-runtime">
          {`${String(runtime.open)}:${String(runtime.minimized)}:${runtime.selectedArtifactId ?? 'none'}`}
        </div>
      )
    }

    render(<ExternalRuntimeHarness swarmId="swarm-atomic" />)
    expect(screen.getByTestId('external-stage-runtime')).toHaveTextContent('false:false:none')

    setItemSpy.mockClear()
    act(() => {
      store.commitStageTransition({
        swarmId: 'swarm-atomic',
        host: 'board-tab',
        activeTab: 'stage',
        runtimeUpdater: (cur) => ({
          ...cur,
          open: true,
          minimized: false,
          userClosed: false,
          priorBoardTab: 'board',
          selectedArtifactId: 'art-1',
        }),
      })
    })
    expect(setItemSpy).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot().swarms['swarm-atomic']).toEqual({
      stageHost: 'board-tab',
      activeTab: 'stage',
      stageOpen: true,
      selectedArtifactId: 'art-1',
    })
    expect(screen.getByTestId('external-stage-runtime')).toHaveTextContent('true:false:art-1')

    act(() => {
      baseStorage.simulateExternalSet(
        UI_PREFS_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          data: {
            graph: { hideInactive: false, expandAll: false, pacing: 'even', speed: 1 },
            board: { follow: true },
            swarms: {
              'swarm-atomic': {
                stageHost: 'pip',
                activeTab: 'overview',
                stageOpen: true,
                stageMinimized: true,
                selectedArtifactId: 'art-ext',
              },
            },
            swarmOrder: ['swarm-atomic'],
          },
        }),
      )
    })
    expect(screen.getByTestId('external-stage-runtime')).toHaveTextContent('true:true:art-ext')
    expect(store.getStageRuntime('swarm-atomic').priorBoardTab).toBe('board')

    act(() => {
      baseStorage.simulateExternalSet(UI_PREFS_STORAGE_KEY, null)
    })
    expect(screen.getByTestId('external-stage-runtime')).toHaveTextContent('false:false:none')
    store.dispose()
  })
})
