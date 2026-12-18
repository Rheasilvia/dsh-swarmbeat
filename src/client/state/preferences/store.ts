import { z } from 'zod'
import { SWARM_BOARD_VIEW_TABS, type SwarmBoardViewTab } from '@client/state/board-sync'
import {
  clampStagePipGeometry,
  createDefaultStageRuntime,
  DEFAULT_STAGE_UI_PREFERENCES,
  isSameStageUiPreferences,
  StageUiPreferencesSchema,
  type StageHostMode,
  type StagePipGeometry,
  type StageSwarmRuntime,
  type StageUiPreferences,
} from './stage.ts'
import {
  createVersionedStorageStore,
  type StorageAdapter,
  type VersionedStorageStore,
} from './versioned-storage.ts'

export type GraphPacingMode = 'even' | 'realtime'
export type GraphReplaySpeed = 0.5 | 1 | 2 | 4
export type GraphViewMode = 'mentions' | 'hive'

export const UI_PREFS_STORAGE_KEY = 'dsh-agy-swarm:ui-prefs:v1'
export const UI_PREFS_VERSION = 1
export const UI_PREFS_MAX_SWARMS = 16

export interface SwarmUiPreference {
  readonly activeTab?: SwarmBoardViewTab
}

export interface GraphUiPreferences {
  readonly viewMode: GraphViewMode
  readonly hideInactive: boolean
  readonly expandAll: boolean
  readonly pacing: GraphPacingMode
  readonly speed: GraphReplaySpeed
}

export interface BoardUiPreferences {
  readonly follow: boolean
}

export interface UiPreferences {
  readonly graph: GraphUiPreferences
  readonly board: BoardUiPreferences
  readonly stage: StageUiPreferences
  readonly swarms: Readonly<Record<string, SwarmUiPreference>>
  readonly swarmOrder: readonly string[]
}

export interface UiPreferencesStoreOptions {
  readonly storage?: StorageAdapter
  readonly maxSwarms?: number
  readonly migrate?: (rawVersion: number, rawData: unknown) => UiPreferences | null
}

export interface UiPreferencesStore {
  getSnapshot(): UiPreferences
  subscribe(listener: () => void): () => void
  setGraphPrefs(patch: Partial<GraphUiPreferences>): void
  setBoardFollow(follow: boolean): void
  setStagePrefs(patch: Partial<StageUiPreferences>): void
  setStagePipGeometry(geometry: Partial<StagePipGeometry>): void
  setSwarmActiveTab(swarmId: string, tab: SwarmBoardViewTab): void
  getStageRuntime(swarmId: string): StageSwarmRuntime
  updateStageRuntime(
    swarmId: string,
    updater: (current: StageSwarmRuntime) => StageSwarmRuntime,
  ): void
  subscribeStageRuntime(listener: () => void): () => void
  reset(): void
  dispose(): void
}

const SwarmBoardViewTabSchema = z.enum(SWARM_BOARD_VIEW_TABS)

const SwarmUiPreferenceSchema: z.ZodType<SwarmUiPreference> = z
  .object({
    activeTab: SwarmBoardViewTabSchema.optional(),
  })
  .transform((value) => ({
    ...(value.activeTab !== undefined ? { activeTab: value.activeTab } : {}),
  }))

const GraphReplaySpeedSchema: z.ZodType<GraphReplaySpeed> = z.union([
  z.literal(0.5),
  z.literal(1),
  z.literal(2),
  z.literal(4),
])

const GraphViewModeSchema: z.ZodType<GraphViewMode, unknown> = z
  .enum(['mentions', 'hive'])
  .optional()
  .transform((value) => value ?? 'mentions')

const GraphUiPreferencesSchema: z.ZodType<GraphUiPreferences, unknown> = z.object({
  viewMode: GraphViewModeSchema,
  hideInactive: z.boolean(),
  expandAll: z.boolean(),
  pacing: z.enum(['even', 'realtime']),
  speed: GraphReplaySpeedSchema,
})

const BoardUiPreferencesSchema: z.ZodType<BoardUiPreferences> = z.object({
  follow: z.boolean(),
})

