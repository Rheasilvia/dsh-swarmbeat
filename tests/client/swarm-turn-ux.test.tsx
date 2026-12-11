import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmProjectionSnapshot } from '@shared'
import { SwarmInputPlaceholder, SwarmTurnProcessView, SwarmTurnTailWaiting } from '@client/ui'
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
      expect(
        within(renderedWait.container).getByTestId('swarm-input-placeholder'),
      ).toHaveTextContent('Workers running — message coordinator to steer or ask…')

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

    render(
      <div>
        <SwarmTurnTailWaiting snapshot={fourWorking} isLatestTurn sessionRunning={false} t={zhT} />
        <SwarmInputPlaceholder mode="workers-running" t={zhT} />
      </div>,
    )

    expect(screen.getByTestId('swarm-turn-tail-waiting')).toHaveTextContent(
      '工作者执行中：@api, @w2, @w3 +1 等…',
    )
    expect(screen.getByTestId('swarm-input-placeholder')).toHaveTextContent(
      '工作者运行中，输入消息将发送给协调者…',
    )
  })
})
