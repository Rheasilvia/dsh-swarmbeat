import { join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import {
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

export type SwarmPluginConfigInput = Partial<SwarmPluginConfig>

export const SwarmPluginConfigSchema: z<SwarmPluginConfigInput, SwarmPluginConfig> = z.object({
  enabled: z.boolean().default(true),
  dataDir: z.string().default('.swarm-data'),
  maxLiveWorkers: z.natural().min(1).max(32).default(8),
  defaultWorkspaceMode: z.union([...SWARM_WORKSPACE_MODES]).default('inherit'),
  channels: z.boolean().default(true),
  variant: z.union([...SWARM_PROMPT_VARIANTS]).default('base'),
})

export function resolveSwarmRootDir(config: SwarmPluginConfig, rootSessionId: string): string {
  const safeId = rootSessionId.replace(/[^a-zA-Z0-9._-]/g, '_') || 'root'
  const envHome = process.env['DSH_HOME']
  if (
    config.dataDir === '.swarm-data' &&
    typeof envHome === 'string' &&
    envHome.trim().length > 0
  ) {
    return join(resolve(envHome), 'agy-swarm', safeId)
  }
  return join(resolve(config.dataDir), safeId)
}
