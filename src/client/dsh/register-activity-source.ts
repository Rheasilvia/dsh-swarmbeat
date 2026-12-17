import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  SessionPanelActivityItem,
  SessionPanelActivityItemStatus,
} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createElement } from 'react'
import type { SwarmMemberView } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { canOpenWorkerChat, resolveMemberDisplayState } from '@client/domain/member-display'
import { deriveWorkerSurfaceSummary } from '@client/domain/swarm-surface-state'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import { readSessionList, readSwarmProjection, sessionProjections } from './host-state.ts'
import { withSlotErrorBoundary } from './slots.ts'

export interface RegisterActivitySourceOptions {
  readonly ctx: ClientContext
  readonly t: Translate<SwarmLocaleKey>
  readonly openBoard: (swarmId: string) => void
  readonly openWorkerChat: (member: SwarmMemberView) => void
}

function panelStatus(member: SwarmMemberView, done: boolean): SessionPanelActivityItemStatus {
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

export function registerActivitySource({
  ctx,
  t,
  openBoard,
  openWorkerChat,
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

  const title = () => t('section.title')
  ctx.inject(['sessions', 'sessionPanelActivities'], (scope) => {
    const sessions = readSessionList(scope.get('sessions'))
    if (!sessions) return
    scope.effect(() =>
      scope.sessionPanelActivities.register({
        id: 'agy-swarm',
        title,
        order: 260,
        observe(sessionId: SessionId) {
          let cachedList: unknown
          let cached: readonly SessionPanelActivityItem[] = []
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
                        .map((member) => {
                          const done = projection.finished || member.finished
                          return {
                            id: member.name,
                            text: '@' + member.name,
                            status: panelStatus(member, done),
                            action: {
                              kind: 'goto',
                              onClick: () =>
                                canOpenWorkerChat(member)
                                  ? openWorkerChat(member)
                                  : openBoard(projection.swarmId),
                            },
                          }
                        })
              }
              return cached
            },
            subscribe: (listener: () => void) => sessions.subscribe(listener),
          }
        },
      }),
    )
  })
}
