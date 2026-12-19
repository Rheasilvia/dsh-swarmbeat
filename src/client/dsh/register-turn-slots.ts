import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  ConversationNodeContext,
  ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useCallback, useSyncExternalStore } from 'react'
import { SwarmStateEventRecordSchema, type SwarmProjectionSnapshot } from '@shared'
import { SWARM_LOCALE_NAMESPACE, type SwarmLocaleKey } from '@client/domain/locales'
import {
  createPromptSuggestionDismissalStore,
  resolvePromptSuggestion,
  type PromptSuggestionDismissalStore,
} from '@client/domain/prompt-suggestion'
import {
  deriveWorkerSurfaceSummary,
  type SwarmTurnPhaseMetadata,
} from '@client/domain/swarm-surface-state'
import { SwarmTurnProcessView } from '@client/features/chat/SwarmTurnProcessView'
import { SwarmTurnTailWaiting } from '@client/features/chat/SwarmTurnTailWaiting'
import { SwarmInputPlaceholder } from '@client/features/session/SwarmInputPlaceholder'
import { createBoardSyncStore, type BoardSyncStore } from '@client/state/board-sync'
import { createMountedComposerRegistry, type MountedComposerRegistry } from './composer-bridge.ts'
import {
  createComposerSuggestionOverlaySlot,
  createPromptFillSlot,
  promptSuggestionContextFromSync,
  usePromptSuggestionSlotData,
} from './ComposerSuggestionSlots.tsx'
import {
  readSessionList,
  readSwarmProjection,
  sessionProjections,
  useSessionSwarmProjection,
} from './host-state.ts'
import { withSlotErrorBoundary } from './slots.ts'

const SWARM_TURN_STATE_NODE_KIND = 'agy-swarm-turn-state' as const

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'agy-swarm-turn-state': SwarmTurnPhaseMetadata
  }
}

type SwarmTurnProcessSlotProps = PropsRuntime<'conversation.chat.node', 'turn-process'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type SwarmTurnTailSlotProps = PropsRuntime<'conversation.chat.turnTail'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type SwarmInputPlaceholderSlotProps = PropsRuntime<'conversation.input.placeholder'> & {
  readonly matched: { readonly active: true }
} & PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

function readStateSnapshot(event: SessionEventLike): SwarmProjectionSnapshot | null {
  const parsed = SwarmStateEventRecordSchema.safeParse(event)
  return parsed.success ? parsed.data.data : null
}

const swarmTurnStateConversationDefinition: ConversationNodeDefinition<SwarmTurnPhaseMetadata> = {
  kind: SWARM_TURN_STATE_NODE_KIND,
  target: 'chat',
  match(event) {
    if (readStateSnapshot(event) === null) return null
    return { id: String(event.seq), role: 'start' }
  },
  start(_context, match) {
    const snapshot = readStateSnapshot(match.event)
    if (snapshot === null) {
      throw new Error('agy-swarm-turn-state start requires plugin:agy-swarm/state')
    }
    const summary = deriveWorkerSurfaceSummary(snapshot)
    return {
      finished: snapshot.finished,
      hasWorkers: summary.counts.total > 0,
    }
  },
  update(context) {
    return context.state
  },
  buildViewNode(
    context: ConversationNodeContext<SwarmTurnPhaseMetadata>,
  ): ChatConversationViewNode | null {
    if (context.start === undefined || context.state === undefined) return null
    const loc = context.start.location
    if (loc.kind !== 'turn' && loc.kind !== 'step') return null
    return {
      key: context.key,
      kind: SWARM_TURN_STATE_NODE_KIND,
      id: context.id,
      target: 'chat',
      anchorSeq: context.start.event.seq,
      location: loc,
      visibility: 'hidden',
      data: context.state,
    }
  },
}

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
    const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source])
    const getSnapshot = useCallback(() => source.getSnapshot(), [source])
    const entries = useSyncExternalStore(subscribe, getSnapshot)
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
      waitingSince: turn.status === 'closed' ? turn.end?.time : undefined,
      t,
    })
  },
  { getResetKeys: (props) => [props.sessionId, props.turn.turn, props.seq] },
)

function createInputPlaceholderSlot(
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
) {
  return withSlotErrorBoundary(
    function SwarmInputPlaceholderSlot({
      sessionId,
      useSessions,
      t,
    }: SwarmInputPlaceholderSlotProps) {
      const { snapshot, dismissal, context } = usePromptSuggestionSlotData(
        sessionId,
        useSessions,
        dismissalStore,
        syncStore,
        t,
      )
      return createElement(SwarmInputPlaceholder, {
        snapshot,
        dismissal,
        ...context,
        t,
      })
    },
    { getResetKeys: (props) => [props.sessionId] },
  )
}

