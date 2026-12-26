import { cleanup, render, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import {
  applyClientPlugin,
  type ClientSlotHarness,
  type SessionListSnapshot,
} from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

function mockBoardFetch(fixture = SWARM_SCENARIO_FIXTURES.default) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes('/snapshot')) {
      return new Response(JSON.stringify(fixture.snapshot), { status: 200 })
    }
    if (url.includes('/messages')) {
      return new Response(
        JSON.stringify({
          messages: fixture.messages,
          head: fixture.snapshot.head,
          tail_from_seq: fixture.messages[fixture.messages.length - 1]?.seq ?? 0,
          trimmed: false,
          note: null,
        }),
        { status: 200 },
      )
    }
    return new Response(
      JSON.stringify({ ok: true, view: fixture.overview, head: fixture.snapshot.head }),
      { status: 200 },
    )
  })
}

function renderSidebarBoardSlot(
  harness: ClientSlotHarness,
  swarmId: string,
  useTabInfoSpy = vi.fn(() => ({
    tab: {
      navigation: { address: `dsh-resource://agy-swarm/session/${swarmId}` },
      actions: { openResource: vi.fn() },
    },
  })),
) {
  const sidebarEntry = harness.registeredSlots.find(
    (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
  )
  if (sidebarEntry === undefined) {
    throw new Error('Expected sidebar.right.pane.tab slot to be registered')
  }
  const rendered = render(
    createElement(sidebarEntry.component, {
      sessionId: swarmId,
      useTabInfo: useTabInfoSpy,
      t: createClientTranslator('en'),
    }),
  )
  return { rendered, useTabInfoSpy }
}

const USAGE_TRIGGER_NAME = /tokens ·|Token usage unavailable|暂无 token 用量/u

function getOverallOverviewCard(container: HTMLElement): HTMLElement {
  const card = within(container).getByRole('heading', { level: 3 }).closest('article')
  if (card === null) throw new Error('Expected overview hero article')
  return card
}

function getUsageTrigger(scope: HTMLElement): HTMLElement {
  return within(scope).getByRole('button', { name: USAGE_TRIGGER_NAME })
}

describe('sidebar slot tokenUsage adapter', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('reads live projectionsBySession, falls back to byId.projectionValues, and rejects malformed payloads', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const fetchSpy = mockBoardFetch(fixture)
    const listSnapshot: SessionListSnapshot = {
      projectionsBySession: {
        'conv-coord-1': {
          state: 'ready',
          values: {
            tokenUsage: {
              uncachedInputTokens: 200,
              cacheReadTokens: 800,
              cacheWriteTokens: 0,
              outputTokens: 100,
            },
          },
        },
        'sess-api-1': {
          state: 'ready',
          values: {
            tokenUsage: {
              uncachedInputTokens: 100,
              cacheReadTokens: 900,
              cacheWriteTokens: 0,
              outputTokens: 200,
            },
          },
        },
        'sess-verifier-1': {
          state: 'ready',
          values: {
            tokenUsage: {
              uncachedInputTokens: -5,
              cacheReadTokens: 100,
              cacheWriteTokens: 0,
              outputTokens: 50,
            },
          },
        },
        'sess-narrator-1': {
          state: 'ready',
          values: {
            tokenUsage: {
              uncachedInputTokens: 1.5,
              cacheReadTokens: 100,
              cacheWriteTokens: 0,
              outputTokens: 50,
            },
          },
        },
      },
      byId: {
        'sess-web-1': {
          formatStatus: 'current',
          projectionValues: {
            tokenUsage: {
              uncachedInputTokens: 300,
              cacheReadTokens: 700,
              cacheWriteTokens: 0,
              outputTokens: 100,
            },
          },
        },
        'sess-verifier-1': {
          formatStatus: 'current',
          projectionValues: {
            tokenUsage: {
              uncachedInputTokens: 'bad',
              cacheReadTokens: 100,
              cacheWriteTokens: 0,
              outputTokens: 50,
            },
          },
        },
      },
    }

    const harness = applyClientPlugin({
      getSessionList: () => listSnapshot,
      refreshProjections: vi.fn(async () => undefined),
    })

    try {
      const { rendered } = renderSidebarBoardSlot(harness, fixture.snapshot.swarmId)
      const overviewTab = await within(rendered.container).findByRole('tab', { name: 'Overview' })
      await user.click(overviewTab)

      await waitFor(() => {
        expect(getUsageTrigger(getOverallOverviewCard(rendered.container))).toBeInTheDocument()
      })

      const overallCard = getOverallOverviewCard(rendered.container)
      const overallTrigger = getUsageTrigger(overallCard)
      expect(overallTrigger).toHaveTextContent('3.4K tokens · 80% cache')
      expect(within(overallCard).getByText('Partial')).toBeInTheDocument()
      await user.hover(overallTrigger)
      expect(within(overallCard).getByRole('tooltip')).toHaveTextContent('Omitted sessions: 2')

      const workstreams = within(rendered.container).getByRole('region', { name: 'Workstreams' })
      const workstreamCards = within(workstreams).getAllByRole('article')
      expect(workstreamCards.map((card) => getUsageTrigger(card).textContent)).toEqual([
        '1.2K tokens · 90% cache',
        '1.1K tokens · 70% cache',
      ])
    } finally {
      fetchSpy.mockRestore()
      harness.disposeEffects()
    }
  })

  it('defers subscription and refreshProjections until Overview is active, deduplicates calls, and isolates rejections', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const fetchSpy = mockBoardFetch(fixture)
    const refreshProjections = vi.fn(async (sessionId: string) => {
      if (sessionId === 'sess-narrator-1') {
        throw new Error('RPC timeout')
      }
    })

    const listSnapshot: SessionListSnapshot = {
      projectionsBySession: {
        'conv-coord-1': {
          state: 'ready',
          values: {
            tokenUsage: {
              uncachedInputTokens: 100,
              cacheReadTokens: 400,
              cacheWriteTokens: 0,
              outputTokens: 50,
            },
          },
        },
        'sess-api-1': {
          state: 'loading',
          values: {},
        },
        'sess-web-1': {
          state: 'error',
          values: {},
        },
        'sess-narrator-1': {
          state: 'idle',
          values: {},
        },
      },
      byId: {
        'sess-verifier-1': {
          formatStatus: 'migration-required',
        },
      },
    }

    const harness = applyClientPlugin({
      getSessionList: () => listSnapshot,
      refreshProjections,
    })

    try {
      const baselineSubscribers = harness.getSessionSubscriberCount()
      const { rendered } = renderSidebarBoardSlot(harness, fixture.snapshot.swarmId)
      const overviewTab = await within(rendered.container).findByRole('tab', { name: 'Overview' })
      expect(overviewTab).toHaveAttribute('aria-selected', 'true')

      await waitFor(() => {
        expect(refreshProjections).toHaveBeenCalledTimes(1)
      })
      expect(refreshProjections).toHaveBeenCalledWith('sess-narrator-1')
      expect(harness.getSessionSubscriberCount()).toBe(baselineSubscribers + 1)
      expect(within(rendered.container).queryByText('Swarm view failed to render')).toBeNull()
      expect(getUsageTrigger(getOverallOverviewCard(rendered.container))).toHaveTextContent(
        '550 tokens · 80% cache',
      )

      await user.click(within(rendered.container).getByRole('tab', { name: 'Board' }))
      await waitFor(() => {
        expect(harness.getSessionSubscriberCount()).toBe(baselineSubscribers)
      })

      await user.click(within(rendered.container).getByRole('tab', { name: 'Members' }))
      expect(harness.getSessionSubscriberCount()).toBe(baselineSubscribers)
      expect(refreshProjections).toHaveBeenCalledTimes(1)

      await user.click(within(rendered.container).getByRole('tab', { name: 'Graph' }))
      expect(harness.getSessionSubscriberCount()).toBe(baselineSubscribers)
      expect(refreshProjections).toHaveBeenCalledTimes(1)

      await user.click(within(rendered.container).getByRole('tab', { name: 'Overview' }))
      await waitFor(() => {
        expect(harness.getSessionSubscriberCount()).toBe(baselineSubscribers + 1)
      })
      expect(refreshProjections).toHaveBeenCalledTimes(1)
    } finally {
      fetchSpy.mockRestore()
      harness.disposeEffects()
    }
  })

  it('refreshes absent projectionsBySession entries once, including coordinator swarmId fallback', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const fixture = {
      ...base,
      snapshot: {
        ...base.snapshot,
        members: base.snapshot.members.map((member) => {
          if (member.name !== 'coordinator') return member
          const { dsh_session_id: _omitted, ...rest } = member
          return { ...rest, conversation_id: null }
        }),
      },
    }
    const fetchSpy = mockBoardFetch(fixture)
    const refreshProjections = vi.fn(async (_sessionId: string) => undefined)
    const harness = applyClientPlugin({
      getSessionList: () => ({ projectionsBySession: {} }),
      refreshProjections,
    })

    try {
      const { rendered } = renderSidebarBoardSlot(harness, fixture.snapshot.swarmId)
      const overviewTab = await within(rendered.container).findByRole('tab', { name: 'Overview' })
      expect(overviewTab).toHaveAttribute('aria-selected', 'true')
      await waitFor(() => {
        expect(refreshProjections).toHaveBeenCalledTimes(5)
      })
      expect(refreshProjections.mock.calls.map((call) => call[0])).toEqual([
        fixture.snapshot.swarmId,
        'sess-api-1',
        'sess-web-1',
        'sess-verifier-1',
        'sess-narrator-1',
      ])
      await user.click(within(rendered.container).getByRole('tab', { name: 'Board' }))
      expect(refreshProjections).toHaveBeenCalledTimes(5)
    } finally {
      fetchSpy.mockRestore()
      harness.disposeEffects()
    }
  })

  it('bounds refreshProjections concurrency to 2, cancels queued items when leaving Overview, and resumes on return', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const fetchSpy = mockBoardFetch(fixture)
    let inFlight = 0
    let maxInFlight = 0
    const pending: Array<() => void> = []

    const refreshProjections = vi.fn(async (_sessionId: string) => {
      inFlight += 1
      if (inFlight > maxInFlight) maxInFlight = inFlight
      await new Promise<void>((resolvePromise) => {
        pending.push(() => {
          inFlight -= 1
          resolvePromise()
        })
      })
    })

    const harness = applyClientPlugin({
      getSessionList: () => ({ projectionsBySession: {} }),
      refreshProjections,
    })

    try {
      const { rendered } = renderSidebarBoardSlot(harness, fixture.snapshot.swarmId)
      await within(rendered.container).findByRole('tab', { name: 'Overview' })

      await waitFor(() => {
        expect(refreshProjections).toHaveBeenCalledTimes(2)
      })
      expect(maxInFlight).toBe(2)

      await user.click(within(rendered.container).getByRole('tab', { name: 'Board' }))
      pending.shift()?.()
      pending.shift()?.()
      await Promise.resolve()
      await Promise.resolve()
      expect(refreshProjections).toHaveBeenCalledTimes(2)

      await user.click(within(rendered.container).getByRole('tab', { name: 'Overview' }))
      await waitFor(() => {
        expect(refreshProjections).toHaveBeenCalledTimes(4)
      })
      expect(maxInFlight).toBe(2)

      while (pending.length > 0 || refreshProjections.mock.calls.length < 5) {
        pending.shift()?.()
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
      }
      expect(refreshProjections).toHaveBeenCalledTimes(5)
      expect(maxInFlight).toBe(2)
      expect(refreshProjections.mock.calls.map((call) => call[0])).toEqual([
        'conv-coord-1',
        'sess-api-1',
        'sess-web-1',
        'sess-verifier-1',
        'sess-narrator-1',
      ])
    } finally {
      fetchSpy.mockRestore()
      harness.disposeEffects()
    }
  })

  it('maps migration-required, error, and loading states cleanly without trusting stale pre-migration caches', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const fetchSpy = mockBoardFetch(fixture)
    let currentList: SessionListSnapshot = {
      projectionsBySession: {
        'conv-coord-1': { state: 'loading', values: {} },
        'sess-api-1': { state: 'loading', values: {} },
        'sess-web-1': { state: 'loading', values: {} },
        'sess-verifier-1': { state: 'loading', values: {} },
        'sess-narrator-1': { state: 'loading', values: {} },
      },
    }

    const harness = applyClientPlugin({
      getSessionList: () => currentList,
      refreshProjections: vi.fn(async () => undefined),
    })

    try {
      const { rendered } = renderSidebarBoardSlot(harness, fixture.snapshot.swarmId)
      await user.click(await within(rendered.container).findByRole('tab', { name: 'Overview' }))

      await waitFor(() => {
        expect(
          within(getOverallOverviewCard(rendered.container)).getByRole('status', {
            name: 'Loading token usage…',
          }),
        ).toHaveTextContent('…')
      })

      currentList = {
        projectionsBySession: {
          'conv-coord-1': {
            state: 'migration-required',
            values: {
              tokenUsage: {
                uncachedInputTokens: 999,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 1,
              },
            },
          },
          'sess-api-1': {
            state: 'error',
            values: {},
          },
          'sess-web-1': {
            state: 'error',
            values: {
              tokenUsage: {
                uncachedInputTokens: 500,
                cacheReadTokens: 500,
                cacheWriteTokens: 0,
                outputTokens: 100,
              },
            },
          },
          'sess-verifier-1': {
            state: 'ready',
            values: {},
          },
        },
        byId: {
          'conv-coord-1': {
            formatStatus: 'migration-required',
            projectionValues: {
              tokenUsage: {
                uncachedInputTokens: 999,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 1,
              },
            },
          },
          'sess-api-1': {
            formatStatus: 'current',
            projectionValues: {
              tokenUsage: {
                uncachedInputTokens: 100,
                cacheReadTokens: 900,
                cacheWriteTokens: 0,
                outputTokens: 100,
              },
            },
          },
          'sess-narrator-1': {
            formatStatus: 'migration-required',
            projectionValues: {
              tokenUsage: {
                uncachedInputTokens: 400,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                outputTokens: 100,
              },
            },
          },
        },
      }
      harness.notifySessionList()

      await waitFor(() => {
        expect(getUsageTrigger(getOverallOverviewCard(rendered.container))).toHaveTextContent(
          '1.1K tokens · 90% cache',
        )
      })

      const overallCard = getOverallOverviewCard(rendered.container)
      expect(within(overallCard).getByText('Partial')).toBeInTheDocument()
      await user.hover(getUsageTrigger(overallCard))
      const tooltip = within(overallCard).getByRole('tooltip')
      expect(tooltip).toHaveTextContent('Omitted sessions: 4')
      expect(tooltip).toHaveTextContent('Migration required: 2')

      const workstreams = within(rendered.container).getByRole('region', { name: 'Workstreams' })
      const workstreamCards = within(workstreams).getAllByRole('article')
      expect(getUsageTrigger(workstreamCards[0]!)).toHaveTextContent('1.1K tokens · 90% cache')
      expect(getUsageTrigger(workstreamCards[1]!)).toHaveTextContent('—')
    } finally {
      fetchSpy.mockRestore()
      harness.disposeEffects()
    }
  })

  it('degrades cleanly when sessions service is absent and keeps snapshot stable across unrelated updates', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const fetchSpy = mockBoardFetch(fixture)

    const absentHarness = applyClientPlugin({ omitSessions: true })
    try {
      const { rendered } = renderSidebarBoardSlot(absentHarness, fixture.snapshot.swarmId)
      await user.click(await within(rendered.container).findByRole('tab', { name: 'Overview' }))

      await waitFor(() => {
        expect(getUsageTrigger(getOverallOverviewCard(rendered.container))).toHaveTextContent('—')
      })
      const unavailableBtn = getUsageTrigger(getOverallOverviewCard(rendered.container))
      expect(unavailableBtn).toHaveAttribute(
        'aria-label',
        'Token usage unavailable: Token usage is unavailable in this host profile.',
      )
    } finally {
      absentHarness.disposeEffects()
    }

    cleanup()

    let currentList: SessionListSnapshot = {
      projectionsBySession: {
        'conv-coord-1': {
          state: 'ready',
          values: {
            tokenUsage: {
              uncachedInputTokens: 100,
              cacheReadTokens: 900,
              cacheWriteTokens: 0,
              outputTokens: 100,
            },
          },
        },
        'unrelated-session-99': {
          state: 'ready',
          values: {
            tokenUsage: {
              uncachedInputTokens: 10,
              cacheReadTokens: 10,
              cacheWriteTokens: 0,
              outputTokens: 5,
            },
          },
        },
      },
    }
    const stableHarness = applyClientPlugin({ getSessionList: () => currentList })

    try {
      const { rendered, useTabInfoSpy } = renderSidebarBoardSlot(
        stableHarness,
        fixture.snapshot.swarmId,
      )
      await user.click(await within(rendered.container).findByRole('tab', { name: 'Overview' }))

      await waitFor(() => {
        expect(getUsageTrigger(getOverallOverviewCard(rendered.container))).toHaveTextContent(
          '1.1K tokens · 90% cache',
        )
      })

      const renderCountAfterLoad = useTabInfoSpy.mock.calls.length

      currentList = {
        projectionsBySession: {
          ...currentList.projectionsBySession,
          'unrelated-session-99': {
            state: 'ready',
            values: {
              tokenUsage: {
                uncachedInputTokens: 5000,
                cacheReadTokens: 5000,
                cacheWriteTokens: 0,
                outputTokens: 500,
              },
            },
          },
        },
      }
      stableHarness.notifySessionList()

      expect(useTabInfoSpy.mock.calls.length).toBe(renderCountAfterLoad)

      currentList = {
        projectionsBySession: {
          ...currentList.projectionsBySession,
          'sess-api-1': {
            state: 'ready',
            values: {
              tokenUsage: {
                uncachedInputTokens: 200,
                cacheReadTokens: 800,
                cacheWriteTokens: 0,
                outputTokens: 100,
              },
            },
          },
        },
      }
      stableHarness.notifySessionList()

      await waitFor(() => {
        expect(getUsageTrigger(getOverallOverviewCard(rendered.container))).toHaveTextContent(
          '2.2K tokens · 85% cache',
        )
      })
      expect(useTabInfoSpy.mock.calls.length).toBeGreaterThan(renderCountAfterLoad)
    } finally {
      fetchSpy.mockRestore()
      stableHarness.disposeEffects()
    }
  })
})
