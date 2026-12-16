import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DecoratedBoardMessage, SwarmProjectionSnapshot } from '@shared'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab, SwarmGraphPanel } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

describe('SwarmGraphPanel decomposed canvas, accessibility, and persistence', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('sends one signal per current recipient and restarts a repeated route without moving focus', async () => {
    const user = userEvent.setup()
    const { snapshot, graph, messages } = SWARM_SCENARIO_FIXTURES.default
    const props = { snapshot, graph, t: createClientTranslator('en') }
    const { container, rerender } = render(
      <SwarmGraphPanel {...props} messages={messages.slice(0, 1)} />,
    )
    const api = screen.getByTestId('swarm-graph-edge-coordinator-api')
    const first = api.querySelector('[data-signal="head"]')
    expect(first).toBeInTheDocument()
    api.focus()
    rerender(<SwarmGraphPanel {...props} messages={messages.slice(0, 2)} />)
    expect(api).toHaveFocus()
    expect(first).not.toBeInTheDocument()
    const second = api.querySelector('[data-signal="head"]')
    expect(second).toBeInTheDocument()
    expect(api).toHaveTextContent('2')
    expect(container.querySelectorAll('[data-signal="send"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-signal="receive"]')).toHaveLength(2)
    expect(container.querySelectorAll('[data-signal="edge"]')).toHaveLength(2)
    await user.click(api)
    expect(api.querySelector('[data-signal="head"]')).toBe(second)
    rerender(<SwarmGraphPanel {...props} messages={messages.slice(0, 3)} />)
    expect(api.querySelector('[data-signal="head"]')).toBeNull()
    const reply = screen.getByTestId('swarm-graph-edge-api-coordinator')
    expect(reply.querySelector('[data-signal="edge"]')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('#2 @coordinator')
    await expectNoA11yViolations(container)
  })

  it('only animates visible broadcast routes and ignores system events', async () => {
    const user = userEvent.setup()
    const { snapshot, graph } = SWARM_SCENARIO_FIXTURES.default
    const props = { snapshot, graph, t: createClientTranslator('en') }
    const broadcast = {
      seq: 1,
      agent: 'coordinator',
      text: '@all review',
      channel: 'main',
      time: '2026-12-10T12:00:00Z',
      mentions: [],
    }
    const { container, rerender } = render(<SwarmGraphPanel {...props} messages={[broadcast]} />)
    expect(container.querySelector('[data-signal="edge"]')).toBeNull()
    await user.click(screen.getByTestId('swarm-graph-expand-all'))
    expect(container.querySelectorAll('[data-kind="all"] [data-signal="edge"]')).toHaveLength(3)
    const system = {
      ...broadcast,
      seq: 2,
      agent: 'system',
      text: '@api stopped',
      mentions: ['api'],
    }
    rerender(<SwarmGraphPanel {...props} messages={[broadcast, system]} />)
    expect(container.querySelector('[data-signal]')).toBeNull()
  })

  it('keeps playback signals on the replay cursor across pause, seek and speed changes', () => {
    vi.useFakeTimers()
    const { snapshot, graph, messages } = SWARM_SCENARIO_FIXTURES.default
    render(
      <SwarmGraphPanel
        snapshot={snapshot}
        graph={graph}
        messages={messages}
        t={createClientTranslator('en')}
      />,
    )
    const canvas = screen.getByLabelText('Swarm mention topology graph')
    const speed = screen.getByRole('combobox', { name: 'Playback speed' })
    const play = () => fireEvent.click(screen.getByRole('button', { name: 'Play replay' }))
    play()
    expect(canvas.querySelector('[data-signal]')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(900)
    })
    const head = canvas.querySelector('[data-signal="head"]')
    expect(head).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pause replay' }))
    expect(canvas).toHaveAttribute('data-paused')
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(canvas.querySelector('[data-signal="head"]')).toBe(head)
    play()
    expect(canvas).not.toHaveAttribute('data-paused')
    expect(canvas.querySelector('[data-signal="head"]')).toBe(head)
    fireEvent.change(speed, { target: { value: '2' } })
    act(() => {
      vi.advanceTimersByTime(450)
    })
    expect(canvas.querySelectorAll('[data-signal="head"]')).toHaveLength(2)
    fireEvent.change(speed, { target: { value: '4' } })
    expect(canvas).toHaveAttribute('data-fast')
    fireEvent.change(screen.getByRole('slider'), { target: { value: '6' } })
    expect(canvas.querySelector('[data-signal="edge"]')).toBeNull()
    fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } })
    expect(canvas).not.toHaveAttribute('data-paused')
    expect(canvas).not.toHaveAttribute('data-fast')
    expect(canvas).toHaveStyle({ '--signal-duration': '900ms' })
    expect(canvas.querySelector('[data-signal="head"]')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('swarm-graph-live'))
    expect(canvas).not.toHaveAttribute('data-paused')
    expect(canvas).not.toHaveAttribute('data-fast')
    expect(canvas).toHaveStyle({ '--signal-duration': '900ms' })
  })

  it('provides accessible SVG name and supports keyboard activation on mention edges', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default

    render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByLabelText('Swarm mention topology graph')).toBeInTheDocument()

    const edge = screen.getByTestId('swarm-graph-edge-coordinator-api')
    expect(edge).toHaveAttribute('role', 'graphics-symbol')
    expect(edge).toHaveAttribute('tabindex', '0')
    expect(edge).not.toHaveAttribute('data-selected', 'true')

    edge.focus()
    expect(edge).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(edge).toHaveAttribute('data-selected', 'true')
    expect(edge).toHaveAttribute('aria-current', 'true')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('#2 @coordinator')

    await user.keyboard(' ')
    expect(edge).not.toHaveAttribute('data-selected', 'true')
    expect(edge).not.toHaveAttribute('aria-current')
  })

  it('persists Graph controls across Graph -> Board -> Graph tab switches via prefsStore', async () => {
    const user = userEvent.setup()
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const base = SWARM_SCENARIO_FIXTURES.default

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
        })}
        initialTab="graph"
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    await user.click(screen.getByTestId('swarm-graph-hide-inactive'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Playback pacing' }), 'realtime')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Playback speed' }), '4')

    await user.click(screen.getByRole('tab', { name: 'Board' }))
    expect(screen.queryByTestId('swarm-graph-panel')).toBeNull()

    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    expect(screen.getByTestId('swarm-graph-hide-inactive')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('combobox', { name: 'Playback pacing' })).toHaveValue('realtime')
    expect(screen.getByRole('combobox', { name: 'Playback speed' })).toHaveValue('4')
    prefsStore.dispose()
  })

  it('passes axe-core A11y checks on SwarmGraphPanel', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const { container } = render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        t={createClientTranslator('en')}
      />,
    )
    await expectNoA11yViolations(container)
  })

  it('excludes narrator/monitor, retains killed workers, steps backward, and toggles node selection', async () => {
    const user = userEvent.setup()
    const baseMember = SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!
    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-graph',
      title: 'Graph Replay',
      head: 4,
      finished: false,
      counts: { members: 5, live: 4, waiting: 4, working: 0, killed: 1 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'alpha', role: 'worker', state: 'working' },
        { ...baseMember, name: 'beta', role: 'worker', state: 'killed', killed: true },
        { ...baseMember, name: 'narrator', role: 'narrator', state: 'waiting' },
        { ...baseMember, name: 'monitor', role: 'monitor', state: 'waiting' },
      ],
    }
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'coordinator',
        text: '@alpha implement lexer',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: ['alpha'],
      },
      {
        seq: 2,
        agent: 'alpha',
        text: '@all interface is ready',
        time: '2026-12-10T10:01:30.000Z',
        channel: 'main',
        mentions: [],
        all: true,
      },
      {
        seq: 3,
        agent: 'beta',
        text: 'notes posted without mentions',
        time: '2026-12-10T10:02:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 4,
        agent: 'system',
        text: '@beta killed by @coordinator; the name cannot be reused.',
        time: '2026-12-10T10:03:00.000Z',
        channel: 'main',
        mentions: ['beta', 'coordinator'],
      },
    ]

    const { container } = render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.queryByTestId('swarm-graph-node-narrator')).toBeNull()
    expect(screen.queryByTestId('swarm-graph-node-monitor')).toBeNull()
    const betaNode = screen.getByTestId('swarm-graph-node-beta')
    expect(betaNode).toHaveAttribute('data-killed', 'true')
    expect(betaNode).toHaveAttribute('data-no-mention', 'true')
    expect(screen.getByTestId('swarm-graph-all-badge')).toHaveTextContent('@all 1')
    expect(container.querySelector('[data-kind="all"]')).toBeNull()

    await user.click(screen.getByTestId('swarm-graph-expand-all'))
    expect(container.querySelectorAll('[data-kind="all"]')).toHaveLength(2)

    const alphaNode = screen.getByTestId('swarm-graph-node-alpha')
    await user.click(alphaNode)
    expect(alphaNode).toHaveAttribute('aria-current', 'true')
    await user.click(alphaNode)
    expect(alphaNode).not.toHaveAttribute('aria-current')

    await user.click(screen.getByRole('button', { name: 'Previous step' }))
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('3/4 posts')

    await user.click(screen.getByTestId('swarm-graph-hide-inactive'))
    await user.click(screen.getByRole('button', { name: 'Jump to start' }))
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('0/4 posts over 0s')
    expect(screen.getByTestId('swarm-graph-node-alpha')).toBeInTheDocument()

    fireEvent.change(screen.getByRole('slider'), { target: { value: '1' } })
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('1/4 posts')
    expect(screen.queryByTestId('swarm-graph-node-beta')).toBeNull()
  })

  it('formats duration spans and realtime pacing delays across replay', () => {
    vi.useFakeTimers()
    const baseSnapshot = SWARM_SCENARIO_FIXTURES.default.snapshot
    const emptyGraph = { nodes: [], edges: [] }
    const mkMsg = (seq: number, time: string): DecoratedBoardMessage => ({
      seq,
      agent: seq === 1 ? 'coordinator' : 'api',
      text: seq === 1 ? '@api start' : '@coordinator update',
      time,
      channel: 'main',
      mentions: [seq === 1 ? 'api' : 'coordinator'],
    })

    const { rerender } = render(
      <SwarmGraphPanel
        snapshot={baseSnapshot}
        messages={[mkMsg(1, '2026-12-10T10:00:00.000Z'), mkMsg(2, '2026-12-10T10:00:42.000Z')]}
        graph={emptyGraph}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('2 posts over 42s')

    rerender(
      <SwarmGraphPanel
        snapshot={baseSnapshot}
        messages={[mkMsg(1, '2026-12-10T10:00:00.000Z'), mkMsg(2, '2026-12-10T10:06:29.000Z')]}
        graph={emptyGraph}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('2 posts over 6m 29s')

    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ pacing: 'realtime', speed: 2 })
    rerender(
      <SwarmGraphPanel
        snapshot={baseSnapshot}
        messages={[mkMsg(1, '2026-12-10T10:00:00.000Z'), mkMsg(2, '2026-12-10T11:01:00.000Z')]}
        graph={emptyGraph}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('2 posts over 1h 1m')

    fireEvent.click(screen.getByRole('button', { name: 'Play replay' }))
    act(() => {
      vi.advanceTimersByTime(450)
    })
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('1/2 posts')

    act(() => {
      vi.advanceTimersByTime(1900)
    })
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('1/2 posts')

    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('2 posts over 1h 1m')
    prefsStore.dispose()
  })

  it('renders empty state, bounded pill widths, 3-vs-5 node layouts, and distinct reciprocal edge geometry', () => {
    const baseMember = SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!
    const { container, rerender } = render(
      <SwarmGraphPanel
        snapshot={null}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByText('No graph nodes available.')).toBeInTheDocument()

    const threeNodeSnap: SwarmProjectionSnapshot = {
      swarmId: 's-layout',
      title: 'Layout',
      head: 1,
      finished: false,
      counts: { members: 3, live: 3, waiting: 3, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'a', role: 'worker', state: 'waiting' },
        {
          ...baseMember,
          name: 'very-long-worker-identifier-name',
          role: 'worker',
          state: 'waiting',
        },
      ],
    }
    const oneWayMsg: DecoratedBoardMessage = {
      seq: 1,
      agent: 'coordinator',
      text: '@a check',
      time: '2026-12-10T10:00:00.000Z',
      channel: 'main',
      mentions: ['a'],
    }

    rerender(
      <SwarmGraphPanel
        snapshot={threeNodeSnap}
        messages={[oneWayMsg]}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )
    const coordRect = screen.getByTestId('swarm-graph-node-coordinator').querySelector('rect')!
    const shortRect = screen.getByTestId('swarm-graph-node-a').querySelector('rect')!
    const longRect = screen
      .getByTestId('swarm-graph-node-very-long-worker-identifier-name')
      .querySelector('rect')!
    expect(Number(coordRect.getAttribute('y'))).toBeLessThan(Number(shortRect.getAttribute('y')))
    expect(Number(shortRect.getAttribute('width'))).toBe(88)
    expect(Number(longRect.getAttribute('width'))).toBe(176)

    const singlePath = screen
      .getByTestId('swarm-graph-edge-coordinator-a')
      .querySelector('path')
      ?.getAttribute('d')

    const replyMsg: DecoratedBoardMessage = {
      seq: 2,
      agent: 'a',
      text: '@coordinator done',
      time: '2026-12-10T10:01:00.000Z',
      channel: 'main',
      mentions: ['coordinator'],
    }
    const fiveNodeSnap: SwarmProjectionSnapshot = {
      ...threeNodeSnap,
      counts: { members: 5, live: 5, waiting: 5, working: 0, killed: 0 },
      members: [
        ...threeNodeSnap.members,
        { ...baseMember, name: 'db', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'verifier', role: 'worker', state: 'waiting' },
      ],
    }
    rerender(
      <SwarmGraphPanel
        snapshot={fiveNodeSnap}
        messages={[oneWayMsg, replyMsg]}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )
    expect(container.querySelectorAll('[data-testid^="swarm-graph-node-"]')).toHaveLength(5)
    const reciprocalPath = screen
      .getByTestId('swarm-graph-edge-coordinator-a')
      .querySelector('path')
      ?.getAttribute('d')
    expect(singlePath).toContain('M ')
    expect(reciprocalPath).toContain('M ')
    expect(singlePath).not.toBe(reciprocalPath)
  })

  it('expands @group mentions to [1-9]\\d* member edges in Graph Replay without -0/-01 or self-edges', async () => {
    const baseMember = SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!
    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-group-graph',
      title: 'Group Graph',
      head: 3,
      finished: false,
      counts: { members: 7, live: 7, waiting: 7, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'fix-0', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'fix-01', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'fix-1', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'fix-2', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'team', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'team-1', role: 'worker', state: 'waiting' },
      ],
    }
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'coordinator',
        text: '@fix coordinate',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: ['fix'],
      },
      {
        seq: 2,
        agent: 'fix-1',
        text: '@fix sync',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['fix'],
      },
      {
        seq: 3,
        agent: 'coordinator',
        text: '@team exact only',
        time: '2026-12-10T10:02:00.000Z',
        channel: 'main',
        mentions: ['team'],
      },
    ]

    const { container } = render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-graph-edge-coordinator-fix-1')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-edge-coordinator-fix-2')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-edge-fix-1-fix-2')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-edge-coordinator-team')).toBeInTheDocument()
    expect(screen.queryByTestId('swarm-graph-edge-coordinator-fix-0')).toBeNull()
    expect(screen.queryByTestId('swarm-graph-edge-coordinator-fix-01')).toBeNull()
    expect(screen.queryByTestId('swarm-graph-edge-fix-1-fix-1')).toBeNull()
    expect(screen.queryByTestId('swarm-graph-edge-coordinator-team-1')).toBeNull()
    await expectNoA11yViolations(container)
  })

  it('derives verifier graph node aria-labels strictly from ^verifier(-\\d+)?$', async () => {
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-verifier-labels',
      title: 'Verifier Labels',
      head: 0,
      finished: false,
      counts: { members: 5, live: 5, waiting: 5, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'verifier', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'verifier-2', role: 'worker', state: 'working' },
        { ...baseMember, name: 'verifier-alt', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'reviewer', role: 'worker', state: 'waiting' },
      ],
    }

    const { container } = render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )

    expect(
      screen.getByRole('graphics-symbol', { name: '@verifier (verifier, waiting)' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('graphics-symbol', { name: '@verifier-2 (verifier, working)' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('graphics-symbol', { name: '@verifier-alt (worker, waiting)' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('graphics-symbol', { name: '@reviewer (worker, waiting)' }),
    ).toBeInTheDocument()
    await expectNoA11yViolations(container)
  })
})
