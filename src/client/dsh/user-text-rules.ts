import type { UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { isStrictLegacyBoardWakeEnvelope } from '@client/domain/board-wake-parser'

export const SWARM_COMMAND_RULE_ID = 'agy-swarm-command' as const
export const SWARM_LEGACY_WAKE_RULE_ID = 'agy-swarm-board-wake' as const
export const SWARM_DISPLAY_COMMANDS = ['beat', 'agy-swarm'] as const

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    'agy-swarm-command': {
      readonly name: (typeof SWARM_DISPLAY_COMMANDS)[number]
    }
    'agy-swarm-board-wake': {
      readonly kind: 'board-wake'
    }
  }
}

export const swarmCommandUserTextRule: UserTextRule<typeof SWARM_COMMAND_RULE_ID> = {
  id: SWARM_COMMAND_RULE_ID,
  order: 15,
  match(text, from) {
    const trimmedStart = text.search(/\S/u)
    if (trimmedStart < 0 || from > trimmedStart) return undefined
    const name = SWARM_DISPLAY_COMMANDS.find((command) =>
      text.startsWith(`/${command}`, trimmedStart),
    )
    if (name === undefined) return undefined
    const end = trimmedStart + name.length + 1
    if (end < text.length && !/\s/u.test(text.slice(end, end + 1))) return undefined
    return {
      id: SWARM_COMMAND_RULE_ID,
      start: trimmedStart,
      end,
      data: { name },
    }
  },
}

export const swarmLegacyWakeUserTextRule: UserTextRule<typeof SWARM_LEGACY_WAKE_RULE_ID> = {
  id: SWARM_LEGACY_WAKE_RULE_ID,
  order: 10,
  match(text, from) {
    if (from !== 0 || !isStrictLegacyBoardWakeEnvelope(text)) return undefined
    return {
      id: SWARM_LEGACY_WAKE_RULE_ID,
      start: 0,
      end: text.length,
      data: { kind: 'board-wake' },
    }
  },
}
