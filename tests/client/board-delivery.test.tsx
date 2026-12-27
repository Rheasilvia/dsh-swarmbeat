import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { createClientTranslator } from './helpers/translator.ts'

afterEach(cleanup)

it('refreshes an open receipt on a same-head snapshot and ignores an obsolete retry', async () => {
  const user = userEvent.setup()
  const plan = SWARM_SCENARIO_FIXTURES['plan-c']
  const t = createClientTranslator('en')
  const requests: Array<(response: Response) => void> = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!url.includes('/messages/delivery')) return new Response('{}', { status: 404 })
    return new Promise<Response>((resolve) => requests.push(resolve))
  }
  const receipt = (status: 'failed' | 'queued' | 'admitted') =>
    new Response(
      JSON.stringify({
        seq: 1,
        legacy: false,
        unresolved: [],
        warnings: [],
        recipients: [
          {
            recipient: 'api-owner',
            status,
            read_status: status === 'admitted' ? 'read' : 'unread',
            ...(status === 'failed' ? { reason: 'Missing working copy' } : {}),
          },
        ],
      }),
    )
  const board = () => (
    <SwarmBoardTab
      syncState={createStaticBoardSyncState({
        snapshot: { ...plan.snapshot, head: 1 },
        messages: plan.messages.slice(0, 1),
        graph: plan.graph,
        overview: plan.overview,
      })}
      tasksOverride={plan.tasks!}
      initialTab="board"
      t={t}
      fetchImpl={fetchImpl}
    />
  )
  const { rerender } = render(board())
  const toggle = screen.getByRole('button', { name: 'Receipts' })
  expect(requests).toHaveLength(0)
  await user.click(toggle)
  await act(async () => requests[0]!(receipt('failed')))
  expect(screen.getByText('Missing working copy')).toBeVisible()
  rerender(board())
  rerender(board())
  expect(requests).toHaveLength(3)
  await act(async () => requests[2]!(receipt('admitted')))
  await act(async () => requests[1]!(receipt('queued')))
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('admitted')).toBeVisible()
  expect(screen.getByText('read')).toBeVisible()
  expect(screen.queryByText('Missing working copy')).toBeNull()
  await user.click(toggle)
  rerender(board())
  expect(requests).toHaveLength(3)
})
