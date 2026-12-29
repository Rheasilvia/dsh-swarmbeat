import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmMemberView } from '@shared'
import { createStaticBoardSyncState } from '@client/sync'
import {
  resolveMemberSessionId,
  SwarmBoardTab,
  type SessionTokenUsageSnapshot,
  type TokenUsageBuckets,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

function buckets(
  uncachedInputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  outputTokens: number,
): TokenUsageBuckets {
  return {
    uncachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
  }
}

const USAGE_TRIGGER_NAME = /tokens ·|Token usage unavailable|暂无 token 用量/u

function getOverallOverviewCard(): HTMLElement {
  const card = screen.getByRole('heading', { level: 3 }).closest('article')
  if (card === null) throw new Error('Expected overview hero article')
  return card
}

function getUsageTrigger(scope: HTMLElement): HTMLElement {
  return within(scope).getByRole('button', { name: USAGE_TRIGGER_NAME })
}

function queryUsageTrigger(scope: HTMLElement): HTMLElement | null {
  return within(scope).queryByRole('button', { name: USAGE_TRIGGER_NAME })
}

describe('SwarmBoardTab Overview token usage and cache hit rate', () => {
  afterEach(() => {
    cleanup()
  })

  it('reports overview active state transitions and omits usage rows when sessionUsage is undefined', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const onOverviewActiveChange = vi.fn<(active: boolean) => void>()

    const { unmount } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
        })}
        initialTab="board"
        t={createClientTranslator('en')}
        onOverviewActiveChange={onOverviewActiveChange}
      />,
    )

    expect(onOverviewActiveChange).toHaveBeenLastCalledWith(false)

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(onOverviewActiveChange).toHaveBeenLastCalledWith(true)
    expect(screen.queryByRole('button', { name: USAGE_TRIGGER_NAME })).toBeNull()
    expect(screen.queryByRole('status', { name: 'Loading token usage…' })).toBeNull()

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    expect(onOverviewActiveChange).toHaveBeenLastCalledWith(false)

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(onOverviewActiveChange).toHaveBeenLastCalledWith(true)

    unmount()
    expect(onOverviewActiveChange).toHaveBeenLastCalledWith(false)
  })

  it('renders Overall and matched Workstream token usage and cache hit rate in EN and ZH', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = base.snapshot.members[0]!
    const members: readonly SwarmMemberView[] = [
      {
        ...baseMember,
        name: 'coordinator',
        role: 'coordinator',
        conversation_id: 'conv-coord',
        dsh_session_id: 'sess-coord',
      },
      {
        ...baseMember,
        name: 'api',
        role: 'worker',
        conversation_id: 'conv-api',
        dsh_session_id: 'sess-api',
      },
      {
        ...baseMember,
        name: 'web',
        role: 'worker',
        conversation_id: 'conv-web',
        dsh_session_id: 'sess-web',
      },
    ]
    const sessionUsage: SessionTokenUsageSnapshot = {
      available: true,
      entries: {
        'sess-coord': { status: 'ready', usage: buckets(100, 400, 0, 17) },
        'sess-api': { status: 'ready', usage: buckets(1_000, 9_000, 200, 2_040) },
        'sess-web': { status: 'cached', usage: buckets(100_000, 400_000, 0, 17_000) },
      },
    }

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              workstreams: [
                {
                  id: 'ws-api',
                  state: 'done',
                  owners: ['api'],
                  short: { title: 'Backend API', line: 'Endpoints ready' },
                  refs: ['#3'],
                },
                {
                  id: 'ws-web',
                  state: 'done',
                  owners: ['web'],
                  short: { title: 'Web UI', line: 'Board shipped' },
                  refs: ['#4'],
                },
              ],
            },
          },
        })}
        initialTab="overview"
        sessionUsage={sessionUsage}
        t={createClientTranslator('en')}
      />,
    )

    expect(getUsageTrigger(getOverallOverviewCard())).toHaveTextContent('530K tokens · 80% cache')

    const workstreams = screen.getByRole('region', { name: 'Workstreams' })
    const apiCard = within(workstreams).getByText('Backend API').closest('article')!
    expect(getUsageTrigger(apiCard)).toHaveTextContent('12.2K tokens · 88% cache')
    const webCard = within(workstreams).getByText('Web UI').closest('article')!
    expect(getUsageTrigger(webCard)).toHaveTextContent('517K tokens · 80% cache')

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              workstreams: [
                {
                  id: 'ws-api',
                  state: 'done',
                  owners: ['api'],
                  short: { title: 'Backend API', line: 'Endpoints ready' },
                  refs: ['#3'],
                },
              ],
            },
          },
        })}
        initialTab="overview"
        sessionUsage={sessionUsage}
        t={createClientTranslator('zh')}
      />,
    )

    expect(getUsageTrigger(getOverallOverviewCard())).toHaveTextContent('530K tokens · 80% 缓存')
  })

  it('formats compact counts, zero-prompt sessions, 0% cache, exact 100%, and 99.96% partial hits without rounding to 100%', () => {
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = base.snapshot.members[0]!
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', dsh_session_id: 's-coord' },
      { ...baseMember, name: 'w517', role: 'worker', dsh_session_id: 's-517' },
      { ...baseMember, name: 'w999', role: 'worker', dsh_session_id: 's-999' },
      { ...baseMember, name: 'w1k', role: 'worker', dsh_session_id: 's-1k' },
      { ...baseMember, name: 'w100k', role: 'worker', dsh_session_id: 's-100k' },
      { ...baseMember, name: 'w1m', role: 'worker', dsh_session_id: 's-1m' },
      { ...baseMember, name: 'wzero', role: 'worker', dsh_session_id: 's-zero' },
      { ...baseMember, name: 'wnocache', role: 'worker', dsh_session_id: 's-nocache' },
      { ...baseMember, name: 'wfull', role: 'worker', dsh_session_id: 's-full' },
      { ...baseMember, name: 'w9996', role: 'worker', dsh_session_id: 's-9996' },
    ]
    const sessionUsage: SessionTokenUsageSnapshot = {
      available: true,
      entries: {
        's-coord': { status: 'ready', usage: buckets(0, 0, 0, 0) },
        's-517': { status: 'ready', usage: buckets(100, 400, 0, 17) },
        's-999': { status: 'ready', usage: buckets(200, 600, 0, 199) },
        's-1k': { status: 'ready', usage: buckets(100, 800, 0, 100) },
        's-100k': { status: 'ready', usage: buckets(10_000, 80_000, 0, 9_950) },
        's-1m': { status: 'ready', usage: buckets(200_000, 800_000, 0, 240_000) },
        's-zero': { status: 'ready', usage: buckets(0, 0, 0, 0) },
        's-nocache': { status: 'ready', usage: buckets(500, 0, 0, 100) },
        's-full': { status: 'ready', usage: buckets(0, 10_000, 0, 500) },
        's-9996': { status: 'ready', usage: buckets(4, 9_996, 0, 0) },
      },
    }

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              workstreams: [
                {
                  id: 'ws-517',
                  state: 'done',
                  owners: ['w517'],
                  short: { title: 'w517', line: '517' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-999',
                  state: 'done',
                  owners: ['w999'],
                  short: { title: 'w999', line: '999' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-1k',
                  state: 'done',
                  owners: ['w1k'],
                  short: { title: 'w1k', line: '1k' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-100k',
                  state: 'done',
                  owners: ['w100k'],
                  short: { title: 'w100k', line: '100k' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-1m',
                  state: 'done',
                  owners: ['w1m'],
                  short: { title: 'w1m', line: '1m' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-zero',
                  state: 'done',
                  owners: ['wzero'],
                  short: { title: 'wzero', line: 'zero' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-nocache',
                  state: 'done',
                  owners: ['wnocache'],
                  short: { title: 'wnocache', line: '0%' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-full',
                  state: 'done',
                  owners: ['wfull'],
                  short: { title: 'wfull', line: '100%' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-9996',
                  state: 'done',
                  owners: ['w9996'],
                  short: { title: 'w9996', line: '99.96%' },
                  refs: ['#1'],
                },
              ],
            },
          },
        })}
        initialTab="overview"
        sessionUsage={sessionUsage}
        t={createClientTranslator('en')}
      />,
    )

    const workstreams = screen.getByRole('region', { name: 'Workstreams' })
    const cardText = (title: string) =>
      getUsageTrigger(within(workstreams).getByText(title).closest('article')!).textContent

    expect(cardText('w517')).toBe('517 tokens · 80% cache')
    expect(cardText('w999')).toBe('999 tokens · 75% cache')
    expect(cardText('w1k')).toBe('1K tokens · 89% cache')
    expect(cardText('w100k')).toBe('100K tokens · 89% cache')
    expect(cardText('w1m')).toBe('1.2M tokens · 80% cache')
    expect(cardText('wzero')).toBe('0 tokens · —')
    expect(cardText('wzero')).not.toContain('NaN')
    expect(cardText('wzero')).not.toContain('100%')
    expect(cardText('wnocache')).toBe('600 tokens · 0% cache')
    expect(cardText('wfull')).toBe('10.5K tokens · 100% cache')
    expect(cardText('w9996')).toBe('10K tokens · 99.96% cache')
  })

  it.each([
    { role: 'worker', dsh: ' dsh ', conversation: ' conv ', expected: 'dsh' },
    { role: 'worker', dsh: ' ', conversation: ' conv ', expected: 'conv' },
    { role: 'worker', dsh: ' ', conversation: null, expected: null },
    { role: 'coordinator', dsh: ' ', conversation: ' ', expected: 'root' },
  ] as const)(
    'resolves the $role usage session to $expected for DSH $dsh and conversation $conversation',
    ({ role, dsh, conversation, expected }) => {
      expect(
        resolveMemberSessionId(
          {
            name: role,
            role,
            dsh_session_id: dsh,
            conversation_id: conversation,
          },
          ' root ',
        ),
      ).toBe(expected)
    },
  )

  it('resolves session IDs, deduplicates shared session keys with coordinator > workers > auxiliary priority, and reveals hover/focus breakdowns', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = base.snapshot.members[0]!
    const { dsh_session_id: _omittedDshId, ...baseMemberWithoutDshId } = base.snapshot.members[0]!
    const members: readonly SwarmMemberView[] = [
      {
        ...baseMember,
        name: 'coordinator',
        role: 'coordinator',
        conversation_id: null,
        dsh_session_id: '',
      },
      {
        ...baseMemberWithoutDshId,
        name: 'api',
        role: 'worker',
        conversation_id: 'conv-api-fallback',
      },
      {
        ...baseMember,
        name: 'verifier',
        role: 'worker',
        conversation_id: 'conv-shared-dup',
        dsh_session_id: 'sess-dup',
      },
      {
        ...baseMember,
        name: 'monitor',
        role: 'monitor',
        conversation_id: 'conv-monitor',
        dsh_session_id: 'sess-dup',
      },
      {
        ...baseMember,
        name: 'narrator',
        role: 'narrator',
        conversation_id: 'conv-narrator',
        dsh_session_id: 'sess-narrator',
      },
    ]
    const sessionUsage: SessionTokenUsageSnapshot = {
      available: true,
      entries: {
        'swarm-root-id': { status: 'ready', usage: buckets(100, 900, 50, 200) },
        'conv-api-fallback': { status: 'ready', usage: buckets(200, 800, 0, 500) },
        'sess-dup': { status: 'ready', usage: buckets(300, 700, 0, 100) },
        'sess-narrator': { status: 'ready', usage: buckets(400, 600, 0, 300) },
      },
    }

    const { container } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, swarmId: 'swarm-root-id', members },
          messages: base.messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              workstreams: [
                {
                  id: 'ws-api',
                  state: 'done',
                  owners: ['api'],
                  short: { title: 'API Slice', line: 'Fallback conversation id' },
                  refs: ['#3'],
                },
              ],
            },
          },
        })}
        initialTab="overview"
        sessionUsage={sessionUsage}
        t={createClientTranslator('en')}
      />,
    )

    const overallCard = getOverallOverviewCard()
    const overallTrigger = getUsageTrigger(overallCard)
    expect(overallTrigger).toHaveTextContent('5.2K tokens · 74% cache')

    expect(overallTrigger).toHaveAttribute('aria-expanded', 'false')
    expect(within(overallCard).queryByRole('tooltip')).toBeNull()

    await user.hover(overallTrigger)
    expect(overallTrigger).toHaveAttribute('aria-expanded', 'true')
    const tooltip = within(overallCard).getByRole('tooltip')
    expect(tooltip).toBeVisible()
    expect(tooltip).toHaveTextContent('Uncached input1,000')
    expect(tooltip).toHaveTextContent('Cache read3,000')
    expect(tooltip).toHaveTextContent('Cache write50')
    expect(tooltip).toHaveTextContent('Output1,100')
    expect(tooltip).toHaveTextContent('Coordinator1,250')
    expect(tooltip).toHaveTextContent('Workers2,600')
    expect(tooltip).toHaveTextContent('Auxiliary1,300')

    await expectNoA11yViolations(container)

    await user.unhover(overallTrigger)
    expect(within(overallCard).queryByRole('tooltip')).toBeNull()

    act(() => {
      overallTrigger.focus()
    })
    expect(overallTrigger).toHaveAttribute('aria-expanded', 'true')
    expect(within(overallCard).getByRole('tooltip')).toBeVisible()

    await user.keyboard('{Escape}')
    expect(overallTrigger).toHaveAttribute('aria-expanded', 'false')
    expect(within(overallCard).queryByRole('tooltip')).toBeNull()

    const apiCard = within(screen.getByRole('region', { name: 'Workstreams' }))
      .getByText('API Slice')
      .closest('article')!
    const workstreamTrigger = getUsageTrigger(apiCard)
    await user.tab()
    expect(workstreamTrigger).toHaveFocus()
    const wsTooltip = within(apiCard).getByRole('tooltip')
    expect(wsTooltip).toHaveTextContent('Output500')
    expect(wsTooltip).not.toHaveTextContent('Coordinator')
  })

  it('weights multi-owner cache hit rate by tokens, marks Shared owners, omits unresolved cards, and aligns Derived Overview', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = base.snapshot.members[0]!
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', dsh_session_id: 's-coord' },
      { ...baseMember, name: 'api', role: 'worker', dsh_session_id: 's-api' },
      { ...baseMember, name: 'web', role: 'worker', dsh_session_id: 's-web' },
      {
        ...baseMember,
        name: 'retired',
        role: 'worker',
        killed: true,
        state: 'killed',
        dsh_session_id: 's-retired',
      },
      { ...baseMember, name: 'monitor', role: 'monitor', dsh_session_id: 's-monitor' },
      { ...baseMember, name: 'narrator', role: 'narrator', dsh_session_id: 's-narrator' },
    ]
    const sessionUsage: SessionTokenUsageSnapshot = {
      available: true,
      entries: {
        's-coord': { status: 'ready', usage: buckets(100, 900, 0, 0) },
        's-api': { status: 'ready', usage: buckets(100, 0, 0, 0) },
        's-web': { status: 'ready', usage: buckets(100, 9_800, 0, 0) },
        's-retired': { status: 'cached', usage: buckets(200, 800, 0, 100) },
        's-monitor': { status: 'ready', usage: buckets(50, 450, 0, 50) },
        's-narrator': { status: 'ready', usage: buckets(50, 450, 0, 50) },
      },
    }

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              workstreams: [
                {
                  id: 'ws-multi',
                  state: 'active',
                  owners: ['api', 'web'],
                  short: { title: 'Core Integration', line: 'API + Web combined' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-api-only',
                  state: 'done',
                  owners: ['api'],
                  short: { title: 'API Contract', line: 'Shared owner test' },
                  refs: ['#2'],
                },
                {
                  id: 'ws-coord',
                  state: 'done',
                  owners: ['coordinator'],
                  short: { title: 'Coord Only', line: 'Unresolved worker owner' },
                  refs: ['#3'],
                },
                {
                  id: 'ws-ghost',
                  state: 'queued',
                  owners: ['unknown-worker'],
                  short: { title: 'Ghost Slice', line: 'No matching worker' },
                  refs: ['#4'],
                },
              ],
            },
          },
        })}
        initialTab="overview"
        sessionUsage={sessionUsage}
        t={createClientTranslator('en')}
      />,
    )

    expect(getUsageTrigger(getOverallOverviewCard())).toHaveTextContent('13.2K tokens · 95% cache')

    const workstreams = screen.getByRole('region', { name: 'Workstreams' })
    const multiCard = within(workstreams).getByText('Core Integration').closest('article')!
    const multiTrigger = getUsageTrigger(multiCard)
    expect(multiTrigger).toHaveTextContent('10K tokens · 98% cache')
    expect(within(multiCard).getByText('Shared')).toBeInTheDocument()

    await user.hover(multiTrigger)
    expect(within(multiCard).getByRole('tooltip')).toHaveTextContent(
      'Reflects full session of shared owner; Overall counts each session once. (@api)',
    )

    const apiOnlyCard = within(workstreams).getByText('API Contract').closest('article')!
    expect(getUsageTrigger(apiOnlyCard)).toHaveTextContent('100 tokens · 0% cache')
    expect(within(apiOnlyCard).getByText('Shared')).toBeInTheDocument()

    const coordCard = within(workstreams).getByText('Coord Only').closest('article')!
    expect(queryUsageTrigger(coordCard)).toBeNull()

    const ghostCard = within(workstreams).getByText('Ghost Slice').closest('article')!
    expect(queryUsageTrigger(ghostCard)).toBeNull()

    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        sessionUsage={sessionUsage}
        t={createClientTranslator('zh')}
      />,
    )

    const derivedWorkstreams = screen.getByRole('region', { name: '工作流进度' })
    expect(within(derivedWorkstreams).queryByText('@monitor')).toBeNull()
    expect(within(derivedWorkstreams).queryByText('@narrator')).toBeNull()
    expect(within(derivedWorkstreams).getByText('@retired')).toBeInTheDocument()
    const retiredCard = within(derivedWorkstreams).getByText('@retired').closest('article')!
    expect(getUsageTrigger(retiredCard)).toHaveTextContent('1.1K tokens · 80% 缓存')
    expect(getUsageTrigger(getOverallOverviewCard())).toHaveTextContent('13.2K tokens · 95% 缓存')
    await expectNoA11yViolations(container)
  })

  it('handles partial, migration-required, malformed, unavailable, and loading states cleanly', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = base.snapshot.members[0]!
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', dsh_session_id: 's-coord' },
      { ...baseMember, name: 'api', role: 'worker', dsh_session_id: 's-api' },
      { ...baseMember, name: 'web', role: 'worker', dsh_session_id: 's-web' },
      {
        ...baseMember,
        name: 'pending-a',
        role: 'worker',
        conversation_id: null,
        dsh_session_id: '',
      },
      {
        ...baseMember,
        name: 'pending-b',
        role: 'worker',
        conversation_id: null,
        dsh_session_id: '',
      },
    ]
    const malformedUsage = {
      uncachedInputTokens: -5,
      outputTokens: 10,
      cacheReadTokens: 10,
      cacheWriteTokens: 0,
    } as unknown as TokenUsageBuckets

    const { container, rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              workstreams: [
                {
                  id: 'ws-multi',
                  state: 'active',
                  owners: ['api', 'web'],
                  short: { title: 'Partial Pair', line: 'One ready, one migration' },
                  refs: ['#1'],
                },
                {
                  id: 'ws-pending',
                  state: 'queued',
                  owners: ['pending-a', 'pending-b'],
                  short: { title: 'Pending Pair', line: 'No session IDs yet' },
                  refs: ['#2'],
                },
              ],
            },
          },
        })}
        initialTab="overview"
        sessionUsage={{
          available: true,
          entries: {
            's-coord': { status: 'ready', usage: buckets(100, 900, 0, 100) },
            's-api': { status: 'ready', usage: buckets(50, 450, 0, 50) },
            's-web': { status: 'migration-required' },
            's-bad': { status: 'ready', usage: malformedUsage },
          },
        }}
        t={createClientTranslator('en')}
      />,
    )

    const overallCard = getOverallOverviewCard()
    const overallTrigger = getUsageTrigger(overallCard)
    expect(overallTrigger).toHaveTextContent('1.7K tokens · 90% cache')
    expect(within(overallCard).getByText('Partial')).toBeInTheDocument()
    await user.hover(overallTrigger)
    expect(within(overallCard).getByRole('tooltip')).toHaveTextContent(
      'Omitted sessions: 3 · Migration required: 1',
    )

    const workstreams = screen.getByRole('region', { name: 'Workstreams' })
    const partialCard = within(workstreams).getByText('Partial Pair').closest('article')!
    expect(getUsageTrigger(partialCard)).toHaveTextContent('550 tokens · 90% cache')
    expect(within(partialCard).getByText('Partial')).toBeInTheDocument()

    const pendingCard = within(workstreams).getByText('Pending Pair').closest('article')!
    const pendingTrigger = getUsageTrigger(pendingCard)
    expect(pendingTrigger).toHaveTextContent('—')
    await user.hover(pendingTrigger)
    expect(within(pendingCard).getByRole('tooltip')).toHaveTextContent(
      'No member sessions have recorded token usage yet.',
    )

    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        sessionUsage={{
          available: true,
          entries: {
            's-coord': { status: 'loading' },
            's-api': { status: 'loading' },
          },
        }}
        t={createClientTranslator('en')}
      />,
    )

    const loadingStatus = within(getOverallOverviewCard()).getByRole('status', {
      name: 'Loading token usage…',
    })
    expect(loadingStatus).toHaveTextContent('…')
    expect(loadingStatus.textContent).not.toContain('—')
    await expectNoA11yViolations(container)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        sessionUsage={{
          available: false,
          entries: {
            's-coord': { status: 'ready', usage: buckets(100, 900, 0, 100) },
          },
        }}
        t={createClientTranslator('en')}
      />,
    )

    const unavailableCard = getOverallOverviewCard()
    const unavailableTrigger = getUsageTrigger(unavailableCard)
    expect(unavailableTrigger).toHaveTextContent('—')
    await user.hover(unavailableTrigger)
    expect(within(unavailableCard).getByRole('tooltip')).toHaveTextContent(
      'Token usage is unavailable in this host profile.',
    )

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: {
            ...base.snapshot,
            members: [
              {
                ...baseMember,
                name: 'coordinator',
                role: 'coordinator',
                dsh_session_id: 's-coord',
              },
            ],
          },
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        sessionUsage={{
          available: true,
          entries: {
            's-coord': { status: 'ready', usage: malformedUsage },
          },
        }}
        t={createClientTranslator('zh')}
      />,
    )

    expect(getUsageTrigger(getOverallOverviewCard())).toHaveTextContent('—')
    await expectNoA11yViolations(container)
  })

  it('distinguishes migration-only unavailable reason, honors loading+cached entries, preserves action order, and leaves error/empty states untouched', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const baseMember = base.snapshot.members[0]!
    const members: readonly SwarmMemberView[] = [
      { ...baseMember, name: 'coordinator', role: 'coordinator', dsh_session_id: 's-coord' },
      { ...baseMember, name: 'api', role: 'worker', dsh_session_id: 's-api' },
    ]
    const nanUsage = {
      uncachedInputTokens: Number.NaN,
      outputTokens: 10,
      cacheReadTokens: 10,
      cacheWriteTokens: 0,
    } as unknown as TokenUsageBuckets

    const { rerender } = render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: {
            status: 'ready',
            view: {
              ...base.overview!,
              workstreams: [
                {
                  id: 'ws-api',
                  state: 'done',
                  owners: ['api'],
                  short: { title: 'API Slice', line: 'Migration check' },
                  refs: ['#3'],
                },
              ],
            },
          },
        })}
        initialTab="overview"
        sessionUsage={{
          available: true,
          entries: {
            's-coord': { status: 'migration-required' },
            's-api': { status: 'loading', usage: buckets(100, 400, 0, 50) },
          },
        }}
        onOpenWorkerChat={vi.fn()}
        t={createClientTranslator('en')}
      />,
    )

    const overallCard = getOverallOverviewCard()
    const overallTrigger = getUsageTrigger(overallCard)
    expect(overallTrigger).toHaveTextContent('550 tokens · 80% cache')
    expect(within(overallCard).getByText('Partial')).toBeInTheDocument()
    await user.hover(overallTrigger)
    expect(within(overallCard).getByRole('tooltip')).toHaveTextContent(
      'Omitted sessions: 1 · Migration required: 1',
    )

    const apiCard = within(screen.getByRole('region', { name: 'Workstreams' }))
      .getByText('API Slice')
      .closest('article')!
    const wsUsage = getUsageTrigger(apiCard)
    const chatBtn = within(apiCard).getByRole('button', { name: 'Chat' })
    expect(wsUsage.compareDocumentPosition(chatBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        sessionUsage={{
          available: true,
          entries: {
            's-coord': { status: 'migration-required' },
            's-api': { status: 'migration-required' },
          },
        }}
        t={createClientTranslator('zh')}
      />,
    )

    const migrationOnlyCard = getOverallOverviewCard()
    const migrationOnlyTrigger = getUsageTrigger(migrationOnlyCard)
    expect(migrationOnlyTrigger).toHaveTextContent('—')
    await user.hover(migrationOnlyTrigger)
    expect(within(migrationOnlyCard).getByRole('tooltip')).toHaveTextContent(
      '需要迁移会话记录后才能统计 token 用量。',
    )

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        sessionUsage={{
          available: true,
          entries: {
            's-coord': { status: 'ready', usage: nanUsage },
            's-api': { status: 'ready', usage: buckets(100, 900, 0, 100) },
          },
        }}
        t={createClientTranslator('en')}
      />,
    )
    const nanCard = getOverallOverviewCard()
    expect(getUsageTrigger(nanCard)).toHaveTextContent('1.1K tokens · 90% cache')
    expect(within(nanCard).getByText('Partial')).toBeInTheDocument()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members },
          messages: base.messages,
          graph: base.graph,
          overview: { status: 'error', error: 'Invalid overview' },
        })}
        initialTab="overview"
        sessionUsage={{ available: true, entries: {} }}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Failed to load narrator overview: Invalid overview',
    )
    expect(screen.queryByRole('button', { name: USAGE_TRIGGER_NAME })).toBeNull()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...base.snapshot, members: [] },
          messages: [],
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        sessionUsage={{ available: true, entries: {} }}
        t={createClientTranslator('en')}
      />,
    )
    expect(
      screen.getByText('No narrator overview yet. Add a @narrator member to maintain view.json.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: USAGE_TRIGGER_NAME })).toBeNull()
  })
})