function normalizeSwarmOrderAndTrim(value: UiPreferences, maxSwarms: number): UiPreferences {
  const nextSwarms: Record<string, SwarmUiPreference> = {}
  const nextOrder: string[] = []
  for (const id of value.swarmOrder) {
    const entry = Object.hasOwn(value.swarms, id) ? value.swarms[id] : undefined
    if (entry !== undefined && !Object.hasOwn(nextSwarms, id)) {
      nextSwarms[id] = entry
      nextOrder.push(id)
    }
  }
  for (const [id, entry] of Object.entries(value.swarms)) {
    if (!Object.hasOwn(nextSwarms, id)) {
      nextSwarms[id] = entry
      nextOrder.push(id)
    }
  }
  while (nextOrder.length > maxSwarms) {
    const oldest = nextOrder.shift()
    if (oldest !== undefined) {
      delete nextSwarms[oldest]
    }
  }
  return {
    ...value,
    swarms: nextSwarms,
    swarmOrder: nextOrder,
  }
}

export function createUiPreferencesStoreSchema(
  maxSwarms = UI_PREFS_MAX_SWARMS,
): z.ZodType<UiPreferences, unknown> {
  return z
    .object({
      graph: GraphUiPreferencesSchema,
      board: BoardUiPreferencesSchema,
      stage: StageUiPreferencesSchema,
      swarms: z.record(z.string(), SwarmUiPreferenceSchema),
      swarmOrder: z.array(z.string()),
    })
    .transform((value) => normalizeSwarmOrderAndTrim(value, maxSwarms))
}

export const UiPreferencesSchema: z.ZodType<UiPreferences, unknown> =
  createUiPreferencesStoreSchema()

export function createDefaultUiPreferences(): UiPreferences {
  return {
    graph: {
      viewMode: 'mentions',
      hideInactive: false,
      expandAll: false,
      pacing: 'even',
      speed: 1,
    },
    board: {
      follow: true,
    },
    stage: DEFAULT_STAGE_UI_PREFERENCES,
    swarms: {},
    swarmOrder: [],
  }
}

function upsertSwarmPreference(
  prev: UiPreferences,
  swarmId: string,
  updater: (current: SwarmUiPreference) => SwarmUiPreference,
  maxSwarms: number,
): UiPreferences {
  if (swarmId.length === 0) return prev
  const existing = Object.hasOwn(prev.swarms, swarmId) ? (prev.swarms[swarmId] ?? {}) : {}
  const updated = updater(existing)
  const nextSwarms: Record<string, SwarmUiPreference> = { ...prev.swarms }
  const hasAnyField = updated.activeTab !== undefined
  if (hasAnyField) {
    nextSwarms[swarmId] = updated
  } else {
    delete nextSwarms[swarmId]
  }
  const nextOrder = prev.swarmOrder.filter((id) => id !== swarmId && Object.hasOwn(nextSwarms, id))
  if (hasAnyField) {
    nextOrder.push(swarmId)
  }
  while (nextOrder.length > maxSwarms) {
    const oldest = nextOrder.shift()
    if (oldest !== undefined) {
      delete nextSwarms[oldest]
    }
  }
  return {
    ...prev,
    swarms: nextSwarms,
    swarmOrder: nextOrder,
  }
}

const DEFAULT_STAGE_RUNTIME_LIVE: StageSwarmRuntime = Object.freeze(createDefaultStageRuntime(true))
const DEFAULT_STAGE_RUNTIME_PAUSED: StageSwarmRuntime = Object.freeze(
  createDefaultStageRuntime(false),
)
const MAX_STAGE_RUNTIMES = 64

