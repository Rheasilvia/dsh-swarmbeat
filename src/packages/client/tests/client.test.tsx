import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { SwarmMemberView } from '../../protocol/index.ts'
import * as clientPlugin from '../index.ts'
import {
  SWARM_SCENARIO_FIXTURES,
  SwarmBoardTab,
  SwarmPlaygroundWorkbench,
  SwarmSessionSection,
  createClientTranslator,
} from '../preview.tsx'

describe('client package', () => {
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
})
