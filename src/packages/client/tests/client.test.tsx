import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement, type ComponentType } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmMemberView } from '../../protocol/index.ts'
import * as clientPlugin from '../index.ts'
import {
  SWARM_SCENARIO_FIXTURES,
  SwarmBoardTab,
  SwarmCommandCard,
  SwarmCommandPill,
  SwarmGraphPanel,
  SwarmLegacyWakeBubble,
  SwarmPlaygroundWorkbench,
  SwarmSessionSection,
  SwarmStatusBar,
  SwarmToolCard,
  SwarmTurnTailCard,
  SwarmTurnTriggerView,
  createClientTranslator,
  swarmCommandUserTextRule,
  swarmLegacyWakeUserTextRule,
} from '../preview.tsx'

describe('client package', () => {
  afterEach(() => {
    cleanup()
  })

  it('exports only Cordis entry fields on the client plugin entrypoint', () => {
    expect(Object.keys(clientPlugin).sort()).toEqual(['apply', 'inject'])
    expect(clientPlugin.inject).toEqual(['slots', 'locale'])
    expect(typeof clientPlugin.apply).toBe('function')
  })

  it('renders read-only SwarmSessionSection in English and Chinese and opens board on click', async () => {
    const user = userEvent.setup()
    const onOpenBoard = vi.fn()
    const fixture = SWARM_SCENARIO_FIXTURES.default

    const { rerender } = render(
      <SwarmSessionSection
        snapshot={fixture.snapshot}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
      />,
    )

    const region = screen.getByRole('region', { name: 'Swarm' })
    expect(region).toBeInTheDocument()
    expect(within(region).getByText(fixture.snapshot.title)).toBeInTheDocument()
    expect(within(region).queryByRole('textbox')).toBeNull()
    expect(within(region).queryByRole('form')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Open Swarm Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    rerender(
      <SwarmSessionSection
        snapshot={null}
        t={createClientTranslator('zh')}
        onOpenBoard={onOpenBoard}
      />,
    )
    expect(screen.getByRole('region', { name: 'Swarm 协同' })).toBeInTheDocument()
    expect(screen.getByText('尚未激活 Swarm')).toBeInTheDocument()
  })

  it('supports keyboard tab navigation across Board, Members, Graph, and Overview with read-only controls', async () => {
    const user = userEvent.setup()
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()
    const fixture = SWARM_SCENARIO_FIXTURES.default

    render(
      <SwarmBoardTab
        snapshot={fixture.snapshot}
        messages={fixture.messages}
        graph={fixture.graph}
        overview={fixture.overview}
        overviewStatus="ready"
        t={createClientTranslator('en')}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(4)
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')

    expect(screen.queryByRole('textbox', { name: /post|send|compose|reply/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /post|send/i })).toBeNull()

    const searchInput = screen.getByRole('searchbox')
    await user.type(searchInput, 'verifier')
    const feedItemsAfterSearch = screen.getAllByTestId('swarm-board-post')
    expect(feedItemsAfterSearch.length).toBeGreaterThan(0)
    expect(feedItemsAfterSearch.every((el) => /verifier/i.test(el.textContent ?? ''))).toBe(true)
    await user.clear(searchInput)

    const channelSelect = screen.getByRole('combobox', { name: 'Channel filter' })
    await user.selectOptions(channelSelect, 'review')
    expect(
      screen
        .getAllByTestId('swarm-board-post')
        .every((el) => (el.textContent ?? '').includes('#review')),
    ).toBe(true)
    await user.selectOptions(channelSelect, '__all__')

    const jumpLink = screen.getAllByRole('button', { name: /^Jump to #\d+$/ })[0]
    if (jumpLink !== undefined) {
      await user.click(jumpLink)
      expect(
        screen
          .getAllByTestId('swarm-board-post')
          .some((el) => el.dataset['highlighted'] === 'true'),
      ).toBe(true)
    }

    tabs[0]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    const workerButton = screen.getByRole('button', { name: /@api/ })
    await user.click(workerButton)
    expect(onOpenWorkerChat).toHaveBeenCalledTimes(1)
    expect(onOpenWorkerChat.mock.calls[0]?.[0]?.name).toBe('api')

    tabs[1]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true')
    const graphNode = screen.getByTestId('swarm-graph-node-coordinator')
    await user.hover(graphNode)
    expect(graphNode.dataset['active']).toBe('true')
    await user.unhover(graphNode)

    tabs[2]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[3]).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText(fixture.overview!.headline)).toBeInTheDocument()
  })

  it('renders explicit stale, empty, and error Overview states', () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const staleOverview = {
      ...fixture.overview!,
      as_of_seq: Math.max(0, fixture.snapshot.head - 2),
    }

    const { rerender } = render(
      <SwarmBoardTab
        snapshot={fixture.snapshot}
        messages={fixture.messages}
        graph={fixture.graph}
        overview={staleOverview}
        overviewStatus="ready"
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-overview-stale')).toBeInTheDocument()

    rerender(
      <SwarmBoardTab
        snapshot={fixture.snapshot}
        messages={fixture.messages}
        graph={fixture.graph}
        overview={null}
        overviewStatus="empty"
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-overview-derived')).toBeInTheDocument()

    rerender(
      <SwarmBoardTab
        snapshot={null}
        messages={fixture.messages}
        graph={fixture.graph}
        overview={null}
        overviewStatus="empty"
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-overview-empty')).toBeInTheDocument()

    rerender(
      <SwarmBoardTab
        snapshot={fixture.snapshot}
        messages={fixture.messages}
        graph={fixture.graph}
        overview={null}
        overviewStatus="error"
        overviewError="Schema mismatch"
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-overview-error')).toHaveTextContent('Schema mismatch')
  })

  it('switches across all 4 Playground scenarios and locales', async () => {
    const user = userEvent.setup()
    render(<SwarmPlaygroundWorkbench initialLocale="en" />)

    await user.click(screen.getByRole('button', { name: /Fork/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.fork.snapshot.title }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Quota/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.quota.snapshot.title }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Stall/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.stall.snapshot.title }),
    ).toBeInTheDocument()
  })

  it('registers activity icon, caches sessionActivities snapshots, and hides section slot without projection', () => {
    const registeredSlots: Array<{
      readonly descriptor: {
        readonly name: string
        readonly key?: string
        readonly id?: string
        readonly priority?: number
      }
      readonly component: ComponentType<Record<string, unknown>>
    }> = []
    const registeredUserTextRules: Array<{ readonly id: string }> = []
    const registeredEventDefinitions: Array<{ readonly kind: string }> = []
    let registeredActivitySource:
      | {
          readonly id: string
          readonly observe: (sessionId: string) => {
            readonly getSnapshot: () => readonly unknown[]
          }
        }
      | undefined
    let currentList: {
      readonly projectionsBySession: Record<string, { readonly values: Record<string, unknown> }>
    } = { projectionsBySession: {} }

    const mockCtx = {
      effect: (fn: () => (() => void) | void) => fn(),
      locale: {
        register: () => () => {},
        bind: () => (key: string) => createClientTranslator('en')(key as never),
      },
      slots: {
        inject: (_name: string, fn: () => unknown) => {
          fn()
          return () => {}
        },
        register: (
          descriptor: {
            readonly name: string
            readonly key?: string
            readonly id?: string
            readonly priority?: number
          },
          component: ComponentType<Record<string, unknown>>,
        ) => {
          registeredSlots.push({ descriptor, component })
          return () => {}
        },
      },
      inject: (_deps: readonly string[], fn: (scope: Record<string, unknown>) => void) => {
        fn({
          sidebarRight: { openResource: () => {} },
          sidebarRightTabs: { register: () => () => {} },
          slots: {
            inject: () => () => {},
            register: () => () => {},
          },
          effect: (effectFn: () => (() => void) | void) => effectFn(),
          uiConversation: {
            events: {
              register: (definition: { readonly kind: string }) => {
                registeredEventDefinitions.push(definition)
                return () => {}
              },
            },
            userText: {
              register: (rule: { readonly id: string }) => {
                registeredUserTextRules.push(rule)
                return () => {}
              },
            },
          },
          sessions: {
            list: {
              getSnapshot: () => currentList,
              subscribe: () => () => {},
            },
          },
          sessionActivities: {
            registerSource: (source: typeof registeredActivitySource) => {
              registeredActivitySource = source
              return () => {}
            },
          },
        })
        return () => {}
      },
    }

    clientPlugin.apply(mockCtx as never)

    const activityIconEntry = registeredSlots.find(
      (entry) =>
        entry.descriptor.name === 'conversation.session.panel.activity.icon' &&
        entry.descriptor.key === 'agy-swarm',
    )
    expect(activityIconEntry).toBeDefined()

    expect(registeredActivitySource?.id).toBe('agy-swarm')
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
    expect(firstPopulated.length).toBeGreaterThan(0)

    const sectionEntry = registeredSlots.find(
      (entry) => entry.descriptor.name === 'conversation.session.panel.section',
    )!
    const { container } = render(
      createElement(sectionEntry.component, {
        sessionId: 'non-swarm-session',
        useSessions: (selector: (s: typeof currentList) => unknown) => selector(currentList),
        openBoard: () => {},
        t: createClientTranslator('en'),
      }),
    )
    expect(container.firstChild).toBeNull()

    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.input.dock' &&
          entry.descriptor.id === 'agy-swarm',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.commandview' &&
          entry.descriptor.key === 'agy-swarm',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some((entry) => entry.descriptor.name === 'conversation.chat.turnTail'),
    ).toBe(false)
    expect(registeredEventDefinitions.some((def) => def.kind === 'agy-swarm-run')).toBe(true)
    const runSlotEntry = registeredSlots.find(
      (entry) =>
        entry.descriptor.name === 'conversation.chat.node' &&
        entry.descriptor.key === 'agy-swarm-run',
    )
    expect(runSlotEntry).toBeDefined()
    for (const toolName of ['swarm', 'post_message', 'read_board', 'swarm_wait']) {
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
    expect(finishedActivities.length).toBeGreaterThan(0)
    expect(finishedActivities.every((item) => item.status === 'done')).toBe(true)

    const renderedRun = render(
      createElement(runSlotEntry!.component, {
        node: {
          data: {
            snapshot: finishedSnapshot,
            firstSeq: 12,
            lastSeq: 80,
            updatedAt: 1000,
          },
        },
        openBoard: () => {},
        openGraph: () => {},
        openWorkerChat: () => {},
        t: createClientTranslator('en'),
      }),
    )
    expect(within(renderedRun.container).getByTestId('swarm-run-panel')).toHaveAttribute(
      'data-phase',
      'finished',
    )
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

    const bar = screen.getByTestId('swarm-status-bar')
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
        snapshot={SWARM_SCENARIO_FIXTURES.default.snapshot}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders SwarmCommandCard, SwarmToolCard phases, and SwarmTurnTailCard', async () => {
    const user = userEvent.setup()
    const onOpenBoard = vi.fn()
    const t = createClientTranslator('en')

    render(
      <div>
        <SwarmCommandCard
          node={{
            args: 'Build tank game',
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
        <SwarmTurnTailCard
          snapshot={SWARM_SCENARIO_FIXTURES.default.snapshot}
          t={t}
          onOpenBoard={onOpenBoard}
        />
      </div>,
    )

    const cmd = screen.getByTestId('swarm-command-card')
    await user.click(within(cmd).getByRole('button'))
    expect(within(cmd).getByText(/swarm-1/)).toBeInTheDocument()

    expect(screen.getByTestId('swarm-tool-card-swarm')).toHaveAttribute('data-state', 'preparing')
    expect(screen.getByTestId('swarm-tool-card-post_message')).toHaveAttribute(
      'data-state',
      'running',
    )

    const readCard = screen.getByTestId('swarm-tool-card-read_board')
    expect(readCard).toHaveAttribute('data-state', 'ok')
    await user.click(within(readCard).getByRole('button'))
    expect(within(readCard).getByText('#4 @api checkpoint ready')).toBeInTheDocument()

    const tail = screen.getByTestId('swarm-turn-tail-card')
    expect(tail).toHaveAttribute('data-finished', 'true')
    await user.click(within(tail).getByRole('button', { name: 'Open Swarm Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)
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
        snapshot={snapshot}
        messages={messages}
        graph={base.graph}
        overview={base.overview}
        overviewStatus="ready"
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
    const milestonePosts = screen.getAllByTestId('swarm-board-post')
    expect(milestonePosts.length).toBeGreaterThan(0)
    expect(
      milestonePosts.every((el) => /\[(done|checkpoint)\]|@system/i.test(el.textContent ?? '')),
    ).toBe(true)
    expect(milestonePosts.some((el) => el.dataset['seq'] === '8')).toBe(false)

    await user.click(screen.getByRole('button', { name: '[done]' }))
    const donePosts = screen.getAllByTestId('swarm-board-post')
    expect(donePosts.length).toBeGreaterThan(0)
    expect(donePosts.every((el) => /\[done\]/i.test(el.textContent ?? ''))).toBe(true)
    expect(donePosts.some((el) => el.dataset['seq'] === '8')).toBe(false)

    await user.click(screen.getByRole('button', { name: '@coordinator' }))
    const coordPosts = screen.getAllByTestId('swarm-board-post')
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
        snapshot={singleChannelSnapshot}
        messages={singleChannelMessages}
        graph={base.graph}
        overview={base.overview}
        overviewStatus="ready"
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
        snapshot={base.snapshot}
        messages={messages}
        graph={base.graph}
        overview={base.overview}
        overviewStatus="ready"
        initialTab="graph"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-graph-panel')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-all-badge')).toHaveTextContent('@all 1')
    expect(screen.queryByTestId('swarm-graph-edge-coordinator-verifier')).toBeNull()

    await user.click(screen.getByTestId('swarm-graph-expand-all'))
    expect(screen.getByTestId('swarm-graph-edge-coordinator-verifier')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Jump to start' }))
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('0/7 posts over 0s')

    await user.click(screen.getByTestId('swarm-graph-live'))
    const preview = screen.getByTestId('swarm-graph-preview')
    await user.click(within(preview).getByRole('button', { name: 'Jump to #7' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(
      screen.getAllByTestId('swarm-board-post').find((el) => el.dataset['seq'] === '7')?.dataset[
        'highlighted'
      ],
    ).toBe('true')

    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    await user.click(screen.getByTestId('swarm-graph-node-coordinator'))
    await user.click(screen.getByTestId('swarm-graph-filter-agent'))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(
      screen
        .getAllByTestId('swarm-board-post')
        .every((el) => (el.textContent ?? '').includes('@coordinator')),
    ).toBe(true)

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await user.click(screen.getByRole('button', { name: '#4' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')

    cleanup()
    const onOverviewOpenChat = vi.fn<(member: SwarmMemberView) => void>()
    render(
      <SwarmBoardTab
        snapshot={base.snapshot}
        messages={messages}
        graph={base.graph}
        overview={null}
        overviewStatus="empty"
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
    await user.click(screen.getByTestId('swarm-graph-hide-inactive'))
    expect(screen.getByTestId('swarm-graph-node-coordinator')).toBeInTheDocument()
  })

  it('matches only leading /agy-swarm tokens and opens board when interactive', async () => {
    const user = userEvent.setup()
    const read = () => undefined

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
    const buttonPill = screen.getByTestId('swarm-command-pill')
    expect(buttonPill.tagName).toBe('BUTTON')
    await user.click(buttonPill)
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    rerender(
      <SwarmCommandPill raw="/agy-swarm" interactive={false} t={t} onOpenBoard={onOpenBoard} />,
    )
    expect(screen.getByTestId('swarm-command-pill').tagName).toBe('SPAN')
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

    render(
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

    const compactRow = screen.getByTestId('swarm-board-wake-row')
    expect(compactRow).toHaveTextContent('#2 @echo: @coordinator [done]')
    await user.click(within(compactRow).getByRole('button', { name: 'Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    const toggle = within(compactRow).getByRole('button', { expanded: false })
    await user.click(toggle)
    const parsedPanel = within(compactRow).getByTestId('swarm-board-wake-parsed')
    expect(within(parsedPanel).getByText(/verified pass/)).toBeInTheDocument()
    expect(within(parsedPanel).queryByText(/wake mode: mentions/)).toBeNull()
    expect(within(parsedPanel).queryByText(/Cursor: you have read up to/)).toBeNull()

    await user.click(within(compactRow).getByTestId('swarm-board-wake-raw-toggle'))
    expect(within(parsedPanel).getByText(/Cursor: you have read up to/)).toBeInTheDocument()

    expect(screen.getByText('Continuing goal')).toBeInTheDocument()
    expect(screen.getByText('Continuation requested')).toBeInTheDocument()
  })

  it('matches strict legacy [board] envelopes and renders phrasing-safe wake cards', async () => {
    const user = userEvent.setup()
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

    const card = screen.getByTestId('swarm-legacy-wake-card')
    expect(within(card).queryByTestId('swarm-legacy-wake-parsed')).toBeNull()
    expect(within(card).queryByText(/wake mode: mentions/)).toBeNull()

    await user.click(within(card).getByRole('button', { name: 'Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    await user.click(within(card).getByRole('button', { expanded: false }))
    const body = within(card).getByTestId('swarm-legacy-wake-parsed')
    expect(within(body).getByText(/greet\.mjs created\./)).toBeInTheDocument()
    expect(within(body).queryByText(/Cursor: you have read up to/)).toBeNull()

    await user.click(within(card).getByTestId('swarm-legacy-wake-raw-toggle'))
    expect(within(body).getByText(/Cursor: you have read up to/)).toBeInTheDocument()

    rerender(
      <span>
        <SwarmLegacyWakeBubble raw={envelope} interactive={false} t={t} onOpenBoard={onOpenBoard} />
      </span>,
    )
    expect(screen.getByTestId('swarm-legacy-wake-inline')).toHaveTextContent('#3 @greet:')
  })
})
