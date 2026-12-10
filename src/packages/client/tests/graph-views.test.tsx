import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '#client/prefs'
import {
  SWARM_SCENARIO_FIXTURES,
  SwarmBoardTab,
  SwarmGraphPanel,
  createClientTranslator,
  createStaticBoardSyncState,
  graphReplayReducer,
} from '#client/testing'
import { expectNoA11yViolations } from './a11y-helper.ts'

describe('SwarmGraphPanel decomposed canvas, accessibility, and persistence', () => {
  afterEach(() => {
    cleanup()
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

  it('executes graphReplayReducer state transitions and passes axe-core A11y checks', async () => {
    const startState = {
      playback: { kind: 'live' as const },
      selection: { kind: 'none' as const },
    }
    const atStart = graphReplayReducer(startState, { type: 'toStart' })
    expect(atStart.playback).toEqual({ kind: 'scrub', cursor: 0, playing: false })

    const playing = graphReplayReducer(atStart, { type: 'togglePlay', totalPosts: 2 })
    expect(playing.playback).toEqual({ kind: 'scrub', cursor: 0, playing: true })

    const advanced = graphReplayReducer(playing, { type: 'tickAdvance', totalPosts: 2 })
    expect(advanced.playback).toEqual({ kind: 'scrub', cursor: 1, playing: true })

    const completed = graphReplayReducer(advanced, { type: 'tickAdvance', totalPosts: 2 })
    expect(completed.playback).toEqual({ kind: 'live' })

    const steppedBack = graphReplayReducer(completed, { type: 'prevStep', totalPosts: 2 })
    expect(steppedBack.playback).toEqual({ kind: 'scrub', cursor: 1, playing: false })

    const selectedNode = graphReplayReducer(steppedBack, { type: 'toggleNode', nodeId: 'api' })
    expect(selectedNode.selection).toEqual({ kind: 'node', nodeId: 'api' })
    expect(
      graphReplayReducer(selectedNode, { type: 'toggleNode', nodeId: 'api' }).selection,
    ).toEqual({ kind: 'none' })

    const edge = { from: 'coordinator', to: 'api', kind: 'mention' as const }
    const selectedEdge = graphReplayReducer(selectedNode, { type: 'toggleEdge', edge })
    expect(selectedEdge.selection).toEqual({ kind: 'edge', edge })
    expect(graphReplayReducer(selectedEdge, { type: 'toggleEdge', edge }).selection).toEqual({
      kind: 'none',
    })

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
