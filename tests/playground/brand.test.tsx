import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { BrandPreview } from '@playground/BrandPreview'
import { expectNoA11yViolations } from '../client/helpers/a11y-helper.ts'

afterEach(cleanup)

it('shows an empty board, active collaboration and a finished session for visual review', async () => {
  const { container } = render(<BrandPreview icon="icon.svg" />)
  expect(screen.getByTestId('swarm-board-idle')).toBeVisible()
  expect(screen.getByTestId('swarm-status-bar')).toHaveTextContent('Stall Recovery Drill')
  expect(screen.getByTestId('swarm-session-section')).toHaveTextContent('API & Web Delivery')
  await expectNoA11yViolations(container)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open Swarm Board' }))
  expect(screen.getByRole('heading', { name: 'Stall Recovery Drill', level: 2 })).toBeVisible()
})