function collectPlaceholderSyncState(
  list: unknown,
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
  mountedComposers: MountedComposerRegistry,
  t: Translate<SwarmLocaleKey>,
): { readonly activeIds: Set<string>; readonly activeSwarmIds: Set<string> } {
  const activeIds = new Set<string>()
  const activeSwarmIds = new Set<string>()
  const projections = sessionProjections(list)
  if (!projections || typeof projections !== 'object') return { activeIds, activeSwarmIds }
  for (const sessionId of Object.keys(projections)) {
    const snapshot = readSwarmProjection(projections, sessionId)
    const active = snapshot !== null && !snapshot.finished && mountedComposers.has(sessionId)
    if (active) activeSwarmIds.add(snapshot.swarmId)
    const syncState = active ? syncStore.getSnapshot(snapshot.swarmId) : null
    const context = syncState !== null ? promptSuggestionContextFromSync(syncState, t) : { t }
    if (
      deriveWorkerSurfaceSummary(snapshot).hasActiveLiveWorkers ||
      resolvePromptSuggestion(snapshot, dismissalStore.getSession(sessionId), context) !== null
    ) {
      activeIds.add(sessionId)
    }
  }
  return { activeIds, activeSwarmIds }
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const value of left) {
    if (!right.has(value)) return false
  }
  return true
}

export function registerTurnSlots(ctx: ClientContext, syncStore?: BoardSyncStore): void {
  const activeSyncStore = syncStore ?? createBoardSyncStore()
  if (syncStore === undefined) {
    ctx.effect(() => () => activeSyncStore.dispose(), 'dsh-swarmbeat: turn slots sync store')
  }

  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)
  const mountedComposers = createMountedComposerRegistry()
  const dismissalStore = createPromptSuggestionDismissalStore()
  const SwarmInputPlaceholderSlot = createInputPlaceholderSlot(dismissalStore, activeSyncStore)
  const SwarmComposerSuggestionOverlaySlot = createComposerSuggestionOverlaySlot(
    dismissalStore,
    activeSyncStore,
    mountedComposers,
  )
  const SwarmPromptFillSlot = createPromptFillSlot(dismissalStore, activeSyncStore)

  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(
      () => scope.uiConversation.events.register(swarmTurnStateConversationDefinition),
      'dsh-swarmbeat: turn state node',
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

  ctx.slots.inject('conversation.input.overlay', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.overlay',
        id: 'swarmbeat-prompt-suggestion-keybind',
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SwarmComposerSuggestionOverlaySlot,
    ),
  )

  ctx.slots.inject('conversation.input.left', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.left',
        id: 'swarmbeat-prompt-fill',
        order: 10,
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SwarmPromptFillSlot,
    ),
  )

  ctx.inject(['sessions'], (scope) => {
    const clientSessions = readSessionList(scope.get('sessions'))
    if (!clientSessions) return
    let activeIds = new Set<string>()
    let unregisterPlaceholder: (() => void) | null = null
    const syncUnsubs = new Map<string, () => void>()
    let syncingPlaceholders = false
    let resyncPending = false

    const syncPlaceholderRegistration = (): void => {
      if (syncingPlaceholders) {
        resyncPending = true
        return
      }
      syncingPlaceholders = true
      try {
        do {
          resyncPending = false
          const snapshotList = clientSessions.getSnapshot()
          const { activeIds: nextIds, activeSwarmIds } = collectPlaceholderSyncState(
            snapshotList,
            dismissalStore,
            activeSyncStore,
            mountedComposers,
            t,
          )
          for (const [swarmId, unsub] of syncUnsubs) {
            if (!activeSwarmIds.has(swarmId)) {
              syncUnsubs.delete(swarmId)
              unsub()
            }
          }
          for (const swarmId of activeSwarmIds) {
            if (!syncUnsubs.has(swarmId)) {
              const unsub = activeSyncStore.subscribe(swarmId, syncPlaceholderRegistration)
              syncUnsubs.set(swarmId, unsub)
            }
          }

          if (sameStringSet(activeIds, nextIds)) continue
          activeIds = nextIds
          unregisterPlaceholder?.()
          unregisterPlaceholder = null
          if (activeIds.size === 0) continue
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
        } while (resyncPending)
      } finally {
        syncingPlaceholders = false
      }
    }

    syncPlaceholderRegistration()
    const unsubscribeSessions = clientSessions.subscribe(syncPlaceholderRegistration)
    const unsubscribeDismissal = dismissalStore.subscribe(syncPlaceholderRegistration)
    const unsubscribeMounted = mountedComposers.subscribe(syncPlaceholderRegistration)
    const unsubscribeLocale =
      typeof ctx.locale?.subscribe === 'function'
        ? ctx.locale.subscribe(syncPlaceholderRegistration)
        : () => {}
    scope.effect(
      () => () => {
        unsubscribeSessions()
        unsubscribeDismissal()
        unsubscribeMounted()
        unsubscribeLocale()
        for (const unsub of syncUnsubs.values()) {
          unsub()
        }
        syncUnsubs.clear()
        unregisterPlaceholder?.()
        unregisterPlaceholder = null
        activeIds = new Set()
      },
      'dsh-swarmbeat: reactive input placeholder',
    )
  })
}
