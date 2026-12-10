import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionActivity } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useEffect, useState } from 'react'
import type {
  DecoratedBoardMessage,
  SwarmGraphSnapshot,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
} from '../../protocol/index.ts'
import { en, SWARM_LOCALE_NAMESPACE, zh, type SwarmLocaleKey } from './locales.ts'
import { SwarmBoardTab, type OverviewRenderStatus } from './SwarmBoardTab.tsx'
import { SwarmSessionSection } from './SwarmSessionSection.tsx'
import {
  fetchSwarmGraph,
  fetchSwarmMessages,
  fetchSwarmSnapshot,
  fetchSwarmView,
  subscribeSwarmEvents,
} from './transport.ts'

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
}

const SWARM_TAB_PROVIDER_ID = 'dsh-agy-swarm'
const SWARM_RESOURCE_PREFIX = 'dsh-resource://agy-swarm/session/'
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

interface SidebarTabView {
  readonly navigation: { readonly address: string }
  readonly actions: { readonly openResource: (address: string) => void }
}

type SwarmSessionSectionSlotProps = PropsRuntime<'conversation.session.panel.section'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

type SwarmSessionActionsSlotProps = PropsRuntime<'conversation.session.panel.section.actions'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type SwarmSidebarTabSlotProps = PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

function readSwarmProjection(
  projectionsBySession: Readonly<
    Record<string, { readonly values: Readonly<Record<string, unknown>> }>
  >,
  sessionId: string,
): SwarmProjectionSnapshot | null {
  const entry = projectionsBySession[sessionId]
  const raw = entry?.values['agySwarm']
  return raw !== undefined && raw !== null ? (raw as SwarmProjectionSnapshot) : null
}

function SessionSectionSlotComponent({
  sessionId,
  useSessions,
  openBoard,
  t,
}: SwarmSessionSectionSlotProps) {
  const snapshot = useSessions((state) =>
    readSwarmProjection(
      state.projectionsBySession as Readonly<
        Record<string, { readonly values: Readonly<Record<string, unknown>> }>
      >,
      sessionId,
    ),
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
    readSwarmProjection(
      state.projectionsBySession as Readonly<
        Record<string, { readonly values: Readonly<Record<string, unknown>> }>
      >,
      sessionId,
    ),
  )
  if (snapshot === null) return null
  return createElement(
    'span',
    null,
    `${String(snapshot.counts.working)}/${String(snapshot.counts.live)}`,
  )
}

