import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DecoratedBoardMessage, SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab, SwarmGraphPanel } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

function parseSvgViewBox(svg: Element): [number, number, number, number] {
  const parts = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!]
}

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
    const coordNode = screen.getByTestId('swarm-graph-node-coordinator')
    const shortNode = screen.getByTestId('swarm-graph-node-a')
    const longNode = screen.getByTestId('swarm-graph-node-very-long-worker-identifier-name')
    const coordRect = coordNode.querySelector('rect')!
    const shortRect = shortNode.querySelector('rect')!
    const longRect = longNode.querySelector('rect')!
    const coordCenterX =
      Number(coordRect.getAttribute('x')) + Number(coordRect.getAttribute('width')) / 2
    const coordCenterY =
      Number(coordRect.getAttribute('y')) + Number(coordRect.getAttribute('height')) / 2
    expect(coordCenterX).toBeCloseTo(0, 1)
    expect(coordCenterY).toBeCloseTo(0, 1)
    expect(Number(coordRect.getAttribute('height'))).toBe(36)
    expect(Number(shortRect.getAttribute('width'))).toBe(110)
    expect(Number(longRect.getAttribute('width'))).toBe(196)
    expect(coordNode.querySelector('[data-member-role="coordinator"]')).toBeInTheDocument()
    expect(shortNode.querySelector('[data-member-role="worker"]')).toBeInTheDocument()
    const shortDot = shortNode.querySelector('circle')!
    expect(Number(shortDot.getAttribute('cx'))).toBeGreaterThan(
      Number(shortRect.getAttribute('x')) + Number(shortRect.getAttribute('width')) / 2,
    )
    const svg = screen.getByLabelText('Swarm mention topology graph')
    const viewBoxParts = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
    expect(viewBoxParts[0]).toBeLessThan(0)
    expect(viewBoxParts[1]).toBeLessThan(0)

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

  it('steps forward with Next step, pauses playback, transitions to Live at head, and disables at head or empty', async () => {
    vi.useFakeTimers()
    const { snapshot, graph, messages } = SWARM_SCENARIO_FIXTURES.default
    const { rerender } = render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )

    const emptyNext = screen.getByRole('button', { name: 'Next step' })
    expect(emptyNext).toBeDisabled()

    rerender(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={graph}
        t={createClientTranslator('en')}
      />,
    )

    const nextBtn = screen.getByRole('button', { name: 'Next step' })
    const liveBtn = screen.getByTestId('swarm-graph-live')
    expect(liveBtn).toHaveAttribute('aria-pressed', 'true')
    expect(nextBtn).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Previous step' }))
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent(
      `${String(messages.length - 1)}/${String(messages.length)} posts`,
    )
    expect(liveBtn).toHaveAttribute('aria-pressed', 'false')
    expect(nextBtn).toBeEnabled()

    fireEvent.click(nextBtn)
    expect(liveBtn).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent(
      `${String(messages.length)} posts`,
    )
    expect(nextBtn).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Play replay' }))
    act(() => {
      vi.advanceTimersByTime(900)
    })
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent(
      `1/${String(messages.length)} posts`,
    )
    expect(screen.getByRole('button', { name: 'Pause replay' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next step' }))
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent(
      `2/${String(messages.length)} posts`,
    )
    expect(screen.getByRole('button', { name: 'Play replay' })).toBeInTheDocument()
  })

  it('groups peers into workstream sectors when overview is ready, falls back to active channels when empty/error, renders single-sector annulus, keeps 6 peers on one ring, and splits >6 peers into two arcs', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: base.overview,
        })}
        initialTab="graph"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-graph-sector-ws-api')).toHaveTextContent('Backend API')
    expect(screen.getByTestId('swarm-graph-sector-ws-web')).toHaveTextContent('Web Board UI')
    expect(screen.getByTestId('swarm-graph-sector-ch-main')).toHaveTextContent('#main')

    const svg = screen.getByLabelText('Swarm mention topology graph')
    const children = Array.from(svg.children)
    const lastSectorIdx = children.findLastIndex((el) =>
      (el.getAttribute('data-testid') ?? '').startsWith('swarm-graph-sector-'),
    )
    const firstEdgeIdx = children.findIndex((el) =>
      (el.getAttribute('data-testid') ?? '').startsWith('swarm-graph-edge-'),
    )
    expect(lastSectorIdx).toBeGreaterThan(-1)
    expect(firstEdgeIdx).toBeGreaterThan(lastSectorIdx)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'error', error: 'broken view.json' },
        })}
        initialTab="graph"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.queryByTestId('swarm-graph-sector-ws-api')).toBeNull()
    const singleSector = screen.getByTestId('swarm-graph-sector-ch-main')
    expect(singleSector).toHaveTextContent('#main')
    const annulusPath = singleSector.querySelector('path')?.getAttribute('d') ?? ''
    const arcMatches = annulusPath.match(/A\s/gu) ?? []
    expect(arcMatches.length).toBeGreaterThanOrEqual(4)
    await expectNoA11yViolations(container)

    const baseMember = base.snapshot.members[0]!
    const channelSnap: SwarmProjectionSnapshot = {
      swarmId: 's-channels',
      title: 'Channels',
      head: 0,
      finished: false,
      counts: { members: 9, live: 9, waiting: 9, working: 0, killed: 0 },
      channels: [
        { name: 'main', topic: 'Main', created_by: 'system', archived: false, default: true },
        { name: 'legacy', topic: 'Old', created_by: 'coordinator', archived: true, default: false },
        { name: 'ops', topic: 'Ops', created_by: 'coordinator', archived: false, default: false },
      ],
      members: [
        {
          ...baseMember,
          name: 'coordinator',
          role: 'coordinator',
          home_channel: 'main',
          channels: [],
        },
        { ...baseMember, name: 'w1', role: 'worker', home_channel: 'main', channels: [] },
        { ...baseMember, name: 'w2', role: 'worker', home_channel: 'main', channels: [] },
        { ...baseMember, name: 'w3', role: 'worker', home_channel: 'main', channels: [] },
        { ...baseMember, name: 'w4', role: 'worker', home_channel: 'main', channels: [] },
        { ...baseMember, name: 'w5', role: 'worker', home_channel: 'main', channels: [] },
        { ...baseMember, name: 'w6', role: 'worker', home_channel: 'legacy', channels: [] },
        { ...baseMember, name: 'w7', role: 'worker', home_channel: 'ops', channels: ['ops'] },
      ],
    }

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: channelSnap,
          messages: [],
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="graph"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-graph-sector-ch-main')).toHaveTextContent('#main')
    expect(screen.getByTestId('swarm-graph-sector-ch-ops')).toHaveTextContent('#ops')
    expect(screen.queryByTestId('swarm-graph-sector-ch-legacy')).toBeNull()

    const mainRadii = new Set(
      ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'].map((id) => {
        const rect = screen.getByTestId(`swarm-graph-node-${id}`).querySelector('rect')!
        const cx = Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2
        const cy = Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2
        return Math.round(Math.hypot(cx, cy))
      }),
    )
    expect(mainRadii.size).toBe(1)

    const sevenMainSnap: SwarmProjectionSnapshot = {
      ...channelSnap,
      counts: { members: 10, live: 10, waiting: 10, working: 0, killed: 0 },
      members: [
        ...channelSnap.members,
        { ...baseMember, name: 'w8', role: 'worker', home_channel: 'main', channels: [] },
      ],
    }

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: sevenMainSnap,
          messages: [],
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="graph"
        t={createClientTranslator('en')}
      />,
    )

    const splitMainRadii = new Set(
      ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w8'].map((id) => {
        const rect = screen.getByTestId(`swarm-graph-node-${id}`).querySelector('rect')!
        const cx = Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2
        const cy = Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2
        return Math.round(Math.hypot(cx, cy))
      }),
    )
    expect(splitMainRadii.size).toBe(2)
  })

  it('bows opposite-side peer edges outward past coordinator safety radius and fans coordinator perimeter ports', () => {
    const baseMember = SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!
    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-routing',
      title: 'Routing',
      head: 5,
      finished: false,
      counts: { members: 3, live: 3, waiting: 3, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'alpha', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'beta', role: 'worker', state: 'waiting' },
      ],
    }
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'alpha',
        text: '@beta sync',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: ['beta'],
      },
      {
        seq: 2,
        agent: 'beta',
        text: '@alpha ack',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['alpha'],
      },
      {
        seq: 3,
        agent: 'coordinator',
        text: '@alpha status',
        time: '2026-12-10T10:02:00.000Z',
        channel: 'main',
        mentions: ['alpha'],
      },
      {
        seq: 4,
        agent: 'alpha',
        text: '@coordinator ok',
        time: '2026-12-10T10:03:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      {
        seq: 5,
        agent: 'coordinator',
        text: '@beta status',
        time: '2026-12-10T10:04:00.000Z',
        channel: 'main',
        mentions: ['beta'],
      },
    ]

    render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )

    const parseQuad = (d: string) => {
      const m =
        /^M\s+([-\d.]+)\s+([-\d.]+)\s+Q\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)$/u.exec(
          d.trim(),
        )
      expect(m).not.toBeNull()
      return {
        sx: Number(m![1]),
        sy: Number(m![2]),
        qx: Number(m![3]),
        qy: Number(m![4]),
        ex: Number(m![5]),
        ey: Number(m![6]),
      }
    }

    const coordRect = screen.getByTestId('swarm-graph-node-coordinator').querySelector('rect')!
    const coordW = Number(coordRect.getAttribute('width'))
    const coordH = Number(coordRect.getAttribute('height'))
    const safetyRadius = Math.hypot(coordW / 2, coordH / 2) + 36

    const alphaBetaPath = screen
      .getByTestId('swarm-graph-edge-alpha-beta')
      .querySelector('path')!
      .getAttribute('d')!
    const betaAlphaPath = screen
      .getByTestId('swarm-graph-edge-beta-alpha')
      .querySelector('path')!
      .getAttribute('d')!
    const alphaBeta = parseQuad(alphaBetaPath)
    const betaAlpha = parseQuad(betaAlphaPath)

    expect(Math.hypot(alphaBeta.qx, alphaBeta.qy)).toBeGreaterThan(safetyRadius)
    expect(Math.hypot(betaAlpha.qx, betaAlpha.qy)).toBeGreaterThan(safetyRadius)
    expect(alphaBetaPath).not.toBe(betaAlphaPath)

    const coordAlpha = parseQuad(
      screen
        .getByTestId('swarm-graph-edge-coordinator-alpha')
        .querySelector('path')!
        .getAttribute('d')!,
    )
    const alphaCoord = parseQuad(
      screen
        .getByTestId('swarm-graph-edge-alpha-coordinator')
        .querySelector('path')!
        .getAttribute('d')!,
    )
    const portDist = Math.hypot(coordAlpha.sx - alphaCoord.ex, coordAlpha.sy - alphaCoord.ey)
    expect(portDist).toBeGreaterThan(1)
  })

  it('hides edge count badges by default even when count > 1, revealing them on hover, focus, selection, or active signal', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const { container, rerender } = render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        t={createClientTranslator('en')}
      />,
    )

    const coordToApi = screen.getByTestId('swarm-graph-edge-coordinator-api')
    const coordToWeb = screen.getByTestId('swarm-graph-edge-coordinator-web')
    const apiToCoord = screen.getByTestId('swarm-graph-edge-api-coordinator')
    const apiNode = screen.getByTestId('swarm-graph-node-api')

    expect(coordToApi.querySelector('text')).toBeNull()
    expect(coordToWeb.querySelector('text')).toBeNull()
    expect(Number(coordToApi.querySelector('path')?.getAttribute('stroke-width'))).toBeGreaterThan(
      1.25,
    )

    fireEvent.mouseEnter(coordToApi)
    expect(coordToApi).toHaveTextContent('2')
    expect(coordToWeb.querySelector('text')).toBeNull()
    fireEvent.mouseLeave(coordToApi)
    expect(coordToApi.querySelector('text')).toBeNull()

    act(() => {
      coordToApi.focus()
    })
    expect(coordToApi).toHaveTextContent('2')
    act(() => {
      coordToApi.blur()
    })
    expect(coordToApi.querySelector('text')).toBeNull()

    fireEvent.click(coordToApi)
    expect(coordToApi).toHaveTextContent('2')
    fireEvent.click(coordToApi)
    expect(coordToApi.querySelector('text')).toBeNull()

    fireEvent.mouseEnter(apiNode)
    expect(coordToApi).toHaveTextContent('2')
    expect(apiToCoord).toHaveTextContent('1')
    expect(coordToWeb.querySelector('text')).toBeNull()
    fireEvent.mouseLeave(apiNode)
    expect(coordToApi.querySelector('text')).toBeNull()

    fireEvent.click(apiNode)
    expect(coordToApi).toHaveTextContent('2')
    expect(apiToCoord).toHaveTextContent('1')
    fireEvent.click(apiNode)
    expect(coordToApi.querySelector('text')).toBeNull()

    fireEvent.change(screen.getByRole('slider'), { target: { value: '3' } })
    expect(apiToCoord).toHaveTextContent('1')
    expect(coordToApi.querySelector('text')).toBeNull()
    expect(coordToWeb.querySelector('text')).toBeNull()

    fireEvent.change(screen.getByRole('slider'), { target: { value: '2' } })
    expect(coordToApi).toHaveTextContent('2')

    rerender(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        t={createClientTranslator('zh')}
      />,
    )
    expect(screen.getByRole('button', { name: '下一步' })).toBeInTheDocument()
    await expectNoA11yViolations(container)
  })

  it('drags worker and coordinator pills past 4px without toggling selection and restores layout via Reset layout', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const { rerender } = render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        t={createClientTranslator('en')}
      />,
    )

    const resetBtn = screen.getByRole('button', { name: 'Reset layout' })
    expect(resetBtn).toBeDisabled()

    const svg = screen.getByLabelText('Swarm mention topology graph')
    const initialViewBox = svg.getAttribute('viewBox')

    const apiNode = screen.getByTestId('swarm-graph-node-api')
    const coordNode = screen.getByTestId('swarm-graph-node-coordinator')
    const apiRect = apiNode.querySelector('rect')!
    const coordRect = coordNode.querySelector('rect')!
    const initialApiX = Number(apiRect.getAttribute('x'))
    const initialApiY = Number(apiRect.getAttribute('y'))
    const initialCoordX = Number(coordRect.getAttribute('x'))
    const initialCoordY = Number(coordRect.getAttribute('y'))
    const edgePathEl = screen.getByTestId('swarm-graph-edge-coordinator-api').querySelector('path')!
    const initialEdgeD = edgePathEl.getAttribute('d')

    fireEvent.pointerDown(apiNode, { button: 0, clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(apiNode, { clientX: 140, clientY: 125, pointerId: 1 })
    expect(apiNode).toHaveAttribute('data-dragging', 'true')
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(initialApiX + 40, 1)
    expect(Number(apiRect.getAttribute('y'))).toBeCloseTo(initialApiY + 25, 1)
    expect(edgePathEl.getAttribute('d')).not.toBe(initialEdgeD)

    fireEvent.pointerUp(apiNode, { clientX: 140, clientY: 125, pointerId: 1 })
    fireEvent.click(apiNode)
    expect(apiNode).not.toHaveAttribute('aria-current')
    expect(apiNode).not.toHaveAttribute('data-dragging')
    expect(resetBtn).toBeEnabled()

    fireEvent.pointerDown(coordNode, { button: 0, clientX: 50, clientY: 50, pointerId: 2 })
    fireEvent.pointerMove(coordNode, { clientX: 20, clientY: 70, pointerId: 2 })
    fireEvent.pointerUp(coordNode, { clientX: 20, clientY: 70, pointerId: 2 })
    fireEvent.click(coordNode)
    expect(coordNode).not.toHaveAttribute('aria-current')
    expect(Number(coordRect.getAttribute('x'))).toBeCloseTo(initialCoordX - 30, 1)
    expect(Number(coordRect.getAttribute('y'))).toBeCloseTo(initialCoordY + 20, 1)

    fireEvent.click(resetBtn)
    expect(resetBtn).toBeDisabled()
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(initialApiX, 1)
    expect(Number(apiRect.getAttribute('y'))).toBeCloseTo(initialApiY, 1)
    expect(Number(coordRect.getAttribute('x'))).toBeCloseTo(initialCoordX, 1)
    expect(Number(coordRect.getAttribute('y'))).toBeCloseTo(initialCoordY, 1)
    expect(edgePathEl.getAttribute('d')).toBe(initialEdgeD)
    expect(svg.getAttribute('viewBox')).toBe(initialViewBox)

    rerender(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        t={createClientTranslator('zh')}
      />,
    )
    expect(screen.getByRole('button', { name: '重置布局' })).toBeDisabled()
  })

  it('selects on <= 4px movement without creating offsets and ignores non-primary pointer buttons', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        t={createClientTranslator('en')}
      />,
    )

    const resetBtn = screen.getByRole('button', { name: 'Reset layout' })
    const apiNode = screen.getByTestId('swarm-graph-node-api')
    const apiRect = apiNode.querySelector('rect')!
    const initialApiX = Number(apiRect.getAttribute('x'))
    const initialApiY = Number(apiRect.getAttribute('y'))

    const captureSpy = vi.fn()
    Object.defineProperty(apiNode, 'setPointerCapture', {
      configurable: true,
      value: captureSpy,
    })

    fireEvent.pointerDown(apiNode, { button: 2, clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(apiNode, { clientX: 160, clientY: 140, pointerId: 1 })
    fireEvent.pointerUp(apiNode, { clientX: 160, clientY: 140, pointerId: 1 })
    expect(captureSpy).not.toHaveBeenCalled()
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(initialApiX, 1)
    expect(Number(apiRect.getAttribute('y'))).toBeCloseTo(initialApiY, 1)
    expect(resetBtn).toBeDisabled()

    fireEvent.pointerDown(apiNode, { button: 0, clientX: 100, clientY: 100, pointerId: 2 })
    fireEvent.pointerMove(apiNode, { clientX: 104, clientY: 100, pointerId: 2 })
    fireEvent.pointerUp(apiNode, { clientX: 104, clientY: 100, pointerId: 2 })
    fireEvent.click(apiNode)

    expect(captureSpy).toHaveBeenCalledWith(2)
    expect(apiNode).toHaveAttribute('aria-current', 'true')
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(initialApiX, 1)
    expect(Number(apiRect.getAttribute('y'))).toBeCloseTo(initialApiY, 1)
    expect(resetBtn).toBeDisabled()
  })

  it('uses getScreenCTM().inverse() or uniform rect scale fallback and freezes viewBox until pointer release', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        t={createClientTranslator('en')}
      />,
    )

    const svg = screen.getByLabelText('Swarm mention topology graph')
    const initialViewBoxStr = svg.getAttribute('viewBox')!
    const [, , vbW, vbH] = initialViewBoxStr.split(' ').map(Number)
    const rectW = 120
    const rectH = 600
    const expectedUniformScale = Math.max(vbW! / rectW, vbH! / rectH)
    expect(vbW! / rectW).not.toBeCloseTo(vbH! / rectH, 1)

    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: rectW,
      bottom: rectH,
      width: rectW,
      height: rectH,
      toJSON: () => ({}),
    })

    const apiNode = screen.getByTestId('swarm-graph-node-api')
    const apiRect = apiNode.querySelector('rect')!
    const startApiX = Number(apiRect.getAttribute('x'))
    const startApiY = Number(apiRect.getAttribute('y'))

    fireEvent.pointerDown(apiNode, { button: 0, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerMove(apiNode, { clientX: 210, clientY: 110, pointerId: 1 })

    expect(svg.getAttribute('viewBox')).toBe(initialViewBoxStr)
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(startApiX + 200 * expectedUniformScale, 0)
    expect(Number(apiRect.getAttribute('y'))).toBeCloseTo(startApiY + 100 * expectedUniformScale, 0)

    fireEvent.pointerUp(apiNode, { clientX: 210, clientY: 110, pointerId: 1 })
    const expandedViewBoxStr = svg.getAttribute('viewBox')!
    expect(expandedViewBoxStr).not.toBe(initialViewBoxStr)
    const [ex, ey, ew, eh] = expandedViewBoxStr.split(' ').map(Number)
    const finalApiX = Number(apiRect.getAttribute('x'))
    const finalApiW = Number(apiRect.getAttribute('width'))
    const finalApiY = Number(apiRect.getAttribute('y'))
    const finalApiH = Number(apiRect.getAttribute('height'))
    expect(ex!).toBeLessThanOrEqual(finalApiX)
    expect(ex! + ew!).toBeGreaterThanOrEqual(finalApiX + finalApiW)
    expect(ey!).toBeLessThanOrEqual(finalApiY)
    expect(ey! + eh!).toBeGreaterThanOrEqual(finalApiY + finalApiH)

    Object.defineProperty(svg, 'getScreenCTM', {
      configurable: true,
      value: () => ({
        inverse: () => ({ a: 2.5, b: 0, c: 0, d: 2.5, e: 0, f: 0 }),
      }),
    })

    const beforeCtmX = Number(apiRect.getAttribute('x'))
    const beforeCtmY = Number(apiRect.getAttribute('y'))
    fireEvent.pointerDown(apiNode, { button: 0, clientX: 0, clientY: 0, pointerId: 2 })
    fireEvent.pointerMove(apiNode, { clientX: 20, clientY: -12, pointerId: 2 })
    expect(svg.getAttribute('viewBox')).toBe(expandedViewBoxStr)
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(beforeCtmX + 50, 1)
    expect(Number(apiRect.getAttribute('y'))).toBeCloseTo(beforeCtmY - 30, 1)
    fireEvent.pointerUp(apiNode, { clientX: 20, clientY: -12, pointerId: 2 })
  })

  it('preserves drag offsets across replay stepping, keeps UI prefs clean, resets on swarmId change, and passes a11y', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const initialPrefsJson = JSON.stringify(prefsStore.getSnapshot())

    const { container, rerender } = render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    const apiNode = screen.getByTestId('swarm-graph-node-api')
    const apiRect = apiNode.querySelector('rect')!
    const initialApiX = Number(apiRect.getAttribute('x'))
    const initialApiY = Number(apiRect.getAttribute('y'))

    fireEvent.pointerDown(apiNode, { button: 0, clientX: 100, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(apiNode, { clientX: 155, clientY: 135, pointerId: 1 })
    fireEvent.pointerUp(apiNode, { clientX: 155, clientY: 135, pointerId: 1 })

    const draggedApiX = Number(apiRect.getAttribute('x'))
    const draggedApiY = Number(apiRect.getAttribute('y'))
    expect(draggedApiX).toBeCloseTo(initialApiX + 55, 1)
    expect(draggedApiY).toBeCloseTo(initialApiY + 35, 1)

    expect(JSON.stringify(prefsStore.getSnapshot())).toBe(initialPrefsJson)
    expect(storage.getItem('swarmbeat.ui-prefs.v1')).toBeNull()

    fireEvent.change(screen.getByTestId('swarm-graph-scrubber'), { target: { value: '2' } })
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(draggedApiX, 1)
    expect(Number(apiRect.getAttribute('y'))).toBeCloseTo(draggedApiY, 1)

    const nodeSignalRect = apiNode.querySelector('[data-signal="receive"] rect')!
    expect(Number(nodeSignalRect.getAttribute('x'))).toBeCloseTo(draggedApiX, 1)
    expect(Number(nodeSignalRect.getAttribute('y'))).toBeCloseTo(draggedApiY, 1)

    const coordToApiEdge = screen.getByTestId('swarm-graph-edge-coordinator-api')
    const edgeSignalRoute = coordToApiEdge.querySelector('[data-signal="edge"] path')!
    const baseEdgePath = coordToApiEdge.querySelector('path')!.getAttribute('d')
    expect(edgeSignalRoute.getAttribute('d')).toBe(baseEdgePath)

    fireEvent.click(screen.getByRole('button', { name: 'Previous step' }))
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(draggedApiX, 1)
    fireEvent.click(screen.getByRole('button', { name: 'Next step' }))
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(draggedApiX, 1)

    await expectNoA11yViolations(container)

    const nextSwarmSnap: SwarmProjectionSnapshot = {
      ...base.snapshot,
      swarmId: `${base.snapshot.swarmId}-other`,
    }
    rerender(
      <SwarmGraphPanel
        snapshot={nextSwarmSnap}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={prefsStore}
        t={createClientTranslator('zh')}
      />,
    )

    expect(screen.getByRole('button', { name: '重置布局' })).toBeDisabled()
    expect(
      Number(screen.getByTestId('swarm-graph-node-api').querySelector('rect')!.getAttribute('x')),
    ).toBeCloseTo(initialApiX, 1)
    expect(
      Number(screen.getByTestId('swarm-graph-node-api').querySelector('rect')!.getAttribute('y')),
    ).toBeCloseTo(initialApiY, 1)

    rerender(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByRole('button', { name: 'Reset layout' })).toBeDisabled()
    expect(
      Number(screen.getByTestId('swarm-graph-node-api').querySelector('rect')!.getAttribute('x')),
    ).toBeCloseTo(initialApiX, 1)

    await expectNoA11yViolations(container)
    prefsStore.dispose()
  })

  it('toggles between Mentions and Hive views, persists mode only on manual click, hides Mentions-only controls, and shares replay controls', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const storage = createMemoryStorageAdapter()
    const prefsStore = createUiPreferencesStore({ storage })
    const setGraphPrefsSpy = vi.spyOn(prefsStore, 'setGraphPrefs')

    const { container, unmount } = render(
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

    expect(setGraphPrefsSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('swarm-graph-mode-mentions')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('swarm-graph-mode-hive')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByLabelText('Swarm mention topology graph')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-hide-inactive')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-expand-all')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-reset-layout')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Previous step' }))
    const statsBeforeToggle = screen.getByTestId('swarm-graph-stats').textContent

    await user.click(screen.getByTestId('swarm-graph-mode-hive'))
    expect(setGraphPrefsSpy).toHaveBeenCalledTimes(1)
    expect(setGraphPrefsSpy).toHaveBeenLastCalledWith({ viewMode: 'hive' })
    expect(prefsStore.getSnapshot().graph.viewMode).toBe('hive')
    expect(screen.getByTestId('swarm-graph-mode-hive')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('swarm-graph-mode-mentions')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByLabelText('Swarm workstream hive honeycomb')).toBeInTheDocument()
    expect(screen.queryByLabelText('Swarm mention topology graph')).toBeNull()
    expect(screen.queryByTestId('swarm-graph-hide-inactive')).toBeNull()
    expect(screen.queryByTestId('swarm-graph-expand-all')).toBeNull()
    expect(screen.queryByTestId('swarm-graph-reset-layout')).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Playback pacing' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Playback speed' })).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent(statsBeforeToggle ?? '')
    expect(screen.getByRole('button', { name: 'Next step' })).toBeEnabled()
    expect(screen.getByText('Tasks done')).toBeInTheDocument()
    expect(screen.getByText('Message just sent')).toBeInTheDocument()
    expect(screen.queryByText('@mention, width = count')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Next step' }))
    expect(screen.getByTestId('swarm-graph-live')).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('tab', { name: 'Board' }))
    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    expect(screen.getByLabelText('Swarm workstream hive honeycomb')).toBeInTheDocument()

    await expectNoA11yViolations(container)
    unmount()
    prefsStore.dispose()

    const reloadedStore = createUiPreferencesStore({ storage })
    expect(reloadedStore.getSnapshot().graph.viewMode).toBe('hive')
    render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={reloadedStore}
        t={createClientTranslator('zh')}
      />,
    )
    expect(screen.getByLabelText('Swarm 工作流蜂巢图')).toBeInTheDocument()
    expect(screen.getByText('任务完成')).toBeInTheDocument()
    expect(screen.getByText('刚发送消息')).toBeInTheDocument()
    await user.click(screen.getByTestId('swarm-graph-mode-mentions'))
    expect(reloadedStore.getSnapshot().graph.viewMode).toBe('mentions')
    expect(screen.getByLabelText('Swarm 协同提及拓扑图')).toBeInTheDocument()
    reloadedStore.dispose()
  })

  it('derives Hive View three-tier grouping (owners/refs/title, archived-excluded channels, individual fallback) and replay progress', async () => {
    const user = userEvent.setup()
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'hive' })

    const tier1Snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-hive-tiers',
      title: 'Hive Tiers',
      head: 3,
      finished: false,
      counts: { members: 8, live: 8, waiting: 6, working: 2, killed: 0 },
      channels: [
        { name: 'main', topic: '', created_by: 'coordinator', default: true, archived: false },
        { name: 'old-ch', topic: '', created_by: 'coordinator', default: false, archived: true },
        { name: 'backend', topic: '', created_by: 'coordinator', default: false, archived: false },
      ],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        {
          ...baseMember,
          name: 'api',
          role: 'worker',
          state: 'waiting',
          finished: true,
          channels: ['main', 'old-ch', 'backend'],
          home_channel: 'backend',
        },
        {
          ...baseMember,
          name: 'web',
          role: 'worker',
          state: 'working',
          channels: ['main', 'backend'],
          home_channel: 'backend',
        },
        {
          ...baseMember,
          name: 'qa',
          role: 'worker',
          state: 'waiting',
          paused: true,
          channels: ['main', 'old-ch'],
          home_channel: 'old-ch',
        },
        {
          ...baseMember,
          name: 'ops',
          role: 'worker',
          state: 'waiting',
          channels: ['main'],
          home_channel: 'main',
        },
        { ...baseMember, name: 'monitor', role: 'monitor', state: 'waiting' },
        { ...baseMember, name: 'narrator', role: 'narrator', state: 'waiting' },
      ],
    }

    const tier1Messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'coordinator',
        text: '@api @web start work',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: ['api', 'web'],
      },
      {
        seq: 2,
        agent: 'api',
        text: '[done] API endpoints finished',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'backend',
        mentions: [],
      },
      {
        seq: 3,
        agent: 'web',
        text: 'Integrating frontend views',
        time: '2026-12-10T10:02:00.000Z',
        channel: 'backend',
        mentions: [],
      },
    ]

    const tier1Overview = {
      ...SWARM_SCENARIO_FIXTURES.default.overview!,
      as_of_seq: 3,
      headline: 'Active',
      workstreams: [
        {
          id: 'ws-api',
          short: { title: 'Backend API', line: 'API' },
          state: 'done' as const,
          owners: ['api'],
          refs: [],
          progress: { done: 3, total: 3 },
        },
        {
          id: 'ws-web',
          short: { title: 'Web UI', line: 'Web' },
          state: 'review' as const,
          refs: ['@web'],
          progress: { done: 1, total: 2 },
        },
        {
          id: 'ws-qa',
          short: { title: 'qa', line: 'QA' },
          state: 'failed' as const,
          refs: [],
        },
        {
          id: 'ws-queued',
          short: { title: 'Release', line: 'Queued' },
          state: 'queued' as const,
          refs: [],
        },
      ],
      milestones: [],
      attention: [],
      risks: [],
    }

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: tier1Snapshot,
          messages: tier1Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'ready', view: tier1Overview },
        })}
        initialTab="graph"
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.queryByTestId('swarm-hive-member-monitor')).toBeNull()
    expect(screen.queryByTestId('swarm-hive-member-narrator')).toBeNull()
    expect(screen.getByTestId('swarm-hive-coordinator')).toHaveTextContent('1 of 5 done')
    expect(screen.getByTestId('swarm-hive-hex-ws-api')).toHaveAttribute('data-state', 'done')
    expect(screen.getByTestId('swarm-hive-hex-ws-api')).toHaveTextContent('3/3')
    expect(screen.getByTestId('swarm-hive-hex-ws-web')).toHaveAttribute('data-state', 'active')
    expect(screen.getByTestId('swarm-hive-hex-ws-web')).toHaveAttribute('data-sending', 'true')
    expect(screen.getByTestId('swarm-hive-hex-ws-web')).toHaveTextContent('1/2')
    expect(screen.getByTestId('swarm-hive-hex-ws-qa')).toHaveAttribute('data-state', 'blocked')
    expect(screen.getByTestId('swarm-hive-hex-ws-queued')).toHaveAttribute('data-state', 'queued')
    expect(screen.getByTestId('swarm-hive-hex-hex-ops')).toHaveTextContent('ops')

    await user.click(screen.getByRole('button', { name: 'Previous step' }))
    expect(screen.getByTestId('swarm-hive-hex-ws-api')).toHaveAttribute('data-sending', 'true')
    expect(screen.getByTestId('swarm-hive-hex-ws-api')).toHaveAttribute('data-state', 'done')
    expect(screen.getByTestId('swarm-hive-hex-ws-api')).toHaveTextContent('1/1')
    expect(screen.getByTestId('swarm-hive-hex-ws-web')).toHaveAttribute('data-state', 'queued')
    expect(screen.getByTestId('swarm-hive-hex-ws-web')).toHaveTextContent('0/1')

    await user.click(screen.getByRole('button', { name: 'Jump to start' }))
    await user.click(screen.getByRole('button', { name: 'Next step' }))
    expect(screen.getByTestId('swarm-hive-coordinator')).toHaveAttribute('data-sending', 'true')
    await user.click(screen.getByTestId('swarm-graph-live'))

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: tier1Snapshot,
          messages: tier1Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="graph"
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-hive-hex-ch-backend')).toHaveTextContent('#backend')
    expect(screen.getByTestId('swarm-hive-hex-ch-backend')).toHaveTextContent('1/2')
    expect(screen.getByTestId('swarm-hive-hex-hex-qa')).toHaveTextContent('qa')
    expect(screen.getByTestId('swarm-hive-hex-hex-ops')).toHaveTextContent('ops')
    expect(screen.queryByTestId('swarm-hive-hex-ch-old-ch')).toBeNull()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: tier1Snapshot,
          messages: tier1Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'error', error: 'Failed' },
        })}
        initialTab="graph"
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-hive-hex-ch-backend')).toBeInTheDocument()

    const tier3Snapshot: SwarmProjectionSnapshot = {
      ...tier1Snapshot,
      channels: [
        { name: 'main', topic: '', created_by: 'coordinator', default: true, archived: false },
        { name: 'old-ch', topic: '', created_by: 'coordinator', default: false, archived: true },
      ],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        {
          ...baseMember,
          name: 'alpha',
          role: 'worker',
          state: 'working',
          channels: ['main', 'old-ch'],
          home_channel: 'old-ch',
        },
        {
          ...baseMember,
          name: 'beta',
          role: 'worker',
          state: 'waiting',
          channels: ['main'],
          home_channel: 'main',
        },
      ],
    }

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: tier3Snapshot,
          messages: [],
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="graph"
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-hive-hex-hex-alpha')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-hive-hex-hex-beta')).toBeInTheDocument()
    expect(screen.queryByTestId('swarm-hive-hex-ch-old-ch')).toBeNull()
    prefsStore.dispose()
  })

  it('lays out unique non-overlapping flat-top hexes for 1, 2, 3, 12, and 32 workers, renders 3 + +N overflow, and omits dashed arrows', async () => {
    const baseMember = SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'hive' })

    const makeWorkerSnapshot = (count: number): SwarmProjectionSnapshot => ({
      swarmId: `s-hive-${String(count)}`,
      title: `Hive ${String(count)}`,
      head: 0,
      finished: false,
      counts: { members: count + 1, live: count + 1, waiting: count + 1, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        ...Array.from({ length: count }, (_, idx) => ({
          ...baseMember,
          name: `w-${String(idx + 1)}`,
          role: 'worker' as const,
          state: 'waiting' as const,
        })),
      ],
    })

    const { container, rerender } = render(
      <SwarmGraphPanel
        snapshot={makeWorkerSnapshot(1)}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    for (const count of [1, 2, 3, 12, 32]) {
      rerender(
        <SwarmGraphPanel
          snapshot={makeWorkerSnapshot(count)}
          messages={[]}
          graph={{ nodes: [], edges: [] }}
          prefsStore={prefsStore}
          t={createClientTranslator('en')}
        />,
      )
      const tiles = Array.from(container.querySelectorAll('[data-testid^="swarm-hive-hex-"]'))
      expect(tiles).toHaveLength(count)

      const centers: Array<{ readonly x: number; readonly y: number }> = [{ x: 0, y: 0 }]
      for (const tile of tiles) {
        const cx = Number(tile.getAttribute('data-cx'))
        const cy = Number(tile.getAttribute('data-cy'))
        const pts = (tile.querySelector('polygon')?.getAttribute('points') ?? '')
          .trim()
          .split(/\s+/)
        expect(pts).toHaveLength(6)
        const [v0x, v0y] = (pts[0] ?? '').split(',').map(Number)
        expect(v0x).toBeCloseTo(cx + 78, 0)
        expect(v0y).toBeCloseTo(cy, 0)
        centers.push({ x: cx, y: cy })
      }

      for (let i = 0; i < centers.length; i += 1) {
        for (let j = i + 1; j < centers.length; j += 1) {
          const a = centers[i]!
          const b = centers[j]!
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(140)
        }
      }
    }

    const sixWorkerSnap = makeWorkerSnapshot(6)
    const overflowOverview = {
      ...SWARM_SCENARIO_FIXTURES.default.overview!,
      as_of_seq: 0,
      headline: 'Big group',
      workstreams: [
        {
          id: 'ws-big',
          short: { title: 'Platform Core', line: 'All six' },
          state: 'active' as const,
          owners: ['w-1', 'w-2', 'w-3', 'w-4', 'w-5', 'w-6'],
          refs: [],
        },
      ],
      milestones: [],
      attention: [],
      risks: [],
    }

    rerender(
      <SwarmGraphPanel
        snapshot={sixWorkerSnap}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        overview={overflowOverview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    const hiveSvg = screen.getByTestId('swarm-hive-canvas')
    expect(hiveSvg.querySelectorAll('[stroke-dasharray]')).toHaveLength(0)
    expect(hiveSvg.querySelectorAll('[data-testid^="swarm-hive-member-"]')).toHaveLength(3)
    expect(screen.getByTestId('swarm-hive-overflow-ws-big')).toHaveTextContent('+3')
    expect(screen.getByTestId('swarm-hive-hex-ws-big')).toHaveAttribute(
      'aria-label',
      expect.stringContaining('6 members'),
    )
    await expectNoA11yViolations(container)
    prefsStore.dispose()
  })

  it('supports member vs group selection, keyboard activation, and inspector preview actions in Hive View', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'hive' })
    const onJump = vi.fn()
    const onFilter = vi.fn()

    const { container } = render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        onJumpToBoardSeq={onJump}
        onFilterBoardAgent={onFilter}
      />,
    )

    const memberApi = screen.getByTestId('swarm-hive-member-api')
    await user.click(memberApi)
    expect(memberApi).toHaveAttribute('aria-current', 'true')
    const apiHex = screen.getByTestId('swarm-hive-hex-ws-api')
    expect(apiHex).not.toHaveAttribute('aria-current')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('#3 @api')
    await user.click(screen.getByTestId('swarm-graph-filter-agent'))
    expect(onFilter).toHaveBeenCalledWith('api')

    await user.click(apiHex)
    expect(apiHex).toHaveAttribute('aria-current', 'true')
    expect(memberApi).not.toHaveAttribute('aria-current')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('Backend API')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('#3 @api')

    await user.click(screen.getByRole('button', { name: 'Jump to #3' }))
    expect(onJump).toHaveBeenCalledWith(3)

    apiHex.focus()
    await user.keyboard('{Enter}')
    expect(apiHex).not.toHaveAttribute('aria-current')
    await user.keyboard(' ')
    expect(apiHex).toHaveAttribute('aria-current', 'true')

    await user.click(screen.getByTestId('swarm-hive-coordinator'))
    expect(screen.getByTestId('swarm-hive-coordinator')).toHaveAttribute('aria-current', 'true')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('@coordinator')

    await expectNoA11yViolations(container)
    prefsStore.dispose()
  })

  it('hides Filter @agent for multi-member Hive groups and handles groups without posts cleanly', async () => {
    const user = userEvent.setup()
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'hive' })

    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-multi-group',
      title: 'Multi Group',
      head: 1,
      finished: false,
      counts: { members: 4, live: 4, waiting: 4, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'alpha', role: 'worker', state: 'working' },
        { ...baseMember, name: 'beta', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'gamma', role: 'worker', state: 'waiting' },
      ],
    }

    const overview = {
      ...SWARM_SCENARIO_FIXTURES.default.overview!,
      as_of_seq: 1,
      headline: 'Multi',
      workstreams: [
        {
          id: 'ws-pair',
          short: { title: 'Core Pair', line: 'Alpha & Beta' },
          state: 'active' as const,
          owners: ['alpha', 'beta'],
          refs: [],
        },
        {
          id: 'ws-idle',
          short: { title: 'Idle Track', line: 'Gamma' },
          state: 'queued' as const,
          owners: ['gamma'],
          refs: [],
        },
      ],
      milestones: [],
      attention: [],
      risks: [],
    }

    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'alpha',
        text: 'Initial schema ready',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]

    render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        overview={overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        onJumpToBoardSeq={vi.fn()}
        onFilterBoardAgent={vi.fn()}
      />,
    )

    await user.click(screen.getByTestId('swarm-hive-hex-ws-pair'))
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('Core Pair')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('#1 @alpha')
    expect(screen.queryByTestId('swarm-graph-filter-agent')).toBeNull()
    expect(screen.getByRole('button', { name: 'Jump to #1' })).toBeInTheDocument()

    await user.click(screen.getByTestId('swarm-hive-hex-ws-idle'))
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('Idle Track')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent(
      'Scrub the timeline or click a node/edge to inspect a post.',
    )
    expect(screen.queryByRole('button', { name: /Jump to #/ })).toBeNull()
    prefsStore.dispose()
  })

  it('keeps Hive View populated when Hide inactive is enabled with only system/auxiliary posts and resolves custom coordinator name', async () => {
    const user = userEvent.setup()
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'mentions', hideInactive: true })

    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-hide-inactive-hive',
      title: 'Hide Inactive Hive',
      head: 2,
      finished: false,
      counts: { members: 4, live: 4, waiting: 4, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'lead', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'api', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'monitor', role: 'monitor', state: 'waiting' },
      ],
    }

    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'system',
        text: 'Swarm initialized',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'monitor',
        text: 'All quiet',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: [],
      },
    ]

    const { rerender } = render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByText('No graph nodes available.')).toBeInTheDocument()

    await user.click(screen.getByTestId('swarm-graph-mode-hive'))
    expect(screen.queryByText('No graph nodes available.')).toBeNull()
    const coordHex = screen.getByTestId('swarm-hive-coordinator')
    expect(coordHex).toHaveAttribute('aria-label', expect.stringContaining('@lead'))
    expect(screen.getByTestId('swarm-hive-hex-hex-api')).toBeInTheDocument()

    await user.click(coordHex)
    expect(coordHex).toHaveAttribute('aria-current', 'true')

    rerender(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={[
          ...messages,
          {
            seq: 3,
            agent: 'lead',
            text: '@api start',
            time: '2026-12-10T10:02:00.000Z',
            channel: 'main',
            mentions: ['api'],
          },
        ]}
        graph={{ nodes: [], edges: [] }}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-hive-coordinator')).toHaveAttribute('data-sending', 'true')
    prefsStore.dispose()
  })

  it('scopes Hive group selection to Hive View so switching back to Mentions does not stay locked to the hidden group', async () => {
    const user = userEvent.setup()
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'hive' })

    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-group-leak',
      title: 'Group Leak Check',
      head: 2,
      finished: false,
      counts: { members: 4, live: 4, waiting: 4, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'alpha', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'beta', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'gamma', role: 'worker', state: 'working' },
      ],
    }

    const overview = {
      ...SWARM_SCENARIO_FIXTURES.default.overview!,
      as_of_seq: 2,
      headline: 'Group Leak',
      workstreams: [
        {
          id: 'ws-pair',
          short: { title: 'Core Pair', line: 'Alpha & Beta' },
          state: 'active' as const,
          owners: ['alpha', 'beta'],
          refs: [],
        },
        {
          id: 'ws-idle',
          short: { title: 'Idle Track', line: 'Unused' },
          state: 'queued' as const,
          owners: [],
          refs: [],
        },
      ],
      milestones: [],
      attention: [],
      risks: [],
    }

    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'alpha',
        text: 'Alpha landed',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'gamma',
        text: '@coordinator Gamma latest update',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]

    render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={messages}
        graph={{ nodes: [], edges: [] }}
        overview={overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
        onFilterBoardAgent={vi.fn()}
      />,
    )

    await user.click(screen.getByTestId('swarm-hive-hex-ws-pair'))
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('Core Pair')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('#1 @alpha')
    expect(screen.queryByTestId('swarm-graph-filter-agent')).toBeNull()

    await user.click(screen.getByTestId('swarm-graph-mode-mentions'))
    expect(screen.getByTestId('swarm-graph-preview')).not.toHaveTextContent('Core Pair')
    expect(screen.getByTestId('swarm-graph-preview')).toHaveTextContent('#2 @gamma')
    expect(screen.getByTestId('swarm-graph-filter-agent')).toHaveTextContent('Filter @gamma')

    prefsStore.dispose()
  })

  it('truncates long 28-character worker names in Mentions pills while preserving full name in aria-label and title', async () => {
    const longName = 'worker-long-name-28-chars-xx'
    expect(longName).toHaveLength(28)
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-long-pill',
      title: 'Long Pill',
      head: 1,
      finished: false,
      counts: { members: 2, live: 2, waiting: 2, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'lead', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: longName, role: 'worker', state: 'working' },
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

    const coordPill = screen.getByTestId('swarm-graph-node-lead')
    expect(coordPill).toHaveAttribute('data-coord', 'true')

    const longPill = screen.getByTestId(`swarm-graph-node-${longName}`)
    const rectWidth = Number(longPill.querySelector('rect')?.getAttribute('width'))
    expect(rectWidth).toBe(196)
    const labelText = longPill.querySelector('text')?.textContent ?? ''
    expect(labelText).toBe('worker-long-name-2…')
    expect(labelText.length).toBeLessThanOrEqual(19)
    expect(longPill).toHaveAttribute('aria-label', `@${longName} (worker, working)`)
    expect(longPill.querySelector('title')?.textContent).toBe(`@${longName}`)

    await expectNoA11yViolations(container)
  })

  it('renders enlarged Role Avatars across Mentions pills and single- vs multi-member Hive tiles', () => {
    const baseMember = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
      finished: false,
      paused: false,
      killed: false,
    }
    const snapshot: SwarmProjectionSnapshot = {
      swarmId: 's-avatar-sizes',
      title: 'Avatar Sizes',
      head: 1,
      finished: false,
      counts: { members: 8, live: 8, waiting: 8, working: 0, killed: 0 },
      channels: [],
      members: [
        { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
        { ...baseMember, name: 'solo', role: 'worker', state: 'working' },
        { ...baseMember, name: 'pair-a', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'pair-b', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'quad-a', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'quad-b', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'quad-c', role: 'worker', state: 'waiting' },
        { ...baseMember, name: 'quad-d', role: 'worker', state: 'waiting' },
      ],
    }
    const overview = {
      ...SWARM_SCENARIO_FIXTURES.default.overview!,
      as_of_seq: 1,
      headline: 'Avatar Sizes',
      workstreams: [
        {
          id: 'ws-solo',
          short: { title: 'Solo', line: 'One' },
          state: 'active' as const,
          owners: ['solo'],
          refs: [],
        },
        {
          id: 'ws-pair',
          short: { title: 'Pair', line: 'Two' },
          state: 'active' as const,
          owners: ['pair-a', 'pair-b'],
          refs: [],
        },
        {
          id: 'ws-quad',
          short: { title: 'Quad', line: 'Four' },
          state: 'active' as const,
          owners: ['quad-a', 'quad-b', 'quad-c', 'quad-d'],
          refs: [],
        },
      ],
      milestones: [],
      attention: [],
      risks: [],
    }
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'hive' })

    const { rerender } = render(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        overview={overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    const coordAvatar = screen
      .getByTestId('swarm-hive-coordinator')
      .querySelector('[data-member-role="coordinator"]')!
    expect(coordAvatar.getAttribute('width')).toBe('44')
    expect(coordAvatar.getAttribute('height')).toBe('44')

    const soloAvatar = screen
      .getByTestId('swarm-hive-member-solo')
      .querySelector('[data-member-role="worker"]')!
    expect(soloAvatar.getAttribute('width')).toBe('34')
    expect(soloAvatar.getAttribute('height')).toBe('34')

    for (const id of ['pair-a', 'pair-b', 'quad-a', 'quad-d']) {
      const avatar = screen
        .getByTestId(`swarm-hive-member-${id}`)
        .querySelector('[data-member-role="worker"]')!
      expect(avatar.getAttribute('width')).toBe('24')
      expect(avatar.getAttribute('height')).toBe('24')
    }

    prefsStore.setGraphPrefs({ viewMode: 'mentions' })
    rerender(
      <SwarmGraphPanel
        snapshot={snapshot}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        overview={overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    const mentionsCoordAvatar = screen
      .getByTestId('swarm-graph-node-coordinator')
      .querySelector('[data-member-role="coordinator"]')!
    expect(mentionsCoordAvatar.getAttribute('width')).toBe('24')
    expect(mentionsCoordAvatar.getAttribute('height')).toBe('24')

    const mentionsSoloAvatar = screen
      .getByTestId('swarm-graph-node-solo')
      .querySelector('[data-member-role="worker"]')!
    expect(mentionsSoloAvatar.getAttribute('width')).toBe('24')
    expect(mentionsSoloAvatar.getAttribute('height')).toBe('24')

    prefsStore.dispose()
  })

  it('zooms both Mentions and Hive canvases around the pointer on wheel, prevents page scroll, supports pinch, and clamps 0.5x-3x', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    const clientToSvg = (
      clientX: number,
      clientY: number,
      rect: { left: number; top: number; width: number; height: number },
      vb: [number, number, number, number],
    ): [number, number] => {
      const scale = Math.min(rect.width / vb[2], rect.height / vb[3])
      const offsetX = (rect.width - vb[2] * scale) / 2
      const offsetY = (rect.height - vb[3] * scale) / 2
      return [
        vb[0] + (clientX - rect.left - offsetX) / scale,
        vb[1] + (clientY - rect.top - offsetY) / scale,
      ]
    }

    const rect = {
      x: 100,
      y: 50,
      left: 100,
      top: 50,
      right: 500,
      bottom: 350,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    }

    const mentionsSvg = screen.getByLabelText('Swarm mention topology graph')
    vi.spyOn(mentionsSvg, 'getBoundingClientRect').mockReturnValue(rect)
    const initialMentionsVb = parseSvgViewBox(mentionsSvg)

    const pointer = { clientX: 380, clientY: 120 }
    const anchorBefore = clientToSvg(pointer.clientX, pointer.clientY, rect, initialMentionsVb)

    const zoomInEvent = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -120,
      ...pointer,
    })
    fireEvent(mentionsSvg, zoomInEvent)
    expect(zoomInEvent.defaultPrevented).toBe(true)

    const zoomedInVb = parseSvgViewBox(mentionsSvg)
    expect(zoomedInVb[2]).toBeLessThan(initialMentionsVb[2])
    expect(zoomedInVb[3] / zoomedInVb[2]).toBeCloseTo(
      initialMentionsVb[3] / initialMentionsVb[2],
      3,
    )
    const anchorAfter = clientToSvg(pointer.clientX, pointer.clientY, rect, zoomedInVb)
    expect(anchorAfter[0]).toBeCloseTo(anchorBefore[0], 0)
    expect(anchorAfter[1]).toBeCloseTo(anchorBefore[1], 0)

    const rapidA = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      ...pointer,
    })
    const rapidB = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      ...pointer,
    })
    act(() => {
      mentionsSvg.dispatchEvent(rapidA)
      mentionsSvg.dispatchEvent(rapidB)
    })
    const afterRapid = parseSvgViewBox(mentionsSvg)
    const expectedAfterTwo = zoomedInVb[2] / Math.exp(100 * 0.0018 * 2)
    expect(afterRapid[2]).toBeCloseTo(expectedAfterTwo, 0)
    const anchorAfterRapid = clientToSvg(pointer.clientX, pointer.clientY, rect, afterRapid)
    expect(anchorAfterRapid[0]).toBeCloseTo(anchorBefore[0], 0)
    expect(anchorAfterRapid[1]).toBeCloseTo(anchorBefore[1], 0)

    const pinchEvent = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -40,
      ctrlKey: true,
      ...pointer,
    })
    fireEvent(mentionsSvg, pinchEvent)
    expect(pinchEvent.defaultPrevented).toBe(true)
    const afterPinch = parseSvgViewBox(mentionsSvg)
    expect(afterPinch[2]).toBeLessThan(afterRapid[2])

    for (let i = 0; i < 20; i += 1) {
      const ev = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -200,
        ...pointer,
      })
      fireEvent(mentionsSvg, ev)
      expect(ev.defaultPrevented).toBe(true)
    }
    const maxZoomVb = parseSvgViewBox(mentionsSvg)
    expect(maxZoomVb[2]).toBeCloseTo(initialMentionsVb[2] / 3, 0)

    for (let i = 0; i < 40; i += 1) {
      const ev = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 200,
        ...pointer,
      })
      fireEvent(mentionsSvg, ev)
      expect(ev.defaultPrevented).toBe(true)
    }
    const minZoomVb = parseSvgViewBox(mentionsSvg)
    expect(minZoomVb[2]).toBeCloseTo(initialMentionsVb[2] * 2, 0)

    fireEvent.click(screen.getByTestId('swarm-graph-mode-hive'))
    const hiveSvg = screen.getByTestId('swarm-hive-canvas')
    vi.spyOn(hiveSvg, 'getBoundingClientRect').mockReturnValue(rect)
    const initialHiveVb = parseSvgViewBox(hiveSvg)

    const hiveZoomOut = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: 160,
      clientX: 250,
      clientY: 200,
    })
    fireEvent(hiveSvg, hiveZoomOut)
    expect(hiveZoomOut.defaultPrevented).toBe(true)
    expect(parseSvgViewBox(hiveSvg)[2]).toBeGreaterThan(initialHiveVb[2])

    prefsStore.dispose()
  })

  it('pans canvases on blank-space drag > 4px, keeps <= 4px Hive clicks working, and scales zoomed Mentions node drag', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    const mentionsSvg = screen.getByLabelText('Swarm mention topology graph')
    const initialMentionsVb = parseSvgViewBox(mentionsSvg)
    const rectW = initialMentionsVb[2]
    const rectH = initialMentionsVb[3]
    vi.spyOn(mentionsSvg, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: rectW,
      bottom: rectH,
      width: rectW,
      height: rectH,
      toJSON: () => ({}),
    })

    fireEvent.pointerDown(mentionsSvg, { button: 0, clientX: 50, clientY: 60, pointerId: 1 })
    fireEvent.pointerMove(mentionsSvg, { clientX: 90, clientY: 85, pointerId: 1 })
    expect(mentionsSvg).toHaveAttribute('data-panning', 'true')
    const pannedVb = parseSvgViewBox(mentionsSvg)
    expect(pannedVb[0]).toBeCloseTo(initialMentionsVb[0] - 40, 1)
    expect(pannedVb[1]).toBeCloseTo(initialMentionsVb[1] - 25, 1)
    fireEvent.pointerUp(mentionsSvg, { clientX: 90, clientY: 85, pointerId: 1 })
    expect(mentionsSvg).not.toHaveAttribute('data-panning')

    for (let i = 0; i < 6; i += 1) {
      fireEvent(
        mentionsSvg,
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY: -200,
          clientX: rectW / 2,
          clientY: rectH / 2,
        }),
      )
    }
    const zoomedVbBeforeDrag = parseSvgViewBox(mentionsSvg)
    const expectedZoomScale = Math.max(zoomedVbBeforeDrag[2] / rectW, zoomedVbBeforeDrag[3] / rectH)
    expect(expectedZoomScale).toBeLessThan(0.6)

    const apiNode = screen.getByTestId('swarm-graph-node-api')
    const apiRect = apiNode.querySelector('rect')!
    const apiXBefore = Number(apiRect.getAttribute('x'))
    const apiYBefore = Number(apiRect.getAttribute('y'))
    fireEvent.pointerDown(apiNode, { button: 0, clientX: 100, clientY: 100, pointerId: 2 })
    fireEvent.pointerMove(apiNode, { clientX: 160, clientY: 140, pointerId: 2 })
    expect(apiNode).toHaveAttribute('data-dragging', 'true')
    expect(mentionsSvg).not.toHaveAttribute('data-panning')
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(apiXBefore + 60 * expectedZoomScale, 0)
    expect(Number(apiRect.getAttribute('y'))).toBeCloseTo(apiYBefore + 40 * expectedZoomScale, 0)
    fireEvent.pointerUp(apiNode, { clientX: 160, clientY: 140, pointerId: 2 })

    Object.defineProperty(mentionsSvg, 'getScreenCTM', {
      configurable: true,
      value: () => ({
        inverse: () => ({ a: 0.4, b: 0, c: 0, d: 0.4, e: 0, f: 0 }),
      }),
    })
    const apiXBeforeCtm = Number(apiRect.getAttribute('x'))
    fireEvent.pointerDown(apiNode, { button: 0, clientX: 0, clientY: 0, pointerId: 3 })
    fireEvent.pointerMove(apiNode, { clientX: 50, clientY: 0, pointerId: 3 })
    expect(Number(apiRect.getAttribute('x'))).toBeCloseTo(apiXBeforeCtm + 20, 1)
    fireEvent.pointerUp(apiNode, { clientX: 50, clientY: 0, pointerId: 3 })

    fireEvent.click(screen.getByTestId('swarm-graph-mode-hive'))
    const hiveSvg = screen.getByTestId('swarm-hive-canvas')
    const initialHiveVb = parseSvgViewBox(hiveSvg)
    const coordHex = screen.getByTestId('swarm-hive-coordinator')

    fireEvent.pointerDown(coordHex, { button: 0, clientX: 10, clientY: 10, pointerId: 4 })
    fireEvent.pointerMove(coordHex, { clientX: 12, clientY: 12, pointerId: 4 })
    fireEvent.pointerUp(coordHex, { clientX: 12, clientY: 12, pointerId: 4 })
    fireEvent.click(coordHex)
    expect(coordHex).toHaveAttribute('aria-current', 'true')
    expect(parseSvgViewBox(hiveSvg)).toEqual(initialHiveVb)

    const workerMember = screen.getByTestId('swarm-hive-member-api')
    fireEvent.pointerDown(workerMember, { button: 0, clientX: 20, clientY: 20, pointerId: 5 })
    fireEvent.pointerMove(workerMember, { clientX: 60, clientY: 45, pointerId: 5 })
    fireEvent.pointerUp(workerMember, { clientX: 60, clientY: 45, pointerId: 5 })
    fireEvent.click(workerMember)
    expect(workerMember).not.toHaveAttribute('aria-current')
    expect(parseSvgViewBox(hiveSvg)[0]).toBeLessThan(initialHiveVb[0])

    prefsStore.dispose()
  })

  it('supports - / 100% / + zoom controls, double-click blank reset, ephemeral reset on mode/swarmId/Reset layout, and a11y', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    const initialPrefsJson = JSON.stringify(prefsStore.getSnapshot())

    const { container, rerender } = render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    const mentionsSvg = screen.getByLabelText('Swarm mention topology graph')
    const initialMentionsVb = parseSvgViewBox(mentionsSvg)
    const controls = screen.getByTestId('swarm-graph-zoom-controls')
    const zoomOutBtn = screen.getByTestId('swarm-graph-zoom-out')
    const zoomResetBtn = screen.getByTestId('swarm-graph-zoom-reset')
    const zoomInBtn = screen.getByTestId('swarm-graph-zoom-in')
    const resetLayoutBtn = screen.getByTestId('swarm-graph-reset-layout')

    expect(screen.getByRole('group', { name: 'Canvas zoom controls' })).toBe(controls)
    expect(zoomResetBtn).toHaveTextContent('100%')
    expect(zoomResetBtn).toHaveAccessibleName(/100%/)
    expect(zoomResetBtn).toBeDisabled()
    expect(zoomInBtn).toBeEnabled()
    expect(zoomOutBtn).toBeEnabled()
    expect(resetLayoutBtn).toBeDisabled()

    await user.click(zoomInBtn)
    expect(zoomResetBtn).toHaveTextContent('125%')
    expect(zoomResetBtn).toHaveAccessibleName(/125%/)
    expect(zoomResetBtn).toBeEnabled()
    expect(resetLayoutBtn).toBeEnabled()
    expect(parseSvgViewBox(mentionsSvg)[2]).toBeCloseTo(initialMentionsVb[2] / 1.25, 0)
    expect(JSON.stringify(prefsStore.getSnapshot())).toBe(initialPrefsJson)

    for (let i = 0; i < 6; i += 1) {
      await user.click(zoomInBtn)
    }
    expect(zoomResetBtn).toHaveTextContent('300%')
    expect(zoomInBtn).toBeDisabled()

    await user.click(zoomResetBtn)
    expect(zoomResetBtn).toHaveTextContent('100%')
    expect(zoomResetBtn).toBeDisabled()
    expect(resetLayoutBtn).toBeDisabled()
    expect(parseSvgViewBox(mentionsSvg)).toEqual(initialMentionsVb)

    for (let i = 0; i < 5; i += 1) {
      await user.click(zoomOutBtn)
    }
    expect(zoomResetBtn).toHaveTextContent('50%')
    expect(zoomOutBtn).toBeDisabled()

    await user.click(zoomResetBtn)
    expect(parseSvgViewBox(mentionsSvg)).toEqual(initialMentionsVb)

    fireEvent.pointerDown(mentionsSvg, { button: 0, clientX: 20, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(mentionsSvg, { clientX: 60, clientY: 50, pointerId: 1 })
    fireEvent.pointerUp(mentionsSvg, { clientX: 60, clientY: 50, pointerId: 1 })
    expect(zoomResetBtn).toHaveTextContent('100%')
    expect(zoomResetBtn).toBeEnabled()
    expect(resetLayoutBtn).toBeEnabled()

    const apiNode = screen.getByTestId('swarm-graph-node-api')
    fireEvent.dblClick(apiNode)
    expect(zoomResetBtn).toBeEnabled()
    expect(parseSvgViewBox(mentionsSvg)).not.toEqual(initialMentionsVb)

    fireEvent.dblClick(screen.getByTestId('swarm-graph-edge-coordinator-api'))
    expect(zoomResetBtn).toBeEnabled()

    const sectorPath = mentionsSvg.querySelector('[data-testid^="swarm-graph-sector-"] path')!
    expect(sectorPath.closest('[data-testid^="swarm-graph-sector-"]')).toHaveAttribute(
      'pointer-events',
      'none',
    )
    fireEvent.dblClick(sectorPath)
    expect(zoomResetBtn).toBeDisabled()
    expect(parseSvgViewBox(mentionsSvg)).toEqual(initialMentionsVb)

    await user.click(zoomInBtn)
    fireEvent.pointerDown(apiNode, { button: 0, clientX: 10, clientY: 10, pointerId: 2 })
    fireEvent.pointerMove(apiNode, { clientX: 50, clientY: 30, pointerId: 2 })
    fireEvent.pointerUp(apiNode, { clientX: 50, clientY: 30, pointerId: 2 })
    expect(resetLayoutBtn).toBeEnabled()
    await user.click(resetLayoutBtn)
    expect(zoomResetBtn).toBeDisabled()
    expect(resetLayoutBtn).toBeDisabled()
    expect(parseSvgViewBox(mentionsSvg)).toEqual(initialMentionsVb)

    await user.click(zoomInBtn)
    expect(zoomResetBtn).toHaveTextContent('125%')
    await user.click(screen.getByTestId('swarm-graph-mode-hive'))
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toHaveTextContent('100%')
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toBeDisabled()

    const hiveSvg = screen.getByTestId('swarm-hive-canvas')
    const initialHiveVb = parseSvgViewBox(hiveSvg)
    await user.click(screen.getByTestId('swarm-graph-zoom-in'))
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toHaveTextContent('125%')

    fireEvent.dblClick(screen.getByTestId('swarm-hive-coordinator'))
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toBeEnabled()

    fireEvent.dblClick(hiveSvg)
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toBeDisabled()
    expect(parseSvgViewBox(hiveSvg)).toEqual(initialHiveVb)

    await expectNoA11yViolations(container)

    await user.click(screen.getByTestId('swarm-graph-zoom-in'))
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toHaveTextContent('125%')

    rerender(
      <SwarmGraphPanel
        snapshot={{ ...base.snapshot, swarmId: 's-zoom-reset' }}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        prefsStore={prefsStore}
        t={createClientTranslator('zh')}
      />,
    )
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toHaveTextContent('100%')
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toBeDisabled()
    expect(screen.getByTestId('swarm-graph-zoom-in')).toHaveAccessibleName('放大')
    expect(screen.getByTestId('swarm-graph-zoom-out')).toHaveAccessibleName('缩小')

    await user.click(screen.getByTestId('swarm-graph-mode-mentions'))
    await expectNoA11yViolations(container)

    prefsStore.dispose()
  })

  it('omits root SVG title elements in Mentions and Hive views while preserving aria-label and node tooltips', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const { container } = render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        overview={base.overview}
        t={createClientTranslator('en')}
      />,
    )

    const mentionsSvg = screen.getByLabelText('Swarm mention topology graph')
    expect(mentionsSvg.querySelector(':scope > title')).toBeNull()
    expect(screen.getByTestId('swarm-graph-node-api').querySelector('title')?.textContent).toBe(
      '@api',
    )

    await user.click(screen.getByTestId('swarm-graph-mode-hive'))
    const hiveSvg = screen.getByLabelText('Swarm workstream hive honeycomb')
    expect(hiveSvg.querySelector(':scope > title')).toBeNull()
    await expectNoA11yViolations(container)
  })

  it('keeps 6 peers on one compact ring, staggers 7+ dual-ring peers inside sector bounds, sizes by per-ring demand, and avoids clipping', () => {
    const baseMember = SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!
    const makePeersSnapshot = (
      swarmId: string,
      peerNames: readonly string[],
      extraChannel?: { readonly count: number; readonly name: string },
    ): SwarmProjectionSnapshot => {
      const members = [
        {
          ...baseMember,
          name: 'coordinator',
          role: 'coordinator' as const,
          home_channel: 'main',
          channels: [],
        },
        ...peerNames.map((name, idx) => ({
          ...baseMember,
          name,
          role: 'worker' as const,
          home_channel:
            extraChannel !== undefined && idx >= peerNames.length - extraChannel.count
              ? extraChannel.name
              : 'main',
          channels:
            extraChannel !== undefined && idx >= peerNames.length - extraChannel.count
              ? [extraChannel.name]
              : [],
        })),
      ]
      return {
        swarmId,
        title: swarmId,
        head: 1,
        finished: false,
        counts: {
          members: members.length,
          live: members.length,
          waiting: members.length,
          working: 0,
          killed: 0,
        },
        channels:
          extraChannel !== undefined
            ? [
                {
                  name: 'main',
                  topic: 'Main',
                  created_by: 'system',
                  archived: false,
                  default: true,
                },
                {
                  name: extraChannel.name,
                  topic: 'Ops',
                  created_by: 'coordinator',
                  archived: false,
                  default: false,
                },
              ]
            : [],
        members,
      }
    }

    const nodePolar = (id: string) => {
      const rect = screen.getByTestId(`swarm-graph-node-${id}`).querySelector('rect')!
      const x = Number(rect.getAttribute('x'))
      const y = Number(rect.getAttribute('y'))
      const width = Number(rect.getAttribute('width'))
      const height = Number(rect.getAttribute('height'))
      const cx = x + width / 2
      const cy = y + height / 2
      return { x, y, width, height, cx, cy, r: Math.hypot(cx, cy), angle: Math.atan2(cy, cx) }
    }

    const angularDiff = (a: number, b: number) => {
      const raw = Math.abs(a - b) % (Math.PI * 2)
      return raw > Math.PI ? Math.PI * 2 - raw : raw
    }

    const sixNames = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
    const sixMessages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'p1',
        text: '@p4 cross',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: ['p4'],
      },
    ]

    const { rerender } = render(
      <SwarmGraphPanel
        snapshot={makePeersSnapshot('s-6', sixNames)}
        messages={sixMessages}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )

    const svg6 = screen.getByLabelText('Swarm mention topology graph')
    const vb6 = parseSvgViewBox(svg6)
    expect(vb6[2]).toBeLessThanOrEqual(560)
    expect(vb6[3]).toBeLessThanOrEqual(560)
    const radii6 = new Set(sixNames.map((id) => Math.round(nodePolar(id).r)))
    expect(radii6.size).toBe(1)

    for (const id of sixNames) {
      const pos = nodePolar(id)
      expect(pos.x).toBeGreaterThanOrEqual(vb6[0])
      expect(pos.x + pos.width).toBeLessThanOrEqual(vb6[0] + vb6[2])
      expect(pos.y).toBeGreaterThanOrEqual(vb6[1])
      expect(pos.y + pos.height).toBeLessThanOrEqual(vb6[1] + vb6[3])
    }

    const bowedPath = screen
      .getByTestId('swarm-graph-edge-p1-p4')
      .querySelector('path')!
      .getAttribute('d')!
    const qMatch =
      /^M\s+([-\d.]+)\s+([-\d.]+)\s+Q\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)$/u.exec(
        bowedPath.trim(),
      )!
    const sx = Number(qMatch[1])
    const sy = Number(qMatch[2])
    const qx = Number(qMatch[3])
    const qy = Number(qMatch[4])
    const ex = Number(qMatch[5])
    const ey = Number(qMatch[6])
    const apexX = 0.25 * sx + 0.5 * qx + 0.25 * ex
    const apexY = 0.25 * sy + 0.5 * qy + 0.25 * ey
    expect(apexX).toBeGreaterThanOrEqual(vb6[0] + 10)
    expect(apexX).toBeLessThanOrEqual(vb6[0] + vb6[2] - 10)
    expect(apexY).toBeGreaterThanOrEqual(vb6[1] + 10)
    expect(apexY).toBeLessThanOrEqual(vb6[1] + vb6[3] - 10)

    const eightNames = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8']
    rerender(
      <SwarmGraphPanel
        snapshot={makePeersSnapshot('s-8', eightNames)}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )

    const polars8 = eightNames.map(nodePolar)
    const inner8 = polars8.slice(0, 4)
    const outer8 = polars8.slice(4)
    expect(new Set(polars8.map((p) => Math.round(p.r))).size).toBe(2)
    expect(outer8[0]!.r - inner8[0]!.r).toBeGreaterThanOrEqual(80)
    for (const o of outer8) {
      for (const i of inner8) {
        expect(angularDiff(o.angle, i.angle)).toBeGreaterThan(0.5)
      }
    }

    const sevenNames = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']
    rerender(
      <SwarmGraphPanel
        snapshot={makePeersSnapshot('s-7', sevenNames)}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )
    const polars7 = sevenNames.map(nodePolar)
    const inner7 = polars7.slice(0, 4)
    const outer7 = polars7.slice(4)
    expect(new Set(polars7.map((p) => Math.round(p.r))).size).toBe(2)
    for (const o of outer7) {
      for (const i of inner7) {
        expect(angularDiff(o.angle, i.angle)).toBeGreaterThan(0.2)
      }
    }

    const fourteenLong = Array.from({ length: 14 }, (_, idx) => `worker-node-${String(idx + 1)}`)
    rerender(
      <SwarmGraphPanel
        snapshot={makePeersSnapshot('s-14', fourteenLong)}
        messages={[]}
        graph={{ nodes: [], edges: [] }}
        t={createClientTranslator('en')}
      />,
    )
    const vb14 = parseSvgViewBox(screen.getByLabelText('Swarm mention topology graph'))
    expect(vb14[2]).toBeLessThan(820)

    const multiOddNames = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'o1', 'o2']
    const multiEvenNames = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'o1', 'o2']
    for (const [swarmId, names, mainCount] of [
      ['s-multi-odd', multiOddNames, 7],
      ['s-multi-even', multiEvenNames, 8],
    ] as const) {
      rerender(
        <SwarmGraphPanel
          snapshot={makePeersSnapshot(swarmId, names, { count: 2, name: 'ops' })}
          messages={[]}
          graph={{ nodes: [], edges: [] }}
          t={createClientTranslator('en')}
        />,
      )
      const mainPath = screen
        .getByTestId('swarm-graph-sector-ch-main')
        .querySelector('path')!
        .getAttribute('d')!
      const sectorMatch =
        /^M\s+([-\d.]+)\s+([-\d.]+)\s+A\s+[-\d.]+\s+[-\d.]+\s+0\s+[01]\s+1\s+([-\d.]+)\s+([-\d.]+)/u.exec(
          mainPath.trim(),
        )!
      const startAngle = Math.atan2(Number(sectorMatch[2]), Number(sectorMatch[1]))
      let endAngle = Math.atan2(Number(sectorMatch[4]), Number(sectorMatch[3]))
      if (endAngle <= startAngle) endAngle += Math.PI * 2

      const mainPolars = names.slice(0, mainCount).map(nodePolar)
      const innerCount = Math.ceil(mainCount / 2)
      const innerSlice = mainPolars.slice(0, innerCount)
      const outerSlice = mainPolars.slice(innerCount)
      expect(outerSlice[0]!.r - innerSlice[0]!.r).toBeGreaterThanOrEqual(80)

      for (const p of mainPolars) {
        let a = p.angle
        while (a < startAngle - 1e-6) a += Math.PI * 2
        while (a >= startAngle + Math.PI * 2) a -= Math.PI * 2
        expect(a).toBeGreaterThan(startAngle)
        expect(a).toBeLessThan(endAngle)
      }
      for (const o of outerSlice) {
        for (const i of innerSlice) {
          expect(angularDiff(o.angle, i.angle)).toBeGreaterThan(0.15)
        }
      }
    }
  })

  it('renders unified 14x14 filled rounded transport icons with ToStart bar and optically centered PlayIcon', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const { container } = render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={base.messages}
        graph={base.graph}
        t={createClientTranslator('en')}
      />,
    )

    const assertFilled14Icon = (buttonName: string) => {
      const btn = screen.getByRole('button', { name: buttonName })
      const svg = btn.querySelector('svg')!
      expect(svg).toHaveAttribute('width', '14')
      expect(svg).toHaveAttribute('height', '14')
      expect(svg).toHaveAttribute('viewBox', '0 0 14 14')
      expect(svg).toHaveAttribute('aria-hidden', 'true')
      expect(svg.querySelector('[stroke]')).toBeNull()
      return svg
    }

    const toStartSvg = assertFilled14Icon('Jump to start')
    const barRect = toStartSvg.querySelector('rect')!
    expect(barRect).not.toBeNull()
    expect(Number(barRect.getAttribute('x'))).toBeLessThan(4)
    expect(Number(barRect.getAttribute('height'))).toBeGreaterThanOrEqual(7)
    expect(Number(barRect.getAttribute('rx'))).toBeGreaterThan(0)
    expect(toStartSvg.querySelector('path')).not.toBeNull()

    const prevSvg = assertFilled14Icon('Previous step')
    expect(prevSvg.querySelector('path')).not.toBeNull()

    const nextSvg = assertFilled14Icon('Next step')
    expect(nextSvg.querySelector('path')).not.toBeNull()

    const playSvg = assertFilled14Icon('Play replay')
    const playPath = playSvg.querySelector('path')!.getAttribute('d')!
    const playStartX = Number(/^M\s*([-\d.]+)/u.exec(playPath.trim())![1])
    expect(playStartX).toBeGreaterThanOrEqual(4)

    await user.click(screen.getByRole('button', { name: 'Play replay' }))
    const pauseSvg = assertFilled14Icon('Pause replay')
    const pauseBars = pauseSvg.querySelectorAll('rect')
    expect(pauseBars).toHaveLength(2)
    expect(Number(pauseBars[0]!.getAttribute('rx'))).toBeGreaterThan(0)
    expect(Number(pauseBars[1]!.getAttribute('rx'))).toBeGreaterThan(0)

    await expectNoA11yViolations(container)
  })

  it('marks stopping and unconfirmed manual holds as blocked in derived Overview and Hive views', async () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const t = createClientTranslator('en')
    const snapshot: SwarmProjectionSnapshot = {
      ...base.snapshot,
      finished: false,
      members: base.snapshot.members.map((member) => {
        if (member.name === 'api') {
          return {
            ...member,
            finished: false,
            paused: false,
            pauseState: 'stopping' as const,
            state: 'waiting' as const,
            channels: [],
            home_channel: 'main',
          }
        }
        if (member.name === 'web') {
          return {
            ...member,
            finished: false,
            paused: false,
            pauseState: 'unconfirmed' as const,
            state: 'waiting' as const,
            channels: [],
            home_channel: 'main',
          }
        }
        return member
      }),
    }
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'hive' })
    const syncState = createStaticBoardSyncState({
      snapshot,
      messages: [],
      graph: base.graph,
      overview: null,
    })

    const user = userEvent.setup()
    render(
      <SwarmBoardTab syncState={syncState} t={t} prefsStore={prefsStore} initialTab="overview" />,
    )
    const workstreams = screen.getByRole('region', { name: 'Workstreams' })
    const apiCard = within(workstreams).getByText('@api').closest('article')!
    const webCard = within(workstreams).getByText('@web').closest('article')!
    expect(apiCard.querySelector('[data-state]')).toHaveAttribute('data-state', 'blocked')
    expect(webCard.querySelector('[data-state]')).toHaveAttribute('data-state', 'blocked')
    expect(apiCard).toHaveTextContent(/stopping/i)
    expect(webCard).toHaveTextContent(/unconfirmed/i)

    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    expect(await screen.findByTestId('swarm-hive-hex-hex-api')).toHaveAttribute(
      'data-state',
      'blocked',
    )
    expect(screen.getByTestId('swarm-hive-hex-hex-web')).toHaveAttribute('data-state', 'blocked')

    await user.click(screen.getByRole('button', { name: 'Mentions' }))
    const apiNode = await screen.findByTestId('swarm-graph-node-api')
    const webNode = screen.getByTestId('swarm-graph-node-web')
    expect(apiNode).toHaveAttribute('aria-label', expect.stringMatching(/stopping/i))
    expect(webNode).toHaveAttribute('aria-label', expect.stringMatching(/unconfirmed/i))
    expect(apiNode.querySelector('circle')?.getAttribute('class')).toMatch(/nodeDotPaused/)
    expect(webNode.querySelector('circle')?.getAttribute('class')).toMatch(/nodeDotPaused/)
  })

  it('aligns Hive tiles, round-isolated replay, Mentions stopped dots, and lagging Narrator reconciliation', async () => {
    const user = userEvent.setup()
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
        text: '[done] Cancelled.',
        time: '2026-12-19T12:38:06.000Z',
        channel: 'main',
        mentions: [],
      },
    ]
    const cancelledSnapshot: SwarmProjectionSnapshot = {
      ...base.snapshot,
      swarmId: 's-hive-round2-cancelled',
      head: 45,
      round_start_seq: 22,
      finished: true,
      counts: { members: 4, live: 4, waiting: 1, working: 0, killed: 0 },
      members,
    }
    const prefsStore = createUiPreferencesStore({ storage: createMemoryStorageAdapter() })
    prefsStore.setGraphPrefs({ viewMode: 'hive' })

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: cancelledSnapshot,
          messages: round2Messages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="graph"
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-hive-coordinator')).toHaveTextContent('0 of 3 done')
    for (const id of ['finisher', 'stage-maker', 'verifier']) {
      const tile = screen.getByTestId(`swarm-hive-hex-hex-${id}`)
      expect(tile).toHaveAttribute('data-state', 'stopped')
      expect(tile).toHaveTextContent('0/1')
    }

    await user.click(screen.getByRole('button', { name: 'Previous step' }))
    await user.click(screen.getByRole('button', { name: 'Previous step' }))
    expect(screen.getByTestId('swarm-hive-hex-hex-finisher')).toHaveAttribute(
      'data-state',
      'queued',
    )
    expect(screen.getByTestId('swarm-hive-hex-hex-verifier')).toHaveAttribute(
      'data-state',
      'queued',
    )
    await user.click(screen.getByRole('button', { name: 'Previous step' }))
    expect(screen.getByTestId('swarm-hive-hex-hex-finisher')).toHaveAttribute('data-state', 'done')
    expect(screen.getByTestId('swarm-hive-hex-hex-stage-maker')).toHaveAttribute(
      'data-state',
      'done',
    )
    expect(screen.getByTestId('swarm-hive-hex-hex-verifier')).toHaveAttribute('data-state', 'done')

    await user.click(screen.getByTestId('swarm-graph-live'))
    await user.click(screen.getByRole('button', { name: 'Mentions' }))
    const verifierNode = await screen.findByTestId('swarm-graph-node-verifier')
    expect(verifierNode).toHaveAttribute('aria-label', expect.stringMatching(/stopped/i))
    expect(verifierNode.querySelector('circle')?.getAttribute('class')).toMatch(/nodeDotKilled/)

    await user.click(screen.getByRole('button', { name: 'Hive' }))
    const { round_start_seq: _omitted, ...snapshotWithoutRoundStart } = cancelledSnapshot
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: {
            ...snapshotWithoutRoundStart,
            swarmId: 's-hive-round1-done',
            head: 21,
            finished: true,
          },
          messages: round2Messages.slice(0, 3),
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="graph"
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-hive-coordinator')).toHaveTextContent('3 of 3 done')
    for (const id of ['finisher', 'stage-maker', 'verifier']) {
      const tile = screen.getByTestId(`swarm-hive-hex-hex-${id}`)
      expect(tile).toHaveAttribute('data-state', 'done')
      expect(tile).toHaveTextContent('1/1')
    }

    const laggingMessages: readonly DecoratedBoardMessage[] = [
      ...round2Messages.slice(0, 4),
      {
        seq: 30,
        agent: 'stage-maker',
        text: '@coordinator [done] Round 2 stage finished.',
        time: '2026-12-19T12:15:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
      ...round2Messages.slice(4),
    ]
    const priorRoundOverview = {
      ...base.overview!,
      as_of_seq: 21,
      phase: { label: 'Done', index: 2, total: 2 },
      workstreams: [
        {
          id: 'ws-finisher',
          state: 'done' as const,
          owners: ['finisher'],
          progress: { done: 3, total: 3 },
          short: { title: 'Finisher', line: 'Round 1 done' },
          refs: ['#18'],
        },
        {
          id: 'ws-stage',
          state: 'active' as const,
          owners: ['stage-maker'],
          short: { title: 'Stage', line: 'Building Round 2' },
          refs: ['#30'],
        },
        {
          id: 'ws-verifier',
          state: 'queued' as const,
          owners: ['verifier'],
          short: { title: 'Verifier', line: 'Checking' },
          refs: ['#40'],
        },
      ],
    }
    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: cancelledSnapshot,
          messages: laggingMessages,
          graph: { nodes: [], edges: [] },
          overview: { status: 'ready', view: priorRoundOverview },
        })}
        initialTab="graph"
        prefsStore={prefsStore}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-hive-hex-ws-finisher')).toHaveAttribute(
      'data-state',
      'stopped',
    )
    expect(screen.getByTestId('swarm-hive-hex-ws-finisher')).toHaveTextContent('0/1')
    expect(screen.getByTestId('swarm-hive-hex-ws-stage')).toHaveAttribute('data-state', 'done')
    expect(screen.getByTestId('swarm-hive-hex-ws-verifier')).toHaveAttribute(
      'data-state',
      'stopped',
    )
    prefsStore.dispose()
  })
})
