import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { TaskBoardSnapshot } from '@shared'
import { createStaticBoardSyncState } from '@client/sync'
import { deriveHiveSummary, SwarmBoardTab } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

const TASK_FIXTURE: TaskBoardSnapshot = {
  swarmId: 't08-ui',
  version: 5,
  eventHead: 5,
  goal: {
    title: 'Ship Plan C parser',
    line: 'All checks green',
    revision: 1,
    updated_at: '2026-12-23T00:00:00Z',
  },
  threads: [{ id: 'th-core', title: 'Core', revision: 1, updated_at: '2026-12-23T00:00:00Z' }],
  tasks: [
    ...['d1', 'd2', 'd3'].map((id) => ({
      id,
      thread_id: 'th-core',
      title: `Completed ${id}`,
      state: 'done' as const,
      owner: 'alpha',
      review_policy: 'ordinary' as const,
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: null,
      brief_seq: 1,
      refs: [1],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    })),
    {
      id: 'w1',
      thread_id: 'th-core',
      title: 'Waiting task',
      state: 'waiting',
      owner: 'alpha',
      review_policy: 'ordinary',
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: { reason: 'Need fixture', provider_type: 'member', provider_id: 'beta' },
      brief_seq: 2,
      refs: [2],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    },
    {
      id: 'r1',
      thread_id: 'th-core',
      title: 'Review task',
      state: 'review',
      owner: 'alpha',
      review_policy: 'independent',
      reviewer_id: 'api-reviewer',
      assignment_version: 2,
      revision: 2,
      waiting: null,
      brief_seq: 3,
      refs: [3],
      progress: null,
      active_submission_id: 'sub-1',
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    },
    ...['p1', 'p2'].map((id) => ({
      id,
      thread_id: 'th-core',
      title: `Active ${id}`,
      state: 'in_progress' as const,
      owner: 'alpha',
      review_policy: 'ordinary' as const,
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: null,
      brief_seq: 4,
      refs: [4],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    })),
    {
      id: 'w2',
      thread_id: 'th-core',
      title: 'User input wait',
      state: 'waiting',
      owner: 'alpha',
      review_policy: 'ordinary',
      reviewer_id: null,
      assignment_version: 1,
      revision: 1,
      waiting: { reason: 'Need API key', provider_type: 'user' },
      brief_seq: 5,
      refs: [5],
      progress: null,
      active_submission_id: null,
      accepted_submission_id: null,
      created_at: '2026-12-23T00:00:00Z',
      updated_at: '2026-12-23T00:00:00Z',
    },
  ],
  submissions: [],
  verdicts: [],
}

describe('Ticket 08 authoritative Host progress & Narrator commentary', () => {
  afterEach(() => {
    cleanup()
  })

  it('shows 37.5% Host progress, owner vs provider vs reviewer, collapsible done group, and ignores conflicting Narrator claims', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const fakeOverview =
      base.overview !== null
        ? {
            ...base.overview,
            as_of_seq: 1,
            headline: 'ALL 8 TASKS 100% DONE!',
          }
        : null

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 10, task_version: 5 },
          messages: base.messages,
          graph: base.graph,
          overview: fakeOverview,
        })}
        tasksOverride={TASK_FIXTURE}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const hostSection = screen.getByTestId('host-task-overview')
    expect(within(hostSection).getByText(/37\.5%/)).toBeTruthy()
    expect(within(hostSection).getByText(/3\/8/)).toBeTruthy()
    expect(within(hostSection).getByText(/beta/)).toBeTruthy()
    expect(within(hostSection).getByText(/api-reviewer/)).toBeTruthy()

    const doneToggle = within(hostSection).getByRole('button', { name: /completed/i })
    expect(doneToggle.getAttribute('aria-expanded')).toBe('false')
    await user.click(doneToggle)
    expect(doneToggle.getAttribute('aria-expanded')).toBe('true')
    expect(within(hostSection).getByText('Completed d1')).toBeTruthy()

    const commentary = screen.getByTestId('narrator-commentary-section')
    expect(within(commentary).getByText(/Narrator commentary/i)).toBeTruthy()
    expect(within(commentary).getByText(/ALL 8 TASKS 100% DONE!/)).toBeTruthy()

    const hive = deriveHiveSummary({
      snapshot: { ...base.snapshot, head: 10, task_version: 5 },
      messages: base.messages,
      overview: fakeOverview,
      cursorIndex: base.messages.length,
      tasks: TASK_FIXTURE,
    })
    expect(hive.doneTasks).toBe(3)
    expect(hive.totalTasks).toBe(8)
    expect(hive.hasHostTasks).toBe(true)
    expect(hive.groups).toHaveLength(1)
    expect(hive.groups[0]).toMatchObject({ title: 'Core', doneCount: 3, totalCount: 8 })

    await expectNoA11yViolations(container)
  })

  it('never shows contradictory In progress and Accepted badges simultaneously', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const contradictoryTask: TaskBoardSnapshot = {
      ...TASK_FIXTURE,
      tasks: [
        {
          ...TASK_FIXTURE.tasks[4]!,
          state: 'in_progress',
          accepted_submission_id: 'sub-stale',
        },
      ],
    }
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 10, task_version: 5 },
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
        })}
        tasksOverride={contradictoryTask}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    const hostSection = screen.getByTestId('host-task-overview')
    expect(within(hostSection).getByText('In progress')).toBeTruthy()
    expect(within(hostSection).queryByText(/sub-stale/)).toBeNull()
  })

  it('renders StallBanner, Retired member group, and ZH locale parity with zero axe violations', async () => {
    const planC = SWARM_SCENARIO_FIXTURES['plan-c']
    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: planC.snapshot,
          messages: planC.messages,
          graph: planC.graph,
          overview: planC.overview,
        })}
        initialTab="members"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-stall-banner')).toHaveTextContent(/Stall alert/i)
    expect(screen.getByRole('region', { name: 'Retired' })).toBeInTheDocument()
    expect(screen.getByText('@worker-retired')).toBeInTheDocument()
    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: planC.snapshot,
          messages: planC.messages,
          graph: planC.graph,
          overview: planC.overview,
        })}
        initialTab="members"
        t={createClientTranslator('zh')}
      />,
    )
    expect(screen.getByTestId('swarm-stall-banner')).toHaveTextContent('停滞提示')
    expect(screen.getByRole('region', { name: '已退场' })).toBeInTheDocument()
    await expectNoA11yViolations(container)
  })

  it('excludes late joiners from historical @all in client filter via addressed_members and shows unposted members', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const members = [
      ...base.snapshot.members,
      {
        ...base.snapshot.members[0]!,
        name: 'late-member',
        role: 'worker' as const,
        state: 'waiting' as const,
        status: 'waiting' as const,
        last_post: '—',
      },
    ]
    const msgs = [
      {
        seq: 1,
        agent: 'coordinator',
        text: '@all initial announcement',
        time: '2026-12-23T00:00:00Z',
        channel: 'main',
        mentions: [],
        all: true as const,
        addressed_members: [base.snapshot.members[0]!.name],
      },
    ]
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 1, members },
          messages: msgs,
          graph: base.graph,
          overview: base.overview,
        })}
        initialTab="board"
        t={createClientTranslator('en')}
      />,
    )
    const lateChip = screen.getByRole('button', { name: '@late-member' })
    await user.click(lateChip)
    await user.click(screen.getByRole('button', { name: 'To' }))
    expect(screen.queryByText('@all initial announcement')).toBeNull()
  })
})
