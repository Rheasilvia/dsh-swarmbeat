import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionActivity } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
  Translate,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import { SWARM_LOCALE_NAMESPACE, type SwarmLocaleKey } from '@client/domain/locales'
import { canOpenWorkerChat, resolveMemberDisplayState } from '@client/domain/member-display'
import { deriveWorkerSurfaceSummary } from '@client/domain/swarm-surface-state'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import { SwarmSessionSection } from '@client/features/session/SwarmSessionSection'
import {
  readSessionList,
  readSwarmProjection,
  sessionProjections,
  useSessionSwarmProjection,
  type SessionList,
} from './host-state.ts'
import { withSlotErrorBoundary, type OpenSwarmSurfaceHandlers } from './slots.ts'

type SwarmSessionSectionSlotProps = (
  | PropsRuntime<'conversation.session.panel.section'>
  | (PropsRuntime<'conversation.session.header.actions.subagent.footer'> & {
      readonly dismissOverlay?: never
    })
) &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmSurfaceHandlers>

type SwarmSessionActionsSlotProps = PropsRuntime<'conversation.session.panel.section.actions'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

export interface RegisterActivitySourceOptions {
  readonly ctx: ClientContext
  readonly t: Translate<SwarmLocaleKey>
  readonly openBoard: (swarmId: string) => void
  readonly openWorkerChat: (member: SwarmMemberView) => void
  readonly injectOpenSurface: () => OpenSwarmSurfaceHandlers
}

interface PanelItem {
  readonly id: string
  readonly text: string
  readonly status: 'attention' | 'waiting' | 'running' | 'done' | 'inactive'
  readonly action: { readonly kind: 'goto'; readonly onClick: () => void }
}

function panelStatus(member: SwarmMemberView, done: boolean): PanelItem['status'] {
  if (done) return 'done'
  switch (resolveMemberDisplayState(member)) {
    case 'working':
      return 'running'
    case 'waiting':
      return 'waiting'
    case 'paused':
      return 'attention'
    default:
      return 'inactive'
  }
}

function formatSessionActionsBadge(snapshot: SwarmProjectionSnapshot | null): string | null {
  if (snapshot === null) return null
  const summary = deriveWorkerSurfaceSummary(snapshot)
  if (!summary.hasWorkersOrHistory) return null
  if (snapshot.finished || summary.counts.live === 0) {
    return `#${String(snapshot.head)}`
  }
  return `${String(summary.counts.working)}/${String(summary.counts.live)}`
}

function workerSource<Item>(
  sessions: SessionList,
  title: () => string,
  toItem: (member: SwarmMemberView, done: boolean, swarmId: string) => Item,
) {
  return {
    id: 'agy-swarm',
    title,
    order: 260,
    observe(sessionId: string) {
      let cachedList: unknown
      let cached: readonly Item[] = []
      return {
        getSnapshot() {
          const list = sessions.getSnapshot()
          if (list !== cachedList) {
            cachedList = list
            const projection = readSwarmProjection(sessionProjections(list), sessionId)
            cached =
              projection === null
                ? []
                : deriveWorkerSurfaceSummary(projection)
                    .allWorkers.filter((member) => !member.killed)
                    .map((member) =>
                      toItem(member, projection.finished || member.finished, projection.swarmId),
                    )
          }
          return cached
        },
        subscribe: (listener: () => void) => sessions.subscribe(listener),
      }
    },
  }
}

interface PanelActivities {
  register: (activity: ReturnType<typeof workerSource<PanelItem>>) => () => void
}

function isPanelActivities(service: unknown): service is PanelActivities {
  return (
    typeof service === 'object' &&
    service !== null &&
    'register' in service &&
    typeof service.register === 'function'
  )
}

const SwarmActivityIcon = withSlotErrorBoundary(
  function SwarmActivityIcon() {
    return createElement(SwarmGlyph, { size: 16 })
  },
  {
    fallback: () =>
      createElement('span', {
        'data-testid': 'swarm-slot-error-fallback',
        'aria-hidden': 'true',
      }),
  },
)

