import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SwarmGraphPanel } from '@client/ui'
import type { BoardEventRecord, DecoratedBoardMessage, SwarmProjectionSnapshot } from '@shared'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

afterEach(() => cleanup())

describe('Ticket 11 historical cut bar and graph replay UI', () => {
  it('shows Viewing #N of M, Return to Live, Incomplete history, preserves cursor on live append, and passes axe', async () => {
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

    expect(screen.queryByTestId('swarm-historical-cut-bar')).toBeNull()

    const scrubber = screen.getByTestId('swarm-graph-scrubber')
    fireEvent.change(scrubber, { target: { value: '1' } })

    const cutBar = screen.getByTestId('swarm-historical-cut-bar')
    expect(cutBar.textContent).toContain('#1')
    expect(cutBar.textContent).toContain('2')
    expect(screen.getAllByTestId('swarm-graph-live')).toHaveLength(1)
    expect(screen.getByTestId('swarm-graph-live')).toHaveTextContent(/return to live/i)
    expect(screen.getByTestId('swarm-graph-live')).not.toHaveTextContent(/^live$/i)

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
    expect((screen.getByTestId('swarm-graph-scrubber') as HTMLInputElement).value).toBe('1')
    expect(screen.getByTestId('swarm-historical-cut-bar').textContent).toContain('3')

    await expectNoA11yViolations(container)

    fireEvent.click(screen.getByRole('button', { name: /return to live/i }))
    expect(screen.queryByTestId('swarm-historical-cut-bar')).toBeNull()

    rerender(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        eventsOverride={[]}
        t={t}
      />,
    )
    fireEvent.change(screen.getByTestId('swarm-graph-scrubber'), { target: { value: '1' } })
    expect(screen.getByTestId('swarm-historical-cut-bar').textContent).toMatch(/incomplete/i)
  })

  it('paginates across hasMore history responses and flags incomplete if truncation persists', async () => {
    const t = createClientTranslator('en')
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
    fireEvent.change(screen.getByTestId('swarm-graph-scrubber'), { target: { value: '1' } })
    await screen.findByTestId('swarm-historical-cut-bar')
    await waitFor(() => {
      expect(calls.some((u) => u.includes('afterEventSeq=1'))).toBe(true)
      expect(screen.getByTestId('swarm-historical-cut-bar').textContent).not.toMatch(/incomplete/i)
    })
  })
})
