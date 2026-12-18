import { join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import {
  SWARM_MAX_LIVE_WORKERS_MAX,
  SWARM_MAX_LIVE_WORKERS_MIN,
  SWARM_PLUGIN_CONFIG_DEFAULTS,
  SWARM_PROMPT_VARIANTS,
  SWARM_WORKSPACE_MODES,
  type SwarmPromptVariant,
  type SwarmWorkspaceMode,
} from '@shared'

export interface SwarmPluginConfig {
  readonly enabled: boolean
  readonly dataDir: string
  readonly maxLiveWorkers: number
  readonly defaultWorkspaceMode: SwarmWorkspaceMode
  readonly channels: boolean
  readonly variant: SwarmPromptVariant
}

export interface SwarmVolatileRef<T> {
  get(): T
}

export type SwarmVolatilePluginConfig = {
  readonly [K in keyof SwarmPluginConfig]: SwarmVolatileRef<SwarmPluginConfig[K]>
}

export type SwarmPluginConfigSource = {
  readonly [K in keyof SwarmPluginConfig]:
    SwarmPluginConfig[K] | SwarmVolatileRef<SwarmPluginConfig[K]>
}

export type SwarmPluginConfigInput = Partial<SwarmPluginConfig>

export const SwarmPluginConfigSchema: z<SwarmPluginConfigInput, SwarmVolatilePluginConfig> =
  z.object({
    enabled: z
      .boolean()
      .default(SWARM_PLUGIN_CONFIG_DEFAULTS.enabled)
      .description('Enable /swarmit and /beat activations in root sessions.')
      .volatile(),
    dataDir: z
      .string()
      .default(SWARM_PLUGIN_CONFIG_DEFAULTS.dataDir)
      .description('Directory for newly activated swarm boards and state.')
      .volatile(),
    maxLiveWorkers: z
      .natural()
      .min(SWARM_MAX_LIVE_WORKERS_MIN)
      .max(SWARM_MAX_LIVE_WORKERS_MAX)
      .default(SWARM_PLUGIN_CONFIG_DEFAULTS.maxLiveWorkers)
      .description('Maximum concurrent live workers per swarm (1-32).')
      .volatile(),
    defaultWorkspaceMode: z
      .union([...SWARM_WORKSPACE_MODES])
      .default(SWARM_PLUGIN_CONFIG_DEFAULTS.defaultWorkspaceMode)
      .description('Default workspace mode for fresh workers omitting workspace.')
      .volatile(),
    channels: z
      .boolean()
      .default(SWARM_PLUGIN_CONFIG_DEFAULTS.channels)
      .description('Enable board channels for newly activated swarms.')
      .volatile(),
    variant: z
      .union([...SWARM_PROMPT_VARIANTS])
      .default(SWARM_PLUGIN_CONFIG_DEFAULTS.variant)
      .description('Coordinator prompt variant for newly activated swarms.')
      .volatile(),
  })

function isVolatileConfigRef<T>(value: unknown): value is SwarmVolatileRef<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'get' in value &&
    typeof (value as { readonly get?: unknown }).get === 'function'
  )
}

function unwrapConfigField<T>(value: T | SwarmVolatileRef<T> | undefined, fallback: T): T {
  const resolved = isVolatileConfigRef<T | undefined>(value) ? value.get() : value
  return resolved !== undefined ? resolved : fallback
}

export function readSwarmPluginConfig(source: SwarmPluginConfigSource): SwarmPluginConfig {
  return {
    enabled: unwrapConfigField(source.enabled, SWARM_PLUGIN_CONFIG_DEFAULTS.enabled),
    dataDir: unwrapConfigField(source.dataDir, SWARM_PLUGIN_CONFIG_DEFAULTS.dataDir),
    maxLiveWorkers: unwrapConfigField(
      source.maxLiveWorkers,
      SWARM_PLUGIN_CONFIG_DEFAULTS.maxLiveWorkers,
    ),
    defaultWorkspaceMode: unwrapConfigField(
      source.defaultWorkspaceMode,
      SWARM_PLUGIN_CONFIG_DEFAULTS.defaultWorkspaceMode,
    ),
    channels: unwrapConfigField(source.channels, SWARM_PLUGIN_CONFIG_DEFAULTS.channels),
    variant: unwrapConfigField(source.variant, SWARM_PLUGIN_CONFIG_DEFAULTS.variant),
  }
}

const SAFE_SWARM_ID_PATTERN = /^[a-zA-Z0-9._-]+$/
const WINDOWS_RESERVED_SWARM_ID_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i

export function isSafeSwarmId(swarmId: string | null | undefined): swarmId is string {
  if (typeof swarmId !== 'string') return false
  const trimmed = swarmId.trim()
  if (trimmed.length === 0) return false
  if (trimmed === '.' || trimmed === '..' || trimmed.endsWith('.')) return false
  if (!SAFE_SWARM_ID_PATTERN.test(trimmed)) return false
  return !WINDOWS_RESERVED_SWARM_ID_PATTERN.test(trimmed)
}

export function resolveSwarmRootDir(
  config: SwarmPluginConfigSource,
  rootSessionId: string,
): string {
  const trimmed = rootSessionId.trim()
  if (!isSafeSwarmId(trimmed)) {
    throw new Error(`unsafe swarm id: ${JSON.stringify(rootSessionId)}`)
  }
  const { dataDir } = readSwarmPluginConfig(config)
  const envHome = process.env['DSH_HOME']
  if (
    dataDir === SWARM_PLUGIN_CONFIG_DEFAULTS.dataDir &&
    typeof envHome === 'string' &&
    envHome.trim().length > 0
  ) {
    return join(resolve(envHome), 'agy-swarm', trimmed)
  }
  return join(resolve(dataDir), trimmed)
}
