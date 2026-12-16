import {
  SWARM_MAX_LIVE_WORKERS_DEFAULT,
  SWARM_MAX_LIVE_WORKERS_MAX,
  SWARM_MAX_LIVE_WORKERS_MIN,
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
}

export type SwarmSettingsFieldKey = keyof SwarmSettingsValues

export const SWARM_SETTINGS_FIELDS: readonly SwarmSettingsFieldKey[] = [
  'enabled',
  'maxLiveWorkers',
  'defaultWorkspaceMode',
  'dataDir',
  'channels',
  'variant',
] as const

export const DEFAULT_SWARM_SETTINGS_VALUES: SwarmSettingsValues = {
  enabled: true,
  dataDir: '.swarm-data',
  maxLiveWorkers: SWARM_MAX_LIVE_WORKERS_DEFAULT,
  defaultWorkspaceMode: 'inherit',
  channels: true,
  variant: 'base',
}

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
}

export interface SwarmSettingsValidationErrors {
  readonly dataDir: boolean
  readonly maxLiveWorkers: boolean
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

export function normalizeSwarmSettingsValues(
  raw: Readonly<Record<string, unknown>>,
): SwarmSettingsValues {
  return {
    enabled:
      typeof raw['enabled'] === 'boolean' ? raw['enabled'] : DEFAULT_SWARM_SETTINGS_VALUES.enabled,
    dataDir:
      typeof raw['dataDir'] === 'string' ? raw['dataDir'] : DEFAULT_SWARM_SETTINGS_VALUES.dataDir,
    maxLiveWorkers: isValidMaxLiveWorkersNumber(raw['maxLiveWorkers'])
      ? raw['maxLiveWorkers']
      : DEFAULT_SWARM_SETTINGS_VALUES.maxLiveWorkers,
    defaultWorkspaceMode: isSwarmWorkspaceMode(raw['defaultWorkspaceMode'])
      ? raw['defaultWorkspaceMode']
      : DEFAULT_SWARM_SETTINGS_VALUES.defaultWorkspaceMode,
    channels:
      typeof raw['channels'] === 'boolean'
        ? raw['channels']
        : DEFAULT_SWARM_SETTINGS_VALUES.channels,
    variant: isSwarmPromptVariant(raw['variant'])
      ? raw['variant']
      : DEFAULT_SWARM_SETTINGS_VALUES.variant,
  }
}

export function extractUserOverrides(
  raw: Readonly<Record<string, unknown>>,
): Partial<SwarmSettingsValues> {
  const result: Partial<Record<SwarmSettingsFieldKey, boolean | number | string>> = {}
  if (Object.hasOwn(raw, 'enabled') && typeof raw['enabled'] === 'boolean') {
    result['enabled'] = raw['enabled']
  }
  if (Object.hasOwn(raw, 'dataDir') && typeof raw['dataDir'] === 'string') {
    result['dataDir'] = raw['dataDir']
  }
  if (Object.hasOwn(raw, 'maxLiveWorkers') && isValidMaxLiveWorkersNumber(raw['maxLiveWorkers'])) {
    result['maxLiveWorkers'] = raw['maxLiveWorkers']
  }
  if (
    Object.hasOwn(raw, 'defaultWorkspaceMode') &&
    isSwarmWorkspaceMode(raw['defaultWorkspaceMode'])
  ) {
    result['defaultWorkspaceMode'] = raw['defaultWorkspaceMode']
  }
  if (Object.hasOwn(raw, 'channels') && typeof raw['channels'] === 'boolean') {
    result['channels'] = raw['channels']
  }
  if (Object.hasOwn(raw, 'variant') && isSwarmPromptVariant(raw['variant'])) {
    result['variant'] = raw['variant']
  }
  return result as Partial<SwarmSettingsValues>
}

export function createDraftFromValues(
  values: SwarmSettingsValues = DEFAULT_SWARM_SETTINGS_VALUES,
): SwarmSettingsDraft {
  return {
    enabled: values.enabled,
    dataDir: values.dataDir,
    maxLiveWorkersInput: String(values.maxLiveWorkers),
    defaultWorkspaceMode: values.defaultWorkspaceMode,
    channels: values.channels,
    variant: values.variant,
  }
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
  return {
    dataDir: dataDirInvalid,
    maxLiveWorkers: maxLiveWorkersInvalid,
    valid: !dataDirInvalid && !maxLiveWorkersInvalid,
  }
}

export function resolveDraftSettingsValues(draft: SwarmSettingsDraft): SwarmSettingsValues | null {
  const parsedMax = parseMaxLiveWorkersInput(draft.maxLiveWorkersInput)
  const trimmedDataDir = draft.dataDir.trim()
  if (parsedMax === null || trimmedDataDir.length === 0) return null
  return {
    enabled: draft.enabled,
    dataDir: trimmedDataDir,
    maxLiveWorkers: parsedMax,
    defaultWorkspaceMode: draft.defaultWorkspaceMode,
    channels: draft.channels,
    variant: draft.variant,
  }
}

export function resolveBaseSettingsValues(
  snapshot: SwarmSettingsFormSnapshot,
): SwarmSettingsValues {
  const base = snapshot.base
  if (base === undefined) return DEFAULT_SWARM_SETTINGS_VALUES
  return normalizeSwarmSettingsValues({
    enabled: base.enabled,
    dataDir: base.dataDir,
    maxLiveWorkers: base.maxLiveWorkers,
    defaultWorkspaceMode: base.defaultWorkspaceMode,
    channels: base.channels,
    variant: base.variant,
  })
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
