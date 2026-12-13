import { render, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin } from './helpers/client-slot-harness.ts'

it('shows one decorative icon only on the /beat command as DSH reuses menu rows', async () => {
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
  const { unmount } = render(<Overlay sessionId="root" />, { container: slot })
  try {
    overlay.insertAdjacentHTML(
      'afterbegin',
      `<div data-trigger-menu>
        <div role="listbox" aria-label="Suggestions">
          <button id="dsh-slash-option-command-0" role="option" aria-selected="true">
            <span>beat</span><span>Command</span>
          </button>
          <button id="dsh-slash-option-skill-0" role="option" aria-selected="false">
            <span>beat</span><span>Skill</span>
          </button>
        </div>
      </div>`,
    )
    const command = within(overlay).getByRole('option', { name: /^beat\s*Command$/ })
    const label = within(command).getByText('beat').firstChild
    if (!label) throw new Error('Missing command label')
    await waitFor(() => expect(command.querySelector('svg')).toBeVisible())
    const icon = command.querySelector('svg')
    expect(icon).toHaveAttribute('aria-hidden', 'true')
    expect(icon).toHaveAttribute('fill', 'none')
    expect(icon).toHaveAttribute('stroke', 'currentColor')
    expect(overlay.querySelectorAll('svg')).toHaveLength(1)
    await expectNoA11yViolations(overlay)

    label.nodeValue = 'beatles'
    await waitFor(() => expect(overlay.querySelector('svg')).toBeNull())
    label.nodeValue = 'beat'
    await waitFor(() => expect(command.querySelector('svg')).toBeVisible())
    command.insertAdjacentHTML('afterbegin', '<span aria-hidden="true"><svg></svg></span>')
    await waitFor(() => expect(command.querySelectorAll('svg')).toHaveLength(1))
    command.firstElementChild?.remove()
    await waitFor(() => expect(command.querySelector('svg')).toBeVisible())
    command.setAttribute('id', 'dsh-slash-option-skill-1')
    await waitFor(() => expect(overlay.querySelector('svg')).toBeNull())
    command.setAttribute('id', 'dsh-slash-option-command-0')
    await waitFor(() => expect(command.querySelector('svg')).toBeVisible())
    command.firstElementChild?.setAttribute('aria-hidden', 'true')
    await waitFor(() => expect(overlay.querySelector('svg')).toBeNull())
    command.firstElementChild?.removeAttribute('aria-hidden')
    await waitFor(() => expect(command.querySelector('svg')).toBeVisible())
  } finally {
    unmount()
    overlay.remove()
    harness.disposeEffects()
  }
  expect(overlay.querySelector('svg')).toBeNull()
})
