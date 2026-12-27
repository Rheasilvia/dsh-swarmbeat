import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import {
  isSwarmSettingsInvocation,
  SWARM_DEPRECATED_COMMAND,
  SWARM_PRIMARY_COMMAND,
  SWARM_REGISTERED_COMMANDS,
  SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
  SWARM_SETTINGS_SUBCOMMAND,
  type SwarmRegisteredCommand,
} from '@shared'
import { lookupOptionalService } from '../compat.ts'

export const name = 'swarmbeat-commands'
export const inject = ['commands'] as const

const COMMAND_COPY: Readonly<
  Record<
    SwarmRegisteredCommand,
    {
      readonly description: string
      readonly hint: string
      readonly bareMessage: string
    }
  >
> = {
  [SWARM_PRIMARY_COMMAND]: {
    description: 'Start or reopen SwarmBeat in the root session',
    hint: `[goal | ${SWARM_SETTINGS_SUBCOMMAND}]`,
    bareMessage: `SwarmBeat activated. Send /${SWARM_PRIMARY_COMMAND} [goal] to start work.`,
  },
  [SWARM_DEPRECATED_COMMAND]: {
    description: `Deprecated alias for /${SWARM_PRIMARY_COMMAND}`,
    hint: '[goal]',
    bareMessage: `SwarmBeat activated. /${SWARM_DEPRECATED_COMMAND} is deprecated; send /${SWARM_PRIMARY_COMMAND} [goal] to start work.`,
  },
}

export function apply(ctx: Context): void {
  const fiber = ctx.inject(['agySwarm'], (scope) => {
    const unregisters = SWARM_REGISTERED_COMMANDS.map((commandName) => {
      const copy = COMMAND_COPY[commandName]
      return ctx.commands.register({
        name: commandName,
        description: copy.description,
        input: { hint: copy.hint },
        handler: async ({ agent, rawInput }) => {
          const service = lookupOptionalService<Context['agySwarm']>(scope, 'agySwarm', ctx)
          if (service === undefined) {
            return {
              kind: 'error',
              text: 'SwarmBeat core service is not active on this host.',
            }
          }
          try {
            if (isSwarmSettingsInvocation(commandName, rawInput)) {
              service.assertRootSessionForSettings(agent)
              return {
                kind: 'success',
                text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
              }
            }
            const { swarmId } = await service.activateForAgent(agent, rawInput, commandName)
            return {
              kind: 'success',
              text:
                rawInput.trim().length === 0
                  ? copy.bareMessage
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
    })

    scope.effect(() => () => {
      for (const unregister of unregisters) unregister()
    })
  })

  ctx.effect(() => () => {
    void fiber.dispose()
  })
}
