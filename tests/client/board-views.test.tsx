import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DecoratedBoardMessage, SwarmMemberView } from '@shared'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

describe('SwarmBoardTab virtualized feed, bug fixes, and preference wiring', () => {
  afterEach(() => {
    cleanup()
  })

  it('clears highlighted #seq when re-enabling Follow and filters @agent case-insensitively', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const mixedMessages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'coordinator',
        text: '@Alice build endpoint',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: ['Alice'],
      },
      {
        seq: 2,
        agent: 'Alice',
        text: 'See #1 for details',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]
    const mixedSnapshot = {
      ...base.snapshot,
      head: 2,
      members: base.snapshot.members.map((member) =>
        member.name === 'api' ? { ...member, name: 'Alice' } : member,
      ),
    }

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: mixedSnapshot,
          messages: mixedMessages,
          graph: base.graph,
          overview: base.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )

    const jumpBtn = screen.getByRole('button', { name: 'Jump to #1' })
    await user.click(jumpBtn)
    const seq1Card = screen
      .getAllByTestId('swarm-board-post')
      .find((el) => el.dataset['seq'] === '1')
    expect(seq1Card?.dataset['highlighted']).toBe('true')

    const followBtn = screen.getByRole('button', { name: 'Follow paused' })
    expect(followBtn).toHaveAttribute('aria-pressed', 'false')
    await user.click(followBtn)
    expect(screen.getByRole('button', { name: 'Following' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(
      screen.getAllByTestId('swarm-board-post').some((el) => el.dataset['highlighted'] === 'true'),
    ).toBe(false)

    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    await user.click(screen.getByTestId('swarm-graph-node-alice'))
    await user.click(screen.getByTestId('swarm-graph-filter-agent'))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    const filtered = screen.getAllByTestId('swarm-board-post')
    expect(filtered).toHaveLength(1)
    expect(filtered[0]).toHaveTextContent('@Alice')
  })

  it('windows long 150-post feeds via @tanstack/react-virtual and jumps cleanly to extremes', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const manyMessages: DecoratedBoardMessage[] = []
    for (let seq = 1; seq <= 150; seq += 1) {
      manyMessages.push({
        seq,
        agent: seq % 2 === 0 ? 'api' : 'web',
        text:
          seq === 150
            ? 'Final check referencing #1'
            : `Progress item #${String(seq)} on main pipeline`,
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      })
    }

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 150 },
          messages: manyMessages,
          graph: base.graph,
          overview: base.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )

    const feed = screen.getByTestId('swarm-board-feed')
    const initialPosts = screen.getAllByTestId('swarm-board-post')
    expect(initialPosts.length).toBeGreaterThan(0)
    expect(initialPosts.length).toBeLessThan(40)

    Object.defineProperty(feed, 'clientHeight', { value: 640, configurable: true })
    Object.defineProperty(feed, 'scrollHeight', { value: 20000, configurable: true })
    await user.click(screen.getByRole('button', { name: 'Following' }))
    await user.click(screen.getByRole('button', { name: 'Follow paused' }))
    fireEvent.scroll(feed)
    const afterFollowEnd = screen.getAllByTestId('swarm-board-post')
    expect(afterFollowEnd.length).toBeLessThan(40)
    expect(afterFollowEnd.some((el) => el.dataset['seq'] === '150')).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Jump to #1' }))
    fireEvent.scroll(feed)
    const post1 = screen.getAllByTestId('swarm-board-post').find((el) => el.dataset['seq'] === '1')
    expect(post1).toBeDefined()
    expect(post1?.dataset['highlighted']).toBe('true')
  })

  it('localizes overview workstream states in Chinese instead of exposing raw enum keys', () => {
    const base = SWARM_SCENARIO_FIXTURES.quota
    const blockedSnapshot = {
      ...base.snapshot,
      finished: false,
      members: base.snapshot.members.map((member) =>
        member.role === 'worker'
          ? { ...member, finished: false, paused: true, state: 'waiting' as const }
          : member,
      ),
    }
    const blockedMessages = base.messages.filter((msg) => !msg.text.includes('[done]'))
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: blockedSnapshot,
          messages: blockedMessages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('zh')}
      />,
    )

    expect(screen.getByText('阻塞中')).toBeInTheDocument()
    expect(screen.queryByText('blocked')).toBeNull()
  })

  it('persists Board activeTab/follow across unmount/remount', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const fixture = SWARM_SCENARIO_FIXTURES.default

    const { unmount } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
        })}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Following' }))
    await user.click(screen.getByRole('tab', { name: 'Members' }))

    unmount()

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
        })}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true')

    await user.click(screen.getByRole('tab', { name: 'Board' }))
    expect(screen.getByRole('button', { name: 'Follow paused' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    prefsStore.dispose()
  })

  it('passes axe-core A11y checks across Board, Members, and Overview tabs', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )

    await expectNoA11yViolations(container)
    await user.click(screen.getByRole('tab', { name: 'Members' }))
    await expectNoA11yViolations(container)
    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await expectNoA11yViolations(container)
  })

  it('toggles quick filters on/off, resets filters on jumpSeq, and clears highlights on search', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const messages: readonly DecoratedBoardMessage[] = [
      ...base.messages,
      {
        seq: 7,
        agent: 'api',
        text: '@coordinator [checkpoint] contract validated.',
        time: '2026-12-10T12:04:20.000Z',
        channel: 'review',
        mentions: ['coordinator'],
      },
    ]
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages,
          graph: base.graph,
          overview: base.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )

    const milestonesBtn = screen.getByRole('button', { name: 'Milestones' })
    await user.click(milestonesBtn)
    expect(milestonesBtn).toHaveAttribute('aria-pressed', 'true')
    const milestoneCount = screen.getAllByTestId('swarm-board-post').length
    expect(milestoneCount).toBeLessThan(messages.length)

    await user.click(milestonesBtn)
    expect(milestonesBtn).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getAllByTestId('swarm-board-post')).toHaveLength(messages.length)

    await user.selectOptions(screen.getByRole('combobox', { name: 'Channel filter' }), 'review')
    await user.click(screen.getByRole('button', { name: '[checkpoint]' }))
    await user.type(screen.getByRole('searchbox'), 'contract')
    expect(screen.getAllByTestId('swarm-board-post')).toHaveLength(1)

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await user.click(screen.getByRole('button', { name: '#4' }))
    expect(screen.getByRole('combobox', { name: 'Channel filter' })).toHaveValue('__all__')
    expect(screen.getByRole('searchbox')).toHaveValue('')
    expect(screen.getByRole('button', { name: '[checkpoint]' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(
      screen.getAllByTestId('swarm-board-post').some((el) => el.dataset['highlighted'] === 'true'),
    ).toBe(true)

    await user.type(screen.getByRole('searchbox'), 'Board')
    const searchedPosts = screen.getAllByTestId('swarm-board-post')
    expect(searchedPosts.length).toBeGreaterThan(0)
    expect(searchedPosts.some((el) => el.dataset['highlighted'] === 'true')).toBe(false)
  })

  it('derives overview ignoring backticked/fenced/mid-sentence tags, resolves title/member states, and matches workstream IDs', async () => {
    const user = userEvent.setup()
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()
    const snapshot = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot,
      swarmId: 's-overview-derived',
      title: '   ',
      head: 4,
      finished: false,
      members: [
        {
          ...baseMember,
          name: 'coordinator',
          role: 'coordinator' as const,
          state: 'working' as const,
          dsh_session_id: 'sess-coord',
        },
        {
          ...baseMember,
          name: 'Alice',
          role: 'worker' as const,
          state: 'working' as const,
          dsh_session_id: 'sess-alice',
        },
        {
          ...baseMember,
          name: 'bob',
          role: 'worker' as const,
          state: 'waiting' as const,
          paused: true,
        },
        {
          ...baseMember,
          name: '___',
          role: 'worker' as const,
          state: 'working' as const,
          finished: true,
          paused: true,
          killed: true,
          dsh_session_id: 'sess-sym',
        },
        {
          ...baseMember,
          name: 'charlie',
          role: 'worker' as const,
          state: 'working' as const,
          killed: true,
          dsh_session_id: '',
        },
      ],
    }
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'Alice',
        text: 'Documented `[done]`, `[checkpoint]`, and `@all` in inline code:\n```\n@all inside fence\n[done] inside fence\n```',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'bob',
        text: '@stuck [nudge] please continue and post @coordinator [done].',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot,
          messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )

    expect(screen.getByRole('heading', { name: 'Swarm Board' })).toBeInTheDocument()
    const overviewRegion = screen.getByRole('region', { name: 'Workstreams' })
    expect(within(overviewRegion).getByText('@Alice').closest('article')).toHaveTextContent(
      'active',
    )
    expect(within(overviewRegion).getByText('@bob').closest('article')).toHaveTextContent('blocked')
    expect(within(overviewRegion).getByText('@___').closest('article')).toHaveTextContent('done')
    expect(screen.queryByRole('region', { name: 'Milestones' })).toBeNull()

    const symCard = within(overviewRegion).getByText('@___').closest('article')!
    await user.click(within(symCard).getByRole('button', { name: 'Chat' }))
    expect(onOpenWorkerChat).toHaveBeenCalledWith(expect.objectContaining({ name: '___' }))

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    const activeGroup = screen.getByRole('region', { name: 'Active members' })
    const terminatedGroup = screen.getByRole('region', { name: 'Terminated members' })
    expect(within(activeGroup).queryByRole('button', { name: '@coordinator' })).toBeNull()
    expect(within(activeGroup).getByRole('button', { name: '@Alice' })).toBeInTheDocument()
    expect(within(activeGroup).queryByRole('button', { name: '@bob' })).toBeNull()
    expect(within(terminatedGroup).queryByRole('button', { name: '@charlie' })).toBeNull()
    expect(within(terminatedGroup).getByText('@___').closest('div')).toHaveTextContent('done')
    expect(within(terminatedGroup).getByText('@charlie').closest('div')).toHaveTextContent('killed')

    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    expect(screen.queryByTestId('swarm-graph-all-badge')).toBeNull()
    const aliceNode = screen.getByTestId('swarm-graph-node-alice')
    expect(aliceNode).toHaveAttribute('data-no-mention', 'true')
    expect(aliceNode).toHaveAttribute('aria-label', expect.stringContaining('@Alice '))
  })

  it('derives the verifier badge strictly from ^verifier(-\\d+)?$ while keeping snapshot roles as worker', async () => {
    const user = userEvent.setup()
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
      { ...baseMember, name: 'verifier', role: 'worker', state: 'waiting' },
      { ...baseMember, name: 'verifier-2', role: 'worker', state: 'working' },
      { ...baseMember, name: 'verifier-alt', role: 'worker', state: 'waiting' },
      { ...baseMember, name: 'alpha-verifier', role: 'worker', state: 'waiting' },
      { ...baseMember, name: 'reviewer', role: 'worker', state: 'waiting' },
    ]
    const snapshot = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot,
      head: 0,
      finished: false,
      counts: { members: members.length, live: members.length, waiting: 5, working: 1, killed: 0 },
      members,
    }

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot,
          messages: [],
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="members"
        t={createClientTranslator('en')}
      />,
    )

    expect(
      snapshot.members.filter((m) => m.name !== 'coordinator').every((m) => m.role === 'worker'),
    ).toBe(true)

    for (const [name, expectedRole] of [
      ['verifier', 'verifier'],
      ['verifier-2', 'verifier'],
      ['verifier-alt', 'worker'],
      ['alpha-verifier', 'worker'],
      ['reviewer', 'worker'],
    ] as const) {
      const primary = screen.getByText(`@${name}`).parentElement!
      expect(within(primary).getByText(expectedRole)).toBeInTheDocument()
      const unexpectedRole = expectedRole === 'verifier' ? 'worker' : 'verifier'
      expect(within(primary).queryByText(unexpectedRole)).toBeNull()
    }

    await expectNoA11yViolations(container)

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const workstreams = screen.getByRole('region', { name: 'Workstreams' })
    expect(within(workstreams).getByText('@verifier').closest('article')).toHaveTextContent(
      'verifier · waiting',
    )
    expect(within(workstreams).getByText('@verifier-2').closest('article')).toHaveTextContent(
      'verifier · working',
    )
    expect(within(workstreams).getByText('@reviewer').closest('article')).toHaveTextContent(
      'worker · waiting',
    )
    await expectNoA11yViolations(container)
  })

  it('shows the [checkpoint] quick-filter chip only when a [checkpoint] post exists in the current feed', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const inlineOnlyMessages: readonly DecoratedBoardMessage[] = [
      ...base.messages,
      {
        seq: 7,
        agent: 'api',
        text: 'Mentioned `[checkpoint]` inline without a leading tag.',
        time: '2026-12-10T12:04:15.000Z',
        channel: 'main',
        mentions: [],
      },
    ]

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 7 },
          messages: inlineOnlyMessages,
          graph: base.graph,
          overview: base.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Milestones' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '[done]' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '[checkpoint]' })).toBeNull()
    await expectNoA11yViolations(container)

    const withCheckpointMessages: readonly DecoratedBoardMessage[] = [
      ...inlineOnlyMessages,
      {
        seq: 8,
        agent: 'api',
        text: '@coordinator [checkpoint] contract validated.',
        time: '2026-12-10T12:04:20.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 8 },
          messages: withCheckpointMessages,
          graph: base.graph,
          overview: base.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )

    const checkpointChip = screen.getByRole('button', { name: '[checkpoint]' })
    expect(checkpointChip).toBeInTheDocument()
    await user.click(checkpointChip)
    expect(checkpointChip).toHaveAttribute('aria-pressed', 'true')
    const filteredPosts = screen.getAllByTestId('swarm-board-post')
    expect(filteredPosts).toHaveLength(1)
    expect(filteredPosts[0]).toHaveAttribute('data-seq', '8')
    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.queryByRole('button', { name: '[checkpoint]' })).toBeNull()
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByTestId('swarm-board-post')).toHaveLength(base.messages.length)
  })
})
