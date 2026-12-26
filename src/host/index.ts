import type { Context } from '@deepseek-ai/cordis'
import { DshAgentAdapter, type DshAdapterRuntime, type DshAgentAdapterOptions } from '@host/adapter'
import { HostIoService } from '@host/persistence'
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
import { registerSwarmHttpRoutes, type SwarmHttpRouteOptions } from './http/index.ts'
import {
  buildSwarmToolsForMember,
  type BuildSwarmToolsOptions,
  type MemberToolSet,
} from './plugins/tool-definitions.ts'
import { AgySwarmService, type SwarmLookupProvider } from './service/index.ts'

export {
  AgySwarmService,
  buildSwarmToolsForMember,
  DshAgentAdapter,
  HostIoService,
  readSwarmPluginConfig,
  registerSwarmHttpRoutes,
  resolveSwarmRootDir,
}
export type {
  BuildSwarmToolsOptions,
  DshAdapterRuntime,
  DshAgentAdapterOptions,
  MemberToolSet,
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
  ctx.inject(['agySwarm'], (scope) => {
    const disposeRoutes = registerSwarmHttpRoutes(scope, scope.agySwarm)
    scope.effect(() => disposeRoutes)
  })
}
