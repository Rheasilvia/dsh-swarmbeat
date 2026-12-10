import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '#client/domain/locales'
import { SwarmGlyph } from '#client/primitives/SwarmIcons'
import tokensCss from '#client/primitives/tokens.module.css'
import css from './SwarmCommandPill.module.css'

const COMMAND_TOKEN = '/agy-swarm'

export interface SwarmCommandPillProps {
  readonly raw: string
  readonly interactive?: boolean
  readonly t?: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
}

function CommandPillGlyph() {
  return (
    <span className={css['glyph']} aria-hidden="true">
      <SwarmGlyph size={13} />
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
        className={`${tokensCss['swarmTokens']} ${css['pill']} ${css['pillButton']}`}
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
    <span
      data-testid="swarm-command-pill"
      className={`${tokensCss['swarmTokens']} ${css['pill']}`}
      title={raw}
    >
      <CommandPillGlyph />
      <span>{COMMAND_TOKEN}</span>
    </span>
  )
}
