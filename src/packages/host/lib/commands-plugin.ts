import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'

export const name = 'agy-swarm-commands'
export const inject = ['commands'] as const

export function apply(ctx: Context): void {
  const unregister = ctx.commands.register({
    name: 'agy-swarm',
    description: 'Start an Antigravity Native Swarm session with shared board and isolated workers',
    input: { hint: '[goal]' },
    handler: async ({ agent, rawInput }) => {
      const service = ctx.reflect.get('agySwarm') as Context['agySwarm'] | undefined
      if (service === undefined) {
        return {
          kind: 'error',
          text: 'dsh-agy-swarm core service is not active on this host.',
        }
      }
      try {
        const { swarmId } = await service.activateForAgent(agent, rawInput)
        return {
          kind: 'success',
          text: `Swarm session "${swarmId}" activated.`,
        }
      } catch (error) {
        return {
          kind: 'error',
          text: error instanceof Error ? error.message : String(error),
        }
      }
    },
  })

  ctx.effect(() => () => {
    unregister()
  })
}
