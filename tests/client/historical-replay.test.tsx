import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { SwarmGraphPanel } from '@client/ui'
import type { BoardEventRecord, DecoratedBoardMessage, SwarmProjectionSnapshot } from '@shared'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

afterEach(() => cleanup())

describe('Ticket 11 historical cut bar and graph replay UI', () => {
  it('shows Viewing #N of M, Return to Live, Incomplete history, preserves cursor on live append, and passes axe', async () => {
    const user = userEvent.setup()
    const t = createClientTranslator('en')
    const ts = '2026-12-23T12:00:00.000Z'
    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 'replay-ui',
      title: 'Replay Swarm',
      head: 2,
      finished: false,
      counts: { members: 2, live: 2, waiting: 1, working: 1, killed: 0 },
      members: [
        {
          name: 'coordinator',
          role: 'coordinator',
          state: 'waiting',
          status: 'waiting',
          paused: false,
          finished: false,
          parked_on: '',
          read: 2,
          last_post: '#1',
          model: 'm',
          channels: ['main'],
          home_channel: 'main',
          workspace: null,
          fork_of: null,
          killed: false,
          conversation_id: 'c1',
        },
        {
          name: 'alpha',
          role: 'worker',
          state: 'working',
          status: 'working',
          paused: false,
          finished: false,
          parked_on: '',
          read: 2,
          last_post: '#2',
          model: 'm',
          channels: ['main'],
          home_channel: 'main',
          workspace: null,
          fork_of: null,
          killed: false,
          conversation_id: 'c2',
        },
      ],
      channels: [
        { name: 'main', topic: '', created_by: 'coordinator', archived: false, default: true },
      ],
    }
    const messages: DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'coordinator',
        text: '@alpha draft brief',
        time: ts,
        channel: 'main',
        mentions: ['alpha'],
      },
      {
        seq: 2,
        agent: 'alpha',
        text: '@coordinator final update',
        time: ts,
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]
    const events: BoardEventRecord[] = [
      {
        event_seq: 1,
        board_seq: 0,
        cut_phase: 'between_posts',
        time: ts,
        actor: 'coordinator',
        type: 'task_created',
        object_id: 't1',
        data: {
          task: {
            id: 't1',
            thread_id: 'th-1',
            title: 'Draft',
            state: 'blocked',
            owner: 'alpha',
            review_policy: 'ordinary',
            reviewer_id: null,
            assignment_version: 1,
            revision: 1,
            waiting: null,
            brief_seq: null,
            refs: [],
            progress: null,
            active_submission_id: null,
            accepted_submission_id: null,
            created_at: ts,
            updated_at: ts,
          },
        },
      },
    ]

    const { container, rerender } = render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        eventsOverride={events}
        t={t}
      />,
    )

    expect(screen.queryByRole('status')).toBeNull()

    const scrubber = screen.getByRole('slider', { name: 'Timeline scrubber' })
    fireEvent.change(scrubber, { target: { value: '1' } })

    const cutBar = screen.getByRole('status')
    expect(cutBar.textContent).toContain('#1')
    expect(cutBar.textContent).toContain('2')
    expect(screen.getAllByRole('button', { name: /return to live/i })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /^live$/i })).toBeNull()

    const appendedMessages: DecoratedBoardMessage[] = [
      ...messages,
      {
        seq: 3,
        agent: 'alpha',
        text: '@coordinator live tail post',
        time: ts,
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]
    rerender(
      <SwarmGraphPanel
        snapshot={{ ...snapshot, head: 3 }}
        messages={appendedMessages}
        graph={{ nodes: [], edges: [] }}
        eventsOverride={events}
        t={t}
      />,
    )
    expect(
      (screen.getByRole('slider', { name: 'Timeline scrubber' }) as HTMLInputElement).value,
    ).toBe('1')
    expect(screen.getByRole('status').textContent).toContain('3')

    await expectNoA11yViolations(container)

    await user.click(screen.getByRole('button', { name: /return to live/i }))
    expect(screen.queryByRole('status')).toBeNull()

    rerender(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        eventsOverride={[]}
        t={t}
      />,
    )
    fireEvent.change(screen.getByRole('slider', { name: 'Timeline scrubber' }), {
      target: { value: '1' },
    })
    expect(screen.getByRole('status').textContent).toMatch(/incomplete/i)
  })

  async function renderPagedReplay(fetchMock: typeof fetch) {
    const t = createClientTranslator('en')
    const ts = '2026-12-23T12:00:00.000Z'
    render(
      <SwarmGraphPanel
        snapshot={{
          swarmId: 'page-ui',
          title: 'Page Swarm',
          head: 2,
          finished: false,
          counts: { members: 1, live: 1, waiting: 1, working: 0, killed: 0 },
          members: [],
          channels: [
            { name: 'main', topic: '', created_by: 'coordinator', archived: false, default: true },
          ],
        }}
        messages={[
          { seq: 1, agent: 'coordinator', text: 'p1', time: ts, channel: 'main', mentions: [] },
          { seq: 2, agent: 'coordinator', text: 'p2', time: ts, channel: 'main', mentions: [] },
        ]}
        graph={{ nodes: [], edges: [] }}
        fetchImpl={fetchMock}
        t={t}
      />,
    )
    await act(async () => {
      fireEvent.change(screen.getByRole('slider', { name: 'Timeline scrubber' }), {
        target: { value: '1' },
      })
    })
  }

  it.each([
    { limit: 'repeated cursor', pages: 2 },
    { limit: '25-page cap', pages: 25 },
  ])(
    'stops at the $limit and reports incomplete history despite a valid checkpoint',
    async ({ pages }) => {
      const cursors: Array<string | null> = []
      const fetchPage: typeof fetch = async (input) => {
        const url = new URL(input instanceof Request ? input.url : input, 'http://localhost')
        cursors.push(url.searchParams.get('afterEventSeq'))
        const seq = cursors.length
        return Response.json({
          events: [
            {
              event_seq: seq,
              board_seq: 0,
              cut_phase: 'between_posts',
              time: '2026-12-23T12:00:00.000Z',
              actor: 'coordinator',
              type: 'goal_updated',
              data: {},
              ...(seq === 1
                ? {
                    checkpoint: {
                      goal: null,
                      threads: [],
                      tasks: [],
                      members: {},
                      finished: false,
                    },
                  }
                : {}),
            },
          ],
          hasMore: true,
          nextAfterEventSeq: pages === 2 ? 1 : seq,
          incomplete: false,
        })
      }
      await renderPagedReplay(fetchPage)
      expect(cursors).toEqual([null, ...Array.from({ length: pages - 1 }, (_, i) => String(i + 1))])
      expect(screen.getByRole('status')).toHaveTextContent(/incomplete/i)
    },
  )

  it('paginates across hasMore history responses and flags incomplete if truncation persists', async () => {
    const ts = '2026-12-23T12:00:00.000Z'
    const calls: string[] = []
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      if (!url.includes('afterEventSeq=')) {
        return new Response(
          JSON.stringify({
            events: [
              {
                event_seq: 1,
                board_seq: 0,
                cut_phase: 'between_posts',
                time: ts,
                actor: 'coordinator',
                type: 'member_added',
                data: { member: { name: 'alpha', role: 'worker', killed: false } },
                checkpoint: { goal: null, threads: [], tasks: [], members: {}, finished: false },
              },
            ],
            hasMore: true,
            nextAfterEventSeq: 1,
            incomplete: true,
          }),
        )
      }
      return new Response(
        JSON.stringify({
          events: [
            {
              event_seq: 2,
              board_seq: 1,
              cut_phase: 'between_posts',
              time: ts,
              actor: 'coordinator',
              type: 'goal_updated',
              data: { goal: { title: 'Paginated Goal', revision: 1, updated_at: ts } },
            },
          ],
          hasMore: false,
          nextAfterEventSeq: 2,
          incomplete: false,
        }),
      )
    }
    await renderPagedReplay(fetchMock)
    await screen.findByRole('status')
    await waitFor(() => {
      expect(calls.some((u) => u.includes('afterEventSeq=1'))).toBe(true)
      expect(screen.getByRole('status').textContent).not.toMatch(/incomplete/i)
    })
  })
})
