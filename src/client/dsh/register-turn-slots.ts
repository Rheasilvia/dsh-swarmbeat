import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { createElement, useSyncExternalStore } from 'react'
import { SWARM_LOCALE_NAMESPACE } from '@client/domain/locales'
import { readSwarmProjection } from '@client/domain/projection-reader'
import {
  deriveWorkerSurfaceSummary,
  resolveInputPlaceholderMode,
  type SwarmTurnPhaseMetadata,
} from '@client/domain/swarm-surface-state'
import { SwarmTurnProcessView } from '@client/features/chat/SwarmTurnProcessView'
import { SwarmTurnTailWaiting } from '@client/features/chat/SwarmTurnTailWaiting'
import { SwarmInputPlaceholder } from '@client/features/session/SwarmInputPlaceholder'
import type {
  SwarmClientRegistryDeps,
  SwarmInputPlaceholderSlotProps,
  SwarmTurnProcessSlotProps,
  SwarmTurnTailSlotProps,
} from './slot-types.ts'
import { useSessionSwarmProjection, withSlotErrorBoundary } from './slot-wrappers.ts'
import {
  SWARM_TURN_STATE_NODE_KIND,
  swarmTurnStateConversationDefinition,
} from './swarm-turn-state-definition.ts'

const EMPTY_TURN_SWARM: readonly SwarmTurnPhaseMetadata[] = Object.freeze([])

const EMPTY_TURN_SWARM_SOURCE: ObservableSnapshot<readonly SwarmTurnPhaseMetadata[]> = {
  getSnapshot: () => EMPTY_TURN_SWARM,
  subscribe: () => () => {},
}

const SwarmTurnProcessSlot = withSlotErrorBoundary(
  function SwarmTurnProcessSlot({ node, turnProcess, useChat, t }: SwarmTurnProcessSlotProps) {
    const source = useChat(
      (chat) =>
        chat?.nodes?.turnDataSource?.(node.data.turn, SWARM_TURN_STATE_NODE_KIND) ??
        EMPTY_TURN_SWARM_SOURCE,
    )
    const entries = useSyncExternalStore(
      (listener) => source.subscribe(listener),
      () => source.getSnapshot(),
    )
    const turnSwarm = entries[entries.length - 1]
    return createElement(SwarmTurnProcessView, {
      node,
      turnProcess,
      turnSwarm,
      t,
    })
  },
  { getResetKeys: (props) => [props.sessionId, props.node] },
)

const SwarmTurnTailSlot = withSlotErrorBoundary(
  function SwarmTurnTailSlot({ sessionId, turn, useSessions, useChat, t }: SwarmTurnTailSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    const latestTurn = useChat(
      (chat) => chat?.timeline?.turnOrder?.[chat.timeline.turnOrder.length - 1],
    )
    const latestTurnStatus = useChat((chat) => {
      const order = chat?.timeline?.turnOrder
      const last = order !== undefined ? order[order.length - 1] : undefined
      return last !== undefined ? chat?.timeline?.turns?.get(last)?.status : undefined
    })
    return createElement(SwarmTurnTailWaiting, {
      snapshot,
      isLatestTurn: latestTurn === turn.turn,
      sessionRunning: latestTurnStatus === 'open',
      t,
    })
  },
  { getResetKeys: (props) => [props.sessionId, props.turn.turn, props.seq] },
)

const SwarmInputPlaceholderSlot = withSlotErrorBoundary(
  function SwarmInputPlaceholderSlot({
    sessionId,
    useSessions,
    t,
  }: SwarmInputPlaceholderSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    const mode = resolveInputPlaceholderMode(snapshot)
    if (mode === 'none') return null
    return createElement(SwarmInputPlaceholder, { mode, t })
  },
  { getResetKeys: (props) => [props.sessionId] },
)

function collectActivePlaceholderSessions(list: SessionListState): Set<string> {
  const active = new Set<string>()
  const projections = list?.projectionsBySession
  if (projections === undefined) return active
  for (const sessionId of Object.keys(projections)) {
    const snapshot = readSwarmProjection(projections, sessionId)
    if (deriveWorkerSurfaceSummary(snapshot).hasActiveLiveWorkers) {
      active.add(sessionId)
    }
  }
  return active
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const value of left) {
    if (!right.has(value)) return false
  }
  return true
}

export function registerTurnSlots({ ctx }: SwarmClientRegistryDeps): void {
  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(
      () => scope.uiConversation.events.register(swarmTurnStateConversationDefinition),
      'dsh-agy-swarm: turn state node',
    )
  })

  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.node',
        key: 'turn-process',
        priority: -10,
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SwarmTurnProcessSlot,
    ),
  )

  ctx.slots.inject('conversation.chat.turnTail', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.turnTail',
        id: 'agy-swarm-waiting',
        order: 20,
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SwarmTurnTailSlot,
    ),
  )

  ctx.inject(['sessions'], (scope) => {
    const clientSessions = (scope as unknown as { readonly sessions: ISessions }).sessions
    let activeIds = new Set<string>()
    let unregisterPlaceholder: (() => void) | null = null

    const syncPlaceholderRegistration = (): void => {
      const nextIds = collectActivePlaceholderSessions(clientSessions.list.getSnapshot())
      if (sameStringSet(activeIds, nextIds)) return
      activeIds = nextIds
      unregisterPlaceholder?.()
      unregisterPlaceholder = null
      if (activeIds.size === 0) return
      const currentActiveIds = activeIds
      unregisterPlaceholder = ctx.slots.inject('conversation.input.placeholder', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.placeholder',
            priority: -10,
            locale: SWARM_LOCALE_NAMESPACE,
            select: ({ sessionId }) =>
              currentActiveIds.has(sessionId) ? { active: true as const } : null,
          },
          SwarmInputPlaceholderSlot,
        ),
      )
    }

    syncPlaceholderRegistration()
    const unsubscribe = clientSessions.list.subscribe(syncPlaceholderRegistration)
    scope.effect(
      () => () => {
        unsubscribe()
        unregisterPlaceholder?.()
        unregisterPlaceholder = null
        activeIds = new Set()
      },
      'dsh-agy-swarm: reactive input placeholder',
    )
  })
}
