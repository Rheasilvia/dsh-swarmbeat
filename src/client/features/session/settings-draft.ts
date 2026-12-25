import {
  SWARM_MAX_LIVE_WORKERS_MAX,
  SWARM_MAX_LIVE_WORKERS_MIN,
  SWARM_PLUGIN_CONFIG_DEFAULTS,
  SWARM_PROMPT_VARIANTS,
  SWARM_WORKSPACE_MODES,
  type SwarmPromptVariant,
  type SwarmWorkspaceMode,
} from '@shared'

export interface SwarmSettingsValues {
  readonly enabled: boolean
  readonly dataDir: string
  readonly maxLiveWorkers: number
  readonly defaultWorkspaceMode: SwarmWorkspaceMode
  readonly channels: boolean
  readonly variant: SwarmPromptVariant
  readonly executorProvider: string
  readonly executorModel: string
  readonly executorEffort: string
}

export type SwarmSettingsFieldKey = keyof SwarmSettingsValues

export const SWARM_SETTINGS_FIELDS: readonly SwarmSettingsFieldKey[] = [
  'enabled',
  'maxLiveWorkers',
  'defaultWorkspaceMode',
  'executorProvider',
  'executorModel',
  'executorEffort',
  'dataDir',
  'channels',
  'variant',
] as const

export const DEFAULT_SWARM_SETTINGS_VALUES: SwarmSettingsValues = SWARM_PLUGIN_CONFIG_DEFAULTS

export type SwarmSettingsFormStatus = 'loading' | 'ready' | 'unavailable'

export interface SwarmSettingsFormSnapshot {
  readonly status: SwarmSettingsFormStatus
  readonly value: SwarmSettingsValues | undefined
  readonly base: SwarmSettingsValues | undefined
  readonly user: Partial<SwarmSettingsValues> | undefined
  readonly revision: number | undefined
  readonly writable: boolean
}

export const UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT: SwarmSettingsFormSnapshot = {
  status: 'unavailable',
  value: undefined,
  base: undefined,
  user: undefined,
  revision: undefined,
  writable: false,
}

export type SwarmSettingsMutationOp =
  | {
      readonly op: 'set'
      readonly path: readonly [SwarmSettingsFieldKey]
      readonly value: boolean | number | string
    }
  | {
      readonly op: 'unset'
      readonly path: readonly [SwarmSettingsFieldKey]
    }

export interface SwarmSettingsDraft {
  readonly enabled: boolean
  readonly dataDir: string
  readonly maxLiveWorkersInput: string
  readonly defaultWorkspaceMode: SwarmWorkspaceMode
  readonly channels: boolean
  readonly variant: SwarmPromptVariant
  readonly executorProvider: string
  readonly executorModel: string
  readonly executorEffort: string
}

export interface SwarmSettingsValidationErrors {
  readonly dataDir: boolean
  readonly maxLiveWorkers: boolean
  readonly executorPair: boolean
  readonly valid: boolean
}

const WORKSPACE_MODE_SET = new Set<string>(SWARM_WORKSPACE_MODES)
const PROMPT_VARIANT_SET = new Set<string>(SWARM_PROMPT_VARIANTS)

export function isSwarmWorkspaceMode(value: unknown): value is SwarmWorkspaceMode {
  return typeof value === 'string' && WORKSPACE_MODE_SET.has(value)
}

export function isSwarmPromptVariant(value: unknown): value is SwarmPromptVariant {
  return typeof value === 'string' && PROMPT_VARIANT_SET.has(value)
}

export function isValidMaxLiveWorkersNumber(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= SWARM_MAX_LIVE_WORKERS_MIN &&
    value <= SWARM_MAX_LIVE_WORKERS_MAX
  )
}

type MutableSwarmSettingsValues = {
  -readonly [K in SwarmSettingsFieldKey]: SwarmSettingsValues[K]
}

export function assignSwarmSettingsField(
  target: Partial<MutableSwarmSettingsValues>,
  key: SwarmSettingsFieldKey,
  value: unknown,
): boolean {
  switch (key) {
    case 'enabled':
    case 'channels': {
      if (typeof value !== 'boolean') return false
      target[key] = value
      return true
    }
    case 'dataDir':
    case 'executorProvider':
    case 'executorModel':
    case 'executorEffort': {
      if (typeof value !== 'string') return false
      target[key] = value
      return true
    }
    case 'maxLiveWorkers': {
      if (!isValidMaxLiveWorkersNumber(value)) return false
      target[key] = value
      return true
    }
    case 'defaultWorkspaceMode': {
      if (!isSwarmWorkspaceMode(value)) return false
      target[key] = value
      return true
    }
    case 'variant': {
      if (!isSwarmPromptVariant(value)) return false
      target[key] = value
      return true
    }
  }
}

