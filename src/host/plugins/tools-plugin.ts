import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'

export const name = 'agy-swarm-tools'
export const inject = ['tools'] as const

export function apply(ctx: Context): void {
  const fiber = ctx.inject(['agySwarm'], (scope) => {
    void scope.tools
  })
  ctx.effect(() => () => {
    void fiber.dispose()
  })
}
