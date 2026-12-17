import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmCommandPill.module.css'

export interface SwarmCommandPillProps {
  readonly raw: string
  readonly interactive?: boolean
  readonly t?: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
}

export function SwarmCommandPill({
  raw,
  interactive = false,
  t,
  onOpenBoard,
}: SwarmCommandPillProps) {
  const token = raw.trim().split(/\s/u, 1)[0]
  const hint = t !== undefined ? t('chat.commandPillHint') : raw
  const content = (
    <>
      <span className={cx(primitives['inlineRow'], primitives['shrink0'])} aria-hidden="true">
        <SwarmGlyph size={13} />
      </span>
      <span className={css['label']}>{token}</span>
    </>
  )
  if (interactive && onOpenBoard !== undefined) {
    return (
      <button
        type="button"
        data-testid="swarm-command-pill"
        className={cx(
          tokensCss['swarmTokens'],
          primitives['pill'],
          primitives['focusRing'],
          css['pill'],
          css['pillButton'],
        )}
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
        {content}
      </button>
    )
  }

  return (
    <span
      data-testid="swarm-command-pill"
      className={cx(tokensCss['swarmTokens'], primitives['pill'], css['pill'])}
      title={raw}
    >
      {content}
    </span>
  )
}