export function normalizeSwarmSettingsValues(
  raw: Readonly<Record<string, unknown>>,
): SwarmSettingsValues {
  const result: MutableSwarmSettingsValues = { ...DEFAULT_SWARM_SETTINGS_VALUES }
  for (const key of SWARM_SETTINGS_FIELDS) {
    assignSwarmSettingsField(result, key, raw[key])
  }
  return result
}

export function extractUserOverrides(
  raw: Readonly<Record<string, unknown>>,
): Partial<SwarmSettingsValues> {
  const result: Partial<MutableSwarmSettingsValues> = {}
  for (const key of SWARM_SETTINGS_FIELDS) {
    if (Object.hasOwn(raw, key)) {
      assignSwarmSettingsField(result, key, raw[key])
    }
  }
  return result
}

export function createDraftFromValues(
  values: SwarmSettingsValues = DEFAULT_SWARM_SETTINGS_VALUES,
): SwarmSettingsDraft {
  const { maxLiveWorkers, ...rest } = values
  return { ...rest, maxLiveWorkersInput: String(maxLiveWorkers) }
}

export function parseMaxLiveWorkersInput(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/u.test(trimmed)) return null
  const parsed = Number(trimmed)
  return isValidMaxLiveWorkersNumber(parsed) ? parsed : null
}

export function validateSettingsDraft(draft: SwarmSettingsDraft): SwarmSettingsValidationErrors {
  const dataDirInvalid = draft.dataDir.trim().length === 0
  const maxLiveWorkersInvalid = parseMaxLiveWorkersInput(draft.maxLiveWorkersInput) === null
  const executorPairInvalid =
    draft.executorProvider.trim().length > 0 !== draft.executorModel.trim().length > 0
  return {
    dataDir: dataDirInvalid,
    maxLiveWorkers: maxLiveWorkersInvalid,
    executorPair: executorPairInvalid,
    valid: !dataDirInvalid && !maxLiveWorkersInvalid && !executorPairInvalid,
  }
}

export function resolveDraftSettingsValues(draft: SwarmSettingsDraft): SwarmSettingsValues | null {
  const parsedMax = parseMaxLiveWorkersInput(draft.maxLiveWorkersInput)
  const trimmedDataDir = draft.dataDir.trim()
  const executorProvider = draft.executorProvider.trim()
  const executorModel = draft.executorModel.trim()
  const executorEffort = draft.executorEffort.trim()
  if (
    parsedMax === null ||
    trimmedDataDir.length === 0 ||
    executorProvider.length > 0 !== executorModel.length > 0
  ) {
    return null
  }
  return {
    enabled: draft.enabled,
    dataDir: trimmedDataDir,
    maxLiveWorkers: parsedMax,
    defaultWorkspaceMode: draft.defaultWorkspaceMode,
    channels: draft.channels,
    variant: draft.variant,
    executorProvider,
    executorModel,
    executorEffort,
  }
}

export function resolveBaseSettingsValues(
  snapshot: SwarmSettingsFormSnapshot,
): SwarmSettingsValues {
  return snapshot.base === undefined
    ? DEFAULT_SWARM_SETTINGS_VALUES
    : normalizeSwarmSettingsValues({ ...snapshot.base })
}

export function hasUserOverride(
  user: Partial<SwarmSettingsValues> | undefined,
  key: SwarmSettingsFieldKey,
): boolean {
  return user !== undefined && Object.hasOwn(user, key) && user[key] !== undefined
}

export function hasAnyUserOverride(user: Partial<SwarmSettingsValues> | undefined): boolean {
  if (user === undefined) return false
  return SWARM_SETTINGS_FIELDS.some((key) => hasUserOverride(user, key))
}

export function draftMatchesBase(draft: SwarmSettingsDraft, base: SwarmSettingsValues): boolean {
  const resolved = resolveDraftSettingsValues(draft)
  if (resolved === null) return false
  return SWARM_SETTINGS_FIELDS.every((key) => resolved[key] === base[key])
}

export function buildSettingsMutationOps(
  draft: SwarmSettingsDraft,
  snapshot: SwarmSettingsFormSnapshot,
  pendingReset = false,
): readonly SwarmSettingsMutationOp[] {
  if (snapshot.status !== 'ready' || snapshot.value === undefined) return []
  const resolved = resolveDraftSettingsValues(draft)
  if (resolved === null) return []
  const current = snapshot.value
  const base = resolveBaseSettingsValues(snapshot)
  const user = snapshot.user
  const ops: SwarmSettingsMutationOp[] = []
  for (const key of SWARM_SETTINGS_FIELDS) {
    const nextValue = resolved[key]
    if (nextValue === base[key] && hasUserOverride(user, key)) {
      if (nextValue !== current[key] || pendingReset) {
        ops.push({ op: 'unset', path: [key] })
      }
      continue
    }
    if (nextValue !== current[key]) {
      ops.push({ op: 'set', path: [key], value: nextValue })
    }
  }
  return ops
}
