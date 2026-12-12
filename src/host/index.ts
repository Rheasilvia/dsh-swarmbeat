import type { Context } from '@deepseek-ai/cordis'
import {
  createDefaultDshSpawnStrategies,
  DshAgentAdapter,
  type DshAgentAdapterOptions,
  type DshMemberSpawnStrategy,
  type DshSpawnContext,
} from '@host/adapter'
import { SwarmPluginConfigSchema, type SwarmPluginConfig } from './config.ts'
import { AgySwarmService } from './service.ts'

export { AgySwarmService, createDefaultDshSpawnStrategies, DshAgentAdapter }
export type { DshAgentAdapterOptions, DshMemberSpawnStrategy, DshSpawnContext, SwarmPluginConfig }

export const name = 'swarmbeat'
export const Config = SwarmPluginConfigSchema

export function apply(ctx: Context, config: SwarmPluginConfig): void {
  ctx.plugin(AgySwarmService, config)
}
