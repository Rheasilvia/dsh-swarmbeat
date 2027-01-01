import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import {
  isSwarmSettingsInvocation,
  SWARM_PRIMARY_COMMAND,
  SWARM_REGISTERED_COMMANDS,
  SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
  SWARM_SETTINGS_SUBCOMMAND,
  SWARM_TELL_COMMAND,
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
}

const MISSING_SERVICE = {
  kind: 'error' as const,
  text: 'SwarmBeat core service is not active on this host.',
}

function errorOutcome(error: unknown) {
  return { kind: 'error' as const, text: error instanceof Error ? error.message : String(error) }
}

export function apply(ctx: Context): void {
  const fiber = ctx.inject(['agySwarm'], (scope) => {
    const getService = () => lookupOptionalService<Context['agySwarm']>(scope, 'agySwarm', ctx)
    const unregisters = [
      ...SWARM_REGISTERED_COMMANDS.map((commandName) => {
        const copy = COMMAND_COPY[commandName]
        return ctx.commands.register({
          name: commandName,
          description: copy.description,
          input: { hint: copy.hint },
          handler: async ({ agent, rawInput }) => {
            const service = getService()
            if (service === undefined) return MISSING_SERVICE
            try {
              if (isSwarmSettingsInvocation(commandName, rawInput)) {
                service.assertRootSessionForSettings(agent)
                return { kind: 'success', text: SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE }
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
              return errorOutcome(error)
            }
          },
        })
      }),
      ctx.commands.register({
        name: SWARM_TELL_COMMAND,
        description: 'Direct a SwarmBeat worker via the board',
        input: { hint: '<worker> <message>' },
        handler: async ({ agent, rawInput }) => {
          const service = getService()
          if (service === undefined) return MISSING_SERVICE
          try {
            const { seq, target } = await service.tellForAgent(agent, rawInput)
            return { kind: 'success', text: `Sent #${String(seq)} to @${target}.` }
          } catch (error) {
            return errorOutcome(error)
          }
        },
      }),
    ]

    scope.effect(() => () => {
      for (const unregister of unregisters) unregister()
    })
  })

  ctx.effect(() => () => {
    void fiber.dispose()
  })
}
