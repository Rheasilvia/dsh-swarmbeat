import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { UserTextNodeProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionActivity } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement } from 'react'
import type { SwarmMemberView } from '../../../protocol/index.ts'
import { en, SWARM_LOCALE_NAMESPACE, zh, type SwarmLocaleKey } from '../domain/locales.ts'
import { canOpenWorkerChat, workerChatResourceUri } from '../domain/member-display.ts'
import { readSidebarTabView, readSwarmProjection } from '../domain/projection-reader.ts'
import { SwarmGlyph } from '../primitives/SwarmIcons.tsx'
import { createBoardSyncStore, useBoardSync } from '../state/board-sync-store.ts'
import type { BoardSyncStore, SwarmBoardViewTab } from '../state/board-sync-types.ts'
import { createUiPreferencesStore, type UiPreferencesStore } from '../state/ui-preferences-store.ts'
import { SwarmBoardTab } from '../views/board/SwarmBoardTab.tsx'
import { SwarmCommandCard, SwarmToolCard } from '../views/SwarmChatCards.tsx'
import { SwarmCommandPill } from '../views/SwarmCommandPill.tsx'
import { SwarmLegacyWakeBubble } from '../views/SwarmLegacyWakeBubble.tsx'
import { SwarmRunPanel } from '../views/SwarmRunPanel.tsx'
import { SwarmSessionSection } from '../views/SwarmSessionSection.tsx'
import { SwarmStatusBar } from '../views/SwarmStatusBar.tsx'
import { SwarmTurnTriggerView } from '../views/SwarmTurnTriggerView.tsx'
import {
  renderTurnTriggerPlainFallback,
  useSessionSwarmProjection,
  withSlotErrorBoundary,
} from './slot-wrappers.ts'
import { SWARM_RUN_NODE_KIND, swarmRunConversationDefinition } from './swarm-run-definition.ts'
import {
  SWARM_COMMAND_RULE_ID,
  SWARM_LEGACY_WAKE_RULE_ID,
  swarmCommandUserTextRule,
  swarmLegacyWakeUserTextRule,
} from './user-text-rules.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'agy-swarm': SwarmLocaleKey
  }
  interface GlobalStandardProps {
    useSessions: <R>(selector: (state: SessionListState) => R) => R
  }
  interface SessionStandardProps {
    sessionId: string
  }
  interface SlotMap {
    'tool.call.toolview': {
      kind: 'keyed'
      scope: 'session'
      owner: {
        readonly phase: 'preparing' | 'start' | 'result'
        readonly toolName: string
        readonly block: {
          readonly argsRaw?: string
          readonly call?: { readonly argsRaw?: string }
          readonly kind?: string
          readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
          readonly error?: { readonly name?: string; readonly code?: string }
          readonly isError?: boolean
        }
      }
    }
  }
}

const SWARM_TAB_PROVIDER_ID = 'dsh-agy-swarm'
const SWARM_RESOURCE_PREFIX = 'dsh-resource://agy-swarm/session/'
const SWARM_TOOL_VIEWS = ['swarm', 'post_message', 'read_board', 'swarm_wait'] as const
const EMPTY_ACTIVITIES: readonly SessionActivity[] = Object.freeze([])

const SwarmActivityIcon = withSlotErrorBoundary(
  function SwarmActivityIcon() {
    return createElement(SwarmGlyph, { size: 16, strokeWidth: 1.4 })
  },
  () =>
    createElement('span', {
      'data-testid': 'swarm-slot-error-fallback',
      'aria-hidden': 'true',
    }),
)

interface OpenSwarmBoardHandler {
  openBoard: (sessionId: string) => void
}

interface OpenSwarmDockHandlers {
  openBoard: (swarmId: string) => void
  openWorkerChat: (member: SwarmMemberView) => void
}

interface OpenSwarmRunHandlers {
  openBoard: (swarmId: string) => void
  openGraph: (swarmId: string) => void
  openWorkerChat: (member: SwarmMemberView) => void
}

