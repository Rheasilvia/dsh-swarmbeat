import type { UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from './locales.ts'
import css from './SwarmCommandPill.module.css'

export const SWARM_COMMAND_RULE_ID = 'agy-swarm-command' as const
const COMMAND_TOKEN = '/agy-swarm'

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    'agy-swarm-command': {
      readonly name: 'agy-swarm'
    }
  }
}

export const swarmCommandUserTextRule: UserTextRule<typeof SWARM_COMMAND_RULE_ID> = {
  id: SWARM_COMMAND_RULE_ID,
  order: 15,
  match(text, from) {
    const trimmedStart = text.search(/\S/u)
    if (trimmedStart < 0 || from > trimmedStart) return undefined
    const end = trimmedStart + COMMAND_TOKEN.length
    if (text.slice(trimmedStart, end) !== COMMAND_TOKEN) return undefined
    if (end < text.length && !/\s/u.test(text.slice(end, end + 1))) return undefined
    return {
      id: SWARM_COMMAND_RULE_ID,
      start: trimmedStart,
      end,
      data: { name: 'agy-swarm' },
    }
  },
}

export interface SwarmCommandPillProps {
  readonly raw: string
  readonly interactive?: boolean
  readonly t?: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
}

function CommandPillGlyph() {
  return (
    <span className={css['glyph']} aria-hidden="true">
      <svg
        width={13}
        height={13}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx={8} cy={3.5} r={1.75} />
        <circle cx={3.5} cy={12} r={1.75} />
        <circle cx={12.5} cy={12} r={1.75} />
        <path d="M6.9 4.9 4.5 10.4M9.1 4.9l2.4 5.5M5.25 12h5.5" />
      </svg>
    </span>
  )
}

export function SwarmCommandPill({
  raw,
  interactive = false,
  t,
  onOpenBoard,
}: SwarmCommandPillProps) {
  const hint = t !== undefined ? t('chat.commandPillHint') : raw
  if (interactive && onOpenBoard !== undefined) {
    return (
      <button
        type="button"
        data-testid="swarm-command-pill"
        className={`${css['pill']} ${css['pillButton']}`}
        title={hint}
        onClick={(event) => {
          if (
            event.detail > 1 ||
            (event.detail !== 0 &&
              event.currentTarget.ownerDocument.getSelection()?.isCollapsed === false)
          ) {
            return
          }
          onOpenBoard()
        }}
      >
        <CommandPillGlyph />
        <span>{COMMAND_TOKEN}</span>
      </button>
    )
  }

  return (
    <span data-testid="swarm-command-pill" className={css['pill']} title={raw}>
      <CommandPillGlyph />
      <span>{COMMAND_TOKEN}</span>
    </span>
  )
}
