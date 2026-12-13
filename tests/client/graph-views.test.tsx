import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
})
