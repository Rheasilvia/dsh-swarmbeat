import type { UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmMemberView } from '@shared'
import * as clientPlugin from '@client'
import { createStaticBoardSyncState, type BoardSyncState } from '@client/sync'
import {
  SwarmBoardTab,
  SwarmCommandCard,
  SwarmCommandPill,
  SwarmGraphPanel,
  SwarmLegacyWakeBubble,
  SwarmSessionSection,
  SwarmStatusBar,
  SwarmToolCard,
  SwarmTurnTriggerView,
} from '@client/ui'
import legacySession from '@fixtures/legacy-swarm/session.json'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

function querySyncBanner(): HTMLElement | null {
  return (
    screen
      .queryAllByRole('status')
      .find((el) => within(el).queryByRole('button', { name: 'Retry' }) !== null) ?? null
  )
}

function captureRegisteredUserTextRules(): {
  readonly commandRule: UserTextRule<'agy-swarm-command'>
  readonly legacyWakeRule: UserTextRule<'agy-swarm-board-wake'>
} {
  const harness = applyClientPlugin()
  harness.disposeEffects()
  const commandRule = harness.registeredUserTextRules.find(
    (rule) => rule.id === 'agy-swarm-command',
  ) as unknown as UserTextRule<'agy-swarm-command'> | undefined
  const legacyWakeRule = harness.registeredUserTextRules.find(
    (rule) => rule.id === 'agy-swarm-board-wake',
  ) as unknown as UserTextRule<'agy-swarm-board-wake'> | undefined
  if (commandRule === undefined || legacyWakeRule === undefined) {
    throw new Error('Expected clientPlugin.apply to register both userText rules')
  }
  return { commandRule, legacyWakeRule }
}