const SwarmSessionSectionSlot = withSlotErrorBoundary(
  function SwarmSessionSectionSlot({
    sessionId,
    useSessions,
    openBoard,
    openWorkerChat,
    dismissOverlay,
    t,
  }: SwarmSessionSectionSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    if (snapshot === null) return null
    return createElement(SwarmSessionSection, {
      snapshot,
      t,
      onOpenBoard: () => openBoard(snapshot.swarmId),
      onOpenWorkerChat: openWorkerChat,
      ...(dismissOverlay ? { onDismissOverlay: dismissOverlay } : {}),
    })
  },
  { getResetKeys: (props) => [props.sessionId] },
)

const SwarmSessionActionsSlot = withSlotErrorBoundary(
  function SwarmSessionActionsSlot({ sessionId, useSessions }: SwarmSessionActionsSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    const badge = formatSessionActionsBadge(snapshot)
    if (badge === null) return null
    return createElement('span', null, badge)
  },
  { getResetKeys: (props) => [props.sessionId] },
)

type Install = () => () => void

function activityRegistration() {
  const available: { panel?: Install; legacy?: Install } = {}
  let active: Install | undefined
  let dispose: (() => void) | undefined
  function select() {
    const next = available.panel ?? available.legacy
    if (active === next) return
    dispose?.()
    active = next
    dispose = next?.()
  }
  return (kind: keyof typeof available, install: Install) => {
    available[kind] = install
    select()
    return () => {
      delete available[kind]
      select()
    }
  }
}

export function registerActivitySource({
  ctx,
  t,
  openBoard,
  openWorkerChat,
  injectOpenSurface,
}: RegisterActivitySourceOptions): void {
  ctx.slots.inject('conversation.session.panel.activity.icon', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.activity.icon',
        key: 'agy-swarm',
      },
      SwarmActivityIcon,
    ),
  )

  ctx.slots.inject('conversation.session.header.actions.subagent.footer', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.header.actions.subagent.footer',
        id: 'agy-swarm',
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenSurface,
      },
      SwarmSessionSectionSlot,
    ),
  )

  const register = activityRegistration()
  const title = () => t('section.title')
  ctx.inject(['sessions', 'sessionPanelActivities'], (scope) => {
    const panel: unknown = scope.get('sessionPanelActivities')
    if (!isPanelActivities(panel)) return
    const sessions = readSessionList(scope.get('sessions'))
    if (!sessions) return
    scope.effect(() =>
      register('panel', () =>
        panel.register(
          workerSource<PanelItem>(sessions, title, (member, done, swarmId) => ({
            id: member.name,
            text: '@' + member.name,
            status: panelStatus(member, done),
            action: {
              kind: 'goto',
              onClick: () =>
                canOpenWorkerChat(member) ? openWorkerChat(member) : openBoard(swarmId),
            },
          })),
        ),
      ),
    )
  })

  ctx.inject(['sessions', 'sessionActivities'], (scope) => {
    const sessions = readSessionList(scope.get('sessions'))
    if (!sessions) return
    scope.effect(() =>
      register('legacy', () => {
        const releaseSource = scope.sessionActivities.registerSource(
          workerSource<SessionActivity>(sessions, title, (member, done) => ({
            id: member.name,
            status: done
              ? 'done'
              : resolveMemberDisplayState(member) === 'working'
                ? 'running'
                : 'inactive',
          })),
        )
        const releaseSection = ctx.slots.inject('conversation.session.panel.section', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.panel.section',
              id: 'agy-swarm',
              order: 260,
              label: () => t('section.title'),
              locale: SWARM_LOCALE_NAMESPACE,
              inject: injectOpenSurface,
            },
            SwarmSessionSectionSlot,
          ),
        )
        const releaseActions = ctx.slots.inject('conversation.session.panel.section.actions', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.panel.section.actions',
              key: 'agy-swarm',
              locale: SWARM_LOCALE_NAMESPACE,
            },
            SwarmSessionActionsSlot,
          ),
        )
        return () => {
          releaseActions()
          releaseSection()
          releaseSource()
        }
      }),
    )
  })
}
