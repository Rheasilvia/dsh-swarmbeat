import type { Context } from '@deepseek-ai/cordis'
import { SwarmPluginConfigSchema, type SwarmPluginConfig } from './lib/config.ts'
import { DshAgentAdapter, type DshAgentAdapterOptions } from './lib/dsh-adapter.ts'
import {
  createDefaultDshSpawnStrategies,
  type DshMemberSpawnStrategy,
  type DshSpawnContext,
} from './lib/dsh-spawn-strategies.ts'
import { AgySwarmService } from './lib/service.ts'

export { AgySwarmService, createDefaultDshSpawnStrategies, DshAgentAdapter }
export type { DshAgentAdapterOptions, DshMemberSpawnStrategy, DshSpawnContext, SwarmPluginConfig }

export const name = 'agy-swarm'
export const Config = SwarmPluginConfigSchema

export function apply(ctx: Context, config: SwarmPluginConfig): void {
  ctx.plugin(AgySwarmService, config)
}