describe('client package', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('exports only Cordis entry fields on the client plugin entrypoint', () => {
    expect(Object.keys(clientPlugin).sort()).toEqual(['apply', 'inject'])
    expect(clientPlugin.inject).toEqual(['slots', 'locale'])
    expect(typeof clientPlugin.apply).toBe('function')
  })

  it.each([
    { catalog: {}, query: '' },
    { catalog: [null, { id: 'worker', mode: 'external' }], query: '' },
    { catalog: [{ id: 'worker', mode: 'continuable' }], query: '?parent=root&mode=continuable' },
  ])('opens the worker chat safely with catalog $catalog', async ({ catalog, query }) => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default.snapshot
    const snapshot = {
      ...fixture,
      finished: false,
      members: fixture.members.map((member) =>
        member.name === 'api' ? { ...member, dsh_session_id: 'worker' } : member,
      ),
    }
    const sessionList: SessionListSnapshot = {
      projectionsBySession: {
        root: { values: { agySwarm: snapshot, subagentCatalog: catalog } },
      },
    }
    const harness = applyClientPlugin({
      getSessionList: () => sessionList,
    })
    try {
      const dockEntry = harness.registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.dock' &&
          entry.descriptor.id === 'agy-swarm',
      )
      expect(dockEntry).toBeDefined()
      render(
        createElement(dockEntry!.component, {
          sessionId: 'root',
          useSessions: (selector: (s: SessionListSnapshot) => unknown) => selector(sessionList),
          t: createClientTranslator('en'),
          ...dockEntry!.descriptor.inject!(),
        }),
      )
      await user.click(screen.getByRole('button', { name: /@api/ }))
      expect(harness.openedResources).toEqual([
        'dsh-resource://subagentchat/session/worker' + query,
      ])
    } finally {
      harness.disposeEffects()
    }
  })

  it('renders collapsible SwarmSessionSection with pure-worker details and hides without workers/history', async () => {
    const user = userEvent.setup()
    const onOpenBoard = vi.fn()
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()
    const onDismissOverlay = vi.fn()
    const fixture = SWARM_SCENARIO_FIXTURES.default

    const { container, rerender } = render(
      <SwarmSessionSection
        snapshot={null}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
      />,
    )
    expect(container.firstChild).toBeNull()

    const planningOnlySnapshot = {
      ...fixture.snapshot,
      swarmId: 'session-secret-uuid',
      title: '',
      head: 0,
      finished: false,
      members: fixture.snapshot.members.filter((m) => m.role === 'coordinator'),
    }
    rerender(
      <SwarmSessionSection
        snapshot={planningOnlySnapshot}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
      />,
    )
    expect(container.firstChild).toBeNull()

    const activeNoTitle = {
      ...fixture.snapshot,
      swarmId: 'session-secret-uuid',
      title: '',
      finished: false,
      members: fixture.snapshot.members.map((m) =>
        m.name === 'api' ? { ...m, dsh_session_id: 'child-api' } : m,
      ),
    }
    rerender(
      <SwarmSessionSection
        snapshot={activeNoTitle}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
        onDismissOverlay={onDismissOverlay}
      />,
    )

    const region = screen.getByRole('region', { name: 'Swarm' })
    expect(region).toHaveAttribute('data-expanded', 'false')
    expect(within(region).queryByText('session-secret-uuid')).toBeNull()
    expect(within(region).getByText('Swarm')).toBeInTheDocument()
    expect(within(region).queryByRole('list', { name: 'Members' })).toBeNull()

    await user.click(within(region).getByRole('button', { name: 'Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)
    expect(onDismissOverlay).toHaveBeenCalledTimes(1)

    await user.click(within(region).getByRole('button', { expanded: false }))
    expect(region).toHaveAttribute('data-expanded', 'true')
    const details = within(region).getByRole('list', { name: 'Members' })
    expect(within(details).queryByText('@coordinator')).toBeNull()
    await user.click(within(details).getByRole('button', { name: '@api' }))
    expect(onOpenWorkerChat).toHaveBeenCalledTimes(1)
    expect(onDismissOverlay).toHaveBeenCalledTimes(2)

    rerender(
      <SwarmSessionSection
        snapshot={{ ...fixture.snapshot, swarmId: 'session-other', title: 'Other Swarm' }}
        t={createClientTranslator('zh')}
        onOpenBoard={onOpenBoard}
      />,
    )
    const zhRegion = screen.getByRole('region', { name: 'Swarm 协同' })
    expect(zhRegion).toHaveAttribute('data-expanded', 'false')
    expect(within(zhRegion).getByText('Other Swarm')).toBeInTheDocument()
    expect(within(zhRegion).getByText('已完成')).toBeInTheDocument()
  })

  it.each([
    ['Overview', 'ArrowLeft', 'Members'],
    ['Overview', 'ArrowRight', 'Board'],
    ['Members', 'ArrowRight', 'Overview'],
    ['Members', 'Home', 'Overview'],
    ['Overview', 'End', 'Members'],
  ] as const)('moves focus and selection from %s with %s to %s', async (from, key, to) => {
    const user = userEvent.setup()
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState(SWARM_SCENARIO_FIXTURES.default)}
        initialTab={from === 'Members' ? 'members' : 'overview'}
        t={createClientTranslator('en')}
      />,
    )
    const source = screen.getByRole('tab', { name: from, selected: true })
    source.focus()
    await user.keyboard(`{${key}}`)
    expect(screen.getByRole('tab', { name: to, selected: true })).toHaveFocus()
    expect(source).toHaveAttribute('aria-selected', 'false')
  })

  it('supports keyboard tab navigation across Overview, Board, Stage, Graph, and Members with read-only controls', async () => {
    const user = userEvent.setup()
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()
    const fixture = SWARM_SCENARIO_FIXTURES.default

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
        })}
        t={createClientTranslator('en')}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(5)
    for (const [index, expectedName] of [
      'Overview',
      'Board',
      'Stage',
      'Graph',
      'Members',
    ].entries()) {
      expect(tabs[index]).toHaveAccessibleName(expectedName)
    }
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText(fixture.overview!.headline)).toBeInTheDocument()

    expect(screen.queryByRole('textbox', { name: /post|send|compose|reply/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /post|send/i })).toBeNull()

    tabs[0]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')

    const searchInput = screen.getByRole('searchbox')
    await user.type(searchInput, 'verifier')
    const feedItemsAfterSearch = screen.getAllByRole('article')
    expect(feedItemsAfterSearch.length).toBeGreaterThan(0)
    expect(feedItemsAfterSearch.every((el) => /verifier/i.test(el.textContent ?? ''))).toBe(true)
    await user.clear(searchInput)

    const channelSelect = screen.getByRole('combobox', { name: 'Channel filter' })
    await user.selectOptions(channelSelect, 'review')
    expect(
      screen.getAllByRole('article').every((el) => (el.textContent ?? '').includes('#review')),
    ).toBe(true)
    await user.selectOptions(channelSelect, '__all__')

    const jumpLink = screen.getAllByRole('button', { name: /^Jump to #\d+$/ })[0]
    if (jumpLink !== undefined) {
      await user.click(jumpLink)
      expect(
        screen.getAllByRole('article').some((el) => el.dataset['highlighted'] === 'true'),
      ).toBe(true)
    }

    tabs[1]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true')
    const stagePanel = screen.getByRole('tabpanel', { name: 'Stage' })
    const emptyStage = within(stagePanel).getByRole('status')
    expect(emptyStage).toHaveTextContent('No staged artifacts yet')
    expect(emptyStage.className).toMatch(/swarmTokens/)

    tabs[2]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[3]).toHaveAttribute('aria-selected', 'true')
    const graphNode = screen.getByRole('graphics-symbol', { name: /^@coordinator\b/ })
    await user.hover(graphNode)
    expect(graphNode.dataset['active']).toBe('true')
    await user.unhover(graphNode)

    tabs[3]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[4]).toHaveAttribute('aria-selected', 'true')
    const workerButton = screen.getByRole('button', { name: /@api/ })
    await user.click(workerButton)
    expect(onOpenWorkerChat).toHaveBeenCalledTimes(1)
    expect(onOpenWorkerChat.mock.calls[0]?.[0]?.name).toBe('api')

    tabs[4]!.focus()
    await user.keyboard('{Home}')
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    tabs[0]!.focus()
    await user.keyboard('{End}')
    expect(tabs[4]).toHaveAttribute('aria-selected', 'true')
  })

  it('renders explicit stale, empty, and error Overview states', () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const staleOverview = {
      ...fixture.overview!,
      as_of_seq: Math.max(0, fixture.snapshot.head - 2),
    }

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: staleOverview,
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(
      within(screen.getByRole('tabpanel', { name: 'Overview' })).getByRole('status'),
    ).toHaveTextContent('Overview lags behind current board head')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(
      within(screen.getByRole('tabpanel', { name: 'Overview' })).getByRole('status'),
    ).toHaveTextContent('Auto-derived from board & snapshot')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...fixture.snapshot, members: [] },
          messages: [],
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByText(/No narrator overview yet/)).toBeInTheDocument()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: { status: 'error', error: 'Schema mismatch' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Schema mismatch')
  })

  it('renders discriminated BoardSyncState variants', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const t = createClientTranslator('en')
    const onRetry = vi.fn()

    const loadingState: BoardSyncState = {
      status: 'loading',
      swarmId: fixture.snapshot.swarmId,
      stream: { status: 'connecting', degraded: false, malformedFrameCount: 0 },
    }
    const errorState: BoardSyncState = {
      status: 'error',
      swarmId: fixture.snapshot.swarmId,
      error: {
        kind: 'http',
        endpoint: 'snapshot',
        status: 503,
        message: 'HTTP 503 Unavailable',
      },
      stream: { status: 'idle', degraded: false, malformedFrameCount: 0 },
    }

    const { rerender } = render(
      <SwarmBoardTab syncState={{ status: 'idle', swarmId: null }} t={t} onRetry={onRetry} />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('No posts yet.')

    rerender(<SwarmBoardTab syncState={loadingState} t={t} onRetry={onRetry} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading swarm board…')

    rerender(<SwarmBoardTab syncState={errorState} t={t} onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('HTTP 503 Unavailable')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          stream: { status: 'reconnecting', degraded: false, malformedFrameCount: 0 },
        })}
        t={t}
        onRetry={onRetry}
      />,
    )
    expect(querySyncBanner()).toBeNull()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          stream: {
            status: 'live',
            degraded: true,
            malformedFrameCount: 1,
            lastMalformedReason: 'Bad JSON',
          },
        })}
        t={t}
        onRetry={onRetry}
      />,
    )
    expect(querySyncBanner()).toHaveAttribute('data-degraded', 'true')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(2)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          refreshError: {
            kind: 'network',
            endpoint: 'messages',
            message: 'Catch-up timeout',
          },
        })}
        t={t}
        onRetry={onRetry}
      />,
    )
    expect(querySyncBanner()).toHaveTextContent('Catch-up timeout')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(3)
  })

  it('delays transient reconnecting banner by 2s, clears on live recovery, resets across swarm switches, and shows degraded/terminal errors immediately with zero a11y violations', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const t = createClientTranslator('en')
    const onRetry = vi.fn()
    const makeReadyWithStream = (
      swarmId: string,
      stream: Extract<BoardSyncState, { readonly status: 'ready' }>['stream'],
      refreshError?: Extract<BoardSyncState, { readonly status: 'ready' }>['refreshError'],
    ): BoardSyncState => {
      const base = createStaticBoardSyncState({
        snapshot: { ...fixture.snapshot, swarmId },
        messages: fixture.messages,
        graph: fixture.graph,
        overview: fixture.overview,
        ...(refreshError !== undefined ? { refreshError } : {}),
      })
      if (base.status !== 'ready') throw new Error('Expected ready state')
      return { ...base, stream }
    }

    vi.useFakeTimers()
    vi.stubGlobal('jest', {
      advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms),
    })
    try {
      const user = userEvent.setup({ delay: null })
      const { rerender } = render(
        <SwarmBoardTab
          syncState={makeReadyWithStream('swarm-grace-a', {
            status: 'reconnecting',
            degraded: false,
            malformedFrameCount: 0,
          })}
          t={t}
          onRetry={onRetry}
        />,
      )

      expect(querySyncBanner()).toBeNull()
      await act(async () => {
        vi.advanceTimersByTime(1_999)
      })
      expect(querySyncBanner()).toBeNull()

      rerender(
        <SwarmBoardTab
          syncState={makeReadyWithStream('swarm-grace-a', {
            status: 'live',
            degraded: false,
            malformedFrameCount: 0,
          })}
          t={t}
          onRetry={onRetry}
        />,
      )
      await act(async () => {
        vi.advanceTimersByTime(5_000)
      })
      expect(querySyncBanner()).toBeNull()

      rerender(
        <SwarmBoardTab
          syncState={makeReadyWithStream('swarm-grace-a', {
            status: 'reconnecting',
            degraded: false,
            malformedFrameCount: 0,
          })}
          t={t}
          onRetry={onRetry}
        />,
      )
      await act(async () => {
        vi.advanceTimersByTime(1_500)
      })
      expect(querySyncBanner()).toBeNull()

      rerender(
        <SwarmBoardTab
          syncState={makeReadyWithStream('swarm-grace-b', {
            status: 'reconnecting',
            degraded: false,
            malformedFrameCount: 0,
          })}
          t={t}
          onRetry={onRetry}
        />,
      )
      await act(async () => {
        vi.advanceTimersByTime(1_999)
      })
      expect(querySyncBanner()).toBeNull()

      await act(async () => {
        vi.advanceTimersByTime(1)
      })
      const banner = querySyncBanner()
      expect(banner).not.toBeNull()
      expect(banner).toHaveAttribute('data-stream', 'reconnecting')
      await user.click(within(banner!).getByRole('button', { name: 'Retry' }))
      expect(onRetry).toHaveBeenCalledTimes(1)

      rerender(
        <SwarmBoardTab
          syncState={makeReadyWithStream('swarm-grace-b', {
            status: 'reconnecting',
            degraded: true,
            malformedFrameCount: 1,
            lastMalformedReason: 'Bad frame',
          })}
          t={t}
          onRetry={onRetry}
        />,
      )
      const degradedBanner = querySyncBanner()
      expect(degradedBanner).toHaveAttribute('data-degraded', 'true')
      expect(degradedBanner).toHaveTextContent('Ignored a malformed live event')

      rerender(
        <SwarmBoardTab
          syncState={makeReadyWithStream('swarm-grace-c', {
            status: 'idle',
            degraded: false,
            malformedFrameCount: 0,
            terminalStatus: 403,
          })}
          t={t}
          onRetry={onRetry}
        />,
      )
      const terminalOnlyBanner = querySyncBanner()
      expect(terminalOnlyBanner).not.toBeNull()
      expect(terminalOnlyBanner).toHaveTextContent('HTTP 403')
      await user.click(within(terminalOnlyBanner!).getByRole('button', { name: 'Retry' }))
      expect(onRetry).toHaveBeenCalledTimes(2)

      rerender(
        <SwarmBoardTab
          syncState={makeReadyWithStream(
            'swarm-grace-d',
            {
              status: 'idle',
              degraded: false,
              malformedFrameCount: 0,
              terminalStatus: 401,
            },
            {
              kind: 'http',
              endpoint: 'snapshot',
              status: 401,
              message: 'Session expired (401)',
            },
          )}
          t={t}
          onRetry={onRetry}
        />,
      )
      expect(querySyncBanner()).toHaveTextContent('Session expired (401)')

      rerender(
        <SwarmBoardTab
          syncState={makeReadyWithStream(
            'swarm-grace-e',
            {
              status: 'reconnecting',
              degraded: false,
              malformedFrameCount: 0,
              terminalStatus: 404,
            },
            {
              kind: 'http',
              endpoint: 'snapshot',
              status: 404,
              message: 'Board not found (404)',
            },
          )}
          t={t}
          onRetry={onRetry}
        />,
      )
      expect(querySyncBanner()).toHaveTextContent('Board not found (404)')
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }

    const { container } = render(
      <SwarmBoardTab
        syncState={makeReadyWithStream(
          'swarm-grace-a11y',
          {
            status: 'idle',
            degraded: false,
            malformedFrameCount: 0,
            terminalStatus: 403,
          },
          {
            kind: 'http',
            endpoint: 'snapshot',
            status: 403,
            message: 'Access denied (403)',
          },
        )}
        t={t}
        onRetry={onRetry}
      />,
    )
    await expectNoA11yViolations(container)
  })

  it('registers activity icon, mounts sidebarRight board, unifies 6 open-board entry points, and rejects malformed projections', async () => {
    const user = userEvent.setup()
    let currentList: SessionListSnapshot = { projectionsBySession: {} }
    const {
      registeredSlots,
      registeredUserTextRules,
      registeredEventDefinitions,
      openedResources,
      getActivitySource,
      disposeEffects,
    } = applyClientPlugin({ getSessionList: () => currentList })
    const registeredActivitySource = getActivitySource()

    const activityIconEntry = registeredSlots.find(
      (entry) =>
        entry.descriptor.name === 'conversation.session.panel.activity.icon' &&
        entry.descriptor.key === 'agy-swarm',
    )
    expect(activityIconEntry).toBeDefined()

    expect(registeredActivitySource?.id).toBe('agy-swarm')
    expect(registeredActivitySource?.order).toBe(150)
    expect(registeredActivitySource?.uncounted).toBe(true)
    const observation = registeredActivitySource!.observe('sess-1')
    const firstEmpty = observation.getSnapshot()
    const secondEmpty = observation.getSnapshot()
    expect(firstEmpty).toBe(secondEmpty)
    expect(firstEmpty).toEqual([])

    const fixture = SWARM_SCENARIO_FIXTURES.default
    currentList = {
      projectionsBySession: {
        'sess-1': { values: { agySwarm: fixture.snapshot } },
      },
    }
    const firstPopulated = observation.getSnapshot()
    const secondPopulated = observation.getSnapshot()
    expect(firstPopulated).toBe(secondPopulated)
    expect(firstPopulated).toHaveLength(1)
    expect(firstPopulated[0]).toMatchObject({
      id: 'swarm',
      status: 'done',
      time: `#${String(fixture.snapshot.head)}`,
    })

    expect(registeredActivitySource!.observe('non-swarm-session').getSnapshot()).toEqual([])
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.session.panel.section' ||
          entry.descriptor.name === 'conversation.session.panel.section.actions' ||
          entry.descriptor.name === 'conversation.session.header.actions.subagent.footer',
      ),
    ).toBe(false)

    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.input.dock' &&
          entry.descriptor.id === 'agy-swarm',
      ),
    ).toBe(true)
    for (const commandKey of ['swarmit', 'agy-swarm'] as const) {
      expect(
        registeredSlots.some(
          (entry) =>
            entry.descriptor.name === 'conversation.chat.commandview' &&
            entry.descriptor.key === commandKey,
        ),
      ).toBe(true)
    }
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.commandview' &&
          entry.descriptor.key === 'beat',
      ),
    ).toBe(false)
    expect(
      registeredEventDefinitions.some((def) => def.kind === 'agy-swarm-historical-command'),
    ).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'agy-swarm-historical-command',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.turnTail' &&
          entry.descriptor.id === 'agy-swarm-waiting',
      ),
    ).toBe(true)
    expect(registeredEventDefinitions.some((def) => def.kind === 'agy-swarm-run')).toBe(false)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'agy-swarm-run',
      ),
    ).toBe(false)
    expect(registeredEventDefinitions.some((def) => def.kind === 'agy-swarm-turn-state')).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-process' &&
          entry.descriptor.priority === -10,
      ),
    ).toBe(true)
    for (const toolName of [
      'swarm',
      'post_message',
      'read_board',
      'swarm_wait',
      'stage_artifact',
    ]) {
      expect(
        registeredSlots.some(
          (entry) =>
            entry.descriptor.name === 'tool.call.toolview' && entry.descriptor.key === toolName,
        ),
      ).toBe(true)
    }
    expect(registeredUserTextRules.some((rule) => rule.id === 'agy-swarm-command')).toBe(true)
    expect(registeredUserTextRules.some((rule) => rule.id === 'agy-swarm-board-wake')).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.user.text.node' &&
          entry.descriptor.key === 'agy-swarm-command',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.user.text.node' &&
          entry.descriptor.key === 'agy-swarm-board-wake',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-trigger' &&
          entry.descriptor.priority === -10,
      ),
    ).toBe(true)

    const finishedSnapshot = {
      ...fixture.snapshot,
      finished: true,
      members: fixture.snapshot.members.map((member) =>
        member.role === 'worker'
          ? { ...member, state: 'working' as const, finished: false }
          : member,
      ),
    }
    currentList = {
      projectionsBySession: {
        'sess-finished': { values: { agySwarm: finishedSnapshot } },
      },
    }
    const finishedActivities = registeredActivitySource!
      .observe('sess-finished')
      .getSnapshot() as ReadonlyArray<{ readonly id: string; readonly status: string }>
    expect(finishedActivities).toHaveLength(1)
    expect(finishedActivities[0]).toMatchObject({ id: 'swarm', status: 'done' })

    currentList = {
      projectionsBySession: {
        'sess-bad': {
          values: {
            agySwarm: { swarmId: 'broken', members: 'not-an-array' },
          },
        },
      },
    }
    expect(registeredActivitySource!.observe('sess-bad').getSnapshot()).toEqual([])

    const sidebarEntry = registeredSlots.find(
      (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
    )
    expect(sidebarEntry).toBeDefined()

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/snapshot')) {
        return new Response(JSON.stringify(fixture.snapshot), { status: 200 })
      }
      if (url.includes('/messages')) {
        return new Response(
          JSON.stringify({
            messages: fixture.messages,
            head: fixture.snapshot.head,
            tail_from_seq: fixture.messages[fixture.messages.length - 1]?.seq ?? 0,
            trimmed: false,
            note: null,
          }),
          { status: 200 },
        )
      }
      if (url.includes('/stage')) {
        return new Response(
          JSON.stringify({
            swarmId: fixture.snapshot.swarmId,
            head: fixture.snapshot.head,
            artifacts: [],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({ ok: true, view: fixture.overview, head: fixture.snapshot.head }),
        { status: 200 },
      )
    })

    try {
      const openWorkerSpy = vi.fn()
      const sidebarRender = render(
        createElement(sidebarEntry!.component, {
          sessionId: fixture.snapshot.swarmId,
          useTabInfo: () => ({
            tab: {
              navigation: {
                address: `dsh-resource://agy-swarm/session/${fixture.snapshot.swarmId}`,
              },
              actions: { openResource: openWorkerSpy },
            },
          }),
          t: createClientTranslator('en'),
        }),
      )

      const overviewTabBtn = await within(sidebarRender.container).findByRole('tab', {
        name: 'Overview',
      })
      expect(overviewTabBtn).toHaveAttribute('aria-selected', 'true')

      const dockEntry = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.dock' &&
          entry.descriptor.id === 'agy-swarm',
      )!
      const dockHandlers = dockEntry.descriptor.inject!() as {
        readonly openBoard: (id: string) => void
      }

      const openBoardSlotNames: Array<{
        readonly name: string
        readonly key?: string
      }> = [
        { name: 'conversation.input.dock' },
        { name: 'conversation.user.text.node', key: 'agy-swarm-command' },
        { name: 'conversation.user.text.node', key: 'agy-swarm-board-wake' },
        { name: 'conversation.chat.node', key: 'turn-trigger' },
      ]

      await user.click(within(sidebarRender.container).getByRole('tab', { name: 'Members' }))
      currentList = {
        projectionsBySession: {
          'sess-1': {
            values: {
              agySwarm: {
                ...fixture.snapshot,
                members: fixture.snapshot.members.map((member) => ({
                  ...member,
                  dsh_session_id: undefined,
                })),
              },
            },
          },
        },
      }
      const activityWithoutSession = registeredActivitySource!
        .observe('sess-1')
        .getSnapshot() as ReadonlyArray<{
        readonly id: string
        readonly action?: { readonly onClick: () => void }
      }>
      expect(activityWithoutSession).toHaveLength(1)
      expect(activityWithoutSession[0]?.id).toBe('swarm')
      activityWithoutSession[0]!.action!.onClick()
      await waitFor(() => {
        expect(
          within(sidebarRender.container).getByRole('tab', { name: 'Overview' }),
        ).toHaveAttribute('aria-selected', 'true')
      })

      for (const spec of openBoardSlotNames) {
        await user.click(within(sidebarRender.container).getByRole('tab', { name: 'Members' }))
        expect(
          within(sidebarRender.container).getByRole('tab', { name: 'Members' }),
        ).toHaveAttribute('aria-selected', 'true')
        const slot = registeredSlots.find(
          (entry) =>
            entry.descriptor.name === spec.name &&
            (spec.key === undefined || entry.descriptor.key === spec.key),
        )
        expect(slot?.descriptor.inject).toBeDefined()
        const handlers = slot!.descriptor.inject!() as { readonly openBoard: (id: string) => void }
        handlers.openBoard(fixture.snapshot.swarmId)
        await waitFor(() => {
          expect(
            within(sidebarRender.container).getByRole('tab', { name: 'Overview' }),
          ).toHaveAttribute('aria-selected', 'true')
        })
      }

      expect(
        openedResources.filter(
          (addr) => addr === `dsh-resource://agy-swarm/session/${fixture.snapshot.swarmId}`,
        ).length,
      ).toBe(5)

      const turnTriggerSlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-trigger',
      )
      expect(turnTriggerSlot).toBeDefined()
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const crashingNode = {
        data: {
          time: 1700000000000,
          content: [{ type: 'text', text: 'Native trigger payload preserved' }],
          get source(): never {
            throw new Error('corrupted trigger source')
          },
        },
      }
      const triggerRender = render(
        createElement(turnTriggerSlot!.component, {
          sessionId: fixture.snapshot.swarmId,
          node: crashingNode,
          useSessions: (selector: (s: typeof currentList) => unknown) => selector(currentList),
          openBoard: () => {},
          t: createClientTranslator('en'),
        }),
      )
      expect(
        within(triggerRender.container).getByRole('region', {
          name: 'Swarm view failed to render',
        }),
      ).toHaveTextContent('Native trigger payload preserved')
      triggerRender.rerender(
        createElement(turnTriggerSlot!.component, {
          sessionId: 'sess-recovered',
          node: {
            data: {
              time: 1700000001000,
              content: [{ type: 'text', text: 'Recovered trigger' }],
              source: { kind: 'goal' },
            },
          },
          useSessions: (selector: (s: typeof currentList) => unknown) => selector(currentList),
          openBoard: () => {},
          t: createClientTranslator('en'),
        }),
      )
      expect(
        within(triggerRender.container).queryByRole('region', {
          name: 'Swarm view failed to render',
        }),
      ).toBeNull()
      expect(within(triggerRender.container).getByText('Continuing goal')).toBeInTheDocument()
      errorSpy.mockRestore()

      disposeEffects()

      const fetchCountBefore = fetchSpy.mock.calls.length
      dockHandlers.openBoard(fixture.snapshot.swarmId)
      expect(fetchSpy.mock.calls.length).toBe(fetchCountBefore)
    } finally {
      fetchSpy.mockRestore()
      disposeEffects()
    }
  })

  it('renders SwarmStatusBar for active swarms and hides once finished', async () => {
    const user = userEvent.setup()
    const onOpenBoard = vi.fn()
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()
    const activeSnapshot = {
      ...SWARM_SCENARIO_FIXTURES.stall.snapshot,
      members: SWARM_SCENARIO_FIXTURES.stall.snapshot.members.map((member) =>
        member.name === 'coordinator'
          ? { ...member, state: 'waiting' as const }
          : member.name === 'stuck'
            ? { ...member, state: 'working' as const, dsh_session_id: 'child-stuck' }
            : member,
      ),
    }

    const { container, rerender } = render(
      <SwarmStatusBar
        snapshot={activeSnapshot}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )

    const bar = screen.getByRole('region', { name: /\(Running\)/ })
    expect(within(bar).getByText('1/2 running')).toBeInTheDocument()
    expect(within(bar).getByText('Coordinator waiting')).toBeInTheDocument()
    expect(within(bar).getByText(/#4 @stuck/)).toBeInTheDocument()

    await user.click(within(bar).getByRole('button', { name: /@stuck/ }))
    expect(onOpenWorkerChat).toHaveBeenCalledTimes(1)
    expect(onOpenWorkerChat.mock.calls[0]?.[0]?.name).toBe('stuck')

    await user.click(within(bar).getByRole('button', { name: 'Open Swarm Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    rerender(
      <SwarmStatusBar
        snapshot={{
          ...activeSnapshot,
          swarmId: 'session-hidden-uuid',
          title: '',
          members: activeSnapshot.members.filter((m) => m.role === 'coordinator'),
        }}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )
    expect(container.firstChild).toBeNull()

    rerender(
      <SwarmStatusBar
        snapshot={{ ...activeSnapshot, swarmId: 'session-hidden-uuid', title: '' }}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )
    expect(screen.queryByText('session-hidden-uuid')).toBeNull()
    expect(
      within(screen.getByRole('region', { name: 'Swarm (Running)' })).getByText('Swarm'),
    ).toBeInTheDocument()

    rerender(
      <SwarmStatusBar
        snapshot={SWARM_SCENARIO_FIXTURES.default.snapshot}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders SwarmCommandCard only for bare or failed commands and renders SwarmToolCard phases', async () => {
    const user = userEvent.setup()
    const t = createClientTranslator('en')

    const silentGoalRender = render(
      <div>
        <SwarmCommandCard
          node={{
            args: 'Build tank game',
            outcome: null,
          }}
          t={t}
        />
        <SwarmCommandCard
          node={{
            args: 'Build tank game',
            outcome: { kind: 'success', text: 'Activated' },
          }}
          t={t}
        />
      </div>,
    )
    expect(within(silentGoalRender.container).queryByRole('button')).toBeNull()
    silentGoalRender.unmount()

    const renderedCards = render(
      <div>
        <SwarmCommandCard
          node={{
            args: '',
            outcome: { kind: 'success', text: 'Activated\nswarm-1' },
          }}
          t={t}
        />
        <SwarmToolCard phase="preparing" toolName="swarm" block={{}} t={t} />
        <SwarmToolCard
          phase="start"
          toolName="post_message"
          block={{ argsRaw: JSON.stringify({ text: 'Hello board' }) }}
          t={t}
        />
        <SwarmToolCard
          phase="result"
          toolName="read_board"
          block={{
            kind: 'result',
            call: { argsRaw: JSON.stringify({ since: 3 }) },
            content: [{ type: 'text', text: '#4 @api checkpoint ready' }],
          }}
          t={t}
        />
        <SwarmToolCard
          phase="result"
          toolName="stage_artifact"
          block={{
            kind: 'result',
            call: { argsRaw: JSON.stringify({ url: 'http://localhost:4173', title: 'App' }) },
            content: [
              {
                type: 'text',
                text: JSON.stringify({ ok: true, artifactId: 'a1', revision: 1, hotReload: true }),
              },
            ],
          }}
          t={t}
        />
      </div>,
    )

    const cmdButton = screen.getByRole('button', { name: /^Swarm Launch/ })
    await user.click(cmdButton)
    expect(within(cmdButton.parentElement!).getByText(/swarm-1/)).toBeInTheDocument()

    expect(
      screen.getByRole('button', { name: /^Swarm control/ }).closest('[data-state]'),
    ).toHaveAttribute('data-state', 'preparing')
    expect(
      screen.getByRole('button', { name: /^Board post/ }).closest('[data-state]'),
    ).toHaveAttribute('data-state', 'running')

    const readButton = screen.getByRole('button', { name: /^Read board/ })
    expect(readButton.closest('[data-state]')).toHaveAttribute('data-state', 'ok')
    await user.click(readButton)
    expect(
      within(readButton.parentElement!).getByText('#4 @api checkpoint ready'),
    ).toBeInTheDocument()
    const stageButton = screen.getByRole('button', { name: /^Stage artifact/ })
    expect(stageButton.closest('[data-state]')).toHaveAttribute('data-state', 'ok')
    expect(stageButton).toHaveTextContent('Stage artifact')
    expect(stageButton).toHaveTextContent('App · http://localhost:4173')
    await expectNoA11yViolations(renderedCards.container)
  })

  it('supports board filter chips, collapsible long markdown posts, and active/terminated member grouping', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const longBody = [
      'Here is **progress** on #1:',
      '- item one',
      '- item two',
      '```ts',
      'export const ok = true',
      '```',
      'Extra trailing detail: '.repeat(18),
    ].join('\n')

    const messages = [
      ...base.messages,
      {
        seq: 7,
        agent: 'api',
        text: longBody,
        time: '2026-12-10T12:05:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 8,
        agent: 'coordinator',
        text: '@api Build module and post `@coordinator [done]` when ready.',
        time: '2026-12-10T12:06:00.000Z',
        channel: 'main',
        mentions: ['api'],
      },
    ]

    const snapshot = {
      ...base.snapshot,
      members: base.snapshot.members.map((member) =>
        member.name === 'verifier' ? { ...member, killed: true, state: 'killed' as const } : member,
      ),
    }

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot,
          messages,
          graph: base.graph,
          overview: base.overview,
        })}
        initialTab="board"
        t={createClientTranslator('en')}
      />,
    )

    const clampedBody = screen.getByText('export const ok = true').closest('[data-clamped]')
    expect(clampedBody).toHaveAttribute('data-clamped', 'true')
    await user.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument()
    expect(clampedBody).toHaveAttribute('data-clamped', 'false')

    const singleChannelMessages = messages.filter((msg) => msg.channel === 'main')
    const singleChannelSnapshot = {
      ...snapshot,
      channels: snapshot.channels.filter((ch) => ch.name === 'main'),
    }
    expect(screen.getByRole('combobox', { name: 'Channel filter' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Milestones' }))
    const milestonePosts = screen.getAllByRole('article')
    expect(milestonePosts.length).toBeGreaterThan(0)
    expect(
      milestonePosts.every((el) => /\[(done|checkpoint)\]|@system/i.test(el.textContent ?? '')),
    ).toBe(true)
    expect(milestonePosts.some((el) => el.dataset['seq'] === '8')).toBe(false)

    await user.click(screen.getByRole('button', { name: '[done]' }))
    const donePosts = screen.getAllByRole('article')
    expect(donePosts.length).toBeGreaterThan(0)
    expect(donePosts.every((el) => /\[done\]/i.test(el.textContent ?? ''))).toBe(true)
    expect(donePosts.some((el) => el.dataset['seq'] === '8')).toBe(false)

    await user.click(screen.getByRole('button', { name: '@coordinator' }))
    const coordPosts = screen.getAllByRole('article')
    expect(coordPosts.every((el) => /@coordinator/.test(el.textContent ?? ''))).toBe(true)

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    const activeGroup = screen.getByRole('region', { name: 'Active members' })
    const terminatedGroup = screen.getByRole('region', { name: 'Terminated members' })
    expect(within(activeGroup).getByText('@coordinator')).toBeInTheDocument()
    expect(within(activeGroup).getAllByText('done').length).toBeGreaterThan(0)
    expect(within(terminatedGroup).getByText('@verifier')).toBeInTheDocument()

    cleanup()
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: singleChannelSnapshot,
          messages: singleChannelMessages,
          graph: base.graph,
          overview: base.overview,
        })}
        initialTab="board"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.queryByRole('combobox', { name: 'Channel filter' })).toBeNull()
  })

  it('supports Graph replay scrubber, @all toggle, legend, and Jump-to-Board navigation', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const messages = [
      ...base.messages,
      {
        seq: 7,
        agent: 'coordinator',
        text: '@all final broadcast check',
        time: '2026-12-10T12:05:00.000Z',
        channel: 'main',
        mentions: [],
        all: true as const,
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
        initialTab="graph"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByLabelText('Swarm mention topology graph')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '@all 1' })).toBeInTheDocument()
    expect(screen.queryByRole('graphics-symbol', { name: /@coordinator -> @verifier/ })).toBeNull()

    await user.click(screen.getByRole('switch', { name: 'Expand @all' }))
    expect(
      screen.getByRole('graphics-symbol', { name: /@coordinator -> @verifier/ }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Jump to start' }))
    expect(screen.getByText('0/7 posts over 0s')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Return to Live' }))
    await user.click(screen.getByRole('button', { name: 'Jump to #7' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(
      screen.getAllByRole('article').find((el) => el.dataset['seq'] === '7')?.dataset[
        'highlighted'
      ],
    ).toBe('true')

    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    await user.click(screen.getByRole('graphics-symbol', { name: /^@coordinator\b/ }))
    await user.click(screen.getByRole('button', { name: 'Filter @coordinator' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(
      screen.getAllByRole('article').every((el) => (el.textContent ?? '').includes('@coordinator')),
    ).toBe(true)

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await user.click(screen.getByRole('button', { name: '#4' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')

    cleanup()
    const onOverviewOpenChat = vi.fn<(member: SwarmMemberView) => void>()
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
        onOpenWorkerChat={onOverviewOpenChat}
      />,
    )
    const chatButtons = screen.getAllByRole('button', { name: 'Chat' })
    expect(chatButtons.length).toBeGreaterThan(0)
    await user.click(chatButtons[0]!)
    expect(onOverviewOpenChat).toHaveBeenCalledTimes(1)

    cleanup()
    const onStandaloneJump = vi.fn()
    render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={messages}
        graph={base.graph}
        t={createClientTranslator('en')}
        onJumpToBoardSeq={onStandaloneJump}
      />,
    )
    await user.click(screen.getByRole('switch', { name: 'Hide inactive' }))
    expect(screen.getByRole('graphics-symbol', { name: /^@coordinator\b/ })).toBeInTheDocument()
  })

  it.each([
    ['swarmit', 'en', '/swarmit [goal]'],
    ['swarmit', 'zh', '/swarmit [目标]'],
    ['agy-swarm', 'en', '/swarmit [goal]'],
    ['agy-swarm', 'zh', '/swarmit [目标]'],
  ] as const)('shows a bare /%s hint in %s', (commandKey, locale, expectedHint) => {
    const harness = applyClientPlugin()
    try {
      const slot = harness.registeredSlots.find(
        ({ descriptor }) =>
          descriptor.name === 'conversation.chat.commandview' && descriptor.key === commandKey,
      )
      const t = createClientTranslator(locale)
      render(
        createElement(slot!.component, { node: { args: '', outcome: { kind: 'success' } }, t }),
      )
      expect(
        screen.getByRole('button', { name: locale === 'zh' ? /^Swarm 协作启动/ : /^Swarm Launch/ }),
      ).toHaveTextContent(expectedHint)
      expect(t('section.emptyHint')).toContain(expectedHint)
    } finally {
      harness.disposeEffects()
    }
  })

  it.each([
    ['/swarmit', '/swarmit review changes'],
    ['/agy-swarm', legacySession.goal.content[0]!.text],
  ])('opens the original board from a %s command pill', async (token, text) => {
    const harness = applyClientPlugin()
    try {
      const user = userEvent.setup()
      const { commandRule } = captureRegisteredUserTextRules()
      const match = commandRule.match(text, 0, { read: () => undefined })
      expect(match?.data).toMatchObject({ name: token.slice(1) })
      const slot = harness.registeredSlots.find(
        ({ descriptor }) =>
          descriptor.name === 'conversation.user.text.node' && descriptor.key === match?.id,
      )!
      const list = {
        projectionsBySession: { history: { values: { agySwarm: legacySession.projection.data } } },
      }
      render(
        createElement(slot.component, {
          ...slot.descriptor.inject?.(),
          sessionId: 'history',
          raw: text.slice(match!.start, match!.end),
          interactive: true,
          useSessions: (selector: (state: typeof list) => unknown) => selector(list),
          t: createClientTranslator('en'),
        }),
      )
      await user.click(screen.getByRole('button', { name: token }))
      expect(harness.openedResources).toEqual(['dsh-resource://agy-swarm/session/persisted-root'])
    } finally {
      harness.disposeEffects()
    }
  })

  it('matches only leading /swarmit and legacy /agy-swarm tokens, ignores /beat, and opens board when interactive', async () => {
    const user = userEvent.setup()
    const { commandRule: swarmCommandUserTextRule } = captureRegisteredUserTextRules()
    const read = () => undefined

    expect(swarmCommandUserTextRule.match('/swarmit', 0, { read })).toEqual({
      id: 'agy-swarm-command',
      start: 0,
      end: 8,
      data: { name: 'swarmit' },
    })
    expect(swarmCommandUserTextRule.match('  /swarmit', 0, { read })).toEqual({
      id: 'agy-swarm-command',
      start: 2,
      end: 10,
      data: { name: 'swarmit' },
    })
    expect(swarmCommandUserTextRule.match('  /swarmit\tgo', 0, { read })).toEqual({
      id: 'agy-swarm-command',
      start: 2,
      end: 10,
      data: { name: 'swarmit' },
    })
    expect(swarmCommandUserTextRule.match('explain /swarmit flow', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('/swarmit-v2', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('/swarmits', 0, { read })).toBeUndefined()

    expect(swarmCommandUserTextRule.match('/beat', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('  /beat', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('/beat review changes', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('explain /beat flow', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('/beat-v2', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('/beatles', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('/agy-swarm build game', 0, { read })).toEqual({
      id: 'agy-swarm-command',
      start: 0,
      end: 10,
      data: { name: 'agy-swarm' },
    })
    expect(swarmCommandUserTextRule.match('  /agy-swarm check', 0, { read })).toEqual({
      id: 'agy-swarm-command',
      start: 2,
      end: 12,
      data: { name: 'agy-swarm' },
    })
    expect(swarmCommandUserTextRule.match('explain /agy-swarm flow', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('/agy-swarm-v2', 0, { read })).toBeUndefined()

    const onOpenBoard = vi.fn()
    const t = createClientTranslator('en')
    const { rerender } = render(
      <SwarmCommandPill raw="/agy-swarm" interactive t={t} onOpenBoard={onOpenBoard} />,
    )
    const buttonPill = screen.getByRole('button', { name: '/agy-swarm' })
    expect(buttonPill.tagName).toBe('BUTTON')
    await user.click(buttonPill)
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    rerender(
      <SwarmCommandPill raw="/agy-swarm" interactive={false} t={t} onOpenBoard={onOpenBoard} />,
    )
    expect(screen.queryByRole('button', { name: '/agy-swarm' })).toBeNull()
    expect(screen.getByTitle('/agy-swarm').tagName).toBe('SPAN')
  })

  it('renders Swarm board-wake rows with parsed markdown and keeps DSH fallback for other triggers', async () => {
    const user = userEvent.setup()
    const onOpenBoard = vi.fn()
    const t = createClientTranslator('en')
    const fullEnvelope = [
      '[board] 1 message from echo (#2)',
      '(wake mode: mentions)',
      'trigger: #2',
      'You still get every message since your cursor; nothing is lost.',
      '',
      '**#2 @echo**: @coordinator [done] verified pass',
      '',
      'Cursor: you have read up to #1. Use read_board{since:1} to page, then swarm_wait{since:<last seq you read>} when you are done.',
    ].join('\n')

    const renderedTriggers = render(
      <div>
        <SwarmTurnTriggerView
          node={{
            data: {
              time: 1796894500000,
              content: [{ type: 'text', text: fullEnvelope }],
              source: {
                kind: 'agy-swarm/board-wake',
                form: 'notice',
                summary: '#2 @echo: @coordinator [done]',
              },
            },
          }}
          t={t}
          onOpenBoard={onOpenBoard}
        />
        <SwarmTurnTriggerView
          node={{
            data: {
              time: 1796894500000,
              content: [{ type: 'text', text: 'Goal updated' }],
              source: { kind: 'goal' },
            },
          }}
          t={t}
        />
        <SwarmTurnTriggerView
          node={{
            data: {
              time: 1796894500000,
              content: [],
              source: { kind: 'retry' },
            },
          }}
          t={t}
        />
      </div>,
    )

    const toggle = screen.getByRole('button', { name: /#2 @echo: @coordinator \[done\]/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const compactRow = toggle.closest('section')!
    await user.click(within(compactRow).getByRole('button', { name: 'Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const parsedPanel = document.getElementById(toggle.getAttribute('aria-controls') ?? '')!
    expect(within(parsedPanel).getByText(/verified pass/)).toBeInTheDocument()
    expect(within(parsedPanel).queryByText(/wake mode: mentions/)).toBeNull()
    expect(within(parsedPanel).queryByText(/Cursor: you have read up to/)).toBeNull()

    await user.click(within(parsedPanel).getByRole('button', { name: 'Raw' }))
    expect(within(parsedPanel).getByText(/Cursor: you have read up to/)).toBeInTheDocument()

    expect(screen.getByText('Continuing goal')).toBeInTheDocument()
    expect(screen.getByText('Continuation requested')).toBeInTheDocument()
    await expectNoA11yViolations(renderedTriggers.container)
  })

  it('matches strict legacy [board] envelopes and renders phrasing-safe wake cards', async () => {
    const user = userEvent.setup()
    const { legacyWakeRule: swarmLegacyWakeUserTextRule } = captureRegisteredUserTextRules()
    const read = () => undefined
    const envelope = [
      '[board] 1 message from greet (#3)',
      '(wake mode: mentions)',
      'trigger: #3',
      'You still get every message since your cursor; nothing is lost.',
      '',
      '**#3 @greet**: @coordinator [done] greet.mjs created.',
      '',
      'Cursor: you have read up to #2. Use read_board{since:2} to page, then swarm_wait{since:<last seq you read>} when you are done.',
    ].join('\n')

    expect(swarmLegacyWakeUserTextRule.match(envelope, 0, { read })).toEqual({
      id: 'agy-swarm-board-wake',
      start: 0,
      end: envelope.length,
      data: { kind: 'board-wake' },
    })
    expect(swarmLegacyWakeUserTextRule.match('explain [board] format', 0, { read })).toBeUndefined()

    const onOpenBoard = vi.fn()
    const t = createClientTranslator('en')
    const { rerender } = render(
      <span>
        <SwarmLegacyWakeBubble raw={envelope} interactive t={t} onOpenBoard={onOpenBoard} />
      </span>,
    )

    const toggle = screen.getByRole('button', { expanded: false })
    expect(document.getElementById(toggle.getAttribute('aria-controls') ?? '')).toBeNull()
    expect(screen.queryByText(/wake mode: mentions/)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const body = document.getElementById(toggle.getAttribute('aria-controls') ?? '')!
    expect(within(body).getByText(/greet\.mjs created\./)).toBeInTheDocument()
    expect(within(body).queryByText(/Cursor: you have read up to/)).toBeNull()

    await user.click(within(body).getByRole('button', { name: 'Raw' }))
    expect(within(body).getByText(/Cursor: you have read up to/)).toBeInTheDocument()

    rerender(
      <span>
        <SwarmLegacyWakeBubble raw={envelope} interactive={false} t={t} onOpenBoard={onOpenBoard} />
      </span>,
    )
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/#3 @greet:/)).toBeInTheDocument()
  })

  it('renders Stage tab 410 released fallback, zh media labels, and passes axe accessibility checks', async () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const fetchGone: typeof fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: 'released' }), { status: 410 }),
    )
    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          stage: {
            swarmId: fixture.snapshot.swarmId,
            head: fixture.snapshot.head,
            artifacts: [
              {
                id: 'art-zh-html',
                dedupeKey: 'share:@api::dist/demo.html',
                member: 'api',
                workspaceMode: 'share',
                target: 'dist/demo.html',
                title: '演示页面',
                kind: 'html',
                revision: 1,
                seq: 1,
                updatedAt: '2026-12-10T10:01:00.000Z',
                workspaceReleased: false,
              },
            ],
          },
        })}
        initialTab="stage"
        t={createClientTranslator('zh')}
        fetchImpl={fetchGone}
      />,
    )

    const stagePanel = screen.getByRole('tabpanel', { name: '舞台' })
    expect(within(stagePanel).getByText('正在加载产物…')).toHaveAttribute('aria-busy', 'true')
    const releasedLabel = await within(stagePanel).findByText('工作区已释放')
    expect(releasedLabel.closest('[role="status"]')).not.toBeNull()
    await expectNoA11yViolations(container)
  })
})
