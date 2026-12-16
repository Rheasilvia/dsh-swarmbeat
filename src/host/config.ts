import { join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import {
  SWARM_MAX_LIVE_WORKERS_DEFAULT,
  SWARM_MAX_LIVE_WORKERS_MAX,
  SWARM_MAX_LIVE_WORKERS_MIN,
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
      .default(true)
      .description('Enable /swarmit and /beat activations in root sessions.')
      .volatile(),
    dataDir: z
      .string()
      .default('.swarm-data')
      .description('Directory for newly activated swarm boards and state.')
      .volatile(),
    maxLiveWorkers: z
      .natural()
      .min(SWARM_MAX_LIVE_WORKERS_MIN)
      .max(SWARM_MAX_LIVE_WORKERS_MAX)
      .default(SWARM_MAX_LIVE_WORKERS_DEFAULT)
      .description('Maximum concurrent live workers per swarm (1-32).')
      .volatile(),
    defaultWorkspaceMode: z
      .union([...SWARM_WORKSPACE_MODES])
      .default('inherit')
      .description('Default workspace mode for fresh workers omitting workspace.')
      .volatile(),
    channels: z
      .boolean()
      .default(true)
      .description('Enable board channels for newly activated swarms.')
      .volatile(),
    variant: z
      .union([...SWARM_PROMPT_VARIANTS])
      .default('base')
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
    enabled: unwrapConfigField(source.enabled, true),
    dataDir: unwrapConfigField(source.dataDir, '.swarm-data'),
    maxLiveWorkers: unwrapConfigField(source.maxLiveWorkers, SWARM_MAX_LIVE_WORKERS_DEFAULT),
    defaultWorkspaceMode: unwrapConfigField(source.defaultWorkspaceMode, 'inherit'),
    channels: unwrapConfigField(source.channels, true),
    variant: unwrapConfigField(source.variant, 'base'),
  }
}

export function resolveSwarmRootDir(
  config: SwarmPluginConfigSource,
  rootSessionId: string,
): string {
  const { dataDir } = readSwarmPluginConfig(config)
  const safeId = rootSessionId.replace(/[^a-zA-Z0-9._-]/g, '_') || 'root'
  const envHome = process.env['DSH_HOME']
  if (dataDir === '.swarm-data' && typeof envHome === 'string' && envHome.trim().length > 0) {
    return join(resolve(envHome), 'agy-swarm', safeId)
  }
  return join(resolve(dataDir), safeId)
}
