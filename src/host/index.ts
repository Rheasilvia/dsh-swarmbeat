import type { Context } from '@deepseek-ai/cordis'
import type { DshRuntimeLine } from '@shared'
import {
  createDshProviderToolkit,
  DshAgentAdapter,
  type DshAdapterRuntime,
  type DshAgentAdapterOptions,
  type HostProviderModule,
} from '@host/adapter'
import { evaluateHostRuntimeCompatibility } from '@host/compat'
import { HostIoService, StorageMigrationService } from '@host/persistence'
import { errorMessage } from '@host/platform'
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
} from './plugins/definitions.ts'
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

const HOST_PROVIDER_ENTRIES: Readonly<Record<DshRuntimeLine, () => Promise<HostProviderModule>>> = {
  '0.3': () => import('./adapter/dsh-03/index.ts'),
  '0.4': () => import('./adapter/dsh-04/index.ts'),
}

function reportAdmissionInactive(ctx: Context, message: string): void {
  if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message)
  else process.stderr.write(`${message}\n`)
}

export async function apply(ctx: Context, config: SwarmPluginConfigSource): Promise<void> {
  const admission = evaluateHostRuntimeCompatibility(ctx)
  if (!admission.compatible) {
    reportAdmissionInactive(ctx, `SwarmBeat inactive: ${admission.detail}`)
    return
  }

  const loadProvider = HOST_PROVIDER_ENTRIES[admission.line]

  let disposed = false
  ctx.effect(() => () => {
    disposed = true
  })

  let providerModule: HostProviderModule
  try {
    providerModule = await loadProvider()
  } catch (error) {
    reportAdmissionInactive(
      ctx,
      `SwarmBeat inactive: failed to load DSH ${admission.line} runtime provider for ${admission.version}: ${errorMessage(error)}`,
    )
    return
  }
  if (disposed) return

  if (
    typeof providerModule !== 'object' ||
    providerModule === null ||
    typeof providerModule.createProviderPlugin !== 'function'
  ) {
    reportAdmissionInactive(
      ctx,
      `SwarmBeat inactive: DSH ${admission.line} runtime provider module for ${admission.version} is missing its Cordis plugin factory.`,
    )
    return
  }

  try {
    await ctx.plugin(providerModule.createProviderPlugin(createDshProviderToolkit()))
  } catch (error) {
    reportAdmissionInactive(
      ctx,
      `SwarmBeat inactive: failed to mount DSH ${admission.line} runtime provider for ${admission.version}: ${errorMessage(error)}`,
    )
    return
  }
  if (disposed) return

  await ctx.plugin(HostIoService)
  if (disposed) return

  await ctx.plugin(StorageMigrationService)
  if (disposed) return

  await ctx.plugin(AgySwarmService, config)
  if (disposed) return

  const routeFiber = ctx.inject(['agySwarm'], (scope) => {
    const disposeRoutes = registerSwarmHttpRoutes(scope, scope.agySwarm)
    scope.effect(() => disposeRoutes)
  })
  ctx.effect(() => () => {
    void routeFiber.dispose()
  })
  await routeFiber
}
