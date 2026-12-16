import type { Context } from '@deepseek-ai/cordis'
import {
  DshAgentAdapter,
  type DshAdapterRuntime,
  type DshAgentAdapterOptions,
  type DshSessionCompatProbe,
} from '@host/adapter'
import {
  readSwarmPluginConfig,
  resolveSwarmRootDir,
  SwarmPluginConfigSchema,
  type SwarmPluginConfig,
  type SwarmPluginConfigInput,
  type SwarmPluginConfigSource,
  type SwarmVolatilePluginConfig,
  type SwarmVolatileRef,
} from './config.ts'
import { AgySwarmService } from './service.ts'

export { AgySwarmService, DshAgentAdapter, readSwarmPluginConfig, resolveSwarmRootDir }
export type {
  DshAdapterRuntime,
  DshAgentAdapterOptions,
  DshSessionCompatProbe,
  SwarmPluginConfig,
  SwarmPluginConfigInput,
  SwarmPluginConfigSource,
  SwarmVolatilePluginConfig,
  SwarmVolatileRef,
}

export const name = 'swarmbeat'
export const Config = SwarmPluginConfigSchema

export function apply(ctx: Context, config: SwarmPluginConfigSource): void {
  ctx.plugin(AgySwarmService, config)
}
