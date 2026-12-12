import type { ISessions, SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionActivity } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import { createElement } from 'react'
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

const EMPTY_ACTIVITIES: readonly SessionActivity[] = Object.freeze([])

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

export function registerActivitySource({
  ctx,
  t,
  injectOpenSurface,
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

  ctx.inject(['sessions', 'sessionActivities'], (scope) => {
    const clientSessions = (scope as unknown as { readonly sessions: ISessions }).sessions
    const unregisterSource = scope.sessionActivities.registerSource({
      id: 'agy-swarm',
      title: () => t('section.title'),
      observe: (sessionId) => {
        let cachedList: SessionListState | undefined
        let cached: readonly SessionActivity[] = EMPTY_ACTIVITIES
        return {
          getSnapshot: () => {
            const list = clientSessions.list.getSnapshot()
            if (list !== cachedList) {
              cachedList = list
              const projection = readSwarmProjection(list.projectionsBySession, sessionId)
              cached =
                projection === null
                  ? EMPTY_ACTIVITIES
                  : deriveWorkerSurfaceSummary(projection)
                      .allWorkers.filter((member) => !member.killed)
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
          subscribe: (listener) => clientSessions.list.subscribe(listener),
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
        inject: injectOpenSurface,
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
}
