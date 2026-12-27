import type { Context } from '@deepseek-ai/cordis'
import { DSH_RUNTIME_PROVIDER_SERVICE } from '@host/adapter'
import { createDsh03RuntimeProvider } from '@host/providers'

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
