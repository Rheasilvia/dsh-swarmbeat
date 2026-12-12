import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmCommandPill.module.css'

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
  const token = raw.trim().split(/\s/u, 1)[0]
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
        <span>{token}</span>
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
      <span>{token}</span>
    </span>
  )
}
