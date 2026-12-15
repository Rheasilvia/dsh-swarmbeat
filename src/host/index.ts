import type { Context } from '@deepseek-ai/cordis'
import {
  DshAgentAdapter,
  type DshAdapterRuntime,
  type DshAgentAdapterOptions,
  type DshSessionCompatProbe,
} from '@host/adapter'
import { SwarmPluginConfigSchema, type SwarmPluginConfig } from './config.ts'
import { AgySwarmService } from './service.ts'

export { AgySwarmService, DshAgentAdapter }
export type { DshAdapterRuntime, DshAgentAdapterOptions, DshSessionCompatProbe, SwarmPluginConfig }

export const name = 'swarmbeat'
export const Config = SwarmPluginConfigSchema

export function apply(ctx: Context, config: SwarmPluginConfig): void {
  ctx.plugin(AgySwarmService, config)
}
