import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import { lookupOptionalService } from '../dsh-compat.ts'

export const name = 'swarmbeat-commands'
export const inject = ['commands'] as const

export function apply(ctx: Context): void {
  const unregister = ctx.commands.register({
    name: 'beat',
    description: 'Start or reopen SwarmBeat in the root session',
    input: { hint: '[goal]' },
    handler: async ({ agent, rawInput }) => {
      const service = lookupOptionalService<Context['agySwarm']>(ctx, 'agySwarm')
      if (service === undefined) {
        return {
          kind: 'error',
          text: 'SwarmBeat core service is not active on this host.',
        }
      }
      try {
        const { swarmId } = await service.activateForAgent(agent, rawInput)
        return {
          kind: 'success',
          text:
            rawInput.trim().length === 0
              ? 'SwarmBeat activated. Send /beat [goal] to start work.'
              : `Swarm session "${swarmId}" activated.`,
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
