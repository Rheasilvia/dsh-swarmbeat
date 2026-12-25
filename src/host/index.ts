import type { Context } from '@deepseek-ai/cordis'
import { DshAgentAdapter, type DshAdapterRuntime, type DshAgentAdapterOptions } from '@host/adapter'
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
import {
  registerSwarmHttpRoutes,
  type SwarmHttpRouteOptions,
  type SwarmLookupProvider,
} from './http-api.ts'
import { HostIoService } from './io-service.ts'
import { AgySwarmService } from './service.ts'

export {
  AgySwarmService,
  DshAgentAdapter,
  HostIoService,
  readSwarmPluginConfig,
  registerSwarmHttpRoutes,
  resolveSwarmRootDir,
}
export type {
  DshAdapterRuntime,
  DshAgentAdapterOptions,
  SwarmHttpRouteOptions,
  SwarmLookupProvider,
  SwarmPluginConfig,
  SwarmPluginConfigInput,
  SwarmPluginConfigSource,
  SwarmVolatilePluginConfig,
  SwarmVolatileRef,
}

export const name = 'swarmbeat'
export const Config = SwarmPluginConfigSchema

export function apply(ctx: Context, config: SwarmPluginConfigSource): void {
  ctx.plugin(HostIoService)
  ctx.plugin(AgySwarmService, config)
}
