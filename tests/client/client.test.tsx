import type { UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement, StrictMode, type ComponentType } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmMemberView } from '@shared'
import * as clientPlugin from '@client'
import {
  UI_PREFS_STORAGE_KEY,
  createMemoryStorageAdapter,
  createUiPreferencesStore,
} from '@client/prefs'
import { SwarmPlaygroundWorkbench, createPlaygroundPreferencesStore } from '@client/preview'
import { createStaticBoardSyncState, type BoardSyncState } from '@client/sync'
import {
  SwarmBoardTab,
  SwarmCommandCard,
  SwarmCommandPill,
  SwarmGraphPanel,
  SwarmLegacyWakeBubble,
  SwarmSessionSection,
  SwarmStatusBar,
  SwarmToolCard,
  SwarmTurnTriggerView,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

function captureRegisteredUserTextRules(): {
  readonly commandRule: UserTextRule<'agy-swarm-command'>
  readonly legacyWakeRule: UserTextRule<'agy-swarm-board-wake'>
} {
  let commandRule: UserTextRule<'agy-swarm-command'> | undefined
  let legacyWakeRule: UserTextRule<'agy-swarm-board-wake'> | undefined
  const effectDisposers: Array<() => void> = []
  const slotRegistry = {
    inject: (_name: string, fn: () => unknown) => {
      fn()
      return () => {}
    },
    register: () => () => {},
  }
  const mockCtx = {
    effect: (fn: () => (() => void) | void) => {
      const result = fn()
      if (typeof result === 'function') effectDisposers.push(result)
      return result
    },
    locale: {
      register: () => () => {},
      bind: () => (key: string) => createClientTranslator('en')(key as never),
    },
    slots: slotRegistry,
    inject: (_deps: readonly string[], fn: (scope: Record<string, unknown>) => void) => {
      fn({
        sidebarRight: { openResource: () => {} },
        sidebarRightTabs: { register: () => () => {} },
        slots: slotRegistry,
        effect: (effectFn: () => (() => void) | void) => {
          const result = effectFn()
          if (typeof result === 'function') effectDisposers.push(result)
          return result
        },
        uiConversation: {
          events: { register: () => () => {} },
          userText: {
            register: (rule: UserTextRule<never>) => {
              if (rule.id === 'agy-swarm-command') {
                commandRule = rule as unknown as UserTextRule<'agy-swarm-command'>
              } else if (rule.id === 'agy-swarm-board-wake') {
                legacyWakeRule = rule as unknown as UserTextRule<'agy-swarm-board-wake'>
              }
              return () => {}
            },
          },
        },
        sessions: {
          list: {
            getSnapshot: () => ({ projectionsBySession: {} }),
            subscribe: () => () => {},
          },
        },
        sessionActivities: {
          registerSource: () => () => {},
        },
      })
      return () => {}
    },
  }

  clientPlugin.apply(mockCtx as never)
  for (const dispose of effectDisposers) {
    dispose()
  }
  if (commandRule === undefined || legacyWakeRule === undefined) {
    throw new Error('Expected clientPlugin.apply to register both userText rules')
  }
  return { commandRule, legacyWakeRule }
}

describe('client package', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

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
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
        })}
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
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: staleOverview,
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-overview-stale')).toBeInTheDocument()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-overview-derived')).toBeInTheDocument()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: { ...fixture.snapshot, members: [] },
          messages: [],
          graph: { nodes: [], edges: [] },
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-overview-empty')).toBeInTheDocument()

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: { status: 'error', error: 'Schema mismatch' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.getByTestId('swarm-overview-error')).toHaveTextContent('Schema mismatch')
  })

  it('renders discriminated BoardSyncState variants and Playground sync mode simulation', async () => {
    const user = userEvent.setup()
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const t = createClientTranslator('en')
    const onRetry = vi.fn()

    const loadingState: BoardSyncState = {
      status: 'loading',
      swarmId: fixture.snapshot.swarmId,
      stream: { status: 'connecting', degraded: false, malformedFrameCount: 0 },
    }
    const errorState: BoardSyncState = {
      status: 'error',
      swarmId: fixture.snapshot.swarmId,
      error: {
        kind: 'http',
        endpoint: 'snapshot',
        status: 503,
        message: 'HTTP 503 Unavailable',
      },
      stream: { status: 'idle', degraded: false, malformedFrameCount: 0 },
    }

    const { rerender } = render(
      <SwarmBoardTab syncState={{ status: 'idle', swarmId: null }} t={t} onRetry={onRetry} />,
    )
    expect(screen.getByTestId('swarm-board-idle')).toBeInTheDocument()

    rerender(<SwarmBoardTab syncState={loadingState} t={t} onRetry={onRetry} />)
    expect(screen.getByTestId('swarm-board-loading')).toHaveTextContent('Loading swarm board…')

    rerender(<SwarmBoardTab syncState={errorState} t={t} onRetry={onRetry} />)
    expect(screen.getByTestId('swarm-board-error')).toHaveTextContent('HTTP 503 Unavailable')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          stream: { status: 'reconnecting', degraded: false, malformedFrameCount: 0 },
        })}
        t={t}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByTestId('swarm-board-sync-banner')).toHaveAttribute(
      'data-stream',
      'reconnecting',
    )

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          stream: {
            status: 'live',
            degraded: true,
            malformedFrameCount: 1,
            lastMalformedReason: 'Bad JSON',
          },
        })}
        t={t}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByTestId('swarm-board-sync-banner')).toHaveAttribute('data-degraded', 'true')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(2)

    rerender(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: fixture.snapshot,
          messages: fixture.messages,
          graph: fixture.graph,
          overview: fixture.overview,
          refreshError: {
            kind: 'network',
            endpoint: 'messages',
            message: 'Catch-up timeout',
          },
        })}
        t={t}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByTestId('swarm-board-sync-banner')).toHaveTextContent('Catch-up timeout')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(3)

    cleanup()
    render(<SwarmPlaygroundWorkbench initialLocale="en" />)
    const syncSelect = screen.getByRole('combobox', { name: 'Sync State' })
    await user.selectOptions(syncSelect, 'error')
    expect(screen.getByTestId('swarm-board-error')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.queryByTestId('swarm-board-error')).toBeNull()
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

    cleanup()
    const storage = createMemoryStorageAdapter()
    const pgPrefsStore = createPlaygroundPreferencesStore({ storage })
    const uiPrefsStore = createUiPreferencesStore({ storage })
    const renderedWorkbench = render(
      <SwarmPlaygroundWorkbench playgroundPrefsStore={pgPrefsStore} uiPrefsStore={uiPrefsStore} />,
    )
    expect(document.documentElement.lang).toBe('zh')
    await expectNoA11yViolations(renderedWorkbench.container)

    const workbench = screen.getByTestId('swarm-playground-workbench')
    const shellChildren = workbench.querySelectorAll(
      ':scope > header, :scope > div, :scope > div > div',
    )
    expect(shellChildren.length).toBeGreaterThan(0)
    for (const el of shellChildren) {
      expect(el.getAttribute('style')).toBeNull()
    }

    await user.click(screen.getByRole('button', { name: 'EN' }))
    expect(document.documentElement.lang).toBe('en')
    await user.click(screen.getByRole('button', { name: /Quota/i }))
    expect(pgPrefsStore.getSnapshot().locale).toBe('en')
    expect(pgPrefsStore.getSnapshot().scenario).toBe('quota')

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    expect(
      uiPrefsStore.getSnapshot().swarms[SWARM_SCENARIO_FIXTURES.quota.snapshot.swarmId]?.activeTab,
    ).toBe('members')
    expect(storage.getItem(UI_PREFS_STORAGE_KEY)).toBeTruthy()
    pgPrefsStore.dispose()
    uiPrefsStore.dispose()

    cleanup()
    render(
      <StrictMode>
        <SwarmPlaygroundWorkbench initialLocale="en" />
      </StrictMode>,
    )
    await user.click(screen.getByRole('button', { name: '中文' }))
    expect(document.documentElement.lang).toBe('zh')
    await user.click(screen.getByRole('button', { name: /Fork/i }))
    expect(
      screen.getByRole('heading', { name: SWARM_SCENARIO_FIXTURES.fork.snapshot.title }),
    ).toBeInTheDocument()
  })

  it('registers activity icon, mounts sidebarRight board, unifies 6 open-board entry points, and rejects malformed projections', async () => {
    const user = userEvent.setup()
    const registeredSlots: Array<{
      readonly descriptor: {
        readonly name: string
        readonly key?: string
        readonly id?: string
        readonly priority?: number
        readonly inject?: () => Record<string, unknown>
      }
      readonly component: ComponentType<Record<string, unknown>>
    }> = []
    const registeredUserTextRules: Array<{ readonly id: string }> = []
    const registeredEventDefinitions: Array<{ readonly kind: string }> = []
    const openedResources: string[] = []
    const effectDisposers: Array<() => void> = []
    let registeredActivitySource:
      | {
          readonly id: string
          readonly observe: (sessionId: string) => {
            readonly getSnapshot: () => readonly unknown[]
          }
        }
      | undefined
    let currentList: {
      readonly projectionsBySession: Record<string, { readonly values: Record<string, unknown> }>
    } = { projectionsBySession: {} }

    const slotRegistry = {
      inject: (_name: string, fn: () => unknown) => {
        fn()
        return () => {}
      },
      register: (
        descriptor: {
          readonly name: string
          readonly key?: string
          readonly id?: string
          readonly priority?: number
          readonly inject?: () => Record<string, unknown>
        },
        component: ComponentType<Record<string, unknown>>,
      ) => {
        registeredSlots.push({ descriptor, component })
        return () => {}
      },
    }

    const mockCtx = {
      effect: (fn: () => (() => void) | void) => {
        const result = fn()
        if (typeof result === 'function') effectDisposers.push(result)
        return result
      },
      locale: {
        register: () => () => {},
        bind: () => (key: string) => createClientTranslator('en')(key as never),
      },
      slots: slotRegistry,
      inject: (_deps: readonly string[], fn: (scope: Record<string, unknown>) => void) => {
        fn({
          sidebarRight: {
            openResource: (address: string) => {
              openedResources.push(address)
            },
          },
          sidebarRightTabs: { register: () => () => {} },
          slots: slotRegistry,
          effect: (effectFn: () => (() => void) | void) => {
            const result = effectFn()
            if (typeof result === 'function') effectDisposers.push(result)
            return result
          },
          uiConversation: {
            events: {
              register: (definition: { readonly kind: string }) => {
                registeredEventDefinitions.push(definition)
                return () => {}
              },
            },
            userText: {
              register: (rule: { readonly id: string }) => {
                registeredUserTextRules.push(rule)
                return () => {}
              },
            },
          },
          sessions: {
            list: {
              getSnapshot: () => currentList,
              subscribe: () => () => {},
            },
          },
          sessionActivities: {
            registerSource: (source: typeof registeredActivitySource) => {
              registeredActivitySource = source
              return () => {}
            },
          },
        })
        return () => {}
      },
    }

    clientPlugin.apply(mockCtx as never)

    const activityIconEntry = registeredSlots.find(
      (entry) =>
        entry.descriptor.name === 'conversation.session.panel.activity.icon' &&
        entry.descriptor.key === 'agy-swarm',
    )
    expect(activityIconEntry).toBeDefined()

    expect(registeredActivitySource?.id).toBe('agy-swarm')
    const observation = registeredActivitySource!.observe('sess-1')
    const firstEmpty = observation.getSnapshot()
    const secondEmpty = observation.getSnapshot()
    expect(firstEmpty).toBe(secondEmpty)
    expect(firstEmpty).toEqual([])

    const fixture = SWARM_SCENARIO_FIXTURES.default
    currentList = {
      projectionsBySession: {
        'sess-1': { values: { agySwarm: fixture.snapshot } },
      },
    }
    const firstPopulated = observation.getSnapshot()
    const secondPopulated = observation.getSnapshot()
    expect(firstPopulated).toBe(secondPopulated)
    expect(firstPopulated.length).toBeGreaterThan(0)

    const sectionEntry = registeredSlots.find(
      (entry) => entry.descriptor.name === 'conversation.session.panel.section',
    )!
    const { container } = render(
      createElement(sectionEntry.component, {
        sessionId: 'non-swarm-session',
        useSessions: (selector: (s: typeof currentList) => unknown) => selector(currentList),
        openBoard: () => {},
        t: createClientTranslator('en'),
      }),
    )
    expect(container.firstChild).toBeNull()

    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.input.dock' &&
          entry.descriptor.id === 'agy-swarm',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.commandview' &&
          entry.descriptor.key === 'agy-swarm',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some((entry) => entry.descriptor.name === 'conversation.chat.turnTail'),
    ).toBe(false)
    expect(registeredEventDefinitions.some((def) => def.kind === 'agy-swarm-run')).toBe(true)
    const runSlotEntry = registeredSlots.find(
      (entry) =>
        entry.descriptor.name === 'conversation.chat.node' &&
        entry.descriptor.key === 'agy-swarm-run',
    )
    expect(runSlotEntry).toBeDefined()
    for (const toolName of ['swarm', 'post_message', 'read_board', 'swarm_wait']) {
      expect(
        registeredSlots.some(
          (entry) =>
            entry.descriptor.name === 'tool.call.toolview' && entry.descriptor.key === toolName,
        ),
      ).toBe(true)
    }
    expect(registeredUserTextRules.some((rule) => rule.id === 'agy-swarm-command')).toBe(true)
    expect(registeredUserTextRules.some((rule) => rule.id === 'agy-swarm-board-wake')).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.user.text.node' &&
          entry.descriptor.key === 'agy-swarm-command',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.user.text.node' &&
          entry.descriptor.key === 'agy-swarm-board-wake',
      ),
    ).toBe(true)
    expect(
      registeredSlots.some(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-trigger' &&
          entry.descriptor.priority === -10,
      ),
    ).toBe(true)

    const finishedSnapshot = {
      ...fixture.snapshot,
      finished: true,
      members: fixture.snapshot.members.map((member) =>
        member.role === 'worker'
          ? { ...member, state: 'working' as const, finished: false }
          : member,
      ),
    }
    currentList = {
      projectionsBySession: {
        'sess-finished': { values: { agySwarm: finishedSnapshot } },
      },
    }
    const finishedActivities = registeredActivitySource!
      .observe('sess-finished')
      .getSnapshot() as ReadonlyArray<{ readonly id: string; readonly status: string }>
    expect(finishedActivities.length).toBeGreaterThan(0)
    expect(finishedActivities.every((item) => item.status === 'done')).toBe(true)

    const renderedRun = render(
      createElement(runSlotEntry!.component, {
        node: {
          data: {
            snapshot: finishedSnapshot,
            firstSeq: 12,
            lastSeq: 80,
            updatedAt: 1000,
          },
        },
        openBoard: () => {},
        openGraph: () => {},
        openWorkerChat: () => {},
        t: createClientTranslator('en'),
      }),
    )
    expect(within(renderedRun.container).getByTestId('swarm-run-panel')).toHaveAttribute(
      'data-phase',
      'finished',
    )

    currentList = {
      projectionsBySession: {
        'sess-bad': {
          values: {
            agySwarm: { swarmId: 'broken', members: 'not-an-array' },
          },
        },
      },
    }
    expect(registeredActivitySource!.observe('sess-bad').getSnapshot()).toEqual([])

    const sidebarEntry = registeredSlots.find(
      (entry) => entry.descriptor.name === 'sidebar.right.pane.tab',
    )
    expect(sidebarEntry).toBeDefined()

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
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

    try {
      const openWorkerSpy = vi.fn()
      const sidebarRender = render(
        createElement(sidebarEntry!.component, {
          sessionId: fixture.snapshot.swarmId,
          useTabInfo: () => ({
            tab: {
              navigation: {
                address: `dsh-resource://agy-swarm/session/${fixture.snapshot.swarmId}`,
              },
              actions: { openResource: openWorkerSpy },
            },
          }),
          t: createClientTranslator('en'),
        }),
      )

      const boardTabBtn = await within(sidebarRender.container).findByRole('tab', { name: 'Board' })
      expect(boardTabBtn).toHaveAttribute('aria-selected', 'true')

      const runHandlers = runSlotEntry!.descriptor.inject!() as {
        readonly openBoard: (id: string) => void
        readonly openGraph: (id: string) => void
      }
      runHandlers.openGraph(fixture.snapshot.swarmId)
      await waitFor(() => {
        expect(within(sidebarRender.container).getByRole('tab', { name: 'Graph' })).toHaveAttribute(
          'aria-selected',
          'true',
        )
      })

      const openBoardSlotNames: Array<{
        readonly name: string
        readonly key?: string
      }> = [
        { name: 'conversation.session.panel.section' },
        { name: 'conversation.input.dock' },
        { name: 'conversation.chat.node', key: 'agy-swarm-run' },
        { name: 'conversation.user.text.node', key: 'agy-swarm-command' },
        { name: 'conversation.user.text.node', key: 'agy-swarm-board-wake' },
        { name: 'conversation.chat.node', key: 'turn-trigger' },
      ]

      for (const spec of openBoardSlotNames) {
        await user.click(within(sidebarRender.container).getByRole('tab', { name: 'Members' }))
        expect(
          within(sidebarRender.container).getByRole('tab', { name: 'Members' }),
        ).toHaveAttribute('aria-selected', 'true')
        const slot = registeredSlots.find(
          (entry) =>
            entry.descriptor.name === spec.name &&
            (spec.key === undefined || entry.descriptor.key === spec.key),
        )
        expect(slot?.descriptor.inject).toBeDefined()
        const handlers = slot!.descriptor.inject!() as { readonly openBoard: (id: string) => void }
        handlers.openBoard(fixture.snapshot.swarmId)
        await waitFor(() => {
          expect(
            within(sidebarRender.container).getByRole('tab', { name: 'Board' }),
          ).toHaveAttribute('aria-selected', 'true')
        })
      }

      expect(
        openedResources.filter(
          (addr) => addr === `dsh-resource://agy-swarm/session/${fixture.snapshot.swarmId}`,
        ).length,
      ).toBe(7)

      const turnTriggerSlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-trigger',
      )
      expect(turnTriggerSlot).toBeDefined()
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const crashingNode = {
        data: {
          time: 1700000000000,
          content: [{ type: 'text', text: 'Native trigger payload preserved' }],
          get source(): never {
            throw new Error('corrupted trigger source')
          },
        },
      }
      const triggerRender = render(
        createElement(turnTriggerSlot!.component, {
          sessionId: fixture.snapshot.swarmId,
          node: crashingNode,
          useSessions: (selector: (s: typeof currentList) => unknown) => selector(currentList),
          openBoard: () => {},
          t: createClientTranslator('en'),
        }),
      )
      expect(
        within(triggerRender.container).getByTestId('swarm-turn-trigger-fallback'),
      ).toHaveTextContent('Native trigger payload preserved')
      triggerRender.rerender(
        createElement(turnTriggerSlot!.component, {
          sessionId: 'sess-recovered',
          node: {
            data: {
              time: 1700000001000,
              content: [{ type: 'text', text: 'Recovered trigger' }],
              source: { kind: 'goal' },
            },
          },
          useSessions: (selector: (s: typeof currentList) => unknown) => selector(currentList),
          openBoard: () => {},
          t: createClientTranslator('en'),
        }),
      )
      expect(
        within(triggerRender.container).queryByTestId('swarm-turn-trigger-fallback'),
      ).toBeNull()
      expect(within(triggerRender.container).getByText('Continuing goal')).toBeInTheDocument()
      errorSpy.mockRestore()

      for (const dispose of effectDisposers) {
        dispose()
      }
      effectDisposers.length = 0

      const fetchCountBefore = fetchSpy.mock.calls.length
      runHandlers.openBoard(fixture.snapshot.swarmId)
      expect(fetchSpy.mock.calls.length).toBe(fetchCountBefore)
    } finally {
      fetchSpy.mockRestore()
      for (const dispose of effectDisposers) {
        dispose()
      }
    }
  })

  it('renders SwarmStatusBar for active swarms and hides once finished', async () => {
    const user = userEvent.setup()
    const onOpenBoard = vi.fn()
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()
    const activeSnapshot = {
      ...SWARM_SCENARIO_FIXTURES.stall.snapshot,
      members: SWARM_SCENARIO_FIXTURES.stall.snapshot.members.map((member) =>
        member.name === 'coordinator'
          ? { ...member, state: 'waiting' as const }
          : member.name === 'stuck'
            ? { ...member, state: 'working' as const, dsh_session_id: 'child-stuck' }
            : member,
      ),
    }

    const { container, rerender } = render(
      <SwarmStatusBar
        snapshot={activeSnapshot}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )

    const bar = screen.getByTestId('swarm-status-bar')
    expect(within(bar).getByText('1/2 running')).toBeInTheDocument()
    expect(within(bar).getByText('Coordinator waiting')).toBeInTheDocument()
    expect(within(bar).getByText(/#4 @stuck/)).toBeInTheDocument()

    await user.click(within(bar).getByRole('button', { name: /@stuck/ }))
    expect(onOpenWorkerChat).toHaveBeenCalledTimes(1)
    expect(onOpenWorkerChat.mock.calls[0]?.[0]?.name).toBe('stuck')

    await user.click(within(bar).getByRole('button', { name: 'Open Swarm Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    rerender(
      <SwarmStatusBar
        snapshot={SWARM_SCENARIO_FIXTURES.default.snapshot}
        t={createClientTranslator('en')}
        onOpenBoard={onOpenBoard}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders SwarmCommandCard and SwarmToolCard phases', async () => {
    const user = userEvent.setup()
    const t = createClientTranslator('en')

    const renderedCards = render(
      <div>
        <SwarmCommandCard
          node={{
            args: 'Build tank game',
            outcome: { kind: 'success', text: 'Activated\nswarm-1' },
          }}
          t={t}
        />
        <SwarmToolCard phase="preparing" toolName="swarm" block={{}} t={t} />
        <SwarmToolCard
          phase="start"
          toolName="post_message"
          block={{ argsRaw: JSON.stringify({ text: 'Hello board' }) }}
          t={t}
        />
        <SwarmToolCard
          phase="result"
          toolName="read_board"
          block={{
            kind: 'result',
            call: { argsRaw: JSON.stringify({ since: 3 }) },
            content: [{ type: 'text', text: '#4 @api checkpoint ready' }],
          }}
          t={t}
        />
      </div>,
    )

    const cmd = screen.getByTestId('swarm-command-card')
    await user.click(within(cmd).getByRole('button'))
    expect(within(cmd).getByText(/swarm-1/)).toBeInTheDocument()

    expect(screen.getByTestId('swarm-tool-card-swarm')).toHaveAttribute('data-state', 'preparing')
    expect(screen.getByTestId('swarm-tool-card-post_message')).toHaveAttribute(
      'data-state',
      'running',
    )

    const readCard = screen.getByTestId('swarm-tool-card-read_board')
    expect(readCard).toHaveAttribute('data-state', 'ok')
    await user.click(within(readCard).getByRole('button'))
    expect(within(readCard).getByText('#4 @api checkpoint ready')).toBeInTheDocument()
    await expectNoA11yViolations(renderedCards.container)
  })

  it('supports board filter chips, collapsible long markdown posts, and active/terminated member grouping', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const longBody = [
      'Here is **progress** on #1:',
      '- item one',
      '- item two',
      '```ts',
      'export const ok = true',
      '```',
      'Extra trailing detail: '.repeat(18),
    ].join('\n')

    const messages = [
      ...base.messages,
      {
        seq: 7,
        agent: 'api',
        text: longBody,
        time: '2026-12-10T12:05:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 8,
        agent: 'coordinator',
        text: '@api Build module and post `@coordinator [done]` when ready.',
        time: '2026-12-10T12:06:00.000Z',
        channel: 'main',
        mentions: ['api'],
      },
    ]

    const snapshot = {
      ...base.snapshot,
      members: base.snapshot.members.map((member) =>
        member.name === 'verifier' ? { ...member, killed: true, state: 'killed' as const } : member,
      ),
    }

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot,
          messages,
          graph: base.graph,
          overview: base.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )

    const clampedBody = screen.getByText('export const ok = true').closest('[data-clamped]')
    expect(clampedBody).toHaveAttribute('data-clamped', 'true')
    await user.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument()
    expect(clampedBody).toHaveAttribute('data-clamped', 'false')

    const singleChannelMessages = messages.filter((msg) => msg.channel === 'main')
    const singleChannelSnapshot = {
      ...snapshot,
      channels: snapshot.channels.filter((ch) => ch.name === 'main'),
    }
    expect(screen.getByRole('combobox', { name: 'Channel filter' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Milestones' }))
    const milestonePosts = screen.getAllByTestId('swarm-board-post')
    expect(milestonePosts.length).toBeGreaterThan(0)
    expect(
      milestonePosts.every((el) => /\[(done|checkpoint)\]|@system/i.test(el.textContent ?? '')),
    ).toBe(true)
    expect(milestonePosts.some((el) => el.dataset['seq'] === '8')).toBe(false)

    await user.click(screen.getByRole('button', { name: '[done]' }))
    const donePosts = screen.getAllByTestId('swarm-board-post')
    expect(donePosts.length).toBeGreaterThan(0)
    expect(donePosts.every((el) => /\[done\]/i.test(el.textContent ?? ''))).toBe(true)
    expect(donePosts.some((el) => el.dataset['seq'] === '8')).toBe(false)

    await user.click(screen.getByRole('button', { name: '@coordinator' }))
    const coordPosts = screen.getAllByTestId('swarm-board-post')
    expect(coordPosts.every((el) => /@coordinator/.test(el.textContent ?? ''))).toBe(true)

    await user.click(screen.getByRole('tab', { name: 'Members' }))
    const activeGroup = screen.getByRole('region', { name: 'Active members' })
    const terminatedGroup = screen.getByRole('region', { name: 'Terminated members' })
    expect(within(activeGroup).getByText('@coordinator')).toBeInTheDocument()
    expect(within(activeGroup).getAllByText('done').length).toBeGreaterThan(0)
    expect(within(terminatedGroup).getByText('@verifier')).toBeInTheDocument()

    cleanup()
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: singleChannelSnapshot,
          messages: singleChannelMessages,
          graph: base.graph,
          overview: base.overview,
        })}
        t={createClientTranslator('en')}
      />,
    )
    expect(screen.queryByRole('combobox', { name: 'Channel filter' })).toBeNull()
  })

  it('supports Graph replay scrubber, @all toggle, legend, and Jump-to-Board navigation', async () => {
    const user = userEvent.setup()
    const base = SWARM_SCENARIO_FIXTURES.default
    const messages = [
      ...base.messages,
      {
        seq: 7,
        agent: 'coordinator',
        text: '@all final broadcast check',
        time: '2026-12-10T12:05:00.000Z',
        channel: 'main',
        mentions: [],
        all: true as const,
      },
    ]

    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages,
          graph: base.graph,
          overview: base.overview,
        })}
        initialTab="graph"
        t={createClientTranslator('en')}
      />,
    )

    expect(screen.getByTestId('swarm-graph-panel')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-graph-all-badge')).toHaveTextContent('@all 1')
    expect(screen.queryByTestId('swarm-graph-edge-coordinator-verifier')).toBeNull()

    await user.click(screen.getByTestId('swarm-graph-expand-all'))
    expect(screen.getByTestId('swarm-graph-edge-coordinator-verifier')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Jump to start' }))
    expect(screen.getByTestId('swarm-graph-stats')).toHaveTextContent('0/7 posts over 0s')

    await user.click(screen.getByTestId('swarm-graph-live'))
    const preview = screen.getByTestId('swarm-graph-preview')
    await user.click(within(preview).getByRole('button', { name: 'Jump to #7' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(
      screen.getAllByTestId('swarm-board-post').find((el) => el.dataset['seq'] === '7')?.dataset[
        'highlighted'
      ],
    ).toBe('true')

    await user.click(screen.getByRole('tab', { name: 'Graph' }))
    await user.click(screen.getByTestId('swarm-graph-node-coordinator'))
    await user.click(screen.getByTestId('swarm-graph-filter-agent'))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
    expect(
      screen
        .getAllByTestId('swarm-board-post')
        .every((el) => (el.textContent ?? '').includes('@coordinator')),
    ).toBe(true)

    await user.click(screen.getByRole('tab', { name: 'Overview' }))
    await user.click(screen.getByRole('button', { name: '#4' }))
    expect(screen.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')

    cleanup()
    const onOverviewOpenChat = vi.fn<(member: SwarmMemberView) => void>()
    render(
      <SwarmBoardTab
        syncState={createStaticBoardSyncState({
          snapshot: base.snapshot,
          messages,
          graph: base.graph,
          overview: { status: 'empty' },
        })}
        initialTab="overview"
        t={createClientTranslator('en')}
        onOpenWorkerChat={onOverviewOpenChat}
      />,
    )
    const chatButtons = screen.getAllByRole('button', { name: 'Chat' })
    expect(chatButtons.length).toBeGreaterThan(0)
    await user.click(chatButtons[0]!)
    expect(onOverviewOpenChat).toHaveBeenCalledTimes(1)

    cleanup()
    const onStandaloneJump = vi.fn()
    render(
      <SwarmGraphPanel
        snapshot={base.snapshot}
        messages={messages}
        graph={base.graph}
        t={createClientTranslator('en')}
        onJumpToBoardSeq={onStandaloneJump}
      />,
    )
    await user.click(screen.getByTestId('swarm-graph-hide-inactive'))
    expect(screen.getByTestId('swarm-graph-node-coordinator')).toBeInTheDocument()
  })

  it('matches only leading /agy-swarm tokens and opens board when interactive', async () => {
    const user = userEvent.setup()
    const { commandRule: swarmCommandUserTextRule } = captureRegisteredUserTextRules()
    const read = () => undefined

    expect(swarmCommandUserTextRule.match('/agy-swarm build game', 0, { read })).toEqual({
      id: 'agy-swarm-command',
      start: 0,
      end: 10,
      data: { name: 'agy-swarm' },
    })
    expect(swarmCommandUserTextRule.match('  /agy-swarm check', 0, { read })).toEqual({
      id: 'agy-swarm-command',
      start: 2,
      end: 12,
      data: { name: 'agy-swarm' },
    })
    expect(swarmCommandUserTextRule.match('explain /agy-swarm flow', 0, { read })).toBeUndefined()
    expect(swarmCommandUserTextRule.match('/agy-swarm-v2', 0, { read })).toBeUndefined()

    const onOpenBoard = vi.fn()
    const t = createClientTranslator('en')
    const { rerender } = render(
      <SwarmCommandPill raw="/agy-swarm" interactive t={t} onOpenBoard={onOpenBoard} />,
    )
    const buttonPill = screen.getByTestId('swarm-command-pill')
    expect(buttonPill.tagName).toBe('BUTTON')
    await user.click(buttonPill)
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    rerender(
      <SwarmCommandPill raw="/agy-swarm" interactive={false} t={t} onOpenBoard={onOpenBoard} />,
    )
    expect(screen.getByTestId('swarm-command-pill').tagName).toBe('SPAN')
  })

  it('renders Swarm board-wake rows with parsed markdown and keeps DSH fallback for other triggers', async () => {
    const user = userEvent.setup()
    const onOpenBoard = vi.fn()
    const t = createClientTranslator('en')
    const fullEnvelope = [
      '[board] 1 message from echo (#2)',
      '(wake mode: mentions)',
      'trigger: #2',
      'You still get every message since your cursor; nothing is lost.',
      '',
      '**#2 @echo**: @coordinator [done] verified pass',
      '',
      'Cursor: you have read up to #1. Use read_board{since:1} to page, then swarm_wait{since:<last seq you read>} when you are done.',
    ].join('\n')

    const renderedTriggers = render(
      <div>
        <SwarmTurnTriggerView
          node={{
            data: {
              time: 1796894500000,
              content: [{ type: 'text', text: fullEnvelope }],
              source: {
                kind: 'agy-swarm/board-wake',
                form: 'notice',
                summary: '#2 @echo: @coordinator [done]',
              },
            },
          }}
          t={t}
          onOpenBoard={onOpenBoard}
        />
        <SwarmTurnTriggerView
          node={{
            data: {
              time: 1796894500000,
              content: [{ type: 'text', text: 'Goal updated' }],
              source: { kind: 'goal' },
            },
          }}
          t={t}
        />
        <SwarmTurnTriggerView
          node={{
            data: {
              time: 1796894500000,
              content: [],
              source: { kind: 'retry' },
            },
          }}
          t={t}
        />
      </div>,
    )

    const compactRow = screen.getByTestId('swarm-board-wake-row')
    expect(compactRow).toHaveTextContent('#2 @echo: @coordinator [done]')
    await user.click(within(compactRow).getByRole('button', { name: 'Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    const toggle = within(compactRow).getByRole('button', { expanded: false })
    await user.click(toggle)
    const parsedPanel = within(compactRow).getByTestId('swarm-board-wake-parsed')
    expect(within(parsedPanel).getByText(/verified pass/)).toBeInTheDocument()
    expect(within(parsedPanel).queryByText(/wake mode: mentions/)).toBeNull()
    expect(within(parsedPanel).queryByText(/Cursor: you have read up to/)).toBeNull()

    await user.click(within(compactRow).getByTestId('swarm-board-wake-raw-toggle'))
    expect(within(parsedPanel).getByText(/Cursor: you have read up to/)).toBeInTheDocument()

    expect(screen.getByText('Continuing goal')).toBeInTheDocument()
    expect(screen.getByText('Continuation requested')).toBeInTheDocument()
    await expectNoA11yViolations(renderedTriggers.container)
  })

  it('matches strict legacy [board] envelopes and renders phrasing-safe wake cards', async () => {
    const user = userEvent.setup()
    const { legacyWakeRule: swarmLegacyWakeUserTextRule } = captureRegisteredUserTextRules()
    const read = () => undefined
    const envelope = [
      '[board] 1 message from greet (#3)',
      '(wake mode: mentions)',
      'trigger: #3',
      'You still get every message since your cursor; nothing is lost.',
      '',
      '**#3 @greet**: @coordinator [done] greet.mjs created.',
      '',
      'Cursor: you have read up to #2. Use read_board{since:2} to page, then swarm_wait{since:<last seq you read>} when you are done.',
    ].join('\n')

    expect(swarmLegacyWakeUserTextRule.match(envelope, 0, { read })).toEqual({
      id: 'agy-swarm-board-wake',
      start: 0,
      end: envelope.length,
      data: { kind: 'board-wake' },
    })
    expect(swarmLegacyWakeUserTextRule.match('explain [board] format', 0, { read })).toBeUndefined()

    const onOpenBoard = vi.fn()
    const t = createClientTranslator('en')
    const { rerender } = render(
      <span>
        <SwarmLegacyWakeBubble raw={envelope} interactive t={t} onOpenBoard={onOpenBoard} />
      </span>,
    )

    const card = screen.getByTestId('swarm-legacy-wake-card')
    expect(within(card).queryByTestId('swarm-legacy-wake-parsed')).toBeNull()
    expect(within(card).queryByText(/wake mode: mentions/)).toBeNull()

    await user.click(within(card).getByRole('button', { name: 'Board' }))
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    await user.click(within(card).getByRole('button', { expanded: false }))
    const body = within(card).getByTestId('swarm-legacy-wake-parsed')
    expect(within(body).getByText(/greet\.mjs created\./)).toBeInTheDocument()
    expect(within(body).queryByText(/Cursor: you have read up to/)).toBeNull()

    await user.click(within(card).getByTestId('swarm-legacy-wake-raw-toggle'))
    expect(within(body).getByText(/Cursor: you have read up to/)).toBeInTheDocument()

    rerender(
      <span>
        <SwarmLegacyWakeBubble raw={envelope} interactive={false} t={t} onOpenBoard={onOpenBoard} />
      </span>,
    )
    expect(screen.getByTestId('swarm-legacy-wake-inline')).toHaveTextContent('#3 @greet:')
  })
})
