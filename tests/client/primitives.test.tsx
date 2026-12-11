import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SlotErrorBoundary,
  SwarmCommandPill,
  SwarmLegacyWakeBubble,
  SwarmSessionSection,
  SwarmStatusBar,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

function BrokenWidget(): never {
  throw new Error('boom')
}

describe('shared primitives and unified roster state', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('isolates render failures inside SlotErrorBoundary and supports custom fallback', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const onError = vi.fn()

    const { rerender } = render(
      <SlotErrorBoundary fallbackText="Localized fallback" onError={onError}>
        <BrokenWidget />
      </SlotErrorBoundary>,
    )

    expect(onError).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('swarm-slot-error-fallback')).toHaveTextContent('Localized fallback')

    rerender(
      <SlotErrorBoundary fallback={(err) => <span data-testid="custom-fb">{err.message}</span>}>
        <BrokenWidget />
      </SlotErrorBoundary>,
    )
    expect(screen.getByTestId('custom-fb')).toHaveTextContent('boom')
  })

  it('syncs data-state attribute with finished/paused state across SwarmStatusBar and SwarmSessionSection', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default.snapshot
    const snapshot = {
      ...base,
      finished: false,
      members: base.members.map((member) => {
        if (member.name === 'api') {
          return { ...member, finished: true, paused: false, state: 'waiting' as const }
        }
        if (member.name === 'web') {
          return { ...member, finished: false, paused: true, state: 'waiting' as const }
        }
        return member
      }),
    }

    const t = createClientTranslator('en')
    render(
      <div>
        <SwarmStatusBar snapshot={snapshot} t={t} onOpenBoard={vi.fn()} />
        <SwarmSessionSection snapshot={snapshot} t={t} />
      </div>,
    )

    const statusBar = screen.getByTestId('swarm-status-bar')
    const apiChipBar = within(statusBar).getByText('@api').closest('[data-state]')
    const webChipBar = within(statusBar).getByText('@web').closest('[data-state]')
    expect(apiChipBar).toHaveAttribute('data-state', 'done')
    expect(webChipBar).toHaveAttribute('data-state', 'paused')
    expect(apiChipBar).toHaveTextContent('done')
    expect(webChipBar).toHaveTextContent('paused')

    const section = screen.getByTestId('swarm-session-section')
    await user.click(within(section).getByRole('button', { expanded: false }))
    expect(within(section).getByText('@api').closest('[data-state]')).toHaveAttribute(
      'data-state',
      'done',
    )
    expect(within(section).getByText('@web').closest('[data-state]')).toHaveAttribute(
      'data-state',
      'paused',
    )
  })

  it('keeps expanded SwarmLegacyWakeBubble strictly phrasing-only with zero block elements', async () => {
    const user = userEvent.setup()
    const raw = [
      '[board] 1 message from greet (#3)',
      '(wake mode: mentions)',
      'trigger: #3',
      'You still get every message since your cursor; nothing is lost.',
      '',
      '**#3 @greet**: # Heading\n\n- bullet one\n\n```\ncode line\n```',
      '',
      'Cursor: you have read up to #2. Use read_board{since:2} to page, then swarm_wait{since:<last seq you read>} when you are done.',
    ].join('\n')

    render(
      <span>
        <SwarmLegacyWakeBubble raw={raw} interactive t={createClientTranslator('en')} />
      </span>,
    )

    const card = screen.getByTestId('swarm-legacy-wake-card')
    await user.click(within(card).getByRole('button', { expanded: false }))
    expect(within(card).getByTestId('swarm-legacy-wake-parsed')).toBeInTheDocument()
    expect(card.querySelector('div, p, pre, ul, ol, li, h5, section')).toBeNull()
  })

  it('supports manual retry and resetKeys auto-recovery on SlotErrorBoundary', async () => {
    const user = userEvent.setup()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const onReset = vi.fn()
    let shouldThrow = true

    function FlakyChild({ label }: { readonly label: string }) {
      if (shouldThrow) {
        throw new Error('transient crash')
      }
      return <span data-testid="recovered-child">{label}</span>
    }

    const { rerender } = render(
      <SlotErrorBoundary
        resetKeys={['session-a']}
        fallbackText="Failed"
        retryLabel="Retry now"
        onReset={onReset}
      >
        <FlakyChild label="ok-a" />
      </SlotErrorBoundary>,
    )

    expect(screen.getByTestId('swarm-slot-error-fallback')).toHaveTextContent('Failed')
    shouldThrow = false
    await user.click(screen.getByTestId('swarm-slot-error-retry'))
    expect(onReset).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('recovered-child')).toHaveTextContent('ok-a')

    shouldThrow = true
    rerender(
      <SlotErrorBoundary
        resetKeys={['session-a', 'crash']}
        fallbackText="Failed"
        retryLabel="Retry now"
        onReset={onReset}
      >
        <FlakyChild label="crash-again" />
      </SlotErrorBoundary>,
    )
    expect(screen.getByTestId('swarm-slot-error-fallback')).toBeInTheDocument()

    shouldThrow = false
    rerender(
      <SlotErrorBoundary
        resetKeys={['session-b', 'ok']}
        fallbackText="Failed"
        retryLabel="Retry now"
        onReset={onReset}
      >
        <FlakyChild label="ok-b" />
      </SlotErrorBoundary>,
    )
    expect(screen.getByTestId('recovered-child')).toHaveTextContent('ok-b')
  })

  it('passes axe-core A11y checks across shared primitives and card states', async () => {
    const user = userEvent.setup()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const t = createClientTranslator('en')
    const wakeEnvelope = [
      '[board] 1 message from api (#1)',
      '(wake mode: mentions)',
      'trigger: #1',
      'You still get every message since your cursor; nothing is lost.',
      '',
      '**#1 @api**: Schema ready',
      '',
      'Cursor: you have read up to #0. Use read_board{since:0} to page, then swarm_wait{since:<last seq you read>} when you are done.',
    ].join('\n')
    const activeSnapshot = {
      ...SWARM_SCENARIO_FIXTURES.default.snapshot,
      finished: false,
    }

    const { container } = render(
      <main>
        <SwarmCommandPill raw="/agy-swarm build" interactive t={t} onOpenBoard={vi.fn()} />
        <SwarmLegacyWakeBubble raw={wakeEnvelope} interactive t={t} onOpenBoard={vi.fn()} />
        <SwarmStatusBar snapshot={activeSnapshot} t={t} onOpenBoard={vi.fn()} />
        <SwarmSessionSection
          snapshot={activeSnapshot}
          t={t}
          onOpenBoard={vi.fn()}
          onOpenWorkerChat={vi.fn()}
        />
        <SlotErrorBoundary fallbackText="Failed" retryLabel="Retry">
          <BrokenWidget />
        </SlotErrorBoundary>
      </main>,
    )

    await expectNoA11yViolations(container)
    const section = screen.getByTestId('swarm-session-section')
    await user.click(within(section).getByRole('button', { expanded: false }))
    await expectNoA11yViolations(container)
  })
})
