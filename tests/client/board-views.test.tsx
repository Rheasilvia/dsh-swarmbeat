import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  DecoratedBoardMessage,
  StageArtifactView,
  SwarmMemberView,
  SwarmProjectionSnapshot,
} from '@shared'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { findBoardStageItem, selectBoardStageItem } from './helpers/stage-nav.ts'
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
        initialTab="board"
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
        initialTab="board"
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
        initialTab="board"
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
        initialTab="board"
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
    await user.click(screen.getByRole('tab', { name: 'Board' }))
    await expectNoA11yViolations(container)
    await user.click(screen.getByRole('tab', { name: 'Members' }))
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
        initialTab="board"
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
        initialTab="board"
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
        initialTab="board"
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
        initialTab="board"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.queryByRole('button', { name: '[checkpoint]' })).toBeNull()
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByTestId('swarm-board-post')).toHaveLength(base.messages.length)
  })

  it('renders Role Avatars for all five roles on Board posts, preserves system dot, marks killed, and ref-counts the sprite host across concurrent mounts', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'working' },
      { ...baseMember, name: 'engine', role: 'worker', state: 'working' },
      { ...baseMember, name: 'verifier', role: 'worker', state: 'waiting' },
      { ...baseMember, name: 'monitor', role: 'monitor', state: 'waiting' },
      { ...baseMember, name: 'narrator', role: 'narrator', state: 'waiting' },
      { ...baseMember, name: 'retired', role: 'worker', state: 'killed', killed: true },
    ]
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'coordinator',
        text: 'Kickoff',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'engine',
        text: 'Working on engine',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 3,
        agent: 'verifier',
        text: 'Checking invariants',
        time: '2026-12-10T10:02:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 4,
        agent: 'verifier-2',
        text: 'Fallback verifier check',
        time: '2026-12-10T10:03:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 5,
        agent: 'monitor',
        text: 'Watchdog healthy',
        time: '2026-12-10T10:04:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 6,
        agent: 'narrator',
        text: 'Overview updated',
        time: '2026-12-10T10:05:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 7,
        agent: 'retired',
        text: 'Final handoff',
        time: '2026-12-10T10:06:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 8,
        agent: 'system',
        text: 'Swarm reopened',
        time: '2026-12-10T10:07:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]
    const syncState = createStaticBoardSyncState({
      snapshot: { ...base.snapshot, head: 8, members },
      messages,
      graph: base.graph,
      overview: base.overview,
    })

    const first = render(
      <SwarmBoardTab syncState={syncState} initialTab="board" t={createClientTranslator('en')} />,
    )
    const second = render(
      <SwarmBoardTab syncState={syncState} initialTab="board" t={createClientTranslator('en')} />,
    )

    const symbols = Array.from(document.body.querySelectorAll('symbol[id^="swarmbeat-bee-"]'))
    expect(symbols.map((el) => el.id).sort()).toEqual([
      'swarmbeat-bee-coordinator',
      'swarmbeat-bee-monitor',
      'swarmbeat-bee-narrator',
      'swarmbeat-bee-verifier',
      'swarmbeat-bee-worker',
    ])
    for (const symbol of symbols) {
      expect(symbol.getAttribute('viewBox')).toBe('0 0 100 100')
      expect(symbol.querySelector('title')).toBeNull()
      expect(symbol.querySelector('style')).toBeNull()
    }

    const posts = within(first.container).getAllByTestId('swarm-board-post')
    expect(posts).toHaveLength(8)

    const expectedRolesBySeq: ReadonlyArray<readonly [string, string]> = [
      ['1', 'coordinator'],
      ['2', 'worker'],
      ['3', 'verifier'],
      ['4', 'verifier'],
      ['5', 'monitor'],
      ['6', 'narrator'],
      ['7', 'worker'],
    ]
    for (const [seq, expectedRole] of expectedRolesBySeq) {
      const post = posts.find((el) => el.dataset['seq'] === seq)!
      const avatar = post.querySelector('[data-member-role]')
      expect(avatar).not.toBeNull()
      expect(avatar).toHaveAttribute('data-member-role', expectedRole)
      expect(avatar?.querySelector('use')).toHaveAttribute('href', `#swarmbeat-bee-${expectedRole}`)
      if (seq === '7') {
        expect(avatar).toHaveAttribute('data-killed', 'true')
      } else {
        expect(avatar).not.toHaveAttribute('data-killed', 'true')
      }
    }

    const systemPost = posts.find((el) => el.dataset['seq'] === '8')!
    expect(systemPost.querySelector('[data-member-role]')).toBeNull()
    const systemDot = systemPost.querySelector('span[aria-hidden="true"]')
    expect(systemDot).toHaveStyle({ backgroundColor: 'rgb(217, 119, 6)' })

    await expectNoA11yViolations(first.container)

    first.unmount()
    expect(document.body.querySelectorAll('symbol[id^="swarmbeat-bee-"]')).toHaveLength(5)

    second.unmount()
    expect(document.body.querySelectorAll('symbol[id^="swarmbeat-bee-"]')).toHaveLength(0)
  })

  it('renders Role Avatars next to active and terminated members on the Members tab while preserving monitor, narrator, facts, preview, and Chat triggers', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'working' },
      {
        ...baseMember,
        name: 'engine',
        role: 'worker',
        state: 'working',
        dsh_session_id: 'sess-engine',
      },
      { ...baseMember, name: 'verifier', role: 'worker', state: 'waiting' },
      { ...baseMember, name: 'monitor', role: 'monitor', state: 'waiting' },
      { ...baseMember, name: 'narrator', role: 'narrator', state: 'waiting' },
      {
        ...baseMember,
        name: 'retired',
        role: 'worker',
        state: 'killed',
        killed: true,
        dsh_session_id: 'sess-retired',
      },
    ]
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'engine',
        text: 'Engine preview note',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'retired',
        text: 'Retired preview note',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 2, members },
          messages,
          graph: base.graph,
          overview: base.overview,
        })}
        initialTab="members"
        t={createClientTranslator('en')}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )

    const activeGroup = screen.getByRole('region', { name: 'Active members' })
    const terminatedGroup = screen.getByRole('region', { name: 'Terminated members' })

    const activeCases: ReadonlyArray<readonly [string, string]> = [
      ['coordinator', 'coordinator'],
      ['engine', 'worker'],
      ['verifier', 'verifier'],
      ['monitor', 'monitor'],
      ['narrator', 'narrator'],
    ]
    for (const [name, expectedRole] of activeCases) {
      const primary = within(activeGroup).getByText(`@${name}`).parentElement!
      const avatar = primary.querySelector('[data-member-role]')
      expect(avatar).toHaveAttribute('data-member-role', expectedRole)
      expect(avatar).not.toHaveAttribute('data-killed', 'true')
    }

    const retiredPrimary = within(terminatedGroup).getByText('@retired').parentElement!
    const retiredAvatar = retiredPrimary.querySelector('[data-member-role]')
    expect(retiredAvatar).toHaveAttribute('data-member-role', 'worker')
    expect(retiredAvatar).toHaveAttribute('data-killed', 'true')

    expect(within(activeGroup).getByText('#1 Engine preview note')).toBeInTheDocument()
    expect(within(terminatedGroup).getByText('#2 Retired preview note')).toBeInTheDocument()

    await user.click(within(activeGroup).getByRole('button', { name: '@engine' }))
    expect(onOpenWorkerChat).toHaveBeenCalledWith(expect.objectContaining({ name: 'engine' }))

    await expectNoA11yViolations(container)
  })

  it('matches Overview workstream owners in priority order (owners -> refs -> title/id), excludes coordinator/monitor/narrator, renders Role Avatars, and preserves Chat/jump', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      {
        ...baseMember,
        name: 'coordinator',
        role: 'coordinator',
        state: 'working',
        dsh_session_id: 'sess-coord',
      },
      { ...baseMember, name: 'api', role: 'worker', state: 'working', dsh_session_id: 'sess-api' },
      { ...baseMember, name: 'web', role: 'worker', state: 'waiting', dsh_session_id: 'sess-web' },
      {
        ...baseMember,
        name: 'verifier',
        role: 'worker',
        state: 'waiting',
        dsh_session_id: 'sess-verifier',
      },
      {
        ...baseMember,
        name: 'Alice',
        role: 'worker',
        state: 'working',
        dsh_session_id: 'sess-alice',
      },
      {
        ...baseMember,
        name: 'monitor',
        role: 'monitor',
        state: 'waiting',
        dsh_session_id: 'sess-monitor',
      },
      {
        ...baseMember,
        name: 'narrator',
        role: 'narrator',
        state: 'waiting',
        dsh_session_id: 'sess-narrator',
      },
    ]
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'api',
        text: 'API step',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'verifier',
        text: 'Verifier step',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 3,
        agent: 'Alice',
        text: 'Alice step',
        time: '2026-12-10T10:02:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 4,
        agent: 'web',
        text: 'Web step',
        time: '2026-12-10T10:03:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 5,
        agent: 'coordinator',
        text: 'Coord step',
        time: '2026-12-10T10:04:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 6,
        agent: 'api',
        text: 'Final step',
        time: '2026-12-10T10:05:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 6, members },
          messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              as_of_seq: 6,
              workstreams: [
                {
                  id: 'ws-explicit',
                  state: 'active',
                  owners: ['api', 'web'],
                  short: { title: 'Multi-owner core', line: 'API and Web together' },
                  refs: ['#1', '@verifier'],
                },
                {
                  id: 'ws-api',
                  state: 'review',
                  short: { title: '@web', line: 'Refs priority over title and id' },
                  refs: ['#2', '@verifier'],
                },
                {
                  id: 'ws-unmatched',
                  state: 'active',
                  short: { title: '@Alice', line: 'Title fallback match' },
                  refs: ['#3'],
                },
                {
                  id: 'ws-web',
                  state: 'done',
                  short: { title: 'Web UI', line: 'Workstream ID fallback match' },
                  refs: ['#4'],
                },
                {
                  id: 'ws-excluded',
                  state: 'active',
                  owners: ['coordinator', 'monitor', 'narrator'],
                  short: { title: 'Observer sync', line: 'Auxiliary roles excluded' },
                  refs: ['#5', '@coordinator', '@monitor', '@narrator'],
                },
                {
                  id: 'ws-ghost',
                  state: 'queued',
                  owners: ['ghost'],
                  short: { title: 'Ghost slice', line: 'No matching member' },
                  refs: ['#6'],
                },
              ],
              milestones: [],
            },
          },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )

    const workstreams = screen.getByRole('region', { name: 'Workstreams' })

    const explicitCard = within(workstreams).getByText('Multi-owner core').closest('article')!
    expect(within(explicitCard).getByText('@api')).toBeInTheDocument()
    expect(within(explicitCard).getByText('@web')).toBeInTheDocument()
    expect(within(explicitCard).queryByText('@verifier')).toBeNull()
    expect(explicitCard.querySelectorAll('[data-member-role="worker"]')).toHaveLength(2)
    expect(within(explicitCard).queryByRole('button', { name: 'Chat' })).toBeNull()
    expect(within(explicitCard).getByRole('button', { name: '#1' })).toBeInTheDocument()

    const refsCard = within(workstreams)
      .getByText('@web', { selector: 'strong' })
      .closest('article')!
    expect(within(refsCard).getByText('@verifier')).toBeInTheDocument()
    expect(refsCard.querySelectorAll('[data-member-role]')).toHaveLength(1)
    expect(refsCard.querySelector('[data-member-role="verifier"]')).not.toBeNull()
    await user.click(within(refsCard).getByRole('button', { name: 'Chat' }))
    expect(onOpenWorkerChat).toHaveBeenCalledWith(expect.objectContaining({ name: 'verifier' }))

    const titleCard = within(workstreams).getByText('@Alice').closest('article')!
    expect(titleCard.querySelectorAll('[data-member-role]')).toHaveLength(1)
    expect(titleCard.querySelector('[data-member-role="worker"]')).not.toBeNull()
    await user.click(within(titleCard).getByRole('button', { name: 'Chat' }))
    expect(onOpenWorkerChat).toHaveBeenCalledWith(expect.objectContaining({ name: 'Alice' }))

    const idCard = within(workstreams).getByText('Web UI').closest('article')!
    expect(within(idCard).getByText('@web')).toBeInTheDocument()
    expect(idCard.querySelectorAll('[data-member-role]')).toHaveLength(1)
    expect(idCard.querySelector('[data-member-role="worker"]')).not.toBeNull()
    await user.click(within(idCard).getByRole('button', { name: 'Chat' }))
    expect(onOpenWorkerChat).toHaveBeenCalledWith(expect.objectContaining({ name: 'web' }))

    const excludedCard = within(workstreams).getByText('Observer sync').closest('article')!
    expect(excludedCard.querySelector('[data-member-role]')).toBeNull()
    expect(within(excludedCard).queryByRole('button', { name: 'Chat' })).toBeNull()
    expect(within(excludedCard).getByRole('button', { name: '#5' })).toBeInTheDocument()

    const ghostCard = within(workstreams).getByText('Ghost slice').closest('article')!
    expect(ghostCard.querySelector('[data-member-role]')).toBeNull()
    expect(within(ghostCard).queryByRole('button', { name: 'Chat' })).toBeNull()
    expect(within(ghostCard).getByRole('button', { name: '#6' })).toBeInTheDocument()

    await expectNoA11yViolations(container)
  })

  it('retains all 14 derived milestones without an 8-item cap, defaults to latest 5 with Show all/Show fewer, renders timeline metadata + phrasing Markdown, and jumps without scrollIntoView', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'working' },
      { ...baseMember, name: 'api', role: 'worker', state: 'working' },
      { ...baseMember, name: 'verifier', role: 'worker', state: 'waiting' },
    ]
    const milestoneMessages: DecoratedBoardMessage[] = []
    for (let i = 1; i <= 14; i += 1) {
      const tag = i % 2 === 0 ? '[done]' : '[checkpoint]'
      const agent = i % 3 === 0 ? 'verifier' : 'api'
      milestoneMessages.push({
        seq: i,
        agent,
        text: `@coordinator ${tag} Milestone **item ${String(i)}** in \`mod-${String(i)}.ts\` via @api`,
        time: `2026-12-10T10:${String(i).padStart(2, '0')}:00.000Z`,
        channel: 'main',
        mentions: ['coordinator', 'api'],
      })
    }
    const messages: readonly DecoratedBoardMessage[] = [
      ...milestoneMessages,
      {
        seq: 15,
        agent: 'coordinator',
        text: 'Non-milestone chatter note',
        time: '2026-12-10T10:30:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]

    const scrollIntoViewSpy = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      value: scrollIntoViewSpy,
      configurable: true,
    })

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 15, members },
          messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const milestonesRegion = screen.getByRole('region', { name: 'Milestones' })
    expect(
      within(milestonesRegion).getByRole('heading', { name: 'Milestones (14)' }),
    ).toBeInTheDocument()

    const initialItems = within(milestonesRegion).getAllByRole('listitem')
    expect(initialItems).toHaveLength(5)
    expect(within(milestonesRegion).queryByRole('button', { name: 'Jump to #1' })).toBeNull()
    expect(within(milestonesRegion).queryByRole('button', { name: 'Jump to #9' })).toBeNull()
    expect(
      within(milestonesRegion).getByRole('button', { name: 'Jump to #10' }),
    ).toBeInTheDocument()
    expect(
      within(milestonesRegion).getByRole('button', { name: 'Jump to #14' }),
    ).toBeInTheDocument()

    const latestItem = initialItems[4]!
    expect(latestItem.querySelector('[data-member-role="worker"]')).not.toBeNull()
    expect(within(latestItem).getByText('[done]')).toBeInTheDocument()
    expect(latestItem.querySelector('strong')).toHaveTextContent('item 14')
    expect(latestItem.querySelector('code')).toHaveTextContent('mod-14.ts')
    expect(latestItem.querySelector('time')).not.toBeNull()
    expect(latestItem.textContent).not.toContain('#14 @api: [done]')

    const showAllBtn = within(milestonesRegion).getByRole('button', { name: 'Show all (14)' })
    expect(showAllBtn).toHaveAttribute('aria-expanded', 'false')
    await expectNoA11yViolations(container)

    await user.click(showAllBtn)
    const expandedItems = within(milestonesRegion).getAllByRole('listitem')
    expect(expandedItems).toHaveLength(14)
    expect(within(milestonesRegion).getByRole('button', { name: 'Jump to #1' })).toBeInTheDocument()
    const showFewerBtn = within(milestonesRegion).getByRole('button', { name: 'Show fewer' })
    expect(showFewerBtn).toHaveAttribute('aria-expanded', 'true')
    await expectNoA11yViolations(container)

    await user.click(showFewerBtn)
    expect(within(milestonesRegion).getAllByRole('listitem')).toHaveLength(5)

    await user.click(within(milestonesRegion).getByRole('button', { name: 'Jump to #10' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.scroll(screen.getByTestId('swarm-board-feed'))
    const jumpedPost = screen
      .getAllByTestId('swarm-board-post')
      .find((el) => el.dataset['seq'] === '10')
    expect(jumpedPost?.dataset['highlighted']).toBe('true')
    expect(scrollIntoViewSpy).not.toHaveBeenCalled()
  })

  it('renders view.json milestones with clickable known #seq, non-interactive unknown #seq, phrasing Markdown, and Chinese localization', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'api',
        text: '@coordinator [checkpoint] Schema validated',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 2,
        agent: 'verifier',
        text: '@coordinator [done] All checks passed',
        time: '2026-12-10T10:02:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 2 },
          messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              as_of_seq: 2,
              milestones: [
                { id: 'ms-1', title: 'Landed **schema** with `zod`', seq: 1, refs: ['#1'] },
                { id: 'ms-2', title: 'Verified via @verifier (#1)', refs: ['#2'] },
                { id: 'ms-3', title: 'Queued **legacy** check', seq: 999, refs: ['#999', '@api'] },
                { id: 'ms-4', title: 'Milestone four', seq: 1, refs: ['#1'] },
                { id: 'ms-5', title: 'Milestone five', seq: 2, refs: ['#2'] },
                { id: 'ms-6', title: 'Milestone six', seq: 1, refs: ['#1'] },
              ],
            },
          },
        })}
        initialTab="overview"
        t={createClientTranslator('zh')}
      />,
    )

    const milestonesRegion = screen.getByRole('region', { name: '里程碑' })
    expect(
      within(milestonesRegion).getByRole('heading', { name: '里程碑 (6)' }),
    ).toBeInTheDocument()

    const showAllZh = within(milestonesRegion).getByRole('button', { name: '显示全部 (6)' })
    expect(showAllZh).toHaveAttribute('aria-expanded', 'false')
    await user.click(showAllZh)

    expect(within(milestonesRegion).getByRole('button', { name: '收起' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )

    const items = within(milestonesRegion).getAllByRole('listitem')
    expect(items).toHaveLength(6)

    const first = items[0]!
    expect(within(first).getByRole('button', { name: '跳转至 #1' })).toBeInTheDocument()
    expect(first.querySelector('[data-member-role="worker"]')).not.toBeNull()
    expect(within(first).getByText('[checkpoint]')).toBeInTheDocument()
    expect(first.querySelector('strong')).toHaveTextContent('schema')
    expect(first.querySelector('code')).toHaveTextContent('zod')

    const second = items[1]!
    expect(within(second).getByRole('button', { name: '跳转至 #2' })).toBeInTheDocument()
    expect(second.querySelector('[data-member-role="verifier"]')).not.toBeNull()
    expect(within(second).getByText('[done]')).toBeInTheDocument()
    expect(within(second).getByRole('button', { name: '跳转至 #1' })).toBeInTheDocument()

    const third = items[2]!
    expect(within(third).queryByRole('button', { name: /#999/ })).toBeNull()
    expect(within(third).getByText('#999')).toBeInTheDocument()
    expect(third.querySelector('[data-member-role="worker"]')).not.toBeNull()
    expect(third.querySelector('strong')).toHaveTextContent('legacy')

    await expectNoA11yViolations(container)
  })

  it('excludes monitor and narrator from Derived Overview workstreams while retaining killed workers', () => {
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'working' },
      { ...baseMember, name: 'api', role: 'worker', state: 'working' },
      { ...baseMember, name: 'retired', role: 'worker', state: 'killed', killed: true },
      { ...baseMember, name: 'monitor', role: 'monitor', state: 'waiting' },
      { ...baseMember, name: 'narrator', role: 'narrator', state: 'waiting' },
    ]
    const snapshot = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot,
      head: 0,
      finished: false,
      members,
    }

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot,
          messages: [],
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const workstreams = screen.getByRole('region', { name: 'Workstreams' })
    expect(within(workstreams).getByText('@api')).toBeInTheDocument()
    expect(within(workstreams).getByText('@retired')).toBeInTheDocument()
    expect(within(workstreams).queryByText('@coordinator')).toBeNull()
    expect(within(workstreams).queryByText('@monitor')).toBeNull()
    expect(within(workstreams).queryByText('@narrator')).toBeNull()
  })

  it('uses 22px Board avatars, 24px Members avatars, flush 0px post bodies, surface cutouts, and >=24px standalone hit targets', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      {
        ...baseMember,
        name: 'coordinator',
        role: 'coordinator',
        state: 'working',
      },
      {
        ...baseMember,
        name: 'api',
        role: 'worker',
        state: 'working',
        dsh_session_id: 'sess-api',
      },
      {
        ...baseMember,
        name: 'retired',
        role: 'worker',
        state: 'killed',
        killed: true,
      },
    ]
    const longBody = Array.from({ length: 12 }, (_, idx) => `Line ${String(idx + 1)} detail`).join(
      '\n',
    )
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'api',
        text: `Referencing #2 inline.\n${longBody}`,
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'system',
        text: 'Swarm reopened',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 2, members },
          messages,
          graph: base.graph,
          overview: base.overview,
        })}
        initialTab="board"
        t={createClientTranslator('en')}
        onOpenWorkerChat={vi.fn()}
      />,
    )

    const posts = screen.getAllByTestId('swarm-board-post')
    const apiPost = posts.find((el) => el.dataset['seq'] === '1')!
    const boardAvatar = apiPost.querySelector('[data-member-role="worker"]')!
    expect(boardAvatar).toHaveStyle({ '--avatar-tag-h': '14px' })
    expect(boardAvatar.querySelector('svg')).toHaveAttribute('width', '22')
    expect(boardAvatar.querySelector('svg')).toHaveAttribute('height', '22')

    const sysPost = posts.find((el) => el.dataset['seq'] === '2')!
    expect(sysPost.querySelector('[data-member-role]')).toBeNull()
    expect(sysPost.querySelector('span[aria-hidden="true"]')).toHaveStyle({
      backgroundColor: 'rgb(217, 119, 6)',
    })

    const expandToggle = within(apiPost).getByRole('button', { name: 'Show more' })
    expect(expandToggle).toHaveAttribute('aria-expanded', 'false')
    expect(apiPost.className).toMatch(/col/)
    expect(apiPost.className).toMatch(/minW0/)
    expect(apiPost.className).toMatch(/postCard/)
    expect(apiPost.querySelector('[data-clamped="true"]')?.className).toMatch(/postBody/)
    expect(expandToggle.className).toMatch(/inlineRow/)
    expect(expandToggle.className).toMatch(/expandToggle/)
    const inlineJump = within(apiPost).getByRole('button', { name: 'Jump to #2' })
    expect(inlineJump.tagName).toBe('BUTTON')
    expect(inlineJump.className).toMatch(/seqJumpButton/)
    expect(screen.getByRole('combobox', { name: 'Channel filter' }).className).toMatch(
      /channelSelect/,
    )
    expect(screen.getByRole('searchbox').className).toMatch(/searchInput/)
    expect(screen.getByRole('button', { name: 'Following' }).className).toMatch(/followButton/)
    expect(screen.getByRole('button', { name: 'All' }).className).toMatch(/filterChip/)
    await user.click(expandToggle)
    expect(expandToggle).toHaveAttribute('aria-expanded', 'true')
    expect(apiPost.querySelector('[data-clamped="false"]')).not.toBeNull()
    await expectNoA11yViolations(container)

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    const activeGroup = screen.getByRole('region', { name: 'Active members' })
    const terminatedGroup = screen.getByRole('region', { name: 'Terminated members' })

    const activeChatButton = within(activeGroup).getByRole('button', { name: '@api' })
    expect(activeChatButton.className).toMatch(/inlineRow/)
    expect(activeChatButton.className).toMatch(/mono/)
    expect(activeChatButton.className).toMatch(/memberLink/)
    const activeRow = activeChatButton.closest('[class*="memberRow"]')
    expect(activeRow).not.toBeNull()
    const activeAvatar = activeChatButton.parentElement!.querySelector(
      '[data-member-role="worker"]',
    )!
    expect(activeAvatar).toHaveStyle({ '--avatar-tag-h': '16px' })
    expect(activeAvatar.querySelector('svg')).toHaveAttribute('width', '24')
    expect(activeAvatar.querySelector('svg')).toHaveAttribute('height', '24')

    const terminatedName = within(terminatedGroup).getByText('@retired')
    expect(terminatedName.closest('[data-killed="true"]')?.className).toMatch(/memberRow/)
    const terminatedAvatar = terminatedName.parentElement!.querySelector(
      '[data-member-role="worker"]',
    )!
    expect(terminatedAvatar).toHaveStyle({ '--avatar-tag-h': '16px' })
    expect(terminatedAvatar.querySelector('svg')).toHaveAttribute('width', '24')
    expect(terminatedAvatar.querySelector('svg')).toHaveAttribute('height', '24')

    await expectNoA11yViolations(container)
  })

  it('deduplicates Derived Overview hero #head and workstream #seq/[done]/[checkpoint] prefixes, balances truncated inline Markdown, and preserves Narrator view.json', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'working' },
      { ...baseMember, name: 'api', role: 'worker', state: 'working' },
      { ...baseMember, name: 'web', role: 'worker', state: 'waiting' },
      { ...baseMember, name: 'cli', role: 'worker', state: 'waiting' },
      { ...baseMember, name: 'docs', role: 'worker', state: 'waiting' },
      { ...baseMember, name: 'retired', role: 'worker', state: 'killed', killed: true },
    ]
    const longCodeTail =
      'Implemented route handler for `orders` and validated `src/client/features/board/SwarmOverviewPane-very-long-module-path-that-truncates-inside-code`'
    const longBoldTail =
      'Refactored validation pipeline and verified **every single edge case in the distributed consensus state machine without any regressions remaining**'
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'api',
        text: '[done] Landed `schema.ts` and **contracts** (#1)',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'web',
        text: `@coordinator [checkpoint] ${longCodeTail}`,
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 3,
        agent: 'cli',
        text: longBoldTail,
        time: '2026-12-10T10:02:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 4,
        agent: 'docs',
        text: '[done]',
        time: '2026-12-10T10:03:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]
    const snapshot = {
      ...base.snapshot,
      head: 4,
      finished: false,
      counts: { members: members.length, live: 5, waiting: 3, working: 2, killed: 1 },
      members,
    }

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot,
          messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByText('2/5 working · 1 killed')).toBeInTheDocument()
    expect(screen.queryByText('2/5 working · 1 killed · #4')).toBeNull()
    expect(screen.getByText('As of #4')).toBeInTheDocument()

    const workstreams = screen.getByRole('region', { name: 'Workstreams' })

    const apiCard = within(workstreams).getByText('@api').closest('article')!
    expect(apiCard.textContent).not.toContain('#1 ·')
    expect(within(apiCard).queryByText('[done]')).toBeNull()
    expect(apiCard.querySelector('code')).toHaveTextContent('schema.ts')
    expect(apiCard.querySelectorAll('strong')).toHaveLength(2)
    expect(apiCard.querySelectorAll('strong')[1]).toHaveTextContent('contracts')
    expect(within(apiCard).getAllByRole('button', { name: '#1' })).toHaveLength(1)

    const webCard = within(workstreams).getByText('@web').closest('article')!
    expect(webCard.textContent).not.toContain('#2 ·')
    expect(within(webCard).queryByText('[checkpoint]')).toBeNull()
    const webCodes = webCard.querySelectorAll('code')
    expect(webCodes).toHaveLength(2)
    expect(webCodes[1]!.textContent).toContain('SwarmOverviewPane')
    expect(webCard.textContent).toContain('…')
    expect(webCard.textContent).not.toMatch(/`[^`]*…/u)

    const cliCard = within(workstreams).getByText('@cli').closest('article')!
    const cliStrongs = cliCard.querySelectorAll('strong')
    expect(cliStrongs).toHaveLength(2)
    expect(cliStrongs[1]!.textContent).toContain('every single edge case')
    expect(cliCard.textContent).toContain('…')
    expect(cliCard.textContent).not.toContain('**')

    const docsCard = within(workstreams).getByText('@docs').closest('article')!
    expect(within(docsCard).getByText('[done]')).toBeInTheDocument()

    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot,
          messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              as_of_seq: 3,
              running_summary: 'Narrator summary with #3 preserved.',
              workstreams: [
                {
                  id: 'ws-narrator',
                  state: 'done',
                  owners: ['api'],
                  short: {
                    title: 'Narrator Stream',
                    line: '[done] Preserved `view.json` copy referencing #1',
                  },
                  refs: ['#1'],
                },
              ],
              milestones: [],
            },
          },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-overview-stale')).toHaveTextContent('(#3 < #4)')
    expect(screen.getByText('As of #3')).toBeInTheDocument()
    expect(screen.getByText('Narrator summary with #3 preserved.')).toBeInTheDocument()
    const narratorCard = within(screen.getByRole('region', { name: 'Workstreams' }))
      .getByText('Narrator Stream')
      .closest('article')!
    expect(within(narratorCard).getByText('[done]')).toBeInTheDocument()
    expect(narratorCard.querySelector('code')).toHaveTextContent('view.json')
    expect(within(narratorCard).getAllByRole('button', { name: '#1' })).toHaveLength(1)
  })

  it('scales Overview workstream avatars to 24px/20px, applies mono+ellipsis to @agent titles vs sans+ellipsis to Narrator titles, pins footer actions, and enforces >=24px hit targets', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'working' },
      {
        ...baseMember,
        name: 'api-very-long-worker-name',
        role: 'worker',
        state: 'working',
        dsh_session_id: 'sess-api',
      },
      { ...baseMember, name: 'web', role: 'worker', state: 'waiting', dsh_session_id: 'sess-web' },
    ]
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'api-very-long-worker-name',
        text: 'Completed API wiring',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'web',
        text: 'Completed Web wiring',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, head: 2, members },
          messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              as_of_seq: 2,
              workstreams: [
                {
                  id: 'ws-single',
                  state: 'active',
                  owners: ['api-very-long-worker-name'],
                  short: {
                    title: '@api-very-long-worker-name',
                    line: 'Single owner handle title',
                  },
                  refs: ['#1'],
                },
                {
                  id: 'ws-multi',
                  state: 'done',
                  owners: ['api-very-long-worker-name', 'web'],
                  short: {
                    title: 'Descriptive Narrator Workstream Title',
                    line: 'Multi-owner descriptive title',
                  },
                  refs: ['#2'],
                },
              ],
              milestones: [],
            },
          },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
        onOpenWorkerChat={vi.fn()}
      />,
    )

    const workstreams = screen.getByRole('region', { name: 'Workstreams' })

    const singleTitle = within(workstreams).getByText('@api-very-long-worker-name', {
      selector: 'strong',
    })
    const singleCard = singleTitle.closest('article')!
    const singleAvatar = singleCard.querySelector('[data-member-role="worker"]')!
    expect(singleAvatar).toHaveStyle({ '--avatar-tag-h': '16px' })
    expect(singleAvatar.querySelector('svg')).toHaveAttribute('width', '24')
    expect(singleAvatar.querySelector('svg')).toHaveAttribute('height', '24')
    expect(singleTitle.className).toMatch(/mono/)
    expect(singleTitle.className).toMatch(/ellipsis/)

    const multiCard = within(workstreams)
      .getByText('Descriptive Narrator Workstream Title')
      .closest('article')!
    const multiTitle = within(multiCard).getByText('Descriptive Narrator Workstream Title')
    expect(multiTitle.className).not.toMatch(/mono/)
    expect(multiTitle.className).toMatch(/ellipsis/)
    const multiAvatars = multiCard.querySelectorAll('[data-member-role="worker"]')
    expect(multiAvatars).toHaveLength(2)
    for (const avatar of Array.from(multiAvatars)) {
      expect(avatar).toHaveStyle({ '--avatar-tag-h': '13px' })
      expect(avatar.querySelector('svg')).toHaveAttribute('width', '20')
      expect(avatar.querySelector('svg')).toHaveAttribute('height', '20')
    }

    expect(singleCard.className).toMatch(/col/)
    expect(singleCard.className).toMatch(/minW0/)
    expect(singleCard.className).toMatch(/subCard/)
    expect(singleCard.querySelector('[class*="subCardBody"]')).toHaveTextContent(
      'Single owner handle title',
    )
    const singleJumpBtn = within(singleCard).getByRole('button', { name: '#1' })
    const singleChatBtn = within(singleCard).getByRole('button', { name: 'Chat' })
    expect(singleJumpBtn.className).toMatch(/inlineRow/)
    expect(singleJumpBtn.className).toMatch(/pill/)
    expect(singleJumpBtn.className).toMatch(/subCardActionBtn/)
    expect(singleChatBtn.className).toMatch(/inlineRow/)
    expect(singleChatBtn.className).toMatch(/subCardActionBtn/)
    expect(singleJumpBtn.parentElement?.className).toMatch(/subCardActions/)

    const multiTagRoot = multiAvatars[0]!.parentElement!
    expect(multiTagRoot.className).toMatch(/swarmTokens/)
    expect(multiTagRoot.className).toMatch(/pill/)
    expect(multiTagRoot.className).toMatch(/identityTag/)

    await expectNoA11yViolations(container)
  })

  it('collapses and expands the Milestones section, hides pagination when collapsed, persists across tab switches, resets on swarmId change, and localizes in Chinese', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const milestones = Array.from({ length: 6 }, (_, index) => ({
      id: `ms-sec-${String(index + 1)}`,
      title: `Milestone ${String(index + 1)}`,
    }))

    const buildSyncState = (swarmId: string) =>
      createStaticBoardSyncState({
        snapshot: { ...base.snapshot, swarmId, head: 0 },
        messages: [],
        graph: { nodes: [], edges: [] },
        overview: {
          status: 'ready',
          view: {
            ...base.overview!,
            as_of_seq: 0,
            milestones,
          },
        },
      })

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={buildSyncState('swarm-sec-a')}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const region = screen.getByRole('region', { name: 'Milestones' })
    expect(within(region).getByRole('heading', { name: 'Milestones (6)' })).toBeInTheDocument()
    const collapseBtn = within(region).getByRole('button', { name: 'Collapse milestones' })
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true')
    expect(within(region).getAllByRole('listitem')).toHaveLength(5)
    expect(within(region).getByRole('button', { name: 'Show all (6)' })).toBeInTheDocument()

    await user.click(collapseBtn)

    const expandBtn = within(region).getByRole('button', { name: 'Expand milestones' })
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false')
    expect(within(region).queryByRole('list')).toBeNull()
    expect(within(region).queryByRole('button', { name: 'Show all (6)' })).toBeNull()
    await expectNoA11yViolations(container)

    await user.click(screen.getByRole('tab', { name: 'Board' }))
    await user.click(screen.getByRole('tab', { name: 'Overview' }))

    const regionAfterTabSwitch = screen.getByRole('region', { name: 'Milestones' })
    expect(
      within(regionAfterTabSwitch).getByRole('button', { name: 'Expand milestones' }),
    ).toHaveAttribute('aria-expanded', 'false')
    expect(within(regionAfterTabSwitch).queryByRole('list')).toBeNull()

    rerender(
      <SwarmBoardTab
        syncState={buildSyncState('swarm-sec-b')}
        initialTab="overview"
        t={createClientTranslator('zh')}
      />,
    )

    const zhRegion = screen.getByRole('region', { name: '里程碑' })
    expect(within(zhRegion).getByRole('heading', { name: '里程碑 (6)' })).toBeInTheDocument()
    const zhCollapseBtn = within(zhRegion).getByRole('button', { name: '收起里程碑' })
    expect(zhCollapseBtn).toHaveAttribute('aria-expanded', 'true')
    expect(within(zhRegion).getAllByRole('listitem')).toHaveLength(5)

    await user.click(zhCollapseBtn)
    expect(within(zhRegion).getByRole('button', { name: '展开里程碑' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(within(zhRegion).queryByRole('list')).toBeNull()
  })

  it('defaults collapsible milestones to 1-line previews without nested buttons, expands/collapses via preview or chevron, preserves state across tabs, resets on swarmId, and enforces 22px avatars + >=24px CSS', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'working' },
      { ...baseMember, name: 'api', role: 'worker', state: 'working' },
    ]
    const longSingleLine = `${'Long single-line milestone detail '.repeat(3)}end`
    expect(longSingleLine.length).toBeGreaterThan(96)

    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'api',
        text: '@coordinator [checkpoint] First summary mentioning #2\nSecond detail line referencing #3',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 2,
        agent: 'api',
        text: `@coordinator [checkpoint] ${longSingleLine}`,
        time: '2026-12-10T10:02:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 3,
        agent: 'api',
        text: '@coordinator [done] Short check via #2',
        time: '2026-12-10T10:03:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]

    const scrollIntoViewSpy = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      value: scrollIntoViewSpy,
      configurable: true,
    })

    const buildSyncState = (swarmId: string) =>
      createStaticBoardSyncState({
        snapshot: { ...base.snapshot, swarmId, head: 3, members },
        messages,
        graph: base.graph,
        overview: { status: 'empty' },
      })

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={buildSyncState('swarm-ms-items-a')}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const region = screen.getByRole('region', { name: 'Milestones' })
    const items = within(region).getAllByRole('listitem')
    expect(items).toHaveLength(3)

    const multiItem = items[0]!
    const longItem = items[1]!
    const shortItem = items[2]!

    const avatar = multiItem.querySelector('[data-member-role="worker"]')!
    expect(avatar).toHaveStyle({ '--avatar-tag-h': '14px' })
    expect(avatar.querySelector('svg')).toHaveAttribute('width', '22')
    expect(avatar.querySelector('svg')).toHaveAttribute('height', '22')

    expect(within(shortItem).queryByRole('button', { name: 'Expand milestone' })).toBeNull()
    expect(within(shortItem).queryByRole('button', { name: 'Collapse milestone' })).toBeNull()
    expect(within(shortItem).getByRole('button', { name: 'Jump to #2' })).toBeInTheDocument()

    const multiChevron = within(multiItem).getByRole('button', { name: 'Expand milestone' })
    expect(multiChevron).toHaveAttribute('aria-expanded', 'false')
    const multiControlsId = multiChevron.getAttribute('aria-controls')
    expect(multiControlsId).toBeTruthy()
    const multiPreviewBtn = within(multiItem).getByRole('button', {
      name: /First summary mentioning #2/,
    })
    expect(multiPreviewBtn.id).toBe(multiControlsId)
    expect(multiPreviewBtn.querySelector('button')).toBeNull()
    expect(within(multiItem).queryByRole('button', { name: 'Jump to #2' })).toBeNull()
    expect(within(multiItem).queryByText(/Second detail line/)).toBeNull()

    expect(within(longItem).getByRole('button', { name: 'Expand milestone' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    await expectNoA11yViolations(container)

    await user.click(within(multiItem).getByRole('button', { name: 'Jump to #1' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(scrollIntoViewSpy).not.toHaveBeenCalled()

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const multiItemAfterJump = within(
      screen.getByRole('region', { name: 'Milestones' }),
    ).getAllByRole('listitem')[0]!
    expect(
      within(multiItemAfterJump).getByRole('button', { name: 'Expand milestone' }),
    ).toHaveAttribute('aria-expanded', 'false')

    await user.click(
      within(multiItemAfterJump).getByRole('button', { name: /First summary mentioning #2/ }),
    )

    const collapseMultiBtn = within(multiItemAfterJump).getByRole('button', {
      name: 'Collapse milestone',
    })
    expect(collapseMultiBtn).toHaveAttribute('aria-expanded', 'true')
    const expandedBody = document.getElementById(collapseMultiBtn.getAttribute('aria-controls')!)
    expect(expandedBody).not.toBeNull()
    expect(expandedBody!.tagName).toBe('DIV')
    expect(within(multiItemAfterJump).getByText(/Second detail line/)).toBeInTheDocument()
    const inlineJumpBtn = within(multiItemAfterJump).getByRole('button', { name: 'Jump to #3' })
    expect(inlineJumpBtn).toBeInTheDocument()

    await user.click(within(multiItemAfterJump).getByText(/Second detail line/))
    expect(
      within(multiItemAfterJump).getByRole('button', { name: 'Collapse milestone' }),
    ).toHaveAttribute('aria-expanded', 'true')

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    await user.click(screen.getByRole('tab', { name: 'Overview' }))

    const multiAfterTab = within(screen.getByRole('region', { name: 'Milestones' })).getAllByRole(
      'listitem',
    )[0]!
    expect(
      within(multiAfterTab).getByRole('button', { name: 'Collapse milestone' }),
    ).toHaveAttribute('aria-expanded', 'true')

    await user.click(within(multiAfterTab).getByRole('button', { name: 'Jump to #3' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(scrollIntoViewSpy).not.toHaveBeenCalled()

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const multiBeforeCollapse = within(
      screen.getByRole('region', { name: 'Milestones' }),
    ).getAllByRole('listitem')[0]!
    await user.click(
      within(multiBeforeCollapse).getByRole('button', { name: 'Collapse milestone' }),
    )
    expect(
      within(multiBeforeCollapse).getByRole('button', { name: 'Expand milestone' }),
    ).toHaveAttribute('aria-expanded', 'false')

    await user.click(within(multiBeforeCollapse).getByRole('button', { name: 'Expand milestone' }))
    expect(
      within(multiBeforeCollapse).getByRole('button', { name: 'Collapse milestone' }),
    ).toHaveAttribute('aria-expanded', 'true')

    rerender(
      <SwarmBoardTab
        syncState={buildSyncState('swarm-ms-items-b')}
        initialTab="overview"
        t={createClientTranslator('zh')}
      />,
    )

    const zhRegion = screen.getByRole('region', { name: '里程碑' })
    expect(zhRegion.className).toMatch(/section/)
    const zhSectionToggle = within(zhRegion).getByRole('button', { name: '收起里程碑' })
    expect(zhSectionToggle.className).toMatch(/inlineRow/)
    expect(zhSectionToggle.className).toMatch(/sectionToggle/)

    const zhItems = within(zhRegion).getAllByRole('listitem')
    const zhMultiChevron = within(zhItems[0]!).getByRole('button', { name: '展开里程碑详情' })
    expect(zhMultiChevron).toHaveAttribute('aria-expanded', 'false')
    expect(zhMultiChevron.className).toMatch(/inlineRow/)
    expect(zhMultiChevron.className).toMatch(/itemToggleBtn/)
    const zhJumpBtn = within(zhItems[0]!).getByRole('button', { name: '跳转至 #1' })
    expect(zhJumpBtn.className).toMatch(/inlineRow/)
    expect(zhJumpBtn.className).toMatch(/seqJumpBtn/)
    expect(zhItems[0]!.querySelector('[data-status]')?.className).toMatch(/timelineMarker/)
    await user.click(zhMultiChevron)
    expect(within(zhItems[0]!).getByRole('button', { name: '收起里程碑详情' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('detects single-line milestone overflow via ResizeObserver, latches across expansion, re-evaluates on collapse, and preserves expanded items across >5 pagination', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const originalResizeObserver = globalThis.ResizeObserver

    const observerCallbacks = new Map<Element, () => void>()
    let isOverflowing = false

    class MockResizeObserver {
      private readonly callback: ResizeObserverCallback
      private readonly targets = new Set<Element>()

      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
      }

      observe(target: Element): void {
        this.targets.add(target)
        observerCallbacks.set(target, () => {
          this.callback([], this as unknown as ResizeObserver)
        })
      }

      unobserve(target: Element): void {
        this.targets.delete(target)
        observerCallbacks.delete(target)
      }

      disconnect(): void {
        for (const target of this.targets) {
          observerCallbacks.delete(target)
        }
        this.targets.clear()
      }
    }

    Object.defineProperty(globalThis, 'ResizeObserver', {
      value: MockResizeObserver,
      configurable: true,
    })

    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return 18
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.textContent?.includes('Short wrapping line') && isOverflowing) {
          return 36
        }
        return 18
      },
    })

    try {
      const milestones = [
        { id: 'ms-old-1', title: 'Oldest summary\nOldest second line' },
        { id: 'ms-old-2', title: 'Older item two' },
        { id: 'ms-old-3', title: 'Older item three' },
        { id: 'ms-old-4', title: 'Older item four' },
        { id: 'ms-old-5', title: 'Older item five' },
        { id: 'ms-old-6', title: 'Older item six' },
        { id: 'ms-wrap', title: 'Short wrapping line for narrow viewport' },
      ]

      render(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: { ...base.snapshot, swarmId: 'swarm-ro', head: 0 },
            messages: [],
            graph: { nodes: [], edges: [] },
            overview: {
              status: 'ready',
              view: {
                ...base.overview!,
                as_of_seq: 0,
                milestones,
              },
            },
          })}
          initialTab="overview"
          t={createClientTranslator('en')}
        />,
      )

      const region = screen.getByRole('region', { name: 'Milestones' })
      const wrapItem = within(region).getAllByRole('listitem')[4]!
      expect(within(wrapItem).queryByRole('button', { name: 'Expand milestone' })).toBeNull()

      isOverflowing = true
      const previewEl = Array.from(observerCallbacks.keys()).find((el) =>
        el.textContent?.includes('Short wrapping line'),
      )
      expect(previewEl).toBeDefined()
      act(() => {
        observerCallbacks.get(previewEl!)?.()
      })

      const expandWrapBtn = within(wrapItem).getByRole('button', { name: 'Expand milestone' })
      expect(expandWrapBtn).toHaveAttribute('aria-expanded', 'false')

      await user.click(expandWrapBtn)
      const collapseWrapBtn = within(wrapItem).getByRole('button', { name: 'Collapse milestone' })
      expect(collapseWrapBtn).toHaveAttribute('aria-expanded', 'true')

      await user.click(within(region).getByRole('button', { name: 'Show all (7)' }))
      const allItems = within(region).getAllByRole('listitem')
      expect(allItems).toHaveLength(7)
      expect(
        within(allItems[6]!).getByRole('button', { name: 'Collapse milestone' }),
      ).toHaveAttribute('aria-expanded', 'true')
      await user.click(within(allItems[0]!).getByRole('button', { name: 'Expand milestone' }))
      expect(within(allItems[0]!).getByText(/Oldest second line/)).toBeInTheDocument()

      await user.click(within(region).getByRole('button', { name: 'Show fewer' }))
      const latestItems = within(region).getAllByRole('listitem')
      expect(latestItems).toHaveLength(5)
      expect(
        within(latestItems[4]!).getByRole('button', { name: 'Collapse milestone' }),
      ).toHaveAttribute('aria-expanded', 'true')

      isOverflowing = false
      await user.click(within(latestItems[4]!).getByRole('button', { name: 'Collapse milestone' }))
      expect(within(latestItems[4]!).queryByRole('button', { name: 'Expand milestone' })).toBeNull()
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        value: originalResizeObserver,
        configurable: true,
      })
      if (origClientHeight !== undefined) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight)
      }
      if (origScrollHeight !== undefined) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight)
      }
    }
  })

  it('renders SwarmStagePane multi-artifact tabs, Live auto-follow vs Pinned unread dot, opaque iframe sandbox, and released state cleanly', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const previewArtifact: StageArtifactView = {
      id: 'art-app',
      dedupeKey: 'ws-api::http://localhost:4173/',
      member: 'api',
      workspaceMode: 'share',
      target: 'http://localhost:4173/',
      title: 'Web App',
      kind: 'localhost',
      revision: 1,
      seq: 2,
      updatedAt: '2026-12-10T10:01:00.000Z',
      workspaceReleased: false,
    }
    const buildArtifact: StageArtifactView = {
      id: 'art-report',
      dedupeKey: 'ws-web::dist/report.html',
      member: 'web',
      workspaceMode: 'share',
      target: 'dist/report.html',
      title: 'Bundle Report',
      kind: 'html',
      revision: 1,
      seq: 3,
      updatedAt: '2026-12-10T10:02:00.000Z',
      workspaceReleased: false,
    }
    const updatedPreview: StageArtifactView = {
      ...previewArtifact,
      revision: 2,
      updatedAt: '2026-12-10T10:03:00.000Z',
    }
    const refreshedBuild: StageArtifactView = {
      ...buildArtifact,
      revision: 2,
      updatedAt: '2026-12-10T10:04:00.000Z',
    }

    const htmlFetch: typeof fetch = vi.fn(async () => {
      return new Response('<html><body><h1>Bundle Report</h1></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    })

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [previewArtifact, buildArtifact],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={htmlFetch}
      />,
    )

    const stageTab = screen.getByRole('tab', { name: 'Stage' })
    expect(stageTab).toHaveAttribute('aria-selected', 'true')
    expect(stageTab).toHaveTextContent('2')

    const browserToggle = screen.getByTestId('swarm-stage-browser-toggle')
    expect(screen.queryByRole('tablist', { name: 'Staged artifacts' })).toBeNull()
    expect(browserToggle.closest('[data-testid="swarm-stage-pane"]')?.className ?? '').toMatch(
      /swarmTokens/,
    )

    const liveToggle = screen.getByTestId('swarm-stage-live-toggle')
    expect(liveToggle).toHaveAttribute('aria-pressed', 'true')
    const htmlFrame = await screen.findByTestId('swarm-stage-iframe')
    expect(htmlFrame).toHaveAttribute('sandbox', 'allow-scripts')
    expect(htmlFrame.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(htmlFrame.getAttribute('srcdoc')).toContain('Bundle Report')

    const appTab = await selectBoardStageItem(user, 'art-app')
    expect(liveToggle).toHaveAttribute('aria-pressed', 'false')
    expect(appTab).toHaveAttribute('aria-current', 'true')

    const iframe = screen.getByTestId('swarm-stage-iframe')
    expect(iframe).toHaveAttribute('src', 'http://localhost:4173')
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [previewArtifact, refreshedBuild],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={htmlFetch}
      />,
    )

    expect(screen.getByTestId('swarm-stage-iframe')).toBeInTheDocument()
    const reportTab = await findBoardStageItem(user, 'art-report')
    expect(reportTab.dataset['unread']).toBe('true')
    expect(reportTab).toHaveTextContent('r2')

    await user.click(reportTab)
    expect(reportTab.dataset['unread']).toBe('false')
    expect(await screen.findByTestId('swarm-stage-iframe')).toHaveAttribute('srcdoc')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [updatedPreview, refreshedBuild],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('zh')}
        fetchImpl={htmlFetch}
      />,
    )

    await user.click(screen.getByTestId('swarm-stage-live-toggle'))
    expect(screen.getByTestId('swarm-stage-live-toggle')).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByTestId('swarm-stage-iframe')).toHaveAttribute('srcdoc')
    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [
              {
                ...previewArtifact,
                id: 'art-unsafe',
                target: 'https://evil.example.com/',
              },
            ],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.queryByTestId('swarm-stage-iframe')).toBeNull()
    expect(screen.getByTestId('swarm-stage-blocked')).toHaveTextContent('Loopback URLs only')
  })

  it('renders SwarmReelGallery in Overview, navigates to focused Stage artifact on click, and jumps to Board on #seq', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const stagedItem: StageArtifactView = {
      id: 'art-reel-1',
      dedupeKey: 'ws-api::http://localhost:5174/',
      member: 'api',
      workspaceMode: 'share',
      target: 'http://localhost:5174/',
      title: 'Dashboard UI',
      kind: 'localhost',
      explicit: true,
      revision: 2,
      seq: base.messages[0]!.seq,
      updatedAt: '2026-12-10T10:05:00.000Z',
      workspaceReleased: false,
    }

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: {
            ...base.overview!,
            reel: {
              frames: [
                {
                  path: 'screens/home.png',
                  seq: base.messages[0]!.seq,
                  caption: 'Landing screen capture',
                },
              ],
            },
          },
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [
              stagedItem,
              {
                id: 'art-reel-2',
                dedupeKey: 'ws-web::dist/summary.html',
                member: 'web',
                workspaceMode: 'inherit',
                target: 'dist/summary.html',
                title: 'Static Summary',
                kind: 'html',
                source: 'publish',
                revision: 1,
                seq: 0,
                updatedAt: '2026-12-10T10:06:00.000Z',
                workspaceReleased: false,
              },
            ],
          },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const reelSection = screen.getByRole('region', { name: 'Reel' })
    expect(reelSection).toHaveTextContent('Dashboard UI')
    expect(reelSection).not.toHaveTextContent('Landing screen capture')
    await expectNoA11yViolations(container)

    await user.click(within(reelSection).getByRole('button', { name: /Dashboard UI/ }))
    expect(screen.getByRole('tab', { name: 'Stage' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('swarm-stage-iframe')).toHaveAttribute('src', 'http://localhost:5174')

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const seqBtn = within(screen.getByRole('region', { name: 'Reel' })).getAllByRole('button', {
      name: `#${String(base.messages[0]!.seq)}`,
    })[0]!
    await user.click(seqBtn)
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
  })

  it('renders pan/zoom StageImageViewport for image and svg artifacts with zoom controls and error fallback', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const pngArtifact: StageArtifactView = {
      id: 'art-img',
      dedupeKey: 'inherit::charts/plot.png',
      member: 'api',
      workspaceMode: 'inherit',
      target: 'charts/plot.png',
      title: 'Loss Curve',
      kind: 'image',
      revision: 1,
      seq: 1,
      updatedAt: '2026-12-10T10:01:00.000Z',
      workspaceReleased: false,
    }
    const svgArtifact: StageArtifactView = {
      id: 'art-svg',
      dedupeKey: 'inherit::charts/arch.svg',
      member: 'web',
      workspaceMode: 'inherit',
      target: 'charts/arch.svg',
      title: 'Architecture SVG',
      kind: 'svg',
      revision: 2,
      seq: 2,
      updatedAt: '2026-12-10T10:02:00.000Z',
      workspaceReleased: false,
    }

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [pngArtifact, svgArtifact],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )

    const viewport = screen.getByTestId('swarm-stage-image-viewport')
    expect(viewport).toBeInTheDocument()
    const img = screen.getByTestId('swarm-stage-image')
    expect(img).toHaveAttribute('draggable', 'false')
    expect(img.getAttribute('src')).toContain('/api/agy-swarm/stage/content')
    expect(img.getAttribute('src')).toContain('artifactId=art-svg')

    const resetBtn = screen.getByTestId('swarm-graph-zoom-reset')
    expect(resetBtn).toHaveTextContent('100%')
    await user.click(screen.getByTestId('swarm-graph-zoom-in'))
    expect(resetBtn).toHaveTextContent('125%')
    await user.click(screen.getByTestId('swarm-graph-zoom-out'))
    expect(resetBtn).toHaveTextContent('100%')

    const surface = screen.getByTestId('swarm-stage-image-surface')
    fireEvent.wheel(surface, { deltaY: -120, clientX: 100, clientY: 100 })
    expect(resetBtn).not.toHaveTextContent('100%')
    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(surface, { pointerId: 1, clientX: 130, clientY: 120 })
    expect(surface.dataset['panning']).toBe('true')
    fireEvent.pointerUp(surface, { pointerId: 1, clientX: 130, clientY: 120 })
    expect(surface.dataset['panning']).toBeUndefined()
    expect(img.style.transform).toContain('translate(')
    await user.click(resetBtn)
    expect(resetBtn).toHaveTextContent('100%')

    await expectNoA11yViolations(container)

    await selectBoardStageItem(user, 'art-img')
    const pngImg = screen.getByTestId('swarm-stage-image')
    expect(pngImg.getAttribute('src')).toContain('artifactId=art-img')
    fireEvent.error(pngImg)
    expect(screen.getByTestId('swarm-stage-error')).toHaveTextContent('Failed to load artifact')
  })

  it('locks Live on audio/video play, retains at most one hidden background playing media element, and unmounts inactive heavy renderers', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const audioArtifact: StageArtifactView = {
      id: 'art-audio',
      dedupeKey: 'inherit::media/track.mp3',
      member: 'api',
      workspaceMode: 'inherit',
      target: 'media/track.mp3',
      title: 'Synth Track',
      kind: 'audio',
      revision: 1,
      seq: 1,
      updatedAt: '2026-12-10T10:01:00.000Z',
      workspaceReleased: false,
    }
    const videoArtifact: StageArtifactView = {
      id: 'art-video',
      dedupeKey: 'inherit::media/demo.mp4',
      member: 'web',
      workspaceMode: 'inherit',
      target: 'media/demo.mp4',
      title: 'Demo Video',
      kind: 'video',
      revision: 1,
      seq: 2,
      updatedAt: '2026-12-10T10:02:00.000Z',
      workspaceReleased: false,
    }
    const imageArtifact: StageArtifactView = {
      id: 'art-pic',
      dedupeKey: 'inherit::media/still.png',
      member: 'api',
      workspaceMode: 'inherit',
      target: 'media/still.png',
      title: 'Still Frame',
      kind: 'image',
      revision: 1,
      seq: 3,
      updatedAt: '2026-12-10T10:03:00.000Z',
      workspaceReleased: false,
    }

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [audioArtifact, videoArtifact, imageArtifact],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )

    const liveToggle = screen.getByTestId('swarm-stage-live-toggle')
    expect(liveToggle).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('swarm-stage-image')).toBeInTheDocument()
    expect(screen.queryByTestId('swarm-stage-audio')).toBeNull()
    expect(screen.queryByTestId('swarm-stage-video')).toBeNull()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [
              { ...audioArtifact, updatedAt: '2026-12-10T10:04:00.000Z', revision: 2 },
              videoArtifact,
              imageArtifact,
            ],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
      />,
    )
    expect(liveToggle).toHaveAttribute('aria-pressed', 'true')
    const activeAudio = screen.getByTestId('swarm-stage-audio')
    expect(activeAudio).toHaveAttribute('controls')
    expect(activeAudio).toBeVisible()
    expect(screen.queryByTestId('swarm-stage-image')).toBeNull()

    fireEvent.play(activeAudio)
    expect(liveToggle).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('swarm-stage-playing-locked')).toHaveTextContent(
      'Playing · Live locked',
    )

    await selectBoardStageItem(user, 'art-pic')
    expect(screen.getByTestId('swarm-stage-image')).toBeInTheDocument()
    const bgAudio = screen.getByTestId('swarm-stage-audio')
    expect(bgAudio).toHaveAttribute('hidden')
    expect(bgAudio.dataset['background']).toBe('true')

    await selectBoardStageItem(user, 'art-video')
    const videoEl = screen.getByTestId('swarm-stage-video')
    expect(videoEl).toBeVisible()
    expect(screen.getByTestId('swarm-stage-audio')).toHaveAttribute('hidden')

    fireEvent.play(videoEl)
    expect(screen.queryByTestId('swarm-stage-audio')).toBeNull()
    expect(videoEl).toBeVisible()

    await selectBoardStageItem(user, 'art-pic')
    expect(screen.getByTestId('swarm-stage-video')).toHaveAttribute('hidden')

    fireEvent.pause(screen.getByTestId('swarm-stage-video'))
    expect(screen.queryByTestId('swarm-stage-video')).toBeNull()
    expect(screen.queryByTestId('swarm-stage-playing-locked')).toBeNull()

    await selectBoardStageItem(user, 'art-audio')
    fireEvent.play(screen.getByTestId('swarm-stage-audio'))
    expect(screen.getByTestId('swarm-stage-playing-locked')).toBeInTheDocument()
    fireEvent.ended(screen.getByTestId('swarm-stage-audio'))
    expect(screen.queryByTestId('swarm-stage-playing-locked')).toBeNull()

    await expectNoA11yViolations(container)
  })

  it('inlines HTML sibling assets, bridges relative fetch over postMessage, and renders 3D viewer shell with offline download fallback', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const htmlArtifact: StageArtifactView = {
      id: 'art-html',
      dedupeKey: 'share:@web::dist/app.html',
      member: 'web',
      workspaceMode: 'share',
      target: 'dist/app.html',
      title: 'Canvas Demo',
      kind: 'html',
      revision: 1,
      seq: 2,
      updatedAt: '2026-12-10T10:02:00.000Z',
      workspaceReleased: false,
    }
    const glbArtifact: StageArtifactView = {
      id: 'art-3d',
      dedupeKey: 'share:@web::dist/mesh.glb',
      member: 'web',
      workspaceMode: 'share',
      target: 'dist/mesh.glb',
      title: 'Robot Mesh',
      kind: 'model3d',
      revision: 1,
      seq: 1,
      updatedAt: '2026-12-10T10:01:00.000Z',
      workspaceReleased: false,
    }

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsed = new URL(urlStr, 'http://localhost')
      const artifactId = parsed.searchParams.get('artifactId')
      const asset = parsed.searchParams.get('asset')
      if (artifactId === 'art-html' && asset === null) {
        return new Response(
          '<html><head><link rel="stylesheet" href="app.css"></head><body><script src="./main.js"></script><img src="sprite.png"></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        )
      }
      if (artifactId === 'art-html' && asset === 'app.css') {
        return new Response('body { background: #111; }', {
          status: 200,
          headers: { 'Content-Type': 'text/css; charset=utf-8' },
        })
      }
      if (artifactId === 'art-html' && asset === 'main.js') {
        return new Response('window.__demoReady = true;', {
          status: 200,
          headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
        })
      }
      if (artifactId === 'art-html' && asset === 'sprite.png') {
        return new Response(Uint8Array.from([137, 80, 78, 71]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      }
      if (artifactId === 'art-html' && asset === 'data.json') {
        return new Response(JSON.stringify({ score: 42 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        })
      }
      if (artifactId === 'art-3d' && asset === null) {
        return new Response(Uint8Array.from([0x67, 0x6c, 0x54, 0x46]), {
          status: 200,
          headers: { 'Content-Type': 'model/gltf-binary' },
        })
      }
      return new Response(JSON.stringify({ error: 'not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [glbArtifact, htmlArtifact],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const htmlIframe = (await screen.findByTestId('swarm-stage-iframe')) as HTMLIFrameElement
    expect(htmlIframe).toHaveAttribute('sandbox', 'allow-scripts')
    expect(htmlIframe.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(htmlIframe).toHaveAttribute('referrerpolicy', 'no-referrer')
    const srcDoc = htmlIframe.getAttribute('srcdoc') ?? ''
    expect(srcDoc).toContain('background: #111')
    expect(srcDoc).toContain('window.__demoReady = true')
    expect(srcDoc).toContain('data:image/png;base64,')
    expect(srcDoc).toContain('swarm-stage-fetch')

    const replySpy = vi.fn()
    Object.defineProperty(htmlIframe, 'contentWindow', {
      value: { postMessage: replySpy },
      configurable: true,
    })
    await act(async () => {})

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: htmlIframe.contentWindow,
          data: { type: 'swarm-stage-fetch', id: 7, asset: './data.json', method: 'GET' },
        }),
      )
    })

    await waitFor(() => {
      expect(replySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'swarm-stage-fetch-result',
          id: 7,
          status: 200,
        }),
        '*',
        expect.any(Array),
      )
    })

    const fetchCallCountBeforeEscape = fetchMock.mock.calls.length
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: htmlIframe.contentWindow,
          data: { type: 'swarm-stage-fetch', id: 8, asset: '../secret.txt', method: 'GET' },
        }),
      )
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          data: { type: 'swarm-stage-fetch', id: 9, asset: './data.json', method: 'GET' },
        }),
      )
    })
    await waitFor(() => {
      expect(replySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'swarm-stage-fetch-result',
          id: 8,
          status: 403,
        }),
        '*',
        expect.any(Array),
      )
    })
    expect(fetchMock.mock.calls.length).toBe(fetchCallCountBeforeEscape)

    await selectBoardStageItem(user, 'art-3d')

    const modelIframe = (await screen.findByTestId('swarm-stage-iframe')) as HTMLIFrameElement
    expect(modelIframe).toHaveAttribute('sandbox', 'allow-scripts')
    expect(modelIframe.getAttribute('sandbox')).not.toContain('allow-same-origin')
    const modelSrcDoc = modelIframe.getAttribute('srcdoc') ?? ''
    expect(modelSrcDoc).toContain('three')
    expect(modelSrcDoc).toContain('GLTFLoader')

    const modelPostSpy = vi.fn()
    Object.defineProperty(modelIframe, 'contentWindow', {
      value: { postMessage: modelPostSpy },
      configurable: true,
    })
    await act(async () => {})

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: modelIframe.contentWindow,
          data: { type: 'swarm-stage-3d-ready' },
        }),
      )
    })
    await waitFor(() => {
      expect(modelPostSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'swarm-stage-3d-data', isGltf: false }),
        '*',
        expect.any(Array),
      )
    })

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: modelIframe.contentWindow,
          data: { type: 'swarm-stage-3d-offline' },
        }),
      )
    })
    expect(screen.getByTestId('swarm-stage-3d-offline')).toHaveTextContent(
      '3D preview requires network access for the viewer module.',
    )
    const downloadLink = screen.getByTestId('swarm-stage-download')
    expect(downloadLink).toHaveTextContent('Download')
    expect(downloadLink).toHaveAttribute('download', 'mesh.glb')
    expect(downloadLink.getAttribute('href')).toContain('/api/agy-swarm/stage/content')
    await expectNoA11yViolations(container)

    const goneFetch: typeof fetch = vi.fn(async () => new Response(null, { status: 410 }))
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [glbArtifact],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={goneFetch}
      />,
    )
    expect(await screen.findByTestId('swarm-stage-released')).toHaveTextContent(
      'Workspace released',
    )
  })

  it('distinguishes 404 missing, 410 released, and localhost offline states with functional Retry recovery across HTML, image, and localhost viewers', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const htmlArtifact: StageArtifactView = {
      id: 'art-miss-html',
      dedupeKey: 'inherit::preview/app.html',
      member: 'designer',
      workspaceMode: 'inherit',
      target: 'preview/app.html',
      title: 'App Preview',
      kind: 'html',
      revision: 1,
      seq: 1,
      updatedAt: '2026-12-10T10:01:00.000Z',
      workspaceReleased: false,
    }
    const imgArtifact: StageArtifactView = {
      id: 'art-miss-img',
      dedupeKey: 'inherit::preview/shot.png',
      member: 'designer',
      workspaceMode: 'inherit',
      target: 'preview/shot.png',
      title: 'Shot PNG',
      kind: 'image',
      revision: 1,
      seq: 2,
      updatedAt: '2026-12-10T10:02:00.000Z',
      workspaceReleased: false,
    }
    const goneImgArtifact: StageArtifactView = {
      id: 'art-gone-img',
      dedupeKey: 'share:@api::preview/gone.png',
      member: 'api',
      workspaceMode: 'share',
      target: 'preview/gone.png',
      title: 'Gone PNG',
      kind: 'image',
      revision: 1,
      seq: 3,
      updatedAt: '2026-12-10T10:03:00.000Z',
      workspaceReleased: false,
    }
    const localArtifact: StageArtifactView = {
      id: 'art-offline-local',
      dedupeKey: 'inherit::http://localhost:4199/',
      member: 'designer',
      workspaceMode: 'inherit',
      target: 'http://localhost:4199/',
      title: 'Local App',
      kind: 'localhost',
      revision: 1,
      seq: 4,
      updatedAt: '2026-12-10T10:04:00.000Z',
      workspaceReleased: false,
    }

    let htmlMissing = true
    let imgMissing = true
    let localOffline = true
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('http://localhost:4199')) {
        if (localOffline) throw new TypeError('Failed to fetch')
        return new Response(null, { status: 200 })
      }
      if (url.includes('artifactId=art-miss-html')) {
        return htmlMissing
          ? new Response(JSON.stringify({ error: 'stage asset file not found' }), { status: 404 })
          : new Response('<html><body><h1>Recovered HTML</h1></body></html>', {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            })
      }
      if (url.includes('artifactId=art-miss-img')) {
        expect(init?.method).toBe('HEAD')
        return imgMissing
          ? new Response(null, { status: 404 })
          : new Response(null, { status: 200 })
      }
      if (url.includes('artifactId=art-gone-img')) {
        expect(init?.method).toBe('HEAD')
        return new Response(null, { status: 410 })
      }
      return new Response(null, { status: 500 })
    })

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [htmlArtifact, imgArtifact, goneImgArtifact, localArtifact],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    await selectBoardStageItem(user, 'art-miss-html')
    expect(await screen.findByTestId('swarm-stage-missing')).toHaveTextContent(
      'Artifact file not found',
    )
    htmlMissing = false
    await user.click(screen.getByTestId('swarm-stage-retry'))
    const recoveredHtml = await screen.findByTestId('swarm-stage-iframe')
    expect(recoveredHtml.getAttribute('srcdoc')).toContain('Recovered HTML')

    await selectBoardStageItem(user, 'art-miss-img')
    fireEvent.error(screen.getByTestId('swarm-stage-image'))
    expect(await screen.findByTestId('swarm-stage-missing')).toHaveTextContent(
      'Artifact file not found',
    )
    imgMissing = false
    await user.click(screen.getByTestId('swarm-stage-retry'))
    const retriedImg = screen.getByTestId('swarm-stage-image')
    expect(retriedImg.getAttribute('src')).toContain('&r=1')

    await selectBoardStageItem(user, 'art-gone-img')
    fireEvent.error(screen.getByTestId('swarm-stage-image'))
    expect(await screen.findByTestId('swarm-stage-released')).toHaveTextContent(
      'Workspace released',
    )

    await selectBoardStageItem(user, 'art-offline-local')
    expect(await screen.findByTestId('swarm-stage-localhost-offline')).toHaveTextContent(
      'Local preview server offline',
    )
    localOffline = false
    await user.click(screen.getByTestId('swarm-stage-retry'))
    const localIframe = await screen.findByTestId('swarm-stage-iframe')
    expect(localIframe).toHaveAttribute('src', 'http://localhost:4199')
    await expectNoA11yViolations(container)
  })

  it('guards 3D GLTF scene resolution before Scene.add inside sandboxed model3d viewer srcdoc', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const modelArtifact: StageArtifactView = {
      id: 'art-model-3d',
      dedupeKey: 'inherit::models/cube.glb',
      member: 'designer',
      workspaceMode: 'inherit',
      target: 'models/cube.glb',
      title: 'Cube 3D',
      kind: 'model3d',
      revision: 1,
      seq: 2,
      updatedAt: '2026-12-10T10:01:00.000Z',
      workspaceReleased: false,
    }
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(new Uint8Array([0x67, 0x6c, 0x54, 0x46]), {
        status: 200,
        headers: { 'Content-Type': 'model/gltf-binary' },
      })
    })
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
          stage: {
            swarmId: base.snapshot.swarmId,
            head: base.snapshot.head,
            artifacts: [modelArtifact],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('en')}
        fetchImpl={fetchMock}
      />,
    )

    const iframe = await screen.findByTestId('swarm-stage-iframe')
    const srcdoc = iframe.getAttribute('srcdoc') ?? ''
    expect(srcdoc).toContain('var show=function(r,clips){if(!r)return;')
    expect(srcdoc).toContain('S.add(r)')
    expect(srcdoc).toContain('show(g.scene||(g.scenes&&g.scenes[0]),g.animations||[])')
    expect(srcdoc).toContain('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js')
    expect(srcdoc).toContain('AnimationMixer')
    expect(srcdoc).toContain('OBJLoader')
    expect(srcdoc).toContain('STLLoader')
    expect(srcdoc).toContain('data-action="reset"')
    expect(srcdoc).toContain('data-action="wireframe"')
    expect(srcdoc).toContain('data-action="anim"')
  })

  it('supports Markdown preview/source toggle, interactive CSV sort/filter/copy, Mermaid pan/zoom/export, image dims, and Stage meta actions', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const writeTextSpy = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    })
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stage-export')
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    try {
      const mdArt: StageArtifactView = {
        id: 'art-md',
        dedupeKey: 'inherit::docs/arch.md',
        member: 'architect',
        workspaceMode: 'inherit',
        target: 'docs/arch.md',
        title: 'Arch Doc',
        kind: 'markdown',
        revision: 1,
        seq: 2,
        updatedAt: '2026-12-10T10:01:00.000Z',
        workspaceReleased: false,
      }
      const csvArt: StageArtifactView = {
        id: 'art-csv',
        dedupeKey: 'inherit::data/stats.csv',
        member: 'analyst',
        workspaceMode: 'inherit',
        target: 'data/stats.csv',
        title: 'Stats CSV',
        kind: 'data',
        revision: 2,
        seq: 3,
        updatedAt: '2026-12-10T10:02:00.000Z',
        workspaceReleased: false,
      }
      const mmdArt: StageArtifactView = {
        id: 'art-mmd',
        dedupeKey: 'inherit::diagrams/flow.mmd',
        member: 'architect',
        workspaceMode: 'inherit',
        target: 'diagrams/flow.mmd',
        title: 'Flow Chart',
        kind: 'mermaid',
        revision: 1,
        seq: 4,
        updatedAt: '2026-12-10T10:03:00.000Z',
        workspaceReleased: false,
      }
      const imgArt: StageArtifactView = {
        id: 'art-img',
        dedupeKey: 'inherit::assets/hero.png',
        member: 'designer',
        workspaceMode: 'inherit',
        target: 'assets/hero.png',
        title: 'Hero Image',
        kind: 'image',
        revision: 1,
        seq: 5,
        updatedAt: '2026-12-10T10:04:00.000Z',
        workspaceReleased: false,
      }

      let mdFetchCount = 0
      const fetchMock = vi.fn<typeof fetch>(async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url.includes('artifactId=art-md')) {
          mdFetchCount += 1
          return new Response(`# Architecture\n\nReload count: ${String(mdFetchCount)}`, {
            status: 200,
            headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
          })
        }
        if (url.includes('artifactId=art-csv')) {
          return new Response('Name,Score\nBeta,20\nAlpha,100\nGamma,5', {
            status: 200,
            headers: { 'Content-Type': 'text/csv; charset=utf-8' },
          })
        }
        if (url.includes('artifactId=art-mmd')) {
          return new Response('graph LR\nA-->B', {
            status: 200,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          })
        }
        return new Response('', { status: 200 })
      })

      const onReferenceArtifact = vi.fn()
      const { container } = render(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: base.snapshot,
            messages: base.messages,
            graph: base.graph,
            overview: base.overview,
            stage: {
              swarmId: base.snapshot.swarmId,
              head: base.snapshot.head,
              artifacts: [mdArt, csvArt, mmdArt, imgArt],
            },
          })}
          initialTab="stage"
          t={createClientTranslator('en')}
          fetchImpl={fetchMock}
          onReferenceArtifact={onReferenceArtifact}
        />,
      )

      const mdItem = await findBoardStageItem(user, mdArt.id)
      const csvItem = await findBoardStageItem(user, csvArt.id)
      expect(mdItem).not.toHaveTextContent('r1')
      expect(csvItem).toHaveTextContent('r2')

      const selectTab = async (id: string) => {
        await selectBoardStageItem(user, id)
      }

      await selectTab(mdArt.id)
      expect(await screen.findByTestId('swarm-stage-markdown')).toHaveTextContent('Reload count: 1')
      expect(screen.getByTestId('swarm-stage-path')).toHaveTextContent('docs/arch.md')

      await user.click(screen.getByTestId('swarm-stage-copy-path'))
      expect(writeTextSpy).toHaveBeenCalledWith('docs/arch.md')
      await user.click(screen.getByTestId('swarm-stage-cite'))
      expect(onReferenceArtifact).toHaveBeenCalledWith(mdArt)

      await user.click(screen.getByTestId('swarm-stage-refresh'))
      expect(await screen.findByTestId('swarm-stage-markdown')).toHaveTextContent('Reload count: 2')

      await user.click(screen.getByTestId('swarm-stage-md-mode-raw'))
      expect(screen.getByTestId('swarm-stage-md-raw')).toHaveTextContent('# Architecture')
      await user.click(screen.getByTestId('swarm-stage-md-copy'))
      expect(writeTextSpy).toHaveBeenCalledWith('# Architecture\n\nReload count: 2')
      await user.click(screen.getByTestId('swarm-stage-md-mode-preview'))

      await selectTab(csvArt.id)
      const table = await screen.findByTestId('swarm-stage-data-table')
      const sortButtons = within(table).getAllByTestId('swarm-stage-csv-sort')
      await user.click(sortButtons[1]!)
      const ascRows = within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0]!.textContent)
      expect(ascRows).toEqual(['Gamma', 'Beta', 'Alpha'])
      await user.click(sortButtons[1]!)
      const descRows = within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0]!.textContent)
      expect(descRows).toEqual(['Alpha', 'Beta', 'Gamma'])

      await user.type(screen.getByTestId('swarm-stage-csv-filter'), 'alpha')
      expect(screen.getByText('1 / 3 rows')).toBeInTheDocument()
      await user.click(screen.getByTestId('swarm-stage-csv-copy'))
      expect(writeTextSpy).toHaveBeenCalledWith('Name\tScore\nAlpha\t100')

      await selectTab(mmdArt.id)
      const mmdIframe = (await screen.findByTestId('swarm-stage-iframe')) as HTMLIFrameElement
      expect(mmdIframe).toHaveAttribute('sandbox', 'allow-scripts')
      expect(mmdIframe.getAttribute('srcdoc') ?? '').toContain(
        'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs',
      )
      const mmdPostSpy = vi.fn()
      Object.defineProperty(mmdIframe, 'contentWindow', {
        configurable: true,
        value: { postMessage: mmdPostSpy },
      })
      fireEvent(
        window,
        new MessageEvent('message', {
          source: mmdIframe.contentWindow,
          data: { type: 'swarm-stage-mermaid-ready' },
        }),
      )
      fireEvent(
        window,
        new MessageEvent('message', {
          source: mmdIframe.contentWindow,
          data: { type: 'swarm-stage-mermaid-rendered', svg: '<svg></svg>', zoom: 1 },
        }),
      )
      expect(screen.getByTestId('swarm-stage-mermaid-export-svg')).toBeEnabled()
      await user.click(screen.getByTestId('swarm-graph-zoom-in'))
      expect(mmdPostSpy).toHaveBeenCalledWith(
        { type: 'swarm-stage-mermaid-viewport', action: 'in' },
        '*',
      )
      await user.click(screen.getByTestId('swarm-stage-mermaid-export-svg'))
      expect(createObjectUrlSpy).toHaveBeenCalled()
      await user.click(screen.getByTestId('swarm-stage-mermaid-mode-source'))
      expect(screen.getByTestId('swarm-stage-mermaid-source')).toHaveTextContent('graph LR')
      await user.click(screen.getByTestId('swarm-stage-mermaid-mode-diagram'))

      await selectTab(imgArt.id)
      const imgEl = (await screen.findByTestId('swarm-stage-image')) as HTMLImageElement
      Object.defineProperty(imgEl, 'naturalWidth', { configurable: true, value: 640 })
      Object.defineProperty(imgEl, 'naturalHeight', { configurable: true, value: 480 })
      fireEvent.load(imgEl)
      expect(await screen.findByTestId('swarm-stage-image-dims')).toHaveTextContent('640 × 480')
      await user.click(screen.getByTestId('swarm-stage-refresh'))
      expect(screen.getByTestId('swarm-stage-image').getAttribute('src')).toContain('&r=1')
      await expectNoA11yViolations(container)
      await waitFor(
        () => {
          expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:stage-export')
        },
        { timeout: 2500 },
      )
    } finally {
      createObjectUrlSpy.mockRestore()
      revokeObjectUrlSpy.mockRestore()
    }
  })

  it('reconciles lagging Overview workstreams and phase to Done when snapshot.finished is true while preserving stale notice', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const finishedSnapshot: SwarmProjectionSnapshot = {
      ...base.snapshot,
      head: 7,
      finished: true,
    }
    const laggingOverview = {
      ...base.overview!,
      as_of_seq: 3,
      phase: { label: 'Build', index: 1, total: 3 },
      workstreams: [
        {
          id: 'ws-active',
          state: 'active' as const,
          owners: ['api'],
          short: { title: 'API Slice', line: 'Building endpoints' },
          refs: ['#2'],
        },
        {
          id: 'ws-review',
          state: 'review' as const,
          owners: ['web'],
          short: { title: 'Web UI', line: 'In review' },
          refs: ['#3'],
        },
        {
          id: 'ws-failed',
          state: 'failed' as const,
          owners: ['qa'],
          short: { title: 'Failing smoke', line: 'Failed check' },
          refs: ['#3'],
        },
      ],
    }

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: finishedSnapshot,
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'ready', view: laggingOverview },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-overview-stale')).toHaveTextContent('(#3 < #7)')
    expect(screen.getByText('Phase: Done (3/3)')).toBeInTheDocument()
    const wsRegion = screen.getByRole('region', { name: 'Workstreams' })
    expect(within(wsRegion).getAllByText('done')).toHaveLength(2)
    expect(within(wsRegion).getByText('failed')).toBeInTheDocument()
    expect(within(wsRegion).queryByText('active')).toBeNull()
  })

  it('derives stopped for cancelled Round-2 workers without bleeding prior-round [done] across [reopened]', async () => {
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      paused: false,
      killed: false,
      finished: false,
      channels: [],
      home_channel: 'main',
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting', finished: true },
      { ...baseMember, name: 'finisher', role: 'worker', state: 'stopped', status: 'stopped' },
      { ...baseMember, name: 'stage-maker', role: 'worker', state: 'stopped', status: 'stopped' },
      { ...baseMember, name: 'verifier', role: 'worker', state: 'stopped', status: 'stopped' },
    ]
    const round2Messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 18,
        agent: 'finisher',
        text: '@coordinator [done] Round 1 complete.',
        time: '2026-12-19T11:21:15.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 19,
        agent: 'stage-maker',
        text: '@coordinator [done] Round 1 stage ready.',
        time: '2026-12-19T11:28:42.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 20,
        agent: 'verifier',
        text: '@coordinator [done] Round 1 verified.',
        time: '2026-12-19T11:30:54.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 22,
        agent: 'system',
        text: '[reopened] Starting a new swarm round on this board.',
        time: '2026-12-19T12:07:03.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 40,
        agent: 'verifier',
        text: '@finisher Candidate passed intermediate checks.',
        time: '2026-12-19T12:30:35.000Z',
        channel: 'main',
        mentions: ['finisher'],
      },
      {
        seq: 45,
        agent: 'coordinator',
        text: '[done] Cancelled by user.',
        time: '2026-12-19T12:38:06.000Z',
        channel: 'main',
        mentions: [],
      },
    ]
    const cancelledSnapshot: SwarmProjectionSnapshot = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot,
      swarmId: 's-round2-cancelled',
      title: 'Atelier Cancel Repro',
      head: 45,
      round_start_seq: 22,
      finished: true,
      counts: { members: 4, live: 4, waiting: 1, working: 0, killed: 0 },
      members,
    }

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: cancelledSnapshot,
          messages: round2Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const wsEn = screen.getByRole('region', { name: 'Workstreams' })
    const pillFor = (region: HTMLElement, worker: string) =>
      within(region)
        .getByText(`@${worker}`, { selector: 'strong' })
        .closest('article')!
        .querySelector('[data-state]')
    for (const worker of ['finisher', 'stage-maker', 'verifier']) {
      const pill = pillFor(wsEn, worker)
      expect(pill).toHaveAttribute('data-state', 'stopped')
      expect(pill).toHaveTextContent('stopped')
    }
    expect(within(wsEn).queryByText('queued')).toBeNull()
    expect(within(wsEn).queryByText('done')).toBeNull()
    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: cancelledSnapshot,
          messages: round2Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('zh')}
      />,
    )
    const wsZh = screen.getByRole('region', { name: '工作流进度' })
    expect(within(wsZh).getAllByText('已停止')).toHaveLength(3)

    const { round_start_seq: _omitted, ...snapshotWithoutRoundStart } = cancelledSnapshot
    const round1Messages = round2Messages.slice(0, 3)
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: {
            ...snapshotWithoutRoundStart,
            swarmId: 's-round1-done',
            head: 21,
            finished: true,
          },
          messages: round1Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    const wsRound1 = screen.getByRole('region', { name: 'Workstreams' })
    for (const worker of ['finisher', 'stage-maker', 'verifier']) {
      expect(pillFor(wsRound1, worker)).toHaveAttribute('data-state', 'done')
    }

    const midRound2Members: readonly SwarmMemberView[] = [
      {
        ...baseMember,
        name: 'coordinator',
        role: 'coordinator',
        state: 'working',
        finished: false,
      },
      { ...baseMember, name: 'finisher', role: 'worker', state: 'waiting', status: 'waiting' },
      { ...baseMember, name: 'stage-maker', role: 'worker', state: 'stopped', status: 'stopped' },
    ]
    const midRound2Messages = round2Messages.slice(0, 4)
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: {
            ...cancelledSnapshot,
            swarmId: 's-round2-mid',
            head: 22,
            round_start_seq: 22,
            finished: false,
            members: midRound2Members,
          },
          messages: midRound2Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    const wsMid = screen.getByRole('region', { name: 'Workstreams' })
    expect(pillFor(wsMid, 'finisher')).toHaveAttribute('data-state', 'queued')
    expect(pillFor(wsMid, 'stage-maker')).toHaveAttribute('data-state', 'stopped')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: {
            ...snapshotWithoutRoundStart,
            swarmId: 's-round2-inferred',
            head: 22,
            finished: false,
            members: midRound2Members,
          },
          messages: midRound2Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    const wsInferred = screen.getByRole('region', { name: 'Workstreams' })
    expect(pillFor(wsInferred, 'finisher')).toHaveAttribute('data-state', 'queued')
    expect(pillFor(wsInferred, 'stage-maker')).toHaveAttribute('data-state', 'stopped')
  })

  it('reconciles lagging and prior-round Narrator workstreams to stopped for unfinished stopped owners', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = {
      ...base.snapshot.members[0]!,
      paused: false,
      killed: false,
      finished: false,
      channels: [],
      home_channel: 'main',
    }
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting', finished: true },
      { ...baseMember, name: 'api', role: 'worker', state: 'stopped', status: 'stopped' },
      { ...baseMember, name: 'verifier', role: 'worker', state: 'stopped', status: 'stopped' },
      { ...baseMember, name: 'qa', role: 'worker', state: 'stopped', status: 'stopped' },
      { ...baseMember, name: 'finisher', role: 'worker', state: 'stopped', status: 'stopped' },
    ]
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 18,
        agent: 'finisher',
        text: '@coordinator [done] Round 1 complete.',
        time: '2026-12-19T11:21:15.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 22,
        agent: 'system',
        text: '[reopened] Starting a new swarm round on this board.',
        time: '2026-12-19T12:07:03.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 30,
        agent: 'api',
        text: '@coordinator [done] Round 2 API finished.',
        time: '2026-12-19T12:15:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 40,
        agent: 'verifier',
        text: '@api Intermediate verification note.',
        time: '2026-12-19T12:30:35.000Z',
        channel: 'main',
        mentions: ['api'],
      },
      {
        seq: 45,
        agent: 'coordinator',
        text: '[done] Cancelled.',
        time: '2026-12-19T12:38:06.000Z',
        channel: 'main',
        mentions: [],
      },
    ]
    const finishedSnapshot: SwarmProjectionSnapshot = {
      ...base.snapshot,
      swarmId: 's-reconcile-stopped',
      head: 45,
      round_start_seq: 22,
      finished: true,
      counts: { members: members.length, live: members.length, waiting: 1, working: 0, killed: 0 },
      members,
    }
    const laggingView = {
      ...base.overview!,
      as_of_seq: 35,
      phase: { label: 'Build', index: 1, total: 2 },
      workstreams: [
        {
          id: 'ws-done',
          state: 'active' as const,
          owners: ['api'],
          short: { title: 'API Slice', line: 'Building Round 2 API' },
          refs: ['#30'],
        },
        {
          id: 'ws-stopped',
          state: 'queued' as const,
          owners: ['verifier'],
          short: { title: 'Verifier Slice', line: 'Checking candidate' },
          refs: ['#40'],
        },
        {
          id: 'ws-failed',
          state: 'failed' as const,
          owners: ['qa'],
          short: { title: 'QA Slice', line: 'Failed check' },
          refs: ['#35'],
        },
      ],
    }

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: finishedSnapshot,
          messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'ready', view: laggingView },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const wsRegion = screen.getByRole('region', { name: 'Workstreams' })
    const stateForTitle = (region: HTMLElement, title: string) =>
      within(region).getByText(title).closest('article')!.querySelector('[data-state]')
    expect(stateForTitle(wsRegion, 'API Slice')).toHaveAttribute('data-state', 'done')
    expect(stateForTitle(wsRegion, 'Verifier Slice')).toHaveAttribute('data-state', 'stopped')
    expect(stateForTitle(wsRegion, 'QA Slice')).toHaveAttribute('data-state', 'failed')

    const priorRoundView = {
      ...base.overview!,
      as_of_seq: 21,
      phase: { label: 'Done', index: 2, total: 2 },
      workstreams: [
        {
          id: 'ws-finisher',
          state: 'done' as const,
          owners: ['finisher'],
          progress: { done: 3, total: 3 },
          short: { title: 'Finisher Slice', line: 'Round 1 complete' },
          refs: ['#18'],
        },
      ],
    }
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: finishedSnapshot,
          messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'ready', view: priorRoundView },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const priorRegion = screen.getByRole('region', { name: 'Workstreams' })
    expect(stateForTitle(priorRegion, 'Finisher Slice')).toHaveAttribute('data-state', 'stopped')
  })

  it('bounds Overview Reel to 5 desktop slots and 2 narrow slots, prioritizes explicit deliverables, omits tail tile when total fits, and shows accurate tail counts', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const resizeCallbacks: ResizeObserverCallback[] = []
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(cb)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)

    try {
      const makeStageItem = (
        id: string,
        target: string,
        title: string,
        overrides: Partial<StageArtifactView> = {},
      ): StageArtifactView => ({
        id,
        dedupeKey: `inherit:${target}`,
        member: 'api',
        workspaceMode: 'inherit',
        target,
        title,
        kind: 'image',
        revision: 1,
        seq: base.messages[0]!.seq,
        updatedAt: '2026-12-10T10:00:00.000Z',
        workspaceReleased: false,
        ...overrides,
      })

      const fittingItems: StageArtifactView[] = [
        makeStageItem('fit-1', 'renders/a/one.png', 'Fit One', {
          explicit: true,
          updatedAt: '2026-12-10T10:01:00.000Z',
        }),
        makeStageItem('fit-2', 'renders/b/two.png', 'Fit Two', {
          source: 'publish',
          revision: 3,
          updatedAt: '2026-12-10T10:02:00.000Z',
        }),
        makeStageItem('fit-3', 'http://localhost:5174/', 'Local App', {
          kind: 'localhost',
          explicit: true,
          updatedAt: '2026-12-10T10:03:00.000Z',
        }),
      ]

      const { container, rerender } = render(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: base.snapshot,
            messages: base.messages,
            graph: base.graph,
            overview: base.overview,
            stage: { swarmId: base.snapshot.swarmId, head: 3, artifacts: fittingItems },
          })}
          initialTab="overview"
          t={createClientTranslator('en')}
        />,
      )

      const fitRegion = screen.getByRole('region', { name: 'Reel' })
      expect(within(fitRegion).getAllByTestId('swarm-reel-card')).toHaveLength(3)
      expect(within(fitRegion).queryByTestId('swarm-reel-tail-tile')).toBeNull()
      expect(within(fitRegion).getByText('localhost:5174')).toBeInTheDocument()
      expect(within(fitRegion).getByText('r3')).toBeInTheDocument()
      expect(within(fitRegion).queryByText('r1')).toBeNull()
      expect(within(fitRegion).getAllByTestId('swarm-reel-delivered-dot')).toHaveLength(3)
      expect(fitRegion.querySelectorAll('button button')).toHaveLength(0)
      await expectNoA11yViolations(container)

      const overflowItems: StageArtifactView[] = [
        makeStageItem('exp-1', 'final/hero/shot-1.png', 'Explicit Oldest', {
          explicit: true,
          updatedAt: '2026-12-10T10:01:00.000Z',
        }),
        makeStageItem('exp-2', 'final/hero/shot-2.png', 'Explicit Mid', {
          explicit: true,
          updatedAt: '2026-12-10T10:02:00.000Z',
        }),
        makeStageItem('exp-3', 'final/detail/shot-3.png', 'Explicit Legacy', {
          source: 'publish',
          updatedAt: '2026-12-10T10:03:00.000Z',
        }),
        makeStageItem('exp-4', 'final/detail/shot-4.png', 'Explicit Refreshed', {
          explicit: true,
          source: 'refresh',
          revision: 2,
          updatedAt: '2026-12-10T10:04:00.000Z',
        }),
        makeStageItem('exp-5', 'final/ui/shot-5.png', 'Explicit Newest', {
          explicit: true,
          updatedAt: '2026-12-10T10:05:00.000Z',
        }),
        makeStageItem('disc-1', 'work/turntable/f1.png', 'Discovery One', {
          source: 'discovery',
          updatedAt: '2026-12-10T11:00:00.000Z',
        }),
        makeStageItem('disc-2', 'work/turntable/f2.png', 'Discovery Two', {
          source: 'discovery',
          updatedAt: '2026-12-10T11:01:00.000Z',
        }),
        makeStageItem('disc-3', 'work/wire/w1.png', 'Discovery Three', {
          source: 'discovery',
          updatedAt: '2026-12-10T11:02:00.000Z',
        }),
      ]

      rerender(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: base.snapshot,
            messages: base.messages,
            graph: base.graph,
            overview: {
              ...base.overview!,
              reel: {
                frames: [
                  {
                    path: 'notes/curated.png',
                    seq: base.messages[0]!.seq,
                    caption: 'Narrator Pick',
                  },
                ],
              },
            },
            stage: { swarmId: base.snapshot.swarmId, head: 8, artifacts: overflowItems },
          })}
          initialTab="overview"
          t={createClientTranslator('en')}
        />,
      )

      const region = screen.getByRole('region', { name: 'Reel' })
      expect(within(region).getByTestId('swarm-reel-grid')).toHaveAttribute('data-slots', '5')
      const desktopCards = within(region).getAllByTestId('swarm-reel-card')
      expect(desktopCards).toHaveLength(4)
      expect(desktopCards[0]).toHaveTextContent('Explicit Newest')
      expect(desktopCards[1]).toHaveTextContent('Explicit Refreshed')
      expect(desktopCards[1]).toHaveTextContent('r2')
      expect(desktopCards[2]).toHaveTextContent('Explicit Legacy')
      expect(desktopCards[3]).toHaveTextContent('Explicit Mid')
      expect(within(region).queryByText('Discovery Three')).toBeNull()

      const tailTile = within(region).getByTestId('swarm-reel-tail-tile')
      expect(tailTile).toHaveTextContent('+4')
      expect(tailTile).toHaveTextContent('5 folders')
      expect(tailTile).toHaveTextContent('1 more delivered')

      act(() => {
        const entry = {
          contentRect: { width: 480 },
          target: region,
        } as unknown as ResizeObserverEntry
        for (const cb of resizeCallbacks) {
          cb([entry], {} as ResizeObserver)
        }
      })

      expect(within(region).getByTestId('swarm-reel-grid')).toHaveAttribute('data-slots', '2')
      expect(within(region).getAllByTestId('swarm-reel-card')).toHaveLength(1)
      expect(within(region).getByTestId('swarm-reel-tail-tile')).toHaveTextContent('+7')
      expect(within(region).getByTestId('swarm-reel-tail-tile')).toHaveTextContent(
        '4 more delivered',
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('falls back to per-directory round-robin newest representatives when zero explicit deliverables exist', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const makeDiscovery = (
      id: string,
      target: string,
      title: string,
      updatedAt: string,
    ): StageArtifactView => ({
      id,
      dedupeKey: `inherit:${target}`,
      member: 'web',
      workspaceMode: 'inherit',
      target,
      title,
      kind: 'image',
      source: 'discovery',
      revision: 1,
      seq: base.messages[0]!.seq,
      updatedAt,
      workspaceReleased: false,
    })

    const artifacts: StageArtifactView[] = [
      makeDiscovery(
        't1',
        'renders/turntable/frame-01.png',
        'Turntable 01',
        '2026-12-10T12:01:00.000Z',
      ),
      makeDiscovery(
        't2',
        'renders/turntable/frame-02.png',
        'Turntable 02',
        '2026-12-10T12:02:00.000Z',
      ),
      makeDiscovery(
        't3',
        'renders/turntable/frame-03.png',
        'Turntable 03',
        '2026-12-10T12:03:00.000Z',
      ),
      makeDiscovery(
        't4',
        'renders/turntable/frame-04.png',
        'Turntable 04',
        '2026-12-10T12:04:00.000Z',
      ),
      makeDiscovery(
        't5',
        'renders/turntable/frame-05.png',
        'Turntable 05',
        '2026-12-10T12:05:00.000Z',
      ),
      makeDiscovery('d1', 'renders/detail/zoom.png', 'Detail Zoom', '2026-12-10T11:50:00.000Z'),
      makeDiscovery('w1', 'renders/wire/topo.png', 'Wireframe Topo', '2026-12-10T11:40:00.000Z'),
      makeDiscovery('u1', 'renders/ui/hud.png', 'HUD Check', '2026-12-10T11:30:00.000Z'),
    ]

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: { ...base.overview!, reel: { frames: [] } },
          stage: { swarmId: base.snapshot.swarmId, head: 8, artifacts },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const region = screen.getByRole('region', { name: 'Reel' })
    expect(within(region).getByText('Representative')).toBeInTheDocument()
    const cards = within(region).getAllByTestId('swarm-reel-card')
    expect(cards).toHaveLength(4)
    expect(cards[0]).toHaveTextContent('Turntable 05')
    expect(cards[1]).toHaveTextContent('Detail Zoom')
    expect(cards[2]).toHaveTextContent('Wireframe Topo')
    expect(cards[3]).toHaveTextContent('HUD Check')
    expect(within(region).queryAllByTestId('swarm-reel-delivered-dot')).toHaveLength(0)

    const tail = within(region).getByTestId('swarm-reel-tail-tile')
    expect(tail).toHaveTextContent('+4')
    expect(tail).toHaveTextContent('4 folders')
    expect(tail).not.toHaveTextContent('more delivered')
    await expectNoA11yViolations(container)
  })

  it('backfills open Reel slots with diverse discovery entries behind explicit deliverables without extra delivered dots', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const makeItem = (
      id: string,
      target: string,
      title: string,
      updatedAt: string,
      explicit: boolean,
    ): StageArtifactView => ({
      id,
      dedupeKey: `inherit:${target}`,
      member: 'web',
      workspaceMode: 'inherit',
      target,
      title,
      kind: 'image',
      source: explicit ? 'publish' : 'discovery',
      ...(explicit ? { explicit: true } : {}),
      revision: 1,
      seq: base.messages[0]!.seq,
      updatedAt,
      workspaceReleased: false,
    })

    const fitBackfill: StageArtifactView[] = [
      makeItem('exp-1', 'final/hero.png', 'Hero Deliverable', '2026-12-10T10:00:00.000Z', true),
      makeItem('disc-1', 'work/a/shot-1.png', 'Work A1', '2026-12-10T12:01:00.000Z', false),
      makeItem('disc-2', 'work/b/shot-1.png', 'Work B1', '2026-12-10T12:02:00.000Z', false),
      makeItem('disc-3', 'work/c/shot-1.png', 'Work C1', '2026-12-10T12:03:00.000Z', false),
    ]

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: { ...base.overview!, reel: { frames: [] } },
          stage: { swarmId: base.snapshot.swarmId, head: 4, artifacts: fitBackfill },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const fitRegion = screen.getByRole('region', { name: 'Reel' })
    const fitCards = within(fitRegion).getAllByTestId('swarm-reel-card')
    expect(fitCards).toHaveLength(4)
    expect(within(fitRegion).queryByTestId('swarm-reel-tail-tile')).toBeNull()
    expect(fitCards[0]).toHaveTextContent('Hero Deliverable')
    expect(within(fitCards[0]!).getByTestId('swarm-reel-delivered-dot')).toBeInTheDocument()
    for (const card of fitCards.slice(1)) {
      expect(within(card).queryByTestId('swarm-reel-delivered-dot')).toBeNull()
    }

    const overflowBackfill: StageArtifactView[] = [
      makeItem('e1', 'final/hero.png', 'Final Hero', '2026-12-10T10:01:00.000Z', true),
      makeItem('e2', 'final/detail.png', 'Final Detail', '2026-12-10T10:02:00.000Z', true),
      ...Array.from({ length: 8 }, (_, idx) =>
        makeItem(
          `turn-${String(idx + 1)}`,
          `work/turntable/f-${String(idx + 1).padStart(2, '0')}.png`,
          `Turn ${String(idx + 1)}`,
          `2026-12-10T12:${String(10 + idx).padStart(2, '0')}:00.000Z`,
          false,
        ),
      ),
      makeItem('wire-1', 'work/wire/w1.png', 'Wireframe', '2026-12-10T11:50:00.000Z', false),
      makeItem('uv-1', 'work/uv/u1.png', 'UV Layout', '2026-12-10T11:40:00.000Z', false),
    ]

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: { ...base.overview!, reel: { frames: [] } },
          stage: { swarmId: base.snapshot.swarmId, head: 12, artifacts: overflowBackfill },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const region = screen.getByRole('region', { name: 'Reel' })
    const cards = within(region).getAllByTestId('swarm-reel-card')
    expect(cards).toHaveLength(4)
    expect(cards[0]).toHaveTextContent('Final Detail')
    expect(cards[1]).toHaveTextContent('Final Hero')
    expect(cards[2]).toHaveTextContent('Turn 8')
    expect(cards[3]).toHaveTextContent('Wireframe')
    expect(within(region).getAllByTestId('swarm-reel-delivered-dot')).toHaveLength(2)
    expect(within(cards[0]!).getByTestId('swarm-reel-delivered-dot')).toBeInTheDocument()
    expect(within(cards[1]!).getByTestId('swarm-reel-delivered-dot')).toBeInTheDocument()
    expect(within(cards[2]!).queryByTestId('swarm-reel-delivered-dot')).toBeNull()
    expect(within(cards[3]!).queryByTestId('swarm-reel-delivered-dot')).toBeNull()

    const tailTile = within(region).getByTestId('swarm-reel-tail-tile')
    expect(tailTile).toHaveTextContent('+8')
    expect(tailTile).toHaveTextContent('4 folders')
    expect(tailTile).not.toHaveTextContent('more delivered')
  })

  it('collapses Reel to show View all N only when collapsed and signals Stage Browser open only for tail tile and View all', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const artifacts: StageArtifactView[] = Array.from({ length: 6 }, (_, index) => ({
      id: `art-nav-${String(index + 1)}`,
      dedupeKey: `inherit:dir-${String(index + 1)}/shot.png`,
      member: 'api',
      workspaceMode: 'inherit',
      target: `dir-${String(index + 1)}/shot.png`,
      title: `Shot ${String(index + 1)}`,
      kind: 'image',
      explicit: true,
      revision: 1,
      seq: base.messages[0]!.seq,
      updatedAt: `2026-12-10T10:0${String(index + 1)}:00.000Z`,
      workspaceReleased: false,
    }))

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: { ...base.overview!, reel: { frames: [] } },
          stage: { swarmId: base.snapshot.swarmId, head: 6, artifacts },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )

    const region = screen.getByRole('region', { name: 'Reel' })
    const toggleBtn = within(region).getByRole('button', { name: 'Reel' })
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true')
    expect(within(region).queryByRole('button', { name: /View all/ })).toBeNull()

    await user.click(within(region).getByRole('button', { name: 'Shot 6' }))
    expect(screen.getByRole('tab', { name: 'Stage' })).toHaveAttribute('aria-selected', 'true')
    expect(
      screen.getByRole('tabpanel', { name: 'Stage' }).getAttribute('data-browser-open-nonce'),
    ).toBeNull()

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await user.click(
      within(screen.getByRole('region', { name: 'Reel' })).getByTestId('swarm-reel-tail-tile'),
    )
    expect(screen.getByRole('tab', { name: 'Stage' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Stage' })).toHaveAttribute(
      'data-browser-open-nonce',
      '1',
    )

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    const reelRegion = screen.getByRole('region', { name: 'Reel' })
    await user.click(within(reelRegion).getByRole('button', { name: 'Reel' }))
    expect(within(reelRegion).getByRole('button', { name: 'Reel' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(within(reelRegion).queryByTestId('swarm-reel-grid')).toBeNull()
    const viewAllBtn = within(reelRegion).getByRole('button', { name: 'View all 6' })
    await expectNoA11yViolations(container)

    await user.click(viewAllBtn)
    expect(screen.getByRole('tab', { name: 'Stage' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Stage' })).toHaveAttribute(
      'data-browser-open-nonce',
      '2',
    )
  })

  it('loads image/svg thumbnails lazily via fetchImpl with object URL cleanup and falls back cleanly on non-image, released, missing, and error states', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const createdUrls: string[] = []
    const revokedUrls: string[] = []
    const observerCallbacks: IntersectionObserverCallback[] = []

    class MockIntersectionObserver {
      constructor(cb: IntersectionObserverCallback) {
        observerCallbacks.push(cb)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }

    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const next = `blob:mock-${String(createdUrls.length + 1)}`
      createdUrls.push(next)
      return next
    })
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
      revokedUrls.push(url)
    })

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (raw.includes('artifactId=thumb-ok')) {
        return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
          status: 200,
          headers: { 'Content-Type': 'image/svg+xml' },
        })
      }
      if (raw.includes('artifactId=thumb-err')) {
        return new Response(null, { status: 500 })
      }
      if (raw.includes('artifactId=thumb-released')) {
        return new Response(null, { status: 410 })
      }
      return new Response(null, { status: 404 })
    })

    try {
      const artifacts: StageArtifactView[] = [
        {
          id: 'thumb-ok',
          dedupeKey: 'inherit:img/ok.svg',
          member: 'web',
          workspaceMode: 'inherit',
          target: 'img/ok.svg',
          title: 'Thumb Ok',
          kind: 'svg',
          explicit: true,
          revision: 1,
          seq: base.messages[0]!.seq,
          updatedAt: '2026-12-10T10:05:00.000Z',
          workspaceReleased: false,
        },
        {
          id: 'thumb-err',
          dedupeKey: 'inherit:img/err.png',
          member: 'web',
          workspaceMode: 'inherit',
          target: 'img/err.png',
          title: 'Thumb Error',
          kind: 'image',
          explicit: true,
          revision: 1,
          seq: base.messages[0]!.seq,
          updatedAt: '2026-12-10T10:04:00.000Z',
          workspaceReleased: false,
        },
        {
          id: 'thumb-missing',
          dedupeKey: 'inherit:img/missing.png',
          member: 'web',
          workspaceMode: 'inherit',
          target: 'img/missing.png',
          title: 'Thumb Missing',
          kind: 'image',
          explicit: true,
          fileMissing: true,
          revision: 1,
          seq: base.messages[0]!.seq,
          updatedAt: '2026-12-10T10:03:00.000Z',
          workspaceReleased: false,
        },
        {
          id: 'thumb-released',
          dedupeKey: 'share:img/rel.png',
          member: 'web',
          workspaceMode: 'share',
          target: 'img/rel.png',
          title: 'Thumb Released',
          kind: 'image',
          explicit: true,
          revision: 1,
          seq: base.messages[0]!.seq,
          updatedAt: '2026-12-10T10:02:00.000Z',
          workspaceReleased: true,
        },
        {
          id: 'thumb-3d',
          dedupeKey: 'inherit:models/body.glb',
          member: 'web',
          workspaceMode: 'inherit',
          target: 'models/body.glb',
          title: 'Thumb 3D',
          kind: 'model3d',
          explicit: true,
          revision: 1,
          seq: base.messages[0]!.seq,
          updatedAt: '2026-12-10T10:01:00.000Z',
          workspaceReleased: false,
        },
      ]

      const { unmount } = render(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: base.snapshot,
            messages: base.messages,
            graph: base.graph,
            overview: { ...base.overview!, reel: { frames: [] } },
            stage: { swarmId: base.snapshot.swarmId, head: 5, artifacts },
          })}
          initialTab="overview"
          t={createClientTranslator('en')}
          fetchImpl={fetchMock}
        />,
      )

      expect(fetchMock).not.toHaveBeenCalled()
      act(() => {
        for (const cb of observerCallbacks) {
          cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
        }
      })

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledTimes(4)
        expect(createdUrls).toEqual(['blob:mock-1'])
      })

      const cards = within(screen.getByRole('region', { name: 'Reel' })).getAllByTestId(
        'swarm-reel-card',
      )
      expect(cards[0]!.querySelector('img')).toHaveAttribute('src', 'blob:mock-1')
      expect(cards[0]!.querySelector('img')).toHaveAttribute('loading', 'lazy')
      expect(cards[0]!.querySelector('img')).toHaveAttribute('decoding', 'async')
      expect(cards[1]!.querySelector('img')).toBeNull()
      expect(within(cards[1]!).getByTestId('swarm-stage-thumb')).toHaveAttribute(
        'data-state',
        'fallback',
      )
      await waitFor(() => {
        expect(within(cards[2]!).getByTestId('swarm-stage-thumb')).toHaveAttribute(
          'data-state',
          'missing',
        )
        expect(within(cards[3]!).getByTestId('swarm-stage-thumb')).toHaveAttribute(
          'data-state',
          'released',
        )
      })
      expect(within(cards[2]!).getByText('Missing')).toBeInTheDocument()
      expect(within(cards[3]!).getByText('Released')).toBeInTheDocument()
      expect(within(cards[4]!).getByTestId('swarm-stage-thumb')).toHaveAttribute(
        'data-state',
        'fallback',
      )
      expect(within(cards[4]!).getByText('model3d')).toBeInTheDocument()

      unmount()
      expect(revokedUrls).toEqual(['blob:mock-1'])

      const nativeView = render(
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: base.snapshot,
            messages: base.messages,
            graph: base.graph,
            overview: { ...base.overview!, reel: { frames: [] } },
            stage: { swarmId: base.snapshot.swarmId, head: 1, artifacts: [artifacts[0]!] },
          })}
          initialTab="overview"
          t={createClientTranslator('en')}
        />,
      )
      const nativeImg = nativeView.container.querySelector('[data-testid="swarm-stage-thumb"] img')!
      expect(nativeImg.getAttribute('src')).toContain('/api/agy-swarm/stage/content?')
      expect(nativeImg).toHaveAttribute('loading', 'lazy')
      fireEvent.error(nativeImg)
      expect(nativeView.container.querySelector('[data-testid="swarm-stage-thumb"] img')).toBeNull()
      expect(nativeView.getByTestId('swarm-stage-thumb')).toHaveAttribute('data-state', 'fallback')
    } finally {
      createSpy.mockRestore()
      revokeSpy.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})
