import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SwarmOutlineIcon } from '@client/components/SwarmIcons'
import tokensCss from '@client/components/tokens.module.css'
import { withSlotErrorBoundary } from './slot-wrappers.ts'
import css from './SwarmCommandMenuIcon.module.css'

function findBeatOption(overlay: Element): Element | null {
  const commands = overlay.querySelectorAll(
    '[data-trigger-menu] [role="option"][id^="dsh-slash-option-command-"]',
  )
  for (const command of commands) {
    const first = command.firstElementChild
    if (first?.textContent === 'beat' && !first.hasAttribute('aria-hidden')) return command
  }
  return null
}

function SwarmCommandMenuIcon() {
  const anchor = useRef<HTMLSpanElement>(null)
  const [option, setOption] = useState<Element | null>(null)

  useLayoutEffect(() => {
    const overlay = anchor.current?.closest('[data-composer-overlay]')
    if (!overlay) return
    const sync = () => setOption(findBeatOption(overlay))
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
      {option &&
        createPortal(
          <span className={`${tokensCss['swarmTokens']} ${css['icon']}`} aria-hidden="true">
            <SwarmOutlineIcon />
          </span>,
          option,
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