type SwarmSessionSectionSlotProps = PropsRuntime<'conversation.session.panel.section'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>
type SwarmSessionActionsSlotProps = PropsRuntime<'conversation.session.panel.section.actions'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>
type SwarmDockSlotProps = PropsRuntime<'conversation.input.dock'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmDockHandlers>
type SwarmRunSlotProps = PropsRuntime<'conversation.chat.node', typeof SWARM_RUN_NODE_KIND> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmRunHandlers>
type SwarmCommandPillSlotProps = UserTextNodeProps<typeof SWARM_COMMAND_RULE_ID> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>
type SwarmLegacyWakeSlotProps = UserTextNodeProps<typeof SWARM_LEGACY_WAKE_RULE_ID> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>
type SwarmTurnTriggerSlotProps = PropsRuntime<'conversation.chat.node', 'turn-trigger'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>
type SwarmSidebarTabSlotProps = PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

const SwarmDockSlot = withSlotErrorBoundary(function SwarmDockSlot({
  sessionId,
  useSessions,
  openBoard,
  openWorkerChat,
  t,
}: SwarmDockSlotProps) {
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  return createElement(SwarmStatusBar, {
    snapshot,
    t,
    onOpenBoard: () => {
      if (snapshot !== null) openBoard(snapshot.swarmId)
    },
    onOpenWorkerChat: openWorkerChat,
  })
})

function createSwarmRunSlot(prefsStore: UiPreferencesStore) {
  return withSlotErrorBoundary(function SwarmRunSlot({
    node,
    openBoard,
    openGraph,
    openWorkerChat,
    t,
  }: SwarmRunSlotProps) {
    const snapshot = node.data.snapshot
    return createElement(SwarmRunPanel, {
      snapshot,
      prefsStore,
      t,
      onOpenBoard: () => openBoard(snapshot.swarmId),
      onOpenGraph: () => openGraph(snapshot.swarmId),
      onOpenWorkerChat: openWorkerChat,
    })
  })
}

const SwarmCommandPillSlot = withSlotErrorBoundary(function SwarmCommandPillSlot({
  sessionId,
  raw,
  interactive,
  useSessions,
  openBoard,
  t,
}: SwarmCommandPillSlotProps) {
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  return createElement(SwarmCommandPill, {
    raw,
    interactive,
    t,
    onOpenBoard: () => openBoard(snapshot?.swarmId ?? sessionId),
  })
})

const SwarmLegacyWakeSlot = withSlotErrorBoundary(function SwarmLegacyWakeSlot({
  sessionId,
  raw,
  interactive,
  useSessions,
  openBoard,
  t,
}: SwarmLegacyWakeSlotProps) {
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  return createElement(SwarmLegacyWakeBubble, {
    raw,
    interactive,
    t,
    onOpenBoard: () => openBoard(snapshot?.swarmId ?? sessionId),
  })
})

const SwarmTurnTriggerSlot = withSlotErrorBoundary(
  function SwarmTurnTriggerSlot({
    sessionId,
    node,
    useSessions,
    openBoard,
    t,
  }: SwarmTurnTriggerSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    return createElement(SwarmTurnTriggerView, {
      node,
      t,
      ...(snapshot !== null ? { onOpenBoard: () => openBoard(snapshot.swarmId) } : {}),
    })
  },
  (props) => renderTurnTriggerPlainFallback(props),
)

const SwarmSessionSectionSlot = withSlotErrorBoundary(function SwarmSessionSectionSlot({
  sessionId,
  useSessions,
  openBoard,
  t,
}: SwarmSessionSectionSlotProps) {
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  if (snapshot === null) return null
  return createElement(SwarmSessionSection, {
    snapshot,
    t,
    onOpenBoard: () => openBoard(snapshot.swarmId),
  })
})