export function createUiPreferencesStore(
  options: UiPreferencesStoreOptions = {},
): UiPreferencesStore {
  const maxSwarms = Math.max(1, Math.trunc(options.maxSwarms ?? UI_PREFS_MAX_SWARMS))
  const backing: VersionedStorageStore<UiPreferences> = createVersionedStorageStore({
    key: UI_PREFS_STORAGE_KEY,
    version: UI_PREFS_VERSION,
    schema: createUiPreferencesStoreSchema(maxSwarms),
    defaults: createDefaultUiPreferences,
    ...(options.storage !== undefined ? { storage: options.storage } : {}),
    ...(options.migrate !== undefined ? { migrate: options.migrate } : {}),
  })

  const stageRuntimes = new Map<string, StageSwarmRuntime>()
  const stageRuntimeListeners = new Set<() => void>()
  let disposed = false

  function emitStageRuntime(): void {
    for (const listener of [...stageRuntimeListeners]) {
      listener()
    }
  }

  function defaultRuntime(): StageSwarmRuntime {
    return backing.getSnapshot().stage.liveFollow
      ? DEFAULT_STAGE_RUNTIME_LIVE
      : DEFAULT_STAGE_RUNTIME_PAUSED
  }

  function readStageRuntime(swarmId: string): StageSwarmRuntime {
    if (swarmId.length === 0) return defaultRuntime()
    return stageRuntimes.get(swarmId) ?? defaultRuntime()
  }

  function evictStageRuntimeIfNeeded(protectedSwarmId: string): void {
    if (stageRuntimes.size <= MAX_STAGE_RUNTIMES) return
    let candidate: string | null = null
    for (const [id, entry] of stageRuntimes) {
      if (id === protectedSwarmId) continue
      if (!entry.open) {
        stageRuntimes.delete(id)
        return
      }
      candidate ??= id
    }
    if (candidate !== null) stageRuntimes.delete(candidate)
  }

  function applyStageUpdate(
    host: StageHostMode | undefined,
    pipPatch: Partial<StagePipGeometry> | undefined,
    autoOpenStage: boolean | undefined,
    liveFollow: boolean | undefined,
  ): void {
    let liveFollowChanged = false
    backing.update((prev) => {
      const nextStage: StageUiPreferences = {
        host: host ?? prev.stage.host,
        pipGeometry:
          pipPatch !== undefined
            ? clampStagePipGeometry(pipPatch, prev.stage.pipGeometry)
            : prev.stage.pipGeometry,
        autoOpenStage: autoOpenStage ?? prev.stage.autoOpenStage,
        liveFollow: liveFollow ?? prev.stage.liveFollow,
      }
      if (isSameStageUiPreferences(nextStage, prev.stage)) return prev
      liveFollowChanged = nextStage.liveFollow !== prev.stage.liveFollow
      return { ...prev, stage: nextStage }
    })
    if (liveFollowChanged) emitStageRuntime()
  }

  return {
    getSnapshot() {
      return backing.getSnapshot()
    },
    subscribe(listener) {
      return backing.subscribe(listener)
    },
    setGraphPrefs(patch) {
      backing.update((prev) => {
        const nextGraph: GraphUiPreferences = {
          viewMode: patch.viewMode ?? prev.graph.viewMode,
          hideInactive: patch.hideInactive ?? prev.graph.hideInactive,
          expandAll: patch.expandAll ?? prev.graph.expandAll,
          pacing: patch.pacing ?? prev.graph.pacing,
          speed: patch.speed ?? prev.graph.speed,
        }
        if (
          nextGraph.viewMode === prev.graph.viewMode &&
          nextGraph.hideInactive === prev.graph.hideInactive &&
          nextGraph.expandAll === prev.graph.expandAll &&
          nextGraph.pacing === prev.graph.pacing &&
          nextGraph.speed === prev.graph.speed
        ) {
          return prev
        }
        return { ...prev, graph: nextGraph }
      })
    },
    setBoardFollow(follow) {
      backing.update((prev) =>
        prev.board.follow === follow ? prev : { ...prev, board: { follow } },
      )
    },
    setStagePrefs(patch) {
      applyStageUpdate(patch.host, patch.pipGeometry, patch.autoOpenStage, patch.liveFollow)
    },
    setStagePipGeometry(geometry) {
      applyStageUpdate(undefined, geometry, undefined, undefined)
    },
    setSwarmActiveTab(swarmId, tab) {
      backing.update((prev) =>
        upsertSwarmPreference(
          prev,
          swarmId,
          (entry) => ({
            ...entry,
            activeTab: tab,
          }),
          maxSwarms,
        ),
      )
    },
    getStageRuntime(swarmId) {
      return readStageRuntime(swarmId)
    },
    updateStageRuntime(swarmId, updater) {
      if (disposed || swarmId.length === 0) return
      const current = readStageRuntime(swarmId)
      const next = updater(current)
      if (Object.is(next, current)) return
      stageRuntimes.delete(swarmId)
      stageRuntimes.set(swarmId, next)
      evictStageRuntimeIfNeeded(swarmId)
      emitStageRuntime()
    },
    subscribeStageRuntime(listener) {
      if (disposed) {
        disposed = false
      }
      stageRuntimeListeners.add(listener)
      return () => {
        stageRuntimeListeners.delete(listener)
      }
    },
    reset() {
      backing.reset()
      if (stageRuntimes.size > 0) {
        stageRuntimes.clear()
        emitStageRuntime()
      }
    },
    dispose() {
      disposed = true
      backing.dispose()
      stageRuntimes.clear()
      stageRuntimeListeners.clear()
    },
  }
}
