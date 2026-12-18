import { z } from 'zod'
import type { SwarmBoardViewTab } from '@client/state/board-sync'

export type StageHostMode = 'pip' | 'board-tab'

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
  readonly initialized: boolean
}

export const MIN_PIP_WIDTH = 260
export const MAX_PIP_WIDTH = 660
export const MIN_PIP_HEIGHT = 204
export const MAX_PIP_HEIGHT = 500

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
    initialized: false,
  }
}
