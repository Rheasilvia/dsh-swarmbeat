import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isSwarmRegisteredCommand } from '@shared'
import { SwarmOutlineIcon } from '@client/components/SwarmIcons'
import tokensCss from '@client/components/tokens.module.css'
import { withSlotErrorBoundary } from './register-all-slots.ts'
import css from './SwarmCommandMenuIcon.module.css'

function findSwarmCommandOptions(overlay: Element): Element[] {
  const matches: Element[] = []
  const commands = overlay.querySelectorAll(
    '[data-trigger-menu] [role="option"][id^="dsh-slash-option-command-"]',
  )
  for (const command of commands) {
    const first = command.firstElementChild
    if (
      first !== null &&
      !first.hasAttribute('aria-hidden') &&
      isSwarmRegisteredCommand(first.textContent)
    ) {
      matches.push(command)
    }
  }
  return matches
}

function areSameElements(prev: readonly Element[], next: readonly Element[]): boolean {
  if (prev.length !== next.length) return false
  return prev.every((element, index) => element === next[index])
}

function SwarmCommandMenuIcon() {
  const anchor = useRef<HTMLSpanElement>(null)
  const [options, setOptions] = useState<readonly Element[]>([])

  useLayoutEffect(() => {
    const overlay = anchor.current?.closest('[data-composer-overlay]')
    if (!overlay) return
    const sync = () => {
      const next = findSwarmCommandOptions(overlay)
      setOptions((prev) => (areSameElements(prev, next) ? prev : next))
    }
    const observer = new MutationObserver(sync)
    observer.observe(overlay, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['id', 'role', 'aria-hidden'],
    })
    sync()
    return () => observer.disconnect()
  }, [])

  return (
    <>
      <span ref={anchor} hidden />
      {options.map((option) =>
        createPortal(
          <span className={`${tokensCss['swarmTokens']} ${css['icon']}`} aria-hidden="true">
            <SwarmOutlineIcon />
          </span>,
          option,
          option.id,
        ),
      )}
    </>
  )
}

export const SwarmCommandMenuIconSlot = withSlotErrorBoundary<
  PropsRuntime<'conversation.input.overlay'>
>(SwarmCommandMenuIcon, {
  fallback: () => null,
  getResetKeys: ({ sessionId }) => [sessionId],
})
