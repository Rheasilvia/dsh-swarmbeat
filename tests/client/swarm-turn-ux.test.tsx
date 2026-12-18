import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement, type ComponentProps, type ComponentType } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import {
  createPromptSuggestionDismissalStore,
  en,
  resolvePromptSuggestion,
  SwarmCommandCard,
  SwarmInputPlaceholder,
  SwarmPromptFillButton,
  SwarmSessionSection,
  SwarmStatusBar,
  SwarmToolCard,
  SwarmTurnProcessView,
  SwarmTurnTailWaiting,
  SwarmTurnTriggerView,
  zh,
} from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { applyClientPlugin, type SessionListSnapshot } from './helpers/client-slot-harness.ts'
import { createClientTranslator } from './helpers/translator.ts'

function makeTurnLocation(opts: {
  readonly turn: number
  readonly status: 'open' | 'closed'
  readonly durationMs?: number
  readonly reasonKind?: 'end_turn' | 'aborted' | 'interrupted' | 'error'
}) {
  const startTime = 1_700_000_000_000
  const endTime = startTime + (opts.durationMs ?? 46_000)
  return {
    kind: 'turn' as const,
    turn: {
      turn: opts.turn,
      status: opts.status,
      start: { seq: 1, time: startTime, type: 'turn/start' as const, data: { turn: opts.turn } },
      end:
        opts.status === 'closed'
          ? {
              seq: 5,
              time: endTime,
              type: 'turn/end' as const,
              data: {
                turn: opts.turn,
                reason: { kind: opts.reasonKind ?? 'end_turn' },
              },
            }
          : undefined,
      steps: [],
      data: {
        get: () => undefined,
        source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
      },
    },
  }
}

function makeChatStore(opts: {
  readonly turnOrder: readonly number[]
  readonly openTurn?: number
  readonly turnSwarmMap?: Readonly<Record<number, readonly unknown[]>>
}) {
  return {
    timeline: {
      turnOrder: opts.turnOrder,
      turns: new Map(
        opts.turnOrder.map((t) => [
          t,
          { status: opts.openTurn === t ? ('open' as const) : ('closed' as const) },
        ]),
      ),
    },
    nodes: {
      turnDataSource: (turn: number) => ({
        getSnapshot: () => opts.turnSwarmMap?.[turn] ?? [],
        subscribe: () => () => {},
      }),
    },
  }
}

function makeActiveSnapshot(
  overrides: Partial<SwarmProjectionSnapshot> = {},
): SwarmProjectionSnapshot {
  const base = SWARM_SCENARIO_FIXTURES.default.snapshot
  return {
    ...base,
    finished: false,
    members: base.members.map((member) => {
      if (member.name === 'coordinator') {
        return { ...member, state: 'waiting' as const }
      }
      if (member.name === 'api') {
        return { ...member, state: 'working' as const }
      }
      return { ...member, state: 'waiting' as const }
    }),
    ...overrides,
  }
}

