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
import type { SwarmMemberView } from '../../protocol/index.ts'
import { createBoardSyncStore, useBoardSync } from './board-sync-store.ts'
import type { BoardSyncStore, SwarmBoardViewTab } from './board-sync-types.ts'
import { en, SWARM_LOCALE_NAMESPACE, zh, type SwarmLocaleKey } from './locales.ts'
import { SWARM_RUN_NODE_KIND, swarmRunConversationDefinition } from './swarm-run-definition.ts'
import { SwarmBoardTab } from './SwarmBoardTab.tsx'
import { SwarmCommandCard, SwarmToolCard } from './SwarmChatCards.tsx'
import {
  SWARM_COMMAND_RULE_ID,
  SwarmCommandPill,
  swarmCommandUserTextRule,
} from './SwarmCommandPill.tsx'
import {
  SWARM_LEGACY_WAKE_RULE_ID,
  SwarmLegacyWakeBubble,
  swarmLegacyWakeUserTextRule,
} from './SwarmLegacyWakeBubble.tsx'
import { SwarmRunPanel } from './SwarmRunPanel.tsx'
import { SwarmSessionSection } from './SwarmSessionSection.tsx'
import { SwarmStatusBar } from './SwarmStatusBar.tsx'
import { SwarmTurnTriggerView } from './SwarmTurnTriggerView.tsx'
import { readSidebarTabView, readSwarmProjection } from './projection-reader.ts'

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

function SwarmActivityIcon() {
  return createElement(
    'svg',
    {
      width: 16,
      height: 16,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    createElement('circle', { cx: 8, cy: 3.5, r: 1.75 }),
    createElement('circle', { cx: 3.5, cy: 12, r: 1.75 }),
    createElement('circle', { cx: 12.5, cy: 12, r: 1.75 }),
    createElement('path', { d: 'M6.9 4.9 4.5 10.4M9.1 4.9l2.4 5.5M5.25 12h5.5' }),
  )
}

interface OpenSwarmBoardHandler {
  openBoard: (sessionId: string) => void
}

type SwarmSessionSectionSlotProps = PropsRuntime<'conversation.session.panel.section'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

type SwarmSessionActionsSlotProps = PropsRuntime<'conversation.session.panel.section.actions'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

interface OpenSwarmDockHandlers {
  openBoard: (swarmId: string) => void
  openWorkerChat: (member: SwarmMemberView) => void
}

interface OpenSwarmRunHandlers {
  openBoard: (swarmId: string) => void
  openGraph: (swarmId: string) => void
  openWorkerChat: (member: SwarmMemberView) => void
}

type SwarmDockSlotProps = PropsRuntime<'conversation.input.dock'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmDockHandlers>
type SwarmCommandSlotProps = PropsRuntime<'conversation.chat.commandview'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>
type SwarmToolSlotProps = PropsRuntime<'tool.call.toolview'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>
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

function SwarmDockSlotComponent({
  sessionId,
  useSessions,
  openBoard,
  openWorkerChat,
  t,
}: SwarmDockSlotProps) {
  const snapshot = useSessions((state) =>
    readSwarmProjection(state.projectionsBySession, sessionId),
  )
  return createElement(SwarmStatusBar, {
    snapshot,
    t,
    onOpenBoard: () => {
      if (snapshot !== null) openBoard(snapshot.swarmId)
    },
    onOpenWorkerChat: openWorkerChat,
  })
}

function SwarmCommandSlotComponent({ node, t }: SwarmCommandSlotProps) {
  return createElement(SwarmCommandCard, {
    node,
    t,
  })
}

function SwarmToolSlotComponent({ phase, toolName, block, t }: SwarmToolSlotProps) {
  return createElement(SwarmToolCard, {
    phase,
    toolName,
    block,
    t,
  })
}

function SwarmRunSlotComponent({
  node,
  openBoard,
  openGraph,
  openWorkerChat,
  t,
}: SwarmRunSlotProps) {
  const snapshot = node.data.snapshot
  return createElement(SwarmRunPanel, {
    snapshot,
    t,
    onOpenBoard: () => openBoard(snapshot.swarmId),
    onOpenGraph: () => openGraph(snapshot.swarmId),
    onOpenWorkerChat: openWorkerChat,
  })
}

function SwarmCommandPillSlotComponent({
  sessionId,
  raw,
  interactive,
  useSessions,
  openBoard,
  t,
}: SwarmCommandPillSlotProps) {
  const snapshot = useSessions((state) =>
    readSwarmProjection(state.projectionsBySession, sessionId),
  )
  return createElement(SwarmCommandPill, {
    raw,
    interactive,
    t,
    onOpenBoard: () => openBoard(snapshot?.swarmId ?? sessionId),
  })
}

function SwarmLegacyWakeSlotComponent({
  sessionId,
  raw,
  interactive,
  useSessions,
  openBoard,
  t,
}: SwarmLegacyWakeSlotProps) {
  const snapshot = useSessions((state) =>
    readSwarmProjection(state.projectionsBySession, sessionId),
  )
  return createElement(SwarmLegacyWakeBubble, {
    raw,
    interactive,
    t,
    onOpenBoard: () => openBoard(snapshot?.swarmId ?? sessionId),
  })
}

function SwarmTurnTriggerSlotComponent({
  sessionId,
  node,
  useSessions,
  openBoard,
  t,
}: SwarmTurnTriggerSlotProps) {
  const snapshot = useSessions((state) =>
    readSwarmProjection(state.projectionsBySession, sessionId),
  )
  return createElement(SwarmTurnTriggerView, {
    node,
    t,
    ...(snapshot !== null ? { onOpenBoard: () => openBoard(snapshot.swarmId) } : {}),
  })
}

function SessionSectionSlotComponent({
  sessionId,
  useSessions,
  openBoard,
  t,
}: SwarmSessionSectionSlotProps) {
  const snapshot = useSessions((state) =>
    readSwarmProjection(state.projectionsBySession, sessionId),
  )
  if (snapshot === null) return null
  return createElement(SwarmSessionSection, {
    snapshot,
    t,
    onOpenBoard: () => openBoard(snapshot.swarmId),
  })
}

function SessionActionsSlotComponent({ sessionId, useSessions }: SwarmSessionActionsSlotProps) {
  const snapshot = useSessions((state) =>
    readSwarmProjection(state.projectionsBySession, sessionId),
  )
  if (snapshot === null) return null
  return createElement(
    'span',
    null,
    `${String(snapshot.counts.working)}/${String(snapshot.counts.live)}`,
  )
}

function createSwarmSidebarBoardContainer(syncStore: BoardSyncStore) {
  return function SwarmSidebarBoardContainer({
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
      t,
      onRetry: () => syncStore.retry(swarmId),
      onOpenWorkerChat: (member) => {
        if (
          tab !== null &&
          member.dsh_session_id !== undefined &&
          member.dsh_session_id.length > 0
        ) {
          tab.actions.openResource(`dsh-resource://subagentchat/session/${member.dsh_session_id}`)
        }
      },
    })
  }
}

