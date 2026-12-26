import type { CSSProperties } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MemberAvatar,
  MemberAvatarSvg,
  MemberIdentityTag,
  SlotErrorBoundary,
  SwarmCommandPill,
  SwarmLegacyWakeBubble,
  SwarmSessionSection,
  SwarmStatusBar,
  SwarmTurnTriggerView,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin } from './helpers/client-slot-harness.ts'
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
    expect(screen.getByRole('alert')).toHaveTextContent('Localized fallback')

    rerender(
      <SlotErrorBoundary fallback={(err) => <span role="alert">{err.message}</span>}>
        <BrokenWidget />
      </SlotErrorBoundary>,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('boom')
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

    const statusBar = screen.getByRole('region', { name: /\(Running\)/ })
    const apiChipBar = within(statusBar).getByText('@api').closest('[data-state]')
    const webChipBar = within(statusBar).getByText('@web').closest('[data-state]')
    expect(apiChipBar).toHaveAttribute('data-state', 'done')
    expect(webChipBar).toHaveAttribute('data-state', 'paused')
    expect(apiChipBar).toHaveTextContent('done')
    expect(webChipBar).toHaveTextContent('paused')

    const section = screen.getByRole('region', { name: 'Swarm' })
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

  it('surfaces stopping and unconfirmed manual holds as attention states in SwarmSessionSection and SwarmStatusBar', () => {
    const base = SWARM_SCENARIO_FIXTURES.default.snapshot
    const t = createClientTranslator('en')
    const stoppingSnap = {
      ...base,
      finished: false,
      members: base.members.map((member) =>
        member.name === 'web'
          ? {
              ...member,
              finished: false,
              paused: false,
              pauseState: 'stopping' as const,
              state: 'waiting' as const,
            }
          : member,
      ),
    }
    const { rerender } = render(
      <div>
        <SwarmStatusBar snapshot={stoppingSnap} t={t} onOpenBoard={vi.fn()} />
        <SwarmSessionSection snapshot={stoppingSnap} t={t} />
      </div>,
    )
    expect(
      within(screen.getByRole('region', { name: /\(Running\)/ }))
        .getByText('@web')
        .closest('[data-state]'),
    ).toHaveAttribute('data-state', 'stopping')
    expect(
      within(screen.getByRole('region', { name: 'Swarm' })).getByText('stopping'),
    ).toBeInTheDocument()

    const unconfirmedSnap = {
      ...stoppingSnap,
      members: stoppingSnap.members.map((member) =>
        member.name === 'web' ? { ...member, pauseState: 'unconfirmed' as const } : member,
      ),
    }
    rerender(
      <div>
        <SwarmStatusBar snapshot={unconfirmedSnap} t={t} onOpenBoard={vi.fn()} />
        <SwarmSessionSection snapshot={unconfirmedSnap} t={t} />
      </div>,
    )
    expect(
      within(screen.getByRole('region', { name: /\(Running\)/ }))
        .getByText('@web')
        .closest('[data-state]'),
    ).toHaveAttribute('data-state', 'unconfirmed')
    expect(
      within(screen.getByRole('region', { name: 'Swarm' })).getByText('stop unconfirmed'),
    ).toBeInTheDocument()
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

    const { container } = render(
      <span>
        <SwarmLegacyWakeBubble raw={raw} interactive t={createClientTranslator('en')} />
      </span>,
    )

    const toggle = screen.getByRole('button', { expanded: false })
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const parsed = document.getElementById(toggle.getAttribute('aria-controls') ?? '')
    expect(parsed).not.toBeNull()
    expect(within(parsed!).getByText('Heading')).toBeInTheDocument()
    const card = container.firstElementChild!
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
      return <span>{label}</span>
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

    expect(screen.getByRole('alert')).toHaveTextContent('Failed')
    shouldThrow = false
    await user.click(screen.getByRole('button', { name: 'Retry now' }))
    expect(onReset).toHaveBeenCalledTimes(1)
    expect(screen.getByText('ok-a')).toBeInTheDocument()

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
    expect(screen.getByRole('alert')).toBeInTheDocument()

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
    expect(screen.getByText('ok-b')).toBeInTheDocument()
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
    const section = screen.getByRole('region', { name: 'Swarm' })
    await user.click(within(section).getByRole('button', { expanded: false }))
    await expectNoA11yViolations(container)
  })

  it('extracts leading tags while preserving @mentions, supports compact notices, rejects casual [board] prose, and styles system dot', async () => {
    const user = userEvent.setup()
    const t = createClientTranslator('en')
    const multiEnvelope = [
      '[board] 2 messages from greet, verifier (#3–#4)',
      '(wake mode: mentions)',
      'trigger: #4',
      'You still get every message since your cursor; nothing is lost.',
      '',
      '**#3 @greet**: @coordinator [done] greet.mjs created.',
      'Command: `node -e "greet()"`',
      '',
      '**#4 @verifier** [#review]: [checkpoint] all assertions green',
      '',
      '**#5 @system**: Normal note with [done] later',
      '',
      'Cursor: you have read up to #2. Use read_board{since:2} to page, then swarm_wait{since:<last seq you read>} when you are done.',
    ].join('\n')

    render(
      <div>
        <SwarmTurnTriggerView
          node={{
            data: {
              time: 1796894500000,
              content: [{ type: 'text', text: multiEnvelope }],
              source: { kind: 'agy-swarm/board-wake' },
            },
          }}
          t={t}
        />
        <SwarmTurnTriggerView
          node={{
            data: {
              time: 1796894500000,
              content: [{ type: 'text', text: '[board] #2 @echo: [done] verified pass' }],
              source: { kind: 'agy-swarm/board-wake' },
            },
          }}
          t={t}
        />
        <SwarmLegacyWakeBubble raw="[board] hello team, quick note" interactive t={t} />
      </div>,
    )

    const multiToggle = screen.getByRole('button', {
      name: /3 updates · @greet, @verifier, @system \(#3–#5\)/,
    })
    expect(multiToggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(multiToggle)
    expect(multiToggle).toHaveAttribute('aria-expanded', 'true')
    const panel = document.getElementById(multiToggle.getAttribute('aria-controls') ?? '')!
    expect(panel).toHaveTextContent('@coordinator greet.mjs created.')
    expect(within(panel).getByText('#review')).toBeInTheDocument()
    expect(panel).toHaveTextContent('Normal note with [done] later')

    const greetMeta = within(panel).getByText('@greet').parentElement!
    const verifierMeta = within(panel).getByText('@verifier').parentElement!
    const systemMeta = within(panel).getByText('@system').parentElement!
    expect(greetMeta).toHaveTextContent('[done]')
    expect(verifierMeta).toHaveTextContent('[checkpoint]')
    expect(systemMeta).not.toHaveTextContent('[done]')
    const systemDot = systemMeta.firstElementChild!
    expect(systemDot).toHaveStyle({ backgroundColor: 'rgb(217, 119, 6)' })

    expect(
      screen.getByRole('button', { name: /#2 @echo: \[done\] verified pass/ }),
    ).toBeInTheDocument()
    const casual = screen.getByText('[board] hello team, quick note')
    expect(casual.tagName).toBe('SPAN')
    expect(casual.closest('button')).toBeNull()
    expect(casual.closest('[data-surface]')).toBeNull()

    const harness = applyClientPlugin()
    try {
      const wakeRule = harness.registeredUserTextRules.find((r) => r.id === 'agy-swarm-board-wake')!
      expect(
        wakeRule.match('[board] hello team, quick note', 0, { read: () => undefined }),
      ).toBeUndefined()
    } finally {
      harness.disposeEffects()
    }
  })

  it('scales MemberAvatar color bar height proportionally, defaults MemberIdentityTag to 20px, and composes avatar/tag token classes', () => {
    const { container } = render(
      <div style={{ '--swarm-avatar-cutout': 'rgb(18, 22, 30)' } as CSSProperties}>
        <MemberAvatar memberRole="worker" name="api" size={12} />
        <MemberAvatar memberRole="worker" name="api" size={16} />
        <MemberAvatar memberRole="worker" name="api" size={22} />
        <MemberAvatar memberRole="worker" name="api" size={24} />
        <MemberIdentityTag memberRole="verifier" name="verifier" />
        <svg>
          <MemberAvatarSvg memberRole="coordinator" name="coordinator" x={0} y={0} size={24} />
        </svg>
      </div>,
    )

    const avatars = Array.from(container.querySelectorAll('[data-member-role="worker"]'))
    expect(avatars).toHaveLength(4)
    expect(avatars[0]).toHaveStyle({ '--avatar-tag-h': '10px' })
    expect(avatars[1]).toHaveStyle({ '--avatar-tag-h': '10px' })
    expect(avatars[2]).toHaveStyle({ '--avatar-tag-h': '14px' })
    expect(avatars[3]).toHaveStyle({ '--avatar-tag-h': '16px' })
    for (const avatar of avatars) {
      expect(avatar.className).toMatch(/swarmTokens/)
      expect(avatar.className).toMatch(/inlineRow/)
      expect(avatar.className).toMatch(/wrap/)
      expect(avatar.querySelector('span')?.className).toMatch(/tagBar/)
    }

    const tagLabel = screen.getByText('@verifier')
    const tagWrapper = tagLabel.parentElement
    const tagAvatar = tagLabel.previousElementSibling
    expect(tagAvatar).toHaveAttribute('data-member-role', 'verifier')
    expect(tagAvatar).toHaveStyle({ '--avatar-tag-h': '13px' })
    expect(tagWrapper?.className).toMatch(/swarmTokens/)
    expect(tagWrapper?.className).toMatch(/pill/)
    expect(tagWrapper?.className).toMatch(/identityTag/)
    expect(tagWrapper?.getAttribute('style') ?? '').toContain('--bee-accent')
    const tagSvg = tagAvatar?.querySelector('svg')
    expect(tagSvg).toHaveAttribute('width', '20')
    expect(tagSvg).toHaveAttribute('height', '20')

    const svgAvatar = container.querySelector('svg[data-member-role="coordinator"]')
    expect(svgAvatar).not.toBeNull()
    expect(svgAvatar?.getAttribute('class') ?? '').toMatch(/swarmTokens/)
    expect(svgAvatar?.getAttribute('style') ?? '').not.toContain('--bee-cutout')
    expect(svgAvatar?.getAttribute('style') ?? '').not.toContain('--swarm-avatar-cutout')
  })
})
