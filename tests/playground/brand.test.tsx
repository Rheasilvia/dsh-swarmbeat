import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { BrandPreview } from '@playground/BrandPreview'
import { expectNoA11yViolations } from '../client/helpers/a11y-helper.ts'

afterEach(cleanup)

it('shows an empty board, active collaboration and a finished session for visual review', async () => {
  const { container } = render(<BrandPreview icon="icon.svg" />)
  const emptyBoard = screen.getByRole('region', { name: 'Swarm Board' })
  expect(within(emptyBoard).getByRole('status')).toHaveTextContent(/No posts yet/)
  expect(within(emptyBoard).getByRole('status')).toBeVisible()
  expect(screen.getByRole('region', { name: 'Stall Recovery Drill (Running)' })).toHaveTextContent(
    'Stall Recovery Drill',
  )
  expect(screen.getByRole('region', { name: 'Swarm' })).toHaveTextContent('API & Web Delivery')
  await expectNoA11yViolations(container)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open Swarm Board' }))
  expect(screen.getByRole('heading', { name: 'Stall Recovery Drill', level: 2 })).toBeVisible()
})
