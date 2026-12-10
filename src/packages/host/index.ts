import type { Context } from '@deepseek-ai/cordis'
import { SwarmPluginConfigSchema, type SwarmPluginConfig } from './lib/config.ts'
import { AgySwarmService } from './lib/service.ts'

export { AgySwarmService }
export type { SwarmPluginConfig }

export const name = 'agy-swarm'
export const Config = SwarmPluginConfigSchema

export function apply(ctx: Context, config: SwarmPluginConfig): void {
  ctx.plugin(AgySwarmService, config)
}
