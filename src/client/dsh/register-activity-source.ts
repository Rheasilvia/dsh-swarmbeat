import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionActivity } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import { createElement } from 'react'
import type { SwarmMemberView } from '@shared'
import { canOpenWorkerChat } from '@client/domain/member-display'
import { SWARM_LOCALE_NAMESPACE } from '@client/domain/locales'
import { readSwarmProjection } from '@client/domain/projection-reader'
import {
  deriveWorkerSurfaceSummary,
  formatSessionActionsBadge,
} from '@client/domain/swarm-surface-state'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import { SwarmSessionSection } from '@client/features/session/SwarmSessionSection'
import type {
  SwarmClientRegistryDeps,
  SwarmSessionActionsSlotProps,
  SwarmSessionSectionSlotProps,
} from './slot-types.ts'
import { useSessionSwarmProjection, withSlotErrorBoundary } from './slot-wrappers.ts'

interface PanelItem {
  readonly id: string
  readonly text: string
  readonly status: 'waiting' | 'running' | 'done' | 'inactive'
  readonly action: { readonly kind: 'goto'; readonly onClick: () => void }
}

function workerSource<Item>(
  sessions: ISessions,
  title: () => string,
  toItem: (member: SwarmMemberView, done: boolean, swarmId: string) => Item,
) {
  return {
    id: 'agy-swarm',
    title,
    order: 260,
    observe(sessionId: string) {
      let cachedList: SessionListState | undefined
      let cached: readonly Item[] = []
      return {
        getSnapshot() {
          const list = sessions.list.getSnapshot()
          if (list !== cachedList) {
            cachedList = list
            const projection = readSwarmProjection(list.projectionsBySession, sessionId)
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
        subscribe: (listener: () => void) => sessions.list.subscribe(listener),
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

export const SwarmSessionSectionSlot = withSlotErrorBoundary(
  function SwarmSessionSectionSlot({
    sessionId,
    useSessions,
    openBoard,
    openWorkerChat,
    dismissOverlay,
    t,
  }: SwarmSessionSectionSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    if (snapshot === null || !deriveWorkerSurfaceSummary(snapshot).hasWorkersOrHistory) {
      return null
    }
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
  injectOpenSurface,
  openSwarmBoard,
  openWorkerChat,
}: SwarmClientRegistryDeps): void {
  ctx.slots.inject('conversation.session.panel.activity.icon', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.panel.activity.icon',
        key: 'agy-swarm',
      },
      SwarmActivityIcon,
    ),
  )

  const register = activityRegistration()
  const title = () => t('section.title')
  ctx.inject(['sessions', 'sessionPanelActivities'], (scope) => {
    const panel: unknown = scope.get('sessionPanelActivities')
    if (!isPanelActivities(panel)) return
    const sessions = (scope as unknown as { readonly sessions: ISessions }).sessions
    scope.effect(() =>
      register('panel', () =>
        panel.register(
          workerSource<PanelItem>(sessions, title, (member, done, swarmId) => ({
            id: member.name,
            text: '@' + member.name,
            status: done
              ? 'done'
              : member.state === 'working'
                ? 'running'
                : member.state === 'waiting'
                  ? 'waiting'
                  : 'inactive',
            action: {
              kind: 'goto',
              onClick: () =>
                canOpenWorkerChat(member) ? openWorkerChat(member) : openSwarmBoard(swarmId),
            },
          })),
        ),
      ),
    )
  })

  ctx.inject(['sessions', 'sessionActivities'], (scope) => {
    const sessions = (scope as unknown as { readonly sessions: ISessions }).sessions
    scope.effect(() =>
      register('legacy', () => {
        const releaseSource = scope.sessionActivities.registerSource(
          workerSource<SessionActivity>(sessions, title, (member, done) => ({
            id: member.name,
            status: done ? 'done' : member.state === 'working' ? 'running' : 'inactive',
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
