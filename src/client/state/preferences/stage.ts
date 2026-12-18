import { z } from 'zod'
import { SWARM_BOARD_VIEW_TABS, type SwarmBoardViewTab } from '@client/state/board-sync'

export type StageHostMode = 'pip' | 'board-tab'

export interface SwarmUiPreference {
  readonly activeTab?: SwarmBoardViewTab
  readonly stageHost?: StageHostMode
  readonly stageOpen?: boolean
  readonly stageMinimized?: boolean
  readonly stageUserClosed?: boolean
  readonly selectedArtifactId?: string
}

export interface StagePipGeometry {
  readonly width: number
  readonly height: number
  readonly offsetX: number
  readonly offsetY: number
}

export interface StageUiPreferences {
  readonly host: StageHostMode
  readonly pipGeometry: StagePipGeometry
  readonly autoOpenStage: boolean
  readonly liveFollow: boolean
}

export interface StageSwarmRuntime {
  readonly open: boolean
  readonly minimized: boolean
  readonly userClosed: boolean
  readonly priorBoardTab: SwarmBoardViewTab
  readonly followLive: boolean
  readonly selectedArtifactId: string | null
  readonly playingArtifactId: string | null
  readonly unreadArtifactIds: ReadonlySet<string>
  readonly knownSignatures: ReadonlyMap<string, string>
  readonly lastTabRequestNonce: number | null
  readonly lastArtifactFocusNonce: number | null
  readonly initialized: boolean
}

export const MIN_PIP_WIDTH = 260
export const MAX_PIP_WIDTH = 960
export const MIN_PIP_HEIGHT = 204
export const MAX_PIP_HEIGHT = 760

export const DEFAULT_PIP_GEOMETRY: StagePipGeometry = Object.freeze({
  width: 380,
  height: 286,
  offsetX: 0,
  offsetY: 0,
})

export const DEFAULT_STAGE_UI_PREFERENCES: StageUiPreferences = Object.freeze({
  host: 'pip',
  pipGeometry: DEFAULT_PIP_GEOMETRY,
  autoOpenStage: true,
  liveFollow: true,
})

function normalizeInt(
  value: number | undefined,
  fallback: number,
  min?: number,
  max?: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  let rounded = Math.round(value)
  if (min !== undefined && max !== undefined) {
    rounded = Math.min(max, Math.max(min, rounded))
  }
  return rounded === 0 ? 0 : rounded
}

export type StagePipGeometryInput = {
  readonly [K in keyof StagePipGeometry]?: StagePipGeometry[K] | undefined
}

export function clampStagePipGeometry(
  input: StagePipGeometryInput,
  fallback: StagePipGeometry = DEFAULT_PIP_GEOMETRY,
): StagePipGeometry {
  return {
    width: normalizeInt(input.width, fallback.width, MIN_PIP_WIDTH, MAX_PIP_WIDTH),
    height: normalizeInt(input.height, fallback.height, MIN_PIP_HEIGHT, MAX_PIP_HEIGHT),
    offsetX: normalizeInt(input.offsetX, fallback.offsetX),
    offsetY: normalizeInt(input.offsetY, fallback.offsetY),
  }
}

export function isSameStageUiPreferences(
  left: StageUiPreferences,
  right: StageUiPreferences,
): boolean {
  const lp = left.pipGeometry
  const rp = right.pipGeometry
  return (
    left.host === right.host &&
    left.autoOpenStage === right.autoOpenStage &&
    left.liveFollow === right.liveFollow &&
    lp.width === rp.width &&
    lp.height === rp.height &&
    lp.offsetX === rp.offsetX &&
    lp.offsetY === rp.offsetY
  )
}

const StagePipGeometrySchema: z.ZodType<StagePipGeometry, unknown> = z
  .object({
    width: z.number().optional(),
    height: z.number().optional(),
    offsetX: z.number().optional(),
    offsetY: z.number().optional(),
  })
  .optional()
  .transform((value) => clampStagePipGeometry(value ?? DEFAULT_PIP_GEOMETRY))

export const StageUiPreferencesSchema: z.ZodType<StageUiPreferences, unknown> = z
  .object({
    host: z.enum(['pip', 'board-tab']).optional().default('pip'),
    pipGeometry: StagePipGeometrySchema,
    autoOpenStage: z.boolean().optional().default(true),
    liveFollow: z.boolean().optional().default(true),
  })
  .optional()
  .transform((value) => value ?? DEFAULT_STAGE_UI_PREFERENCES)

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()
const EMPTY_SIGNATURE_MAP: ReadonlyMap<string, string> = new Map()

export function createDefaultStageRuntime(followLive = true): StageSwarmRuntime {
  return {
    open: false,
    minimized: false,
    userClosed: false,
    priorBoardTab: 'overview',
    followLive,
    selectedArtifactId: null,
    playingArtifactId: null,
    unreadArtifactIds: EMPTY_STRING_SET,
    knownSignatures: EMPTY_SIGNATURE_MAP,
    lastTabRequestNonce: null,
    lastArtifactFocusNonce: null,
    initialized: false,
  }
}

const SwarmBoardViewTabSchema = z.enum(SWARM_BOARD_VIEW_TABS)
const StageHostModeSchema = z.enum(['pip', 'board-tab'])