function SwarmSidebarBoardContainer({ sessionId, useTabInfo, t }: SwarmSidebarTabSlotProps) {
  const info = useTabInfo()
  const tab = info.tab as unknown as SidebarTabView
  const swarmId = tab.navigation.address.startsWith(SWARM_RESOURCE_PREFIX)
    ? tab.navigation.address.slice(SWARM_RESOURCE_PREFIX.length)
    : sessionId

  const [snapshot, setSnapshot] = useState<SwarmProjectionSnapshot | null>(null)
  const [messages, setMessages] = useState<readonly DecoratedBoardMessage[]>([])
  const [graph, setGraph] = useState<SwarmGraphSnapshot>({ nodes: [], edges: [] })
  const [overview, setOverview] = useState<SwarmOverviewView | null>(null)
  const [overviewStatus, setOverviewStatus] = useState<OverviewRenderStatus>('empty')
  const [overviewError, setOverviewError] = useState<string | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    async function loadInitial(): Promise<void> {
      try {
        const [snap, firstPage, graphRes, viewRes] = await Promise.all([
          fetchSwarmSnapshot(swarmId, controller.signal),
          fetchSwarmMessages({ swarmId, since: 0, limit: 500 }, controller.signal),
          fetchSwarmGraph(swarmId, controller.signal),
          fetchSwarmView(swarmId, controller.signal),
        ])
        if (!active) return
        const collected = [...firstPage.messages]
        let cursor = firstPage.tail_from_seq
        let hasMore = firstPage.trimmed
        while (hasMore && active && cursor > 0) {
          const nextPage = await fetchSwarmMessages(
            { swarmId, since: cursor, limit: 500 },
            controller.signal,
          )
          if (!active || nextPage.messages.length === 0) break
          for (const msg of nextPage.messages) {
            if (!collected.some((existing) => existing.seq === msg.seq)) {
              collected.push(msg)
            }
          }
          if (nextPage.tail_from_seq <= cursor) break
          cursor = nextPage.tail_from_seq
          hasMore = nextPage.trimmed
        }
        if (!active) return
        setSnapshot(snap)
        setMessages(collected)
        setGraph(graphRes)
        if (!viewRes.ok) {
          setOverviewStatus('error')
          setOverviewError(viewRes.error)
          setOverview(null)
        } else if (viewRes.view === null) {
          setOverviewStatus('empty')
          setOverviewError(undefined)
          setOverview(null)
        } else {
          setOverviewStatus('ready')
          setOverviewError(undefined)
          setOverview(viewRes.view)
        }
      } catch {
        return
      }
    }

    void loadInitial()

    const unsubscribe = subscribeSwarmEvents(swarmId, {
      onSnapshot: (nextSnap) => {
        if (!active) return
        setSnapshot(nextSnap)
        void fetchSwarmGraph(swarmId, controller.signal)
          .then((nextGraph) => {
            if (active) setGraph(nextGraph)
          })
          .catch(() => undefined)
        void fetchSwarmView(swarmId, controller.signal)
          .then((viewRes) => {
            if (!active) return
            if (!viewRes.ok) {
              setOverviewStatus('error')
              setOverviewError(viewRes.error)
              setOverview(null)
            } else if (viewRes.view === null) {
              setOverviewStatus('empty')
              setOverviewError(undefined)
              setOverview(null)
            } else {
              setOverviewStatus('ready')
              setOverviewError(undefined)
              setOverview(viewRes.view)
            }
          })
          .catch(() => undefined)
      },
      onMessage: (nextMsg) => {
        if (!active) return
        setMessages((prev) =>
          prev.some((entry) => entry.seq === nextMsg.seq) ? prev : [...prev, nextMsg],
        )
      },
    })

    return () => {
      active = false
      controller.abort()
      unsubscribe()
    }
  }, [swarmId])

  return createElement(SwarmBoardTab, {
    snapshot,
    messages,
    graph,
    overview,
    overviewStatus,
    ...(overviewError !== undefined ? { overviewError } : {}),
    t,
    onOpenWorkerChat: (member) => {
      if (member.dsh_session_id !== undefined && member.dsh_session_id.length > 0) {
        tab.actions.openResource(`dsh-resource://subagentchat/session/${member.dsh_session_id}`)
      }
    },
  })
}

export const clientInject = ['slots', 'locale'] as const

export function registerSwarmClientUi(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(SWARM_LOCALE_NAMESPACE, { en, zh }),
    'dsh-agy-swarm: dictionaries',
  )
  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)

  let sidebarOpener: ((address: string) => void) | null = null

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
              const projection = readSwarmProjection(
                list.projectionsBySession as Readonly<
                  Record<string, { readonly values: Readonly<Record<string, unknown>> }>
                >,
                sessionId,
              )
              cached =
                projection === null
                  ? EMPTY_ACTIVITIES
                  : projection.members
                      .filter((member) => member.role !== 'coordinator' && !member.killed)
                      .map((member) => ({
                        id: member.name,
                        status:
                          member.state === 'working'
                            ? 'running'
                            : member.finished
                              ? 'done'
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
        inject: (): OpenSwarmBoardHandler => ({
          openBoard: (swarmId: string) => {
            sidebarOpener?.(`${SWARM_RESOURCE_PREFIX}${swarmId}`)
          },
        }),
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
}
