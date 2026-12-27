import { render, waitFor, within } from '@testing-library/react'
import { Profiler } from 'react'
import { expect, it, vi } from 'vitest'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin } from './helpers/client-slot-harness.ts'

it('shows one decorative icon on /swarmit only and never claims /beat as DSH reuses menu rows', async () => {
  const harness = applyClientPlugin()
  const Overlay = harness.registeredSlots.find(
    ({ descriptor }) => descriptor.name === 'conversation.input.overlay',
  )?.component
  expect(Overlay).toBeDefined()
  if (Overlay === undefined) throw new Error('Missing overlay slot')
  const overlay = document.createElement('div')
  overlay.setAttribute('data-composer-overlay', '')
  document.body.append(overlay)
  const slot = overlay.appendChild(document.createElement('div'))
  const onRender = vi.fn()
  const { unmount } = render(
    <Profiler id="command-menu-icon" onRender={onRender}>
      <Overlay sessionId="root" />
    </Profiler>,
    { container: slot },
  )
  try {
    overlay.insertAdjacentHTML(
      'afterbegin',
      `<div data-trigger-menu>
        <div role="listbox" aria-label="Suggestions">
          <button id="dsh-slash-option-command-0" role="option" aria-selected="true">
            <span>swarmit</span><span>Command</span>
          </button>
          <button id="dsh-slash-option-command-1" role="option" aria-selected="false">
            <span>beat</span><span>Command</span>
          </button>
          <button id="dsh-slash-option-command-2" role="option" aria-selected="false">
            <span>agy-swarm</span><span>Command</span>
          </button>
          <button id="dsh-slash-option-command-3" role="option" aria-selected="false">
            <span>help</span><span>Command</span>
          </button>
          <button id="dsh-slash-option-skill-0" role="option" aria-selected="false">
            <span>swarmit</span><span>Skill</span>
          </button>
          <button id="dsh-slash-option-skill-1" role="option" aria-selected="false">
            <span>beat</span><span>Skill</span>
          </button>
        </div>
      </div>`,
    )
    const swarmitRow = within(overlay).getByRole('option', { name: /^swarmit\s*Command$/ })
    const beatRow = within(overlay).getByRole('option', { name: /^beat\s*Command$/ })
    const legacyRow = within(overlay).getByRole('option', { name: /^agy-swarm\s*Command$/ })
    const helpRow = within(overlay).getByRole('option', { name: /^help\s*Command$/ })
    const swarmitLabel = within(swarmitRow).getByText('swarmit').firstChild
    const beatLabel = within(beatRow).getByText('beat').firstChild
    const helpLabel = within(helpRow).getByText('help').firstChild
    if (!swarmitLabel || !beatLabel || !helpLabel) throw new Error('Missing command label')

    await waitFor(() => {
      expect(swarmitRow.querySelector('svg')).toBeVisible()
    })
    const icon = swarmitRow.querySelector('svg')
    expect(icon).toHaveAttribute('aria-hidden', 'true')
    expect(icon).toHaveAttribute('fill', 'none')
    expect(icon).toHaveAttribute('stroke', 'currentColor')
    expect(icon?.parentElement).toHaveAttribute('aria-hidden', 'true')
    expect(beatRow.querySelector('svg')).toBeNull()
    expect(legacyRow.querySelector('svg')).toBeNull()
    expect(helpRow.querySelector('svg')).toBeNull()
    expect(overlay.querySelectorAll('svg')).toHaveLength(1)
    await expectNoA11yViolations(overlay)

    const rendersBeforeUnrelatedMutation = onRender.mock.calls.length
    helpLabel.nodeValue = 'clear'
    beatLabel.nodeValue = 'beatles'
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(onRender).toHaveBeenCalledTimes(rendersBeforeUnrelatedMutation)
    expect(beatRow.querySelector('svg')).toBeNull()
    beatLabel.nodeValue = 'beat'

    swarmitLabel.nodeValue = 'swarmit-v2'
    await waitFor(() => {
      expect(overlay.querySelectorAll('svg')).toHaveLength(0)
      expect(swarmitRow.querySelector('svg')).toBeNull()
    })
    swarmitLabel.nodeValue = 'swarmit'
    await waitFor(() => {
      expect(overlay.querySelectorAll('svg')).toHaveLength(1)
      expect(swarmitRow.querySelector('svg')).toBeVisible()
    })

    swarmitRow.insertAdjacentHTML('afterbegin', '<span aria-hidden="true"><svg></svg></span>')
    await waitFor(() => {
      expect(swarmitRow.querySelectorAll('svg')).toHaveLength(1)
      expect(overlay.querySelectorAll('svg')).toHaveLength(1)
    })
    swarmitRow.firstElementChild?.remove()
    await waitFor(() => {
      expect(swarmitRow.querySelector('svg')).toHaveAttribute('stroke', 'currentColor')
      expect(overlay.querySelectorAll('svg')).toHaveLength(1)
    })

    swarmitRow.setAttribute('id', 'dsh-slash-option-skill-2')
    await waitFor(() => {
      expect(swarmitRow.querySelector('svg')).toBeNull()
      expect(overlay.querySelectorAll('svg')).toHaveLength(0)
    })
    swarmitRow.setAttribute('id', 'dsh-slash-option-command-0')
    await waitFor(() => expect(overlay.querySelectorAll('svg')).toHaveLength(1))

    swarmitRow.firstElementChild?.setAttribute('aria-hidden', 'true')
    await waitFor(() => {
      expect(swarmitRow.querySelector('svg')).toBeNull()
      expect(overlay.querySelectorAll('svg')).toHaveLength(0)
    })
    swarmitRow.firstElementChild?.removeAttribute('aria-hidden')
    await waitFor(() => expect(overlay.querySelectorAll('svg')).toHaveLength(1))

    beatRow.remove()
    swarmitLabel.nodeValue = 'beat'
    await waitFor(() => {
      expect(swarmitRow.querySelector('svg')).toBeNull()
      expect(overlay.querySelectorAll('svg')).toHaveLength(0)
    })
  } finally {
    unmount()
    overlay.remove()
    harness.disposeEffects()
  }
  expect(overlay.querySelector('svg')).toBeNull()
})
