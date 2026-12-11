import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryStorageAdapter, createUiPreferencesStore } from '@client/prefs'
import { createStaticBoardSyncState } from '@client/sync'
import { SwarmBoardTab, SwarmGraphPanel } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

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