describe('Swarm turn UX, tail waiting, and reactive input placeholder', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('indexes agy-swarm-turn-state hidden nodes for in-turn snapshots and ignores session-level snapshots', () => {
    const { registeredEventDefinitions, disposeEffects } = applyClientPlugin()
    try {
      const def = registeredEventDefinitions.find((item) => item.kind === 'agy-swarm-turn-state')
      expect(def).toBeDefined()
      expect(def?.match({ type: 'user/message', seq: 1 } as never)).toBeNull()

      const activeSnapshot = makeActiveSnapshot()
      const stateEvent = {
        seq: 10,
        time: 1_700_000_010_000,
        type: 'plugin:agy-swarm/state',
        data: activeSnapshot,
      }
      expect(def?.match(stateEvent as never)).toEqual({ id: '10', role: 'start' })

      const started = def!.start(
        {} as never,
        { event: stateEvent, role: 'start', location: { kind: 'session' } } as never,
        {} as never,
      ) as { finished: boolean; hasWorkers: boolean }
      expect(started).toEqual({
        finished: false,
        hasWorkers: true,
      })

      expect(
        def?.buildViewNode?.({
          key: 'k-session',
          kind: 'agy-swarm-turn-state',
          id: '10',
          matches: [],
          start: { event: stateEvent, role: 'start', location: { kind: 'session' } },
          state: started,
          current: new Map(),
        } as never),
      ).toBeNull()

      const inTurnNode = def?.buildViewNode?.({
        key: 'k-turn',
        kind: 'agy-swarm-turn-state',
        id: '10',
        matches: [],
        start: {
          event: stateEvent,
          role: 'start',
          location: makeTurnLocation({ turn: 2, status: 'closed' }),
        },
        state: started,
        current: new Map(),
      } as never)
      expect(inTurnNode).toMatchObject({
        kind: 'agy-swarm-turn-state',
        visibility: 'hidden',
        data: started,
      })
    } finally {
      disposeEffects()
    }
  })

  it('renders Coordinated in Xs on intermediate Swarm turns and Completed in Xs on [done] / non-Swarm turns', async () => {
    const user = userEvent.setup()
    const enT = createClientTranslator('en')
    const zhT = createClientTranslator('zh')
    const setOpen = vi.fn()

    const { container, rerender } = render(
      <main>
        <SwarmTurnProcessView
          node={{
            data: { turn: 2 },
            location: makeTurnLocation({ turn: 2, status: 'closed', durationMs: 46_000 }) as never,
          }}
          turnProcess={{
            hasContent: true,
            spec: {} as never,
            foldable: true,
            open: false,
            setOpen,
          }}
          turnSwarm={{ finished: false, hasWorkers: true }}
          t={enT}
        />
      </main>,
    )

    const button = screen.getByTestId('swarm-turn-process')
    expect(button).toHaveAttribute('data-mode', 'swarm-coordinated')
    expect(button).toHaveTextContent('Coordinated in 46s')
    await expectNoA11yViolations(container)
    await user.click(button)
    expect(setOpen).toHaveBeenCalledWith(true)

    rerender(
      <main>
        <SwarmTurnProcessView
          node={{
            data: { turn: 2 },
            location: makeTurnLocation({ turn: 2, status: 'closed', durationMs: 46_000 }) as never,
          }}
          turnProcess={{
            hasContent: true,
            spec: {} as never,
            foldable: true,
            open: false,
            setOpen,
          }}
          turnSwarm={{ finished: false, hasWorkers: true }}
          t={zhT}
        />
      </main>,
    )
    expect(screen.getByTestId('swarm-turn-process')).toHaveTextContent('已协调，用时 46秒')

    rerender(
      <main>
        <SwarmTurnProcessView
          node={{
            data: { turn: 3 },
            location: makeTurnLocation({ turn: 3, status: 'closed', durationMs: 12_000 }) as never,
          }}
          turnProcess={{
            hasContent: true,
            spec: {} as never,
            foldable: true,
            open: false,
            setOpen,
          }}
          turnSwarm={{ finished: true, hasWorkers: true }}
          t={enT}
        />
      </main>,
    )
    expect(screen.getByTestId('swarm-turn-process')).toHaveAttribute('data-mode', 'native')
    expect(screen.getByTestId('swarm-turn-process')).toHaveTextContent('Completed in 12s')

    rerender(
      <main>
        <SwarmTurnProcessView
          node={{
            data: { turn: 1 },
            location: makeTurnLocation({
              turn: 1,
              status: 'closed',
              durationMs: 8_000,
              reasonKind: 'aborted',
            }) as never,
          }}
          turnProcess={{
            hasContent: true,
            spec: {} as never,
            foldable: true,
            open: true,
            setOpen,
          }}
          turnSwarm={{ finished: false, hasWorkers: true }}
          t={enT}
        />
      </main>,
    )
    expect(screen.getByTestId('swarm-turn-process')).toHaveTextContent('Stopped')
    expect(screen.getByTestId('swarm-turn-process')).toBeDisabled()
  })

  it('wires SwarmTurnProcessSlot and SwarmTurnTailSlot to ChatNodeStore and timeline state', async () => {
    const activeSnapshot = makeActiveSnapshot()
    const currentList: SessionListSnapshot = {
      projectionsBySession: {
        'sess-1': { values: { agySwarm: activeSnapshot } },
      },
    }
    const { registeredSlots, disposeEffects } = applyClientPlugin({
      getSessionList: () => currentList,
    })

    try {
      const turnProcessSlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-process',
      )
      const turnTailSlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.turnTail' &&
          entry.descriptor.id === 'agy-swarm-waiting',
      )
      expect(turnProcessSlot).toBeDefined()
      expect(turnProcessSlot?.descriptor.priority).toBe(-10)
      expect(turnTailSlot).toBeDefined()

      const chatStore = makeChatStore({
        turnOrder: [1, 2],
        turnSwarmMap: {
          1: [],
          2: [{ finished: false, hasWorkers: true }],
        },
      })

      const processRender = render(
        createElement(turnProcessSlot!.component, {
          sessionId: 'sess-1',
          node: {
            data: {
              turn: 2,
              controlAnchorSeq: 1,
              processStartSeq: 1,
              answerAnchorSeq: 5,
              answerStep: 1,
              inlineReasoning: false,
              messageCount: 0,
              toolCallCount: 1,
              subagentCount: 0,
            },
            location: makeTurnLocation({ turn: 2, status: 'closed', durationMs: 31_000 }),
          },
          turnProcess: {
            hasContent: true,
            spec: {},
            foldable: true,
            open: false,
            setOpen: vi.fn(),
          },
          useChat: (selector: (chat: typeof chatStore) => unknown) => selector(chatStore),
          t: createClientTranslator('en'),
        }),
      )
      expect(within(processRender.container).getByTestId('swarm-turn-process')).toHaveTextContent(
        'Coordinated in 31s',
      )

      const tailLatest = render(
        createElement(turnTailSlot!.component, {
          sessionId: 'sess-1',
          turn: { turn: 2 },
          seq: 8,
          useSessions: (selector: (list: SessionListSnapshot) => unknown) => selector(currentList),
          useChat: (selector: (chat: typeof chatStore) => unknown) => selector(chatStore),
          t: createClientTranslator('en'),
        }),
      )
      const waitRow = within(tailLatest.container).getByTestId('swarm-turn-tail-waiting')
      expect(waitRow).toHaveTextContent('Workers running: @api…')
      await expectNoA11yViolations(tailLatest.container)

      const tailEarlier = render(
        createElement(turnTailSlot!.component, {
          sessionId: 'sess-1',
          turn: { turn: 1 },
          seq: 4,
          useSessions: (selector: (list: SessionListSnapshot) => unknown) => selector(currentList),
          useChat: (selector: (chat: typeof chatStore) => unknown) => selector(chatStore),
          t: createClientTranslator('en'),
        }),
      )
      expect(tailEarlier.container.firstChild).toBeNull()

      const openChatStore = makeChatStore({ turnOrder: [1, 2, 3], openTurn: 3 })
      const tailWhileOpen = render(
        createElement(turnTailSlot!.component, {
          sessionId: 'sess-1',
          turn: { turn: 2 },
          seq: 8,
          useSessions: (selector: (list: SessionListSnapshot) => unknown) => selector(currentList),
          useChat: (selector: (chat: typeof openChatStore) => unknown) => selector(openChatStore),
          t: createClientTranslator('en'),
        }),
      )
      expect(tailWhileOpen.container.firstChild).toBeNull()
    } finally {
      disposeEffects()
    }
  })

  it('registers reactive conversation.input.placeholder only while live workers are active', () => {
    const planningOnly = makeActiveSnapshot({
      members: [
        {
          ...SWARM_SCENARIO_FIXTURES.default.snapshot.members[0]!,
          name: 'coordinator',
          role: 'coordinator',
          state: 'working',
        },
      ],
    })
    let currentList: SessionListSnapshot = {
      projectionsBySession: {
        'sess-1': { values: { agySwarm: planningOnly } },
      },
    }

    const { registeredSlots, notifySessionList, disposeEffects } = applyClientPlugin({
      getSessionList: () => currentList,
    })

    try {
      const findPlaceholderSlot = () =>
        registeredSlots.find((entry) => entry.descriptor.name === 'conversation.input.placeholder')

      expect(findPlaceholderSlot()).toBeUndefined()

      const workersRunningSnap = makeActiveSnapshot()
      currentList = {
        projectionsBySession: {
          'sess-1': { values: { agySwarm: workersRunningSnap } },
        },
      }
      act(() => {
        notifySessionList()
      })

      const activeSlot = findPlaceholderSlot()
      expect(activeSlot).toBeDefined()
      expect(activeSlot?.descriptor.select?.({ sessionId: 'sess-1' } as never)).toEqual({
        active: true,
      })
      expect(activeSlot?.descriptor.select?.({ sessionId: 'other-sess' } as never)).toBeNull()

      const renderedWait = render(
        createElement(activeSlot!.component, {
          sessionId: 'sess-1',
          matched: { active: true },
          useSessions: (selector: (list: SessionListSnapshot) => unknown) => selector(currentList),
          t: createClientTranslator('en'),
        }),
      )
      const placeholderEl = within(renderedWait.container).getByTestId('swarm-input-placeholder')
      expect(placeholderEl).toHaveAttribute('data-mode', 'suggestion')
      expect(placeholderEl).toHaveAttribute('data-origin', 'fallback')
      expect(placeholderEl).toHaveTextContent('Ask @api for progress')

      currentList = {
        projectionsBySession: {
          'sess-1': {
            values: {
              agySwarm: makeActiveSnapshot({
                members: workersRunningSnap.members.map((m) =>
                  m.role === 'coordinator' ? { ...m, state: 'working' as const } : m,
                ),
              }),
            },
          },
        },
      }
      renderedWait.rerender(
        createElement(activeSlot!.component, {
          sessionId: 'sess-1',
          matched: { active: true },
          useSessions: (selector: (list: SessionListSnapshot) => unknown) => selector(currentList),
          t: createClientTranslator('en'),
        }),
      )
      expect(
        within(renderedWait.container).getByTestId('swarm-input-placeholder'),
      ).toHaveTextContent('Message coordinator on next step…')

      currentList = {
        projectionsBySession: {
          'sess-1': { values: { agySwarm: { ...workersRunningSnap, finished: true } } },
        },
      }
      act(() => {
        notifySessionList()
      })
      expect(findPlaceholderSlot()).toBeUndefined()
    } finally {
      disposeEffects()
    }
  })

  it('renders SwarmTurnTailWaiting plural truncation and SwarmInputPlaceholder in Chinese', () => {
    const zhT = createClientTranslator('zh')
    const base = makeActiveSnapshot()
    const fourWorking = {
      ...base,
      members: [
        ...base.members,
        { ...base.members[1]!, name: 'w2', state: 'working' as const },
        { ...base.members[1]!, name: 'w3', state: 'working' as const },
        { ...base.members[1]!, name: 'w4', state: 'working' as const },
      ],
    }

    const fallbackStore = createPromptSuggestionDismissalStore()
    const { rerender } = render(
      <div>
        <SwarmTurnTailWaiting snapshot={fourWorking} isLatestTurn sessionRunning={false} t={zhT} />
        <SwarmInputPlaceholder snapshot={fourWorking} t={zhT} />
      </div>,
    )

    expect(screen.getByTestId('swarm-turn-tail-waiting')).toHaveTextContent(
      '工作者执行中：@api, @w2, @w3 +1 等…',
    )
    expect(screen.getByTestId('swarm-input-placeholder')).toHaveAttribute('data-origin', 'fallback')
    expect(screen.getByTestId('swarm-input-placeholder')).toHaveTextContent(
      '询问 @api, @w2, @w3 +1 等 进度',
    )

    const zhFallback = resolvePromptSuggestion(fourWorking, null, { t: zhT })!
    fallbackStore.dismiss('s-zh', fourWorking, zhFallback)
    rerender(
      <div>
        <SwarmTurnTailWaiting snapshot={fourWorking} isLatestTurn sessionRunning={false} t={zhT} />
        <SwarmInputPlaceholder
          snapshot={fourWorking}
          dismissal={fallbackStore.getSession('s-zh')}
          t={zhT}
        />
      </div>,
    )
    expect(screen.getByTestId('swarm-input-placeholder')).toHaveTextContent(
      '工作者运行中，输入消息将发送给协调者…',
    )
  })

  it('covers all turn-trigger source kinds, tool card descriptors, command visibility, and turn durations', () => {
    const enT = createClientTranslator('en')
    const time = Date.parse('2026-12-10T10:00:00.000Z')
    const triggerCases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ kind: 'goal' }, 'Continuing goal'],
      [{ kind: 'agent-message' }, 'Task message received'],
      [{ kind: 'team-message' }, 'Team message received'],
      [{ kind: 'webhook', provider: 'github' }, 'GitHub event received'],
      [{ kind: 'webhook', provider: 'linear' }, 'External event received'],
      [{ kind: 'schedule' }, 'Automation task'],
      [{ kind: 'tool-jobs' }, 'Background task updated'],
      [{ kind: 'cordis-host-runner' }, 'Plugin status updated'],
      [{ kind: 'custom-unknown' }, 'Execution requested'],
      [{ kind: 'subagent-settled' }, 'Subtask status updated'],
      [{ kind: 'subagent-settled', stopReason: 'completed' }, 'Subagent run completed'],
      [{ kind: 'subagent-settled', stopReason: 'aborted' }, 'Subagent run stopped'],
      [{ kind: 'subagent-settled', stopReason: 'error' }, 'Subagent run failed'],
      [{ kind: 'subagent-settled', stopReason: 'max-tokens' }, 'Subagent reached the token limit'],
      [{ kind: 'subagent-settled', stopReason: 'refusal' }, 'Subagent declined the task'],
      [{ kind: 'subagent-settled', stopReason: 'mystery' }, 'Subagent run ended unexpectedly'],
    ]

    render(
      <div>
        {triggerCases.map(([source], idx) => (
          <SwarmTurnTriggerView
            key={idx}
            node={{ data: { time, content: [{ type: 'text', text: 'x' }], source } }}
            t={enT}
          />
        ))}
        <SwarmTurnTriggerView
          node={{
            data: {
              time,
              content: [{ type: 'text', text: 'retrying' }],
              source: { kind: 'retry' },
            },
          }}
          t={enT}
        />
        <SwarmTurnTriggerView
          node={{
            data: {
              time,
              content: [
                {
                  type: 'text',
                  text: '[board] 2 updates\n(wake mode: mentions)\n\n**#1 @a**: hi\n\n**#2 @b**: yo',
                },
              ],
              source: { kind: 'agy-swarm/board-wake', summary: 'Override' },
            },
          }}
          t={enT}
        />
        <SwarmTurnTriggerView
          node={{
            data: {
              time,
              content: [{ type: 'text', text: 'plain first line' }],
              source: { kind: 'agy-swarm/board-wake' },
            },
          }}
          t={enT}
        />
      </div>,
    )

    expect(screen.getAllByText('Execution requested').length).toBe(2)
    for (const [, expected] of triggerCases) {
      expect(screen.getAllByText(expected).length).toBeGreaterThanOrEqual(1)
    }
    expect(screen.getByText('2 updates · @a, @b (#1–#2)')).toBeInTheDocument()
    expect(screen.getByText('plain first line')).toBeInTheDocument()

    cleanup()
    render(
      <div>
        <SwarmCommandCard
          node={{ args: 'Build', outcome: { kind: 'error', text: 'Fail' } }}
          t={enT}
        />
        <SwarmCommandCard node={{ args: '   ', outcome: { kind: 'success' } }} t={enT} />
        <SwarmToolCard
          phase="start"
          toolName="swarm"
          block={{ argsRaw: JSON.stringify({ action: 'add', name: 'alpha' }) }}
          t={enT}
        />
        <SwarmToolCard
          phase="result"
          toolName="swarm"
          block={{
            kind: 'result',
            call: { argsRaw: JSON.stringify({ action: 'title', title: 'Build' }) },
          }}
          t={enT}
        />
        <SwarmToolCard
          phase="result"
          toolName="swarm_wait"
          block={{
            kind: 'result',
            call: { argsRaw: JSON.stringify({ since: 9 }) },
            error: { code: 'interrupted' },
          }}
          t={enT}
        />
        <SwarmToolCard phase="start" toolName="other" block={{ argsRaw: 'raw-text' }} t={enT} />
      </div>,
    )
    expect(screen.getAllByTestId('swarm-command-card')).toHaveLength(2)
    expect(screen.getAllByTestId('swarm-tool-card-swarm')[0]).toHaveTextContent('add @alpha')
    expect(screen.getAllByTestId('swarm-tool-card-swarm')[1]).toHaveTextContent('title · Build')
    const waitCard = screen.getByTestId('swarm-tool-card-swarm_wait')
    expect(waitCard).toHaveAttribute('data-state', 'stopped')
    expect(waitCard).toHaveTextContent('since #9')
    expect(waitCard).toHaveTextContent('Interrupted')
    expect(screen.getByTestId('swarm-tool-card-other')).toHaveTextContent('Swarm')

    cleanup()
    const setOpen = vi.fn()
    const tp = { hasContent: true, spec: {} as never, foldable: true, open: true, setOpen }
    render(
      <div>
        <SwarmTurnProcessView
          node={{
            data: { turn: 1 },
            location: makeTurnLocation({ turn: 1, status: 'closed', durationMs: 200 }) as never,
          }}
          turnProcess={tp}
          t={enT}
        />
        <SwarmTurnProcessView
          node={{
            data: { turn: 2 },
            location: makeTurnLocation({ turn: 2, status: 'closed', durationMs: 65_000 }) as never,
          }}
          turnProcess={tp}
          turnSwarm={{ finished: false, hasWorkers: false }}
          t={enT}
        />
        <SwarmTurnProcessView
          node={{
            data: { turn: 3 },
            location: makeTurnLocation({
              turn: 3,
              status: 'closed',
              durationMs: 3_723_000,
            }) as never,
          }}
          turnProcess={tp}
          turnSwarm={{ finished: false, hasWorkers: true }}
          t={enT}
        />
        <SwarmTurnProcessView
          node={{
            data: { turn: 4 },
            location: makeTurnLocation({
              turn: 4,
              status: 'closed',
              reasonKind: 'interrupted',
            }) as never,
          }}
          turnProcess={tp}
          turnSwarm={{ finished: false, hasWorkers: true }}
          t={enT}
        />
        <SwarmTurnProcessView
          node={{
            data: { turn: 5 },
            location: makeTurnLocation({ turn: 5, status: 'closed', reasonKind: 'error' }) as never,
          }}
          turnProcess={tp}
          turnSwarm={{ finished: false, hasWorkers: true }}
          t={enT}
        />
      </div>,
    )
    const buttons = screen.getAllByTestId('swarm-turn-process')
    expect(buttons[0]).toHaveTextContent('Completed in 1s')
    expect(buttons[1]).toHaveTextContent('Completed in 1m 5s')
    expect(buttons[2]).toHaveTextContent('Coordinated in 1h 2m 3s')
    expect(buttons[3]).toHaveTextContent('Stopped')
    expect(buttons[3]).toBeDisabled()
    expect(buttons[4]).toHaveTextContent('Failed')
    expect(buttons[4]).toBeDisabled()
  })

  it('derives placeholder visibility, trimmed title, and reopened #head actions badge uniformly across phases', () => {
    const enT = createClientTranslator('en')
    const base = makeActiveSnapshot()
    const baseWorker = base.members.find((m) => m.role !== 'coordinator')!
    const reopenedStopped = makeActiveSnapshot({
      head: 9,
      finished: false,
      title: '  Pelican Animation  ',
      members: [
        base.members.find((m) => m.role === 'coordinator') as SwarmMemberView,
        { ...baseWorker, name: 'animator', state: 'stopped', status: 'stopped', killed: false },
      ],
    })
    const activeTwo = makeActiveSnapshot({
      head: 4,
      title: '   ',
      members: [
        base.members.find((m) => m.role === 'coordinator') as SwarmMemberView,
        { ...baseWorker, name: 'a', state: 'working' },
        { ...baseWorker, name: 'b', state: 'waiting' },
      ],
    })

    const { container } = render(
      <div>
        <SwarmInputPlaceholder snapshot={null} t={enT} />
        <SwarmInputPlaceholder snapshot={reopenedStopped} t={enT} />
        <SwarmInputPlaceholder snapshot={{ ...activeTwo, finished: true }} t={enT} />
        <SwarmStatusBar snapshot={activeTwo} t={enT} onOpenBoard={vi.fn()} />
        <SwarmSessionSection snapshot={reopenedStopped} t={enT} />
      </div>,
    )
    expect(container.querySelectorAll('[data-testid="swarm-input-placeholder"]')).toHaveLength(0)
    expect(within(screen.getByTestId('swarm-status-bar')).getByText('Swarm')).toBeInTheDocument()
    expect(screen.getByTestId('swarm-session-section')).toHaveTextContent('Pelican Animation')
  })

  type WaitingProps = ComponentProps<typeof SwarmTurnTailWaiting>

  function waitingElement(overrides: Partial<WaitingProps> & Pick<WaitingProps, 'snapshot' | 't'>) {
    return <SwarmTurnTailWaiting isLatestTurn sessionRunning={false} {...overrides} />
  }

  function createTurnTailSlotElement(opts: {
    readonly component: ComponentType<Record<string, unknown>>
    readonly turn: unknown
    readonly seq: number
    readonly currentList: SessionListSnapshot
    readonly chatStore: ReturnType<typeof makeChatStore>
    readonly t: ReturnType<typeof createClientTranslator>
  }) {
    return createElement(opts.component, {
      sessionId: 'sess-1',
      turn: opts.turn,
      seq: opts.seq,
      useSessions: (selector: (list: SessionListSnapshot) => unknown) => selector(opts.currentList),
      useChat: (selector: (chat: ReturnType<typeof makeChatStore>) => unknown) =>
        selector(opts.chatStore),
      t: opts.t,
    })
  }

  it('formats live waiting elapsed timer from 1s floor across second/minute/hour transitions in en and zh', () => {
    vi.useFakeTimers()
    const baseTime = 1_700_000_000_000
    vi.setSystemTime(baseTime)
    const enT = createClientTranslator('en')
    const zhT = createClientTranslator('zh')
    const snapshot = makeActiveSnapshot()

    const { rerender } = render(
      waitingElement({ snapshot, waitingSince: baseTime + 2_000, t: enT }),
    )
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1s')

    rerender(waitingElement({ snapshot, waitingSince: baseTime - 400, t: enT }))
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1s')

    rerender(waitingElement({ snapshot, waitingSince: baseTime, t: enT }))
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1s')

    act(() => {
      vi.advanceTimersByTime(59_000)
    })
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('59s')

    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1m 0s')

    act(() => {
      vi.advanceTimersByTime(3_540_000)
    })
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1h 0m 0s')

    rerender(waitingElement({ snapshot, waitingSince: baseTime + 3_600_000, t: zhT }))
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1s')

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1m 0s')

    act(() => {
      vi.advanceTimersByTime(3_540_000)
    })
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1h 0m 0s')
  })

  it('persists elapsed time across remount and recomputes immediately on waitingSince change', () => {
    vi.useFakeTimers()
    const baseTime = 1_700_000_000_000
    vi.setSystemTime(baseTime)
    const enT = createClientTranslator('en')
    const snapshot = makeActiveSnapshot()
    const waitingSince = baseTime - 5_000

    const firstMount = render(waitingElement({ snapshot, waitingSince, t: enT }))
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('5s')

    firstMount.unmount()
    vi.advanceTimersByTime(70_000)

    const secondMount = render(waitingElement({ snapshot, waitingSince, t: enT }))
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1m 15s')

    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('1m 16s')

    secondMount.rerender(
      waitingElement({ snapshot, waitingSince: baseTime + 71_000 - 12_000, t: enT }),
    )
    expect(screen.getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent('12s')
  })

  it('omits swarm-turn-tail-elapsed when waitingSince is missing, undefined, or non-finite', () => {
    const enT = createClientTranslator('en')
    const snapshot = makeActiveSnapshot()

    const { rerender } = render(waitingElement({ snapshot, t: enT }))
    expect(screen.getByTestId('swarm-turn-tail-waiting')).toHaveTextContent(
      'Workers running: @api…',
    )
    expect(screen.queryByTestId('swarm-turn-tail-elapsed')).toBeNull()

    rerender(waitingElement({ snapshot, waitingSince: undefined, t: enT }))
    expect(screen.queryByTestId('swarm-turn-tail-elapsed')).toBeNull()

    rerender(waitingElement({ snapshot, waitingSince: Number.NaN, t: enT }))
    expect(screen.queryByTestId('swarm-turn-tail-elapsed')).toBeNull()

    rerender(waitingElement({ snapshot, waitingSince: Number.POSITIVE_INFINITY, t: enT }))
    expect(screen.queryByTestId('swarm-turn-tail-elapsed')).toBeNull()
  })

  it('passes turn.end.time from SwarmTurnTailSlot when closed and omits timer when turn.end is missing or not closed', () => {
    vi.useFakeTimers()
    const closedTurn = makeTurnLocation({ turn: 2, status: 'closed', durationMs: 46_000 }).turn
    vi.setSystemTime(closedTurn.end!.time + 4_000)

    const activeSnapshot = makeActiveSnapshot()
    const currentList: SessionListSnapshot = {
      projectionsBySession: {
        'sess-1': { values: { agySwarm: activeSnapshot } },
      },
    }
    const chatStore = makeChatStore({ turnOrder: [1, 2] })
    const { registeredSlots, disposeEffects } = applyClientPlugin({
      getSessionList: () => currentList,
    })

    try {
      const turnTailSlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.turnTail' &&
          entry.descriptor.id === 'agy-swarm-waiting',
      )!
      const enT = createClientTranslator('en')
      const slotElement = (turn: unknown) =>
        createTurnTailSlotElement({
          component: turnTailSlot.component,
          turn,
          seq: 8,
          currentList,
          chatStore,
          t: enT,
        })

      const closedView = render(slotElement(closedTurn))
      expect(within(closedView.container).getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent(
        '4s',
      )

      act(() => {
        vi.advanceTimersByTime(1_000)
      })
      expect(within(closedView.container).getByTestId('swarm-turn-tail-elapsed')).toHaveTextContent(
        '5s',
      )

      closedView.rerender(slotElement({ ...closedTurn, end: undefined }))
      expect(
        within(closedView.container).getByTestId('swarm-turn-tail-waiting'),
      ).toBeInTheDocument()
      expect(within(closedView.container).queryByTestId('swarm-turn-tail-elapsed')).toBeNull()

      closedView.rerender(slotElement({ ...closedTurn, status: 'unknown' as const }))
      expect(
        within(closedView.container).getByTestId('swarm-turn-tail-waiting'),
      ).toBeInTheDocument()
      expect(within(closedView.container).queryByTestId('swarm-turn-tail-elapsed')).toBeNull()
    } finally {
      disposeEffects()
    }
  })

  it('clears waiting timer interval on unmount, sessionRunning, non-latest turn, and idle workers', () => {
    vi.useFakeTimers()
    const baseTime = 1_700_000_000_000
    vi.setSystemTime(baseTime)
    const enT = createClientTranslator('en')
    const activeSnapshot = makeActiveSnapshot()
    const noWorkingSnapshot = makeActiveSnapshot({
      members: activeSnapshot.members.map((member) => ({ ...member, state: 'waiting' as const })),
    })
    const waitingSince = baseTime - 2_000
    const renderWaiting = (overrides: Partial<WaitingProps> = {}) =>
      waitingElement({
        snapshot: activeSnapshot,
        waitingSince,
        t: enT,
        ...overrides,
      })

    const view = render(renderWaiting())
    expect(vi.getTimerCount()).toBe(1)

    view.rerender(renderWaiting({ sessionRunning: true }))
    expect(vi.getTimerCount()).toBe(0)
    expect(screen.queryByTestId('swarm-turn-tail-waiting')).toBeNull()

    view.rerender(renderWaiting())
    expect(vi.getTimerCount()).toBe(1)

    view.rerender(renderWaiting({ isLatestTurn: false }))
    expect(vi.getTimerCount()).toBe(0)
    expect(screen.queryByTestId('swarm-turn-tail-waiting')).toBeNull()

    view.rerender(renderWaiting())
    expect(vi.getTimerCount()).toBe(1)

    view.rerender(renderWaiting({ snapshot: noWorkingSnapshot }))
    expect(vi.getTimerCount()).toBe(0)
    expect(screen.queryByTestId('swarm-turn-tail-waiting')).toBeNull()

    view.rerender(renderWaiting())
    expect(vi.getTimerCount()).toBe(1)

    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('places aria-hidden elapsed timer immediately after status text inside polite output and passes axe', async () => {
    const enT = createClientTranslator('en')
    const { container } = render(
      <main>
        {waitingElement({
          snapshot: makeActiveSnapshot(),
          waitingSince: Date.now() - 5_000,
          t: enT,
        })}
      </main>,
    )

    const output = screen.getByTestId('swarm-turn-tail-waiting')
    expect(output.tagName).toBe('OUTPUT')
    expect(output).toHaveAttribute('aria-live', 'polite')

    const statusText = within(output).getByText('Workers running: @api…')
    const elapsed = within(output).getByTestId('swarm-turn-tail-elapsed')
    expect(elapsed).toHaveAttribute('aria-hidden', 'true')
    expect(statusText.nextElementSibling).toBe(elapsed)

    await expectNoA11yViolations(container)
  })

  it('resolves coordinator and post-[done] prompt suggestions with Escape dismissal and submit consumption state', () => {
    expect(en['input.placeholder.suggestionHint']).toBeTruthy()
    expect(en['input.placeholder.fillAction']).toBeTruthy()
    expect(en['input.placeholder.fillActionLabel']).toBeTruthy()
    expect(zh['input.placeholder.suggestionHint']).toBeTruthy()
    expect(zh['input.placeholder.fillAction']).toBeTruthy()
    expect(zh['input.placeholder.fillActionLabel']).toBeTruthy()

    const store = createPromptSuggestionDismissalStore()
    const base = makeActiveSnapshot({
      head: 4,
      finished: false,
      prompt_suggestion: { text: 'Review @api test results', seq: 4 },
    })

    expect(resolvePromptSuggestion(base, store.getSession('s-1'))).toEqual({
      text: 'Review @api test results',
      origin: 'coordinator',
      seq: 4,
    })

    const resolved = resolvePromptSuggestion(base, store.getSession('s-1'))!
    store.dismiss('s-1', base, resolved)
    expect(resolvePromptSuggestion(base, store.getSession('s-1'))).toBeNull()

    const updatedTextSameSeq = makeActiveSnapshot({
      head: 4,
      finished: false,
      prompt_suggestion: { text: 'Check @api diff instead', seq: 4 },
    })
    expect(resolvePromptSuggestion(updatedTextSameSeq, store.getSession('s-1'))).toEqual({
      text: 'Check @api diff instead',
      origin: 'coordinator',
      seq: 4,
    })

    const advancedHead = makeActiveSnapshot({
      head: 5,
      finished: false,
      prompt_suggestion: { text: 'Review @api test results', seq: 4 },
    })
    expect(resolvePromptSuggestion(advancedHead, store.getSession('s-1'))).toBeNull()

    const refreshedSnap = makeActiveSnapshot({
      head: 6,
      finished: false,
      prompt_suggestion: { text: 'Inspect @web report', seq: 6 },
    })
    expect(resolvePromptSuggestion(refreshedSnap, store.getSession('s-1'))).toEqual({
      text: 'Inspect @web report',
      origin: 'coordinator',
      seq: 6,
    })

    const doneSnap = makeActiveSnapshot({
      head: 8,
      finished: true,
      prompt_suggestion: { text: 'Run smoke tests before merging', seq: 8 },
    })
    expect(resolvePromptSuggestion(doneSnap, store.getSession('s-1'))).toEqual({
      text: 'Run smoke tests before merging',
      origin: 'post-done',
      seq: 8,
    })

    store.consumeOnSubmit('s-1', doneSnap)
    expect(resolvePromptSuggestion(doneSnap, store.getSession('s-1'))).toBeNull()
    expect(
      resolvePromptSuggestion(
        makeActiveSnapshot({
          head: 9,
          finished: true,
          prompt_suggestion: { text: 'Run smoke tests before merging', seq: 8 },
        }),
        store.getSession('s-1'),
      ),
    ).toBeNull()

    const nextDoneSnap = makeActiveSnapshot({
      head: 11,
      finished: true,
      prompt_suggestion: { text: 'Deploy staging preview', seq: 11 },
    })
    expect(resolvePromptSuggestion(nextDoneSnap, store.getSession('s-1'))).toEqual({
      text: 'Deploy staging preview',
      origin: 'post-done',
      seq: 11,
    })
  })

  it('renders single-line ghost prompt, Tab keycap, clean aria-labelledby accessible name, and clickable SwarmPromptFillButton passing axe', async () => {
    const enT = createClientTranslator('en')
    const zhT = createClientTranslator('zh')
    const user = userEvent.setup()
    const onFill = vi.fn()
    const snapshot = makeActiveSnapshot({
      head: 6,
      finished: false,
      prompt_suggestion: { text: 'Verify edge cases before merge', seq: 6 },
    })

    const { container, rerender } = render(
      <main>
        <div id="composer-ph-test" aria-hidden="true">
          <SwarmInputPlaceholder snapshot={snapshot} t={enT} />
        </div>
        <textarea aria-labelledby="composer-ph-test" />
        <SwarmPromptFillButton snapshot={snapshot} canAccept onFill={onFill} t={enT} />
      </main>,
    )

    const placeholder = screen.getByTestId('swarm-input-placeholder')
    expect(placeholder).toHaveAttribute('data-mode', 'suggestion')
    expect(placeholder).toHaveAttribute('data-origin', 'coordinator')
    expect(placeholder).toHaveAttribute('data-seq', '6')
    expect(screen.getByTestId('swarm-input-suggestion-text')).toHaveTextContent(
      'Verify edge cases before merge',
    )
    const textbox = screen.getByRole('textbox')
    expect(textbox).toHaveAccessibleName(
      'Verify edge cases before merge, Press Tab to fill suggestion',
    )

    const fillButton = screen.getByTestId('swarm-prompt-fill')
    expect(fillButton).toHaveAccessibleName('Fill suggestion: Verify edge cases before merge')
    await user.click(fillButton)
    expect(onFill).toHaveBeenCalledWith('Verify edge cases before merge')

    await expectNoA11yViolations(container)

    const zhDoneSnap = makeActiveSnapshot({
      head: 9,
      finished: true,
      prompt_suggestion: { text: '运行完整回归测试', seq: 9 },
    })
    rerender(
      <main>
        <div id="composer-ph-test" aria-hidden="true">
          <SwarmInputPlaceholder snapshot={zhDoneSnap} t={zhT} />
        </div>
        <textarea aria-labelledby="composer-ph-test" />
        <SwarmPromptFillButton snapshot={zhDoneSnap} canAccept={false} onFill={onFill} t={zhT} />
      </main>,
    )

    expect(screen.getByTestId('swarm-input-placeholder')).toHaveAttribute(
      'data-origin',
      'post-done',
    )
    expect(screen.getByRole('textbox')).toHaveAccessibleName('运行完整回归测试, 按 Tab 填入建议')
    expect(screen.queryByTestId('swarm-prompt-fill')).toBeNull()
  })

  it('wires composer Tab acceptance, IME/menu/Escape guards, post-[done] submit consumption, and toolbar click-fill slots', async () => {
    let currentList: SessionListSnapshot = {
      projectionsBySession: {
        'sess-comp': {
          values: {
            agySwarm: makeActiveSnapshot({
              head: 5,
              finished: false,
              prompt_suggestion: { text: 'Verify @api diff', seq: 5 },
            }),
          },
        },
      },
    }
    let currentInput: {
      readonly draft: string
      readonly attachmentIds: readonly string[]
      readonly phase: 'plain' | 'adjudicating' | 'claimed' | 'submitting' | 'sending'
    } = {
      draft: '',
      attachmentIds: [],
      phase: 'plain',
    }

    const { registeredSlots, notifySessionList, disposeEffects } = applyClientPlugin({
      getSessionList: () => currentList,
    })

    try {
      const overlaySlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.overlay' &&
          entry.descriptor.id === 'swarmbeat-prompt-suggestion-keybind',
      )
      const leftSlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.input.left' &&
          entry.descriptor.id === 'swarmbeat-prompt-fill',
      )
      const findPlaceholderSlot = () =>
        registeredSlots.find((entry) => entry.descriptor.name === 'conversation.input.placeholder')

      expect(overlaySlot).toBeDefined()
      expect(leftSlot).toBeDefined()
      expect(findPlaceholderSlot()).toBeDefined()

      const enT = createClientTranslator('en')
      const setDraft = vi.fn()
      const submit = vi.fn()
      const inputActions = { setDraft, submit }
      const useSessions = (selector: (list: SessionListSnapshot) => unknown) =>
        selector(currentList)
      const useInput = (selector: (input: typeof currentInput) => unknown) => selector(currentInput)

      const renderComposer = () => {
        const placeholderSlot = findPlaceholderSlot()
        return (
          <main>
            <div data-composer-card="">
              <div data-composer-overlay="">
                {createElement(overlaySlot!.component, {
                  sessionId: 'sess-comp',
                  useSessions,
                  useInput,
                  inputActions,
                  t: enT,
                })}
              </div>
              <div data-input-scroll="">
                {placeholderSlot !== undefined && (
                  <div id="composer-ph-live" aria-hidden="true">
                    {createElement(placeholderSlot.component, {
                      sessionId: 'sess-comp',
                      matched: { active: true },
                      useSessions,
                      t: enT,
                    })}
                  </div>
                )}
                <textarea
                  data-composer-input=""
                  aria-labelledby={placeholderSlot !== undefined ? 'composer-ph-live' : undefined}
                  aria-label={placeholderSlot === undefined ? 'Message coordinator' : undefined}
                />
              </div>
              <div>
                {createElement(leftSlot!.component, {
                  sessionId: 'sess-comp',
                  useSessions,
                  useInput,
                  inputActions,
                  t: enT,
                })}
              </div>
            </div>
            <button type="button" data-testid="after-composer">
              Next control
            </button>
          </main>
        )
      }

      const view = render(renderComposer())
      const textbox = screen.getByRole('textbox')
      const outsideBtn = screen.getByTestId('after-composer')

      const dispatchComposerKey = (
        target: Element,
        key: string,
        init: KeyboardEventInit & { readonly keyCode?: number; readonly prePrevent?: boolean } = {},
      ) => {
        const { keyCode, prePrevent, ...keyboardInit } = init
        const event = new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
          ...keyboardInit,
        })
        if (keyCode !== undefined) {
          Object.defineProperty(event, 'keyCode', { value: keyCode })
        }
        if (prePrevent === true) {
          event.preventDefault()
        }
        target.dispatchEvent(event)
        return event
      }

      act(() => {
        outsideBtn.focus()
      })
      expect(dispatchComposerKey(textbox, 'Tab').defaultPrevented).toBe(false)
      expect(setDraft).not.toHaveBeenCalled()

      act(() => {
        textbox.focus()
      })
      expect(dispatchComposerKey(textbox, 'Tab', { shiftKey: true }).defaultPrevented).toBe(false)
      expect(dispatchComposerKey(textbox, 'Tab', { ctrlKey: true }).defaultPrevented).toBe(false)
      expect(dispatchComposerKey(textbox, 'Tab', { metaKey: true }).defaultPrevented).toBe(false)
      expect(dispatchComposerKey(textbox, 'Tab', { altKey: true }).defaultPrevented).toBe(false)
      expect(dispatchComposerKey(textbox, 'Tab', { isComposing: true }).defaultPrevented).toBe(
        false,
      )
      expect(dispatchComposerKey(textbox, 'Tab', { keyCode: 229 }).defaultPrevented).toBe(false)
      dispatchComposerKey(textbox, 'Tab', { prePrevent: true })
      expect(setDraft).not.toHaveBeenCalled()

      currentInput = { draft: '/swarmit', attachmentIds: [], phase: 'claimed' }
      view.rerender(renderComposer())
      expect(dispatchComposerKey(textbox, 'Tab').defaultPrevented).toBe(false)

      currentInput = { draft: '', attachmentIds: ['att-1'], phase: 'plain' }
      view.rerender(renderComposer())
      expect(dispatchComposerKey(textbox, 'Tab').defaultPrevented).toBe(false)

      currentInput = { draft: '', attachmentIds: [], phase: 'plain' }
      view.rerender(renderComposer())

      const tabEvent = dispatchComposerKey(textbox, 'Tab')
      expect(tabEvent.defaultPrevented).toBe(true)
      expect(setDraft).toHaveBeenCalledTimes(1)
      expect(setDraft).toHaveBeenCalledWith('Verify @api diff')
      expect(submit).not.toHaveBeenCalled()

      await expectNoA11yViolations(view.container)

      act(() => {
        const escEvent = dispatchComposerKey(textbox, 'Escape')
        expect(escEvent.defaultPrevented).toBe(true)
      })
      view.rerender(renderComposer())
      expect(screen.queryByTestId('swarm-input-suggestion-text')).toBeNull()
      expect(screen.queryByTestId('swarm-prompt-fill')).toBeNull()
      expect(dispatchComposerKey(textbox, 'Tab').defaultPrevented).toBe(false)

      currentList = {
        projectionsBySession: {
          'sess-comp': {
            values: {
              agySwarm: makeActiveSnapshot({
                head: 6,
                finished: false,
                prompt_suggestion: { text: 'Verify @api diff', seq: 5 },
              }),
            },
          },
        },
      }
      act(() => {
        notifySessionList()
      })
      view.rerender(renderComposer())
      expect(screen.queryByTestId('swarm-input-suggestion-text')).toBeNull()
      expect(screen.queryByTestId('swarm-prompt-fill')).toBeNull()

      currentList = {
        projectionsBySession: {
          'sess-comp': {
            values: {
              agySwarm: makeActiveSnapshot({
                head: 7,
                finished: false,
                prompt_suggestion: { text: 'Verify @api integration diff', seq: 7 },
              }),
            },
          },
        },
      }
      act(() => {
        notifySessionList()
      })
      view.rerender(renderComposer())
      expect(screen.getByTestId('swarm-input-suggestion-text')).toHaveTextContent(
        'Verify @api integration diff',
      )

      act(() => {
        outsideBtn.focus()
      })
      const user = userEvent.setup()
      await user.click(screen.getByTestId('swarm-prompt-fill'))
      expect(setDraft).toHaveBeenLastCalledWith('Verify @api integration diff')
      expect(document.activeElement).toBe(textbox)

      currentList = {
        projectionsBySession: {
          'sess-comp': {
            values: {
              agySwarm: makeActiveSnapshot({
                head: 9,
                finished: true,
                prompt_suggestion: { text: 'Run post-done check', seq: 9 },
              }),
            },
          },
        },
      }
      act(() => {
        notifySessionList()
      })
      view.rerender(renderComposer())
      expect(findPlaceholderSlot()).toBeDefined()
      expect(screen.getByTestId('swarm-input-placeholder')).toHaveAttribute(
        'data-origin',
        'post-done',
      )

      currentInput = { draft: 'Run post-done check', attachmentIds: [], phase: 'sending' }
      view.rerender(renderComposer())
      currentInput = { draft: '', attachmentIds: [], phase: 'plain' }
      view.rerender(renderComposer())
      expect(findPlaceholderSlot()).toBeUndefined()
      expect(screen.queryByTestId('swarm-prompt-fill')).toBeNull()
    } finally {
      disposeEffects()
    }
  })

  it('memoizes SwarmTurnProcessSlot external store callbacks across rerenders', () => {
    const { registeredSlots, disposeEffects } = applyClientPlugin()
    try {
      const turnProcessSlot = registeredSlots.find(
        (entry) =>
          entry.descriptor.name === 'conversation.chat.node' &&
          entry.descriptor.key === 'turn-process',
      )!
      const subscribeSpy = vi.fn(() => () => {})
      const cachedTurnEntries = [{ finished: false, hasWorkers: true }]
      const getSnapshotSpy = vi.fn(() => cachedTurnEntries)
      const stableSource = {
        subscribe: subscribeSpy,
        getSnapshot: getSnapshotSpy,
      }
      const chatStore = {
        nodes: {
          turnDataSource: () => stableSource,
        },
      }
      const baseProps = {
        sessionId: 'sess-memo',
        node: {
          data: {
            turn: 2,
            controlAnchorSeq: 1,
            processStartSeq: 1,
            answerAnchorSeq: 5,
            answerStep: 1,
            inlineReasoning: false,
            messageCount: 0,
            toolCallCount: 1,
            subagentCount: 0,
          },
          location: makeTurnLocation({ turn: 2, status: 'closed', durationMs: 12_000 }),
        },
        turnProcess: {
          hasContent: true,
          spec: {},
          foldable: true,
          open: false,
          setOpen: vi.fn(),
        },
        useChat: (selector: (chat: typeof chatStore) => unknown) => selector(chatStore),
        t: createClientTranslator('en'),
      }

      const rendered = render(createElement(turnProcessSlot.component, baseProps))
      expect(subscribeSpy).toHaveBeenCalledTimes(1)

      rendered.rerender(
        createElement(turnProcessSlot.component, {
          ...baseProps,
          turnProcess: { ...baseProps.turnProcess, open: true },
        }),
      )
      expect(subscribeSpy).toHaveBeenCalledTimes(1)
    } finally {
      disposeEffects()
    }
  })
})