const SwarmSessionActionsSlot = withSlotErrorBoundary(function SwarmSessionActionsSlot({
  sessionId,
  useSessions,
}: SwarmSessionActionsSlotProps) {
  const snapshot = useSessionSwarmProjection(useSessions, sessionId)
  if (snapshot === null) return null
  return createElement(
    'span',
    null,
    `${String(snapshot.counts.working)}/${String(snapshot.counts.live)}`,
  )
})

const SwarmCommandSlot = withSlotErrorBoundary(SwarmCommandCard)
const SwarmToolSlot = withSlotErrorBoundary(SwarmToolCard)

function createSwarmSidebarBoardContainer(
  syncStore: BoardSyncStore,
  prefsStore: UiPreferencesStore,
) {
  return withSlotErrorBoundary(function SwarmSidebarBoardContainer({
    sessionId,
    useTabInfo,
    t,
  }: SwarmSidebarTabSlotProps) {
    const info = useTabInfo()
    const tab = readSidebarTabView(info.tab)
    const swarmId =
      tab !== null && tab.navigation.address.startsWith(SWARM_RESOURCE_PREFIX)
        ? tab.navigation.address.slice(SWARM_RESOURCE_PREFIX.length)
        : sessionId

    const syncState = useBoardSync(syncStore, swarmId)

    return createElement(SwarmBoardTab, {
      syncState,
      prefsStore,
      t,
      onRetry: () => syncStore.retry(swarmId),
      onOpenWorkerChat: (member) => {
        if (tab !== null && canOpenWorkerChat(member)) {
          tab.actions.openResource(workerChatResourceUri(member.dsh_session_id))
        }
      },
    })
  })
}

export const clientInject = ['slots', 'locale'] as const