export const SwarmUiPreferenceSchema: z.ZodType<SwarmUiPreference> = z
  .object({
    activeTab: SwarmBoardViewTabSchema.optional(),
    stageHost: StageHostModeSchema.optional(),
    stageOpen: z.boolean().optional(),
    stageMinimized: z.boolean().optional(),
    stageUserClosed: z.boolean().optional(),
    selectedArtifactId: z.string().min(1).optional(),
  })
  .transform((value) => ({
    ...(value.activeTab !== undefined ? { activeTab: value.activeTab } : {}),
    ...(value.stageHost !== undefined ? { stageHost: value.stageHost } : {}),
    ...(value.stageOpen === true ? { stageOpen: true } : {}),
    ...(value.stageMinimized === true ? { stageMinimized: true } : {}),
    ...(value.stageUserClosed === true ? { stageUserClosed: true } : {}),
    ...(value.selectedArtifactId !== undefined
      ? { selectedArtifactId: value.selectedArtifactId }
      : {}),
  }))

export function resolveStageHost(
  prefs: {
    readonly stage: StageUiPreferences
    readonly swarms: Readonly<Record<string, SwarmUiPreference>>
  },
  swarmId: string | null | undefined,
): StageHostMode {
  if (typeof swarmId === 'string' && swarmId.length > 0 && Object.hasOwn(prefs.swarms, swarmId)) {
    const perSwarmHost = prefs.swarms[swarmId]?.stageHost
    if (perSwarmHost !== undefined) return perSwarmHost
  }
  return prefs.stage.host
}

export function hasPersistedSwarmFields(entry: SwarmUiPreference): boolean {
  return (
    entry.activeTab !== undefined ||
    entry.stageHost !== undefined ||
    entry.stageOpen === true ||
    entry.stageMinimized === true ||
    entry.stageUserClosed === true ||
    entry.selectedArtifactId !== undefined
  )
}

export function hasPersistedStageRuntime(entry: SwarmUiPreference | undefined): boolean {
  if (entry === undefined) return false
  return (
    entry.stageOpen === true ||
    entry.stageMinimized === true ||
    entry.stageUserClosed === true ||
    entry.selectedArtifactId !== undefined
  )
}

export function hydrateStageRuntime(
  entry: SwarmUiPreference,
  followLive: boolean,
): StageSwarmRuntime {
  const base = createDefaultStageRuntime(followLive)
  return {
    ...base,
    open: entry.stageOpen === true,
    minimized: entry.stageMinimized === true,
    userClosed: entry.stageUserClosed === true,
    selectedArtifactId: entry.selectedArtifactId ?? null,
  }
}

export function mergeStageRuntimeToSwarmPref(
  entry: SwarmUiPreference,
  runtime: StageSwarmRuntime,
): SwarmUiPreference {
  return {
    ...(entry.activeTab !== undefined ? { activeTab: entry.activeTab } : {}),
    ...(entry.stageHost !== undefined ? { stageHost: entry.stageHost } : {}),
    ...(runtime.open ? { stageOpen: true } : {}),
    ...(runtime.minimized ? { stageMinimized: true } : {}),
    ...(runtime.userClosed ? { stageUserClosed: true } : {}),
    ...(runtime.selectedArtifactId !== null
      ? { selectedArtifactId: runtime.selectedArtifactId }
      : {}),
  }
}

export function normalizeSwarmOrderAndTrim<
  T extends {
    readonly swarms: Readonly<Record<string, SwarmUiPreference>>
    readonly swarmOrder: readonly string[]
  },
>(value: T, maxSwarms: number): T {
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

function isSameSwarmUiPreference(left: SwarmUiPreference, right: SwarmUiPreference): boolean {
  return (
    left.activeTab === right.activeTab &&
    left.stageHost === right.stageHost &&
    left.stageOpen === right.stageOpen &&
    left.stageMinimized === right.stageMinimized &&
    left.stageUserClosed === right.stageUserClosed &&
    left.selectedArtifactId === right.selectedArtifactId
  )
}

export function applyExternalStageRuntime(
  runtime: StageSwarmRuntime,
  saved: SwarmUiPreference | undefined,
  liveFollow: boolean,
): StageSwarmRuntime {
  const hydrated = hydrateStageRuntime(saved ?? {}, liveFollow)
  return {
    ...runtime,
    open: hydrated.open,
    minimized: hydrated.minimized,
    userClosed: hydrated.userClosed,
    selectedArtifactId: hydrated.selectedArtifactId,
    ...(!runtime.initialized ? { followLive: liveFollow } : {}),
  }
}

export function upsertSwarmPreference<
  T extends {
    readonly swarms: Readonly<Record<string, SwarmUiPreference>>
    readonly swarmOrder: readonly string[]
  },
>(
  prev: T,
  swarmId: string,
  updater: (current: SwarmUiPreference) => SwarmUiPreference,
  maxSwarms: number,
): T {
  if (swarmId.length === 0) return prev
  const hasExisting = Object.hasOwn(prev.swarms, swarmId)
  const existing = hasExisting ? (prev.swarms[swarmId] ?? {}) : {}
  const updated = updater(existing)
  if (hasExisting && isSameSwarmUiPreference(existing, updated)) {
    return prev
  }
  const nextSwarms: Record<string, SwarmUiPreference> = { ...prev.swarms }
  const hasAnyField = hasPersistedSwarmFields(updated)
  if (!hasAnyField && !hasExisting) {
    return prev
  }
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
