import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { PropsLocale, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useCallback, useMemo, useSyncExternalStore } from 'react'
import { SWARM_LOCALE_NAMESPACE, type SwarmLocaleKey } from '@client/domain/locales'
import {
  createPromptSuggestionDismissalStore,
  resolvePromptSuggestion,
  type PromptSuggestionDismissalStore,
} from '@client/domain/suggestions'
import { deriveWorkerSurfaceSummary, type SwarmTurnPhaseMetadata } from '@client/domain/surface'
import { SwarmTurnProcessView } from '@client/features/chat/SwarmTurnProcessView'
import { SwarmTurnTailWaiting } from '@client/features/chat/SwarmTurnTailWaiting'
import { SwarmInputPlaceholder } from '@client/features/session/SwarmInputPlaceholder'
import { isSettledSwarmSnapshot, type BoardSyncStore } from '@client/state/board-sync'
import {
  createMountedComposerRegistry,
  type MountedComposerRegistry,
} from '@client/dsh/bridges/composer'
import { useLiveSwarmSnapshot, type SwarmLiveStore } from '@client/dsh/bridges/live'
import {
  collectVisibleClosedTurns,
  readTurnProcessIdentity,
  SWARM_TURN_STATE_NODE_KIND,
  swarmTurnStateConversationDefinition,
  useTurnIndexEntry,
  type SwarmTurnIndexStore,
  type TurnIndexLookupKey,
} from '@client/dsh/bridges/turns'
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
} from '@client/dsh/bridges/projection'
import { withSlotErrorBoundary } from './registry.ts'

type SwarmTurnProcessSlotProps = PropsRuntime<'conversation.chat.node', 'turn-process'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type SwarmTurnTailSlotProps = PropsRuntime<'conversation.chat.turnTail'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type SwarmInputPlaceholderSlotProps = PropsRuntime<'conversation.input.placeholder'> & {
  readonly matched: { readonly active: true }
} & PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

const EMPTY_TURN_SWARM: readonly SwarmTurnPhaseMetadata[] = Object.freeze([])
const EMPTY_TURN_LOOKUPS: readonly TurnIndexLookupKey[] = Object.freeze([])

const EMPTY_TURN_SWARM_SOURCE: ObservableSnapshot<readonly SwarmTurnPhaseMetadata[]> = {
  getSnapshot: () => EMPTY_TURN_SWARM,
  subscribe: () => () => {},
}

function createTurnProcessSlot(turnIndexStore: SwarmTurnIndexStore) {
  return withSlotErrorBoundary(
    function SwarmTurnProcessSlot({
      sessionId,
      node,
      turnProcess,
      useChat,
      t,
    }: SwarmTurnProcessSlotProps) {
      const source = useChat(
        (chat) =>
          chat?.nodes?.turnDataSource?.(node.data.turn, SWARM_TURN_STATE_NODE_KIND) ??
          EMPTY_TURN_SWARM_SOURCE,
      )
      const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source])
      const getSnapshot = useCallback(() => source.getSnapshot(), [source])
      const entries = useSyncExternalStore(subscribe, getSnapshot)
      const legacyTurnSwarm = entries[entries.length - 1]
      const timelineTurns = useChat((chat) => chat?.timeline?.turns)
      const chatNodes = useChat((chat) => chat?.nodes)
      const identity = useMemo(() => readTurnProcessIdentity(node), [node])
      const visibleTurns = useMemo(
        () =>
          legacyTurnSwarm === undefined
            ? collectVisibleClosedTurns(
                timelineTurns,
                chatNodes,
                SWARM_TURN_STATE_NODE_KIND,
                identity,
              )
            : EMPTY_TURN_LOOKUPS,
        [chatNodes, identity, legacyTurnSwarm, timelineTurns],
      )
      const indexedTurnSwarm = useTurnIndexEntry(
        turnIndexStore,
        sessionId,
        identity,
        visibleTurns,
        legacyTurnSwarm === undefined,
      )
      return createElement(SwarmTurnProcessView, {
        node,
        turnProcess,
        turnSwarm: legacyTurnSwarm ?? indexedTurnSwarm,
        t,
      })
    },
    { getResetKeys: (props) => [props.sessionId, props.node] },
  )
}

