import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import * as clientPlugin from '@client'
import { SwarmRunPanel } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

const SWARM_RUN_NODE_KIND = 'agy-swarm-run'

interface CapturedSwarmRunState {
  readonly snapshot: SwarmProjectionSnapshot
  readonly firstSeq: number
  readonly lastSeq: number
  readonly updatedAt: number
}

function captureSwarmRunDefinition(): ConversationNodeDefinition<CapturedSwarmRunState> {
  let captured: ConversationNodeDefinition<CapturedSwarmRunState> | undefined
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
          events: {
            register: (definition: ConversationNodeDefinition<CapturedSwarmRunState>) => {
              if (definition.kind === SWARM_RUN_NODE_KIND) {
                captured = definition
              }
              return () => {}
            },
          },
          userText: {
            register: () => () => {},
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
  if (captured === undefined) {
    throw new Error('Expected clientPlugin.apply to register agy-swarm-run definition')
  }
  return captured
}

describe('SwarmRunPanel and conversation node definition', () => {
  afterEach(() => {
    cleanup()
  })

  it('folds persisted plugin:agy-swarm/state events into an independent turn-level chat node', () => {
    const swarmRunConversationDefinition = captureSwarmRunDefinition()
    const baseSnapshot = SWARM_SCENARIO_FIXTURES.default.snapshot
    const runningSnapshot = { ...baseSnapshot, finished: false }
    const finishedSnapshot = { ...baseSnapshot, finished: true }

    expect(swarmRunConversationDefinition.kind).toBe(SWARM_RUN_NODE_KIND)
    expect(swarmRunConversationDefinition.match({ type: 'user/message' } as never)).toBeNull()
    expect(
      swarmRunConversationDefinition.match({
        type: 'plugin:agy-swarm/state',
        data: runningSnapshot,
      } as never),
    ).toEqual({ id: runningSnapshot.swarmId, role: 'start' })

    const location = { kind: 'turn', turn: { turn: 1 } }
    const startMatch = {
      role: 'start' as const,
      location,
      event: {
        type: 'plugin:agy-swarm/state',
        seq: 12,
        time: 1000,
        data: runningSnapshot,
      },
    }
    const startState = swarmRunConversationDefinition.start(
      {} as never,
      startMatch as never,
      {} as never,
    )
    expect(startState.firstSeq).toBe(12)
    expect(startState.lastSeq).toBe(12)

    const updatedState = swarmRunConversationDefinition.update(
      { state: startState } as never,
      {
        role: 'start' as const,
        location,
        event: {
          type: 'plugin:agy-swarm/state',
          seq: 84,
          time: 2000,
          data: {
            ...finishedSnapshot,
            members: finishedSnapshot.members.filter((member) => member.role === 'coordinator'),
          },
        },
      } as never,
    )
    expect(updatedState.firstSeq).toBe(12)
    expect(updatedState.lastSeq).toBe(84)
    expect(updatedState.snapshot.finished).toBe(true)
    const retainedApi = updatedState.snapshot.members.find((member) => member.name === 'api')
    expect(retainedApi).toMatchObject({ name: 'api', killed: true, state: 'killed' })

    const viewNode = swarmRunConversationDefinition.buildViewNode?.({
      key: `agy-swarm-run:${runningSnapshot.swarmId}`,
      id: runningSnapshot.swarmId,
      start: startMatch,
      state: updatedState,
    } as never)
    expect(viewNode).toMatchObject({
      kind: SWARM_RUN_NODE_KIND,
      id: runningSnapshot.swarmId,
      anchorSeq: 12,
      groupTree: 'turn',
      visibility: 'visible',
      data: updatedState,
    })

    expect(
      swarmRunConversationDefinition.match({
        type: 'plugin:agy-swarm/state',
        data: { swarmId: runningSnapshot.swarmId, members: [] },
      } as never),
    ).toBeNull()

    const preservedState = swarmRunConversationDefinition.update(
      { state: updatedState } as never,
      {
        role: 'start' as const,
        location,
        event: {
          type: 'plugin:agy-swarm/state',
          seq: 90,
          time: 3000,
          data: { swarmId: runningSnapshot.swarmId, members: [{ name: 123 }] },
        },
      } as never,
    )
    expect(preservedState).toBe(updatedState)
  })

  it('auto-expands during running/attention, auto-collapses when finished, and wires member/board/graph actions', async () => {
    const user = userEvent.setup()
    const t = createClientTranslator('en')
    const base = SWARM_SCENARIO_FIXTURES.default.snapshot
    const runningSnapshot = {
      ...base,
      finished: false,
      counts: { ...base.counts, working: 1 },
      members: base.members.map((member) =>
        member.name === 'api'
          ? { ...member, state: 'working' as const, finished: false, dsh_session_id: 'sess-api' }
          : member,
      ),
    }
    const attentionSnapshot = {
      ...runningSnapshot,
      members: runningSnapshot.members.map((member) =>
        member.name === 'api' ? { ...member, paused: true, state: 'waiting' as const } : member,
      ),
    }
    const finishedSnapshot = {
      ...runningSnapshot,
      finished: true,
      counts: { ...runningSnapshot.counts, working: 0 },
    }

    const onOpenBoard = vi.fn()
    const onOpenGraph = vi.fn()
    const onOpenWorkerChat = vi.fn<(member: SwarmMemberView) => void>()

    const { container, rerender } = render(
      <SwarmRunPanel
        snapshot={runningSnapshot}
        t={t}
        onOpenBoard={onOpenBoard}
        onOpenGraph={onOpenGraph}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )

    await expectNoA11yViolations(container)

    const panel = screen.getByTestId('swarm-run-panel')
    expect(panel).toHaveAttribute('data-phase', 'running')
    expect(panel).toHaveAttribute('data-open', 'true')
    expect(screen.getByTestId('swarm-run-members')).toBeInTheDocument()

    await user.click(within(panel).getByRole('button', { name: /@api/ }))
    expect(onOpenWorkerChat).toHaveBeenCalledTimes(1)
    expect(onOpenWorkerChat.mock.calls[0]?.[0]?.name).toBe('api')

    await user.click(within(panel).getByRole('button', { expanded: true }))
    expect(panel).toHaveAttribute('data-open', 'false')

    rerender(
      <SwarmRunPanel
        snapshot={attentionSnapshot}
        t={t}
        onOpenBoard={onOpenBoard}
        onOpenGraph={onOpenGraph}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )
    expect(panel).toHaveAttribute('data-phase', 'attention')
    expect(panel).toHaveAttribute('data-open', 'true')

    rerender(
      <SwarmRunPanel
        snapshot={finishedSnapshot}
        t={t}
        onOpenBoard={onOpenBoard}
        onOpenGraph={onOpenGraph}
        onOpenWorkerChat={onOpenWorkerChat}
      />,
    )
    expect(panel).toHaveAttribute('data-phase', 'finished')
    expect(panel).toHaveAttribute('data-open', 'false')
    expect(screen.queryByTestId('swarm-run-members')).toBeNull()

    await user.click(within(panel).getByRole('button', { expanded: false }))
    expect(screen.getByTestId('swarm-run-members')).toBeInTheDocument()

    await user.click(screen.getByTestId('swarm-run-open-graph'))
    await user.click(screen.getByTestId('swarm-run-open-board'))
    expect(onOpenGraph).toHaveBeenCalledTimes(1)
    expect(onOpenBoard).toHaveBeenCalledTimes(1)

    cleanup()
    const singleWorkerSnapshot = {
      ...finishedSnapshot,
      members: finishedSnapshot.members.filter(
        (member) => member.role === 'coordinator' || member.name === 'api',
      ),
    }
    render(<SwarmRunPanel snapshot={singleWorkerSnapshot} t={t} />)
    expect(screen.getByTestId('swarm-run-panel')).toHaveTextContent('1 worker · #6')
  })
})