export function registerSwarmClientUi(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(SWARM_LOCALE_NAMESPACE, { en, zh }),
    'dsh-agy-swarm: dictionaries',
  )
  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)

  const syncStore = createBoardSyncStore()
  const uiPrefsStore = createUiPreferencesStore()
  ctx.effect(() => () => syncStore.dispose(), 'dsh-agy-swarm: board sync store')
  ctx.effect(() => () => uiPrefsStore.dispose(), 'dsh-agy-swarm: ui preferences store')

  let sidebarOpener: ((address: string) => void) | null = null
  const openSwarmBoard = (swarmId: string, tab: SwarmBoardViewTab = 'board'): void => {
    syncStore.requestTab(swarmId, tab)
    sidebarOpener?.(`${SWARM_RESOURCE_PREFIX}${swarmId}`)
  }
  const openWorkerChat = (member: SwarmMemberView): void => {
    if (canOpenWorkerChat(member)) {
      sidebarOpener?.(workerChatResourceUri(member.dsh_session_id))
    }
  }
  const injectOpenBoard = (): OpenSwarmBoardHandler => ({
    openBoard: (swarmId: string) => openSwarmBoard(swarmId, 'board'),
  })
  const SwarmSidebarBoardContainer = createSwarmSidebarBoardContainer(syncStore, uiPrefsStore)
  const SwarmRunSlot = createSwarmRunSlot(uiPrefsStore)

  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
    sidebarOpener = (address: string) => {
      scope.sidebarRight.openResource(address)
    }
    const unregisterType = scope.sidebarRightTabs.register({
      id: SWARM_TAB_PROVIDER_ID,
      kind: 'agy-swarm',
      priority: 'extension',
      patterns: ['dsh-resource://agy-swarm/**'],
      title: () => t('board.title'),
    })
    const unregisterSlot = scope.slots.inject('sidebar.right.pane.tab', () =>
      scope.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: SWARM_TAB_PROVIDER_ID,
          locale: SWARM_LOCALE_NAMESPACE,
        },
        SwarmSidebarBoardContainer,
      ),
    )
    scope.effect(() => () => {
      sidebarOpener = null
      unregisterSlot()
      unregisterType()
    })
  })

  ctx.slots.inject('conversation.session.panel.activity.icon', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.activity.icon',
        key: 'agy-swarm',
      },
      SwarmActivityIcon,
    ),
  )

  ctx.inject(['sessions', 'sessionActivities'], (scope) => {
    const unregisterSource = scope.sessionActivities.registerSource({
      id: 'agy-swarm',
      title: () => t('section.title'),
      observe: (sessionId) => {
        let cachedList: ReturnType<typeof scope.sessions.list.getSnapshot> | undefined
        let cached: readonly SessionActivity[] = EMPTY_ACTIVITIES
        return {
          getSnapshot: () => {
            const list = scope.sessions.list.getSnapshot()
            if (list !== cachedList) {
              cachedList = list
              const projection = readSwarmProjection(list.projectionsBySession, sessionId)
              cached =
                projection === null
                  ? EMPTY_ACTIVITIES
                  : projection.members
                      .filter((member) => member.role !== 'coordinator' && !member.killed)
                      .map((member) => ({
                        id: member.name,
                        status:
                          projection.finished || member.finished
                            ? 'done'
                            : member.state === 'working'
                              ? 'running'
                              : 'inactive',
                      }))
            }
            return cached
          },
          subscribe: (listener) => scope.sessions.list.subscribe(listener),
        }
      },
    })
    scope.effect(() => unregisterSource)
  })

  ctx.slots.inject('conversation.session.panel.section', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.section',
        id: 'agy-swarm',
        order: 260,
        label: () => t('section.title'),
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenBoard,
      },
      SwarmSessionSectionSlot,
    ),
  )

  ctx.slots.inject('conversation.session.panel.section.actions', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.section.actions',
        key: 'agy-swarm',
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SwarmSessionActionsSlot,
    ),
  )

  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'agy-swarm',
        order: 20,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: (): OpenSwarmDockHandlers => ({
          openBoard: (swarmId: string) => openSwarmBoard(swarmId, 'board'),
          openWorkerChat,
        }),
      },
      SwarmDockSlot,
    ),
  )

  ctx.slots.inject('conversation.chat.commandview', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.commandview',
        key: 'agy-swarm',
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SwarmCommandSlot,
    ),
  )

  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.node',
        key: SWARM_RUN_NODE_KIND,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: (): OpenSwarmRunHandlers => ({
          openBoard: (swarmId: string) => openSwarmBoard(swarmId, 'board'),
          openGraph: (swarmId: string) => openSwarmBoard(swarmId, 'graph'),
          openWorkerChat,
        }),
      },
      SwarmRunSlot,
    ),
  )

  for (const toolName of SWARM_TOOL_VIEWS) {
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        {
          name: 'tool.call.toolview',
          key: toolName,
          locale: SWARM_LOCALE_NAMESPACE,
        },
        SwarmToolSlot,
      ),
    )
  }

  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(
      () => scope.uiConversation.events.register(swarmRunConversationDefinition),
      'dsh-agy-swarm: run conversation node',
    )
    scope.effect(
      () => scope.uiConversation.userText.register(swarmCommandUserTextRule),
      'dsh-agy-swarm: command user-text rule',
    )
    scope.effect(
      () => scope.uiConversation.userText.register(swarmLegacyWakeUserTextRule),
      'dsh-agy-swarm: legacy wake user-text rule',
    )
  })

  ctx.slots.inject('conversation.user.text.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.user.text.node',
        key: SWARM_COMMAND_RULE_ID,
        priority: 100,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenBoard,
      },
      SwarmCommandPillSlot,
    ),
  )

  ctx.slots.inject('conversation.user.text.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.user.text.node',
        key: SWARM_LEGACY_WAKE_RULE_ID,
        priority: 100,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenBoard,
      },
      SwarmLegacyWakeSlot,
    ),
  )

  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.node',
        key: 'turn-trigger',
        priority: -10,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenBoard,
      },
      SwarmTurnTriggerSlot,
    ),
  )
}
