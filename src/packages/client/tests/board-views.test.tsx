import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { DecoratedBoardMessage } from '#protocol'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '#client/prefs'
import {
  BoardViewProvider,
  boardViewReducer,
  INITIAL_BOARD_VIEW_STATE,
  isQuickFilterEqual,
  SWARM_SCENARIO_FIXTURES,
  SwarmBoardTab,
  SwarmRunPanel,
  createClientTranslator,
  createStaticBoardSyncState,
  useBoardActions,
  useBoardController,
  useBoardState,
} from '#client/testing'
import { expectNoA11yViolations } from './a11y-helper.ts'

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

  it('persists Board activeTab/follow and SwarmRunPanel fold overrides across unmount/remount', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const fixture = SWARM_SCENARIO_FIXTURES.default

    const { unmount } = render(
      <div>
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: fixture.snapshot,
            messages: fixture.messages,
            graph: fixture.graph,
            overview: fixture.overview,
          })}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
        />
        <SwarmRunPanel
          snapshot={fixture.snapshot}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
        />
      </div>,
    )

    await user.click(screen.getByRole('button', { name: 'Following' }))
    await user.click(screen.getByRole('tab', { name: 'Members' }))
    const runPanel = screen.getByTestId('swarm-run-panel')
    await user.click(within(runPanel).getByRole('button', { expanded: false }))
    expect(runPanel).toHaveAttribute('data-open', 'true')

    unmount()

    render(
      <div>
        <SwarmBoardTab
          syncState={createStaticBoardSyncState({
            snapshot: fixture.snapshot,
            messages: fixture.messages,
            graph: fixture.graph,
            overview: fixture.overview,
          })}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
        />
        <SwarmRunPanel
          snapshot={fixture.snapshot}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
        />
      </div>,
    )

    expect(screen.getByRole('tab', { name: 'Members' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTestId('swarm-run-panel')).toHaveAttribute('data-open', 'true')

    await user.click(screen.getByRole('tab', { name: 'Board' }))
    expect(screen.getByRole('button', { name: 'Follow paused' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    prefsStore.dispose()
  })

  it('keeps BoardActionsContext identity stable across searchQuery updates and guards outside-provider usage', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const rawSync = createStaticBoardSyncState({
      snapshot: fixture.snapshot,
      messages: fixture.messages,
      graph: fixture.graph,
      overview: fixture.overview,
    })
    if (rawSync.status !== 'ready') {
      throw new Error('Expected ready sync state')
    }
    const readySync = rawSync

    const recordedActions: Array<ReturnType<typeof useBoardActions>> = []

    function SearchProbe() {
      const state = useBoardState()
      const actions = useBoardActions()
      recordedActions.push(actions)
      return (
        <input
          aria-label="probe-search"
          value={state.searchQuery}
          onChange={(event) => actions.setSearchQuery(event.target.value)}
        />
      )
    }

    function ControllerHarness() {
      const controller = useBoardController({
        syncState: readySync,
        initialTab: 'board',
      })
      return (
        <BoardViewProvider state={controller.state} actions={controller.actions}>
          <SearchProbe />
        </BoardViewProvider>
      )
    }

    render(<ControllerHarness />)
    expect(recordedActions.length).toBeGreaterThanOrEqual(1)
    const initialActions = recordedActions[0]

    await user.type(screen.getByLabelText('probe-search'), 'schema')
    expect(recordedActions.length).toBeGreaterThan(1)
    for (const actionsSnapshot of recordedActions) {
      expect(actionsSnapshot).toBe(initialActions)
    }

    expect(() => render(<SearchProbe />)).toThrow(/BoardViewProvider/)

    function ActionsOnlyProbe() {
      useBoardActions()
      return null
    }
    expect(() => render(<ActionsOnlyProbe />)).toThrow(/BoardViewProvider/)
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

  it('reduces board view commands purely without DOM', () => {
    expect(
      isQuickFilterEqual({ kind: 'agent', agent: 'Alice' }, { kind: 'agent', agent: 'alice' }),
    ).toBe(true)

    const toggledOn = boardViewReducer(INITIAL_BOARD_VIEW_STATE, {
      type: 'toggleQuickFilter',
      quick: { kind: 'milestones' },
    })
    expect(toggledOn.quickFilter).toEqual({ kind: 'milestones' })

    const toggledOff = boardViewReducer(toggledOn, {
      type: 'toggleQuickFilter',
      quick: { kind: 'milestones' },
    })
    expect(toggledOff.quickFilter).toEqual({ kind: 'all' })

    const jumped = boardViewReducer(
      { ...toggledOn, channelFilter: 'backend', searchQuery: 'api' },
      { type: 'jumpSeq', seq: 7 },
    )
    expect(jumped).toMatchObject({
      channelFilter: '__all__',
      quickFilter: { kind: 'all' },
      searchQuery: '',
      highlightedSeq: 7,
    })

    const searched = boardViewReducer(jumped, { type: 'setSearchQuery', query: 'bug' })
    expect(searched.highlightedSeq).toBeNull()
    expect(searched.searchQuery).toBe('bug')

    const filteredAgent = boardViewReducer(
      { ...jumped, channelFilter: 'backend', searchQuery: 'x' },
      { type: 'filterAgent', agent: 'Alice' },
    )
    expect(filteredAgent).toMatchObject({
      channelFilter: '__all__',
      quickFilter: { kind: 'agent', agent: 'Alice' },
      searchQuery: '',
      highlightedSeq: null,
    })
  })
})
