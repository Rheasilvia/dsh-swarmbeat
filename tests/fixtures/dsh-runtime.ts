import type { Context } from '@deepseek-ai/cordis'
import { createDshProviderToolkit, DSH_RUNTIME_PROVIDER_SERVICE } from '@host/adapter'
import { createProvider as createDsh03 } from '@host/adapter/dsh-03'
import { createProvider as createDsh04 } from '@host/adapter/dsh-04'

export function createDsh03RuntimeProvider() {
  return createDsh03(createDshProviderToolkit())
}

export function createDsh04RuntimeProvider() {
  return createDsh04(createDshProviderToolkit())
}

export function provideDsh03Runtime(ctx: Context, version = '0.3.0-rc.5'): void {
  ctx.provide('pluginPackages', {
    resolution: {
      entries: [
        {
          name: '@deepseek-ai/dsh-app-boot',
          version,
          scope: 'installation',
          packageDir: '/fake/@deepseek-ai/dsh-app-boot',
          declarer: '@deepseek-ai/dsh',
        },
      ],
    },
  })
}

export function provideDsh03RuntimeProvider(ctx: Context): void {
  ctx.provide(DSH_RUNTIME_PROVIDER_SERVICE, {
    provider: createDsh03RuntimeProvider(),
  })
}

export function provideDsh04Runtime(ctx: Context, version = '0.4.0-rc.1', home?: string): void {
  ctx.provide('profileContext', {
    ...(home !== undefined ? { home } : {}),
    runtimeVersion: version,
  })
  ctx.provide('pluginPackages', {
    resolution: {
      entries: [
        {
          name: '@deepseek-ai/dsh-app-boot',
          version,
          scope: 'installation',
          packageDir: '/fake/@deepseek-ai/dsh-app-boot',
          declarer: '@deepseek-ai/dsh',
        },
      ],
    },
  })
}

export function provideDsh04RuntimeProvider(ctx: Context): void {
  ctx.provide(DSH_RUNTIME_PROVIDER_SERVICE, {
    provider: createDsh04RuntimeProvider(),
  })
}