export const clientInject = ['slots', 'locale'] as const

export function registerSwarmClientUi(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(SWARM_LOCALE_NAMESPACE, { en, zh }),
    'dsh-agy-swarm: dictionaries',
  )
  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)

  const syncStore = createBoardSyncStore()
  ctx.effect(() => () => syncStore.dispose(), 'dsh-agy-swarm: board sync store')

  let sidebarOpener: ((address: string) => void) | null = null
  const openSwarmBoard = (swarmId: string, tab: SwarmBoardViewTab = 'board'): void => {
    syncStore.requestTab(swarmId, tab)
    sidebarOpener?.(`${SWARM_RESOURCE_PREFIX}${swarmId}`)
  }
  const openWorkerChat = (member: SwarmMemberView): void => {
    if (typeof member.dsh_session_id === 'string' && member.dsh_session_id.length > 0) {
      sidebarOpener?.(`dsh-resource://subagentchat/session/${member.dsh_session_id}`)
    }
  }
  const injectOpenBoard = (): OpenSwarmBoardHandler => ({
    openBoard: (swarmId: string) => openSwarmBoard(swarmId, 'board'),
  })
  const SwarmSidebarBoardContainer = createSwarmSidebarBoardContainer(syncStore)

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
      SessionSectionSlotComponent,
    ),
  )

  ctx.slots.inject('conversation.session.panel.section.actions', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.section.actions',
        key: 'agy-swarm',
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SessionActionsSlotComponent,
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
      SwarmDockSlotComponent,
    ),
  )

  ctx.slots.inject('conversation.chat.commandview', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.commandview',
        key: 'agy-swarm',
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SwarmCommandSlotComponent,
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
      SwarmRunSlotComponent,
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
        SwarmToolSlotComponent,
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
      SwarmCommandPillSlotComponent,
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
      SwarmLegacyWakeSlotComponent,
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
      SwarmTurnTriggerSlotComponent,
    ),
  )
}