function createTurnTailSlot(liveStore: SwarmLiveStore) {
  return withSlotErrorBoundary(
    function SwarmTurnTailSlot({
      sessionId,
      turn,
      useSessions,
      useChat,
      t,
    }: SwarmTurnTailSlotProps) {
      const snapshot = useLiveSwarmSnapshot(liveStore, sessionId, useSessions)
      const latestTurn = useChat(
        (chat) => chat?.timeline?.turnOrder?.[chat.timeline.turnOrder.length - 1],
      )
      const sessionRunning = useChat(
        (chat) =>
          latestTurn !== undefined && chat?.timeline?.turns?.get(latestTurn)?.status === 'open',
      )
      return createElement(SwarmTurnTailWaiting, {
        snapshot,
        isLatestTurn: latestTurn === turn.turn,
        sessionRunning,
        waitingSince: turn.status === 'closed' ? turn.end?.time : undefined,
        t,
      })
    },
    { getResetKeys: (props) => [props.sessionId, props.turn.turn, props.seq] },
  )
}

function createInputPlaceholderSlot(
  dismissalStore: PromptSuggestionDismissalStore,
  syncStore: BoardSyncStore,
  liveStore: SwarmLiveStore,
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
        liveStore,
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
  liveStore: SwarmLiveStore,
  mountedComposers: MountedComposerRegistry,
  t: Translate<SwarmLocaleKey>,
): { readonly activeIds: Set<string>; readonly activeSwarmIds: Set<string> } {
  const activeIds = new Set<string>()
  const activeSwarmIds = new Set<string>()
  const projections = sessionProjections(list)
  const candidateIds = new Set<string>(liveStore.trackedSessionIds())
  if (projections && typeof projections === 'object') {
    for (const sessionId of Object.keys(projections)) candidateIds.add(sessionId)
  }
  for (const sessionId of candidateIds) {
    const legacy = readSwarmProjection(projections, sessionId)
    const snapshot = liveStore.getSnapshot(sessionId, legacy)
    const active =
      snapshot !== null && !isSettledSwarmSnapshot(snapshot) && mountedComposers.has(sessionId)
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

const sameStringSet = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean =>
  left.size === right.size && [...left].every((value) => right.has(value))

export interface RegisterTurnSlotsOptions {
  readonly ctx: ClientContext
  readonly syncStore: BoardSyncStore
  readonly liveStore: SwarmLiveStore
  readonly turnIndexStore: SwarmTurnIndexStore
}

export function registerTurnSlots(options: RegisterTurnSlotsOptions): void {
  const { ctx, syncStore: activeSyncStore, liveStore: activeLiveStore, turnIndexStore } = options
  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)
  const mountedComposers = createMountedComposerRegistry()
  const dismissalStore = createPromptSuggestionDismissalStore()
  const SwarmTurnProcessSlot = createTurnProcessSlot(turnIndexStore)
  const SwarmTurnTailSlot = createTurnTailSlot(activeLiveStore)
  const SwarmInputPlaceholderSlot = createInputPlaceholderSlot(
    dismissalStore,
    activeSyncStore,
    activeLiveStore,
  )
  const SwarmComposerSuggestionOverlaySlot = createComposerSuggestionOverlaySlot(
    dismissalStore,
    activeSyncStore,
    activeLiveStore,
    mountedComposers,
  )
  const SwarmPromptFillSlot = createPromptFillSlot(dismissalStore, activeSyncStore, activeLiveStore)

  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(() => scope.uiConversation.events.register(swarmTurnStateConversationDefinition))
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
            activeLiveStore,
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
    const unsubscribeLive = activeLiveStore.subscribeAny(syncPlaceholderRegistration)
    const unsubscribeDismissal = dismissalStore.subscribe(syncPlaceholderRegistration)
    const unsubscribeMounted = mountedComposers.subscribe(syncPlaceholderRegistration)
    const unsubscribeLocale =
      typeof ctx.locale?.subscribe === 'function'
        ? ctx.locale.subscribe(syncPlaceholderRegistration)
        : () => {}
    scope.effect(() => () => {
      unsubscribeSessions()
      unsubscribeLive()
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
    })
  })
}
