import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  SessionPanelActivityItem,
  SessionPanelActivityItemStatus,
} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createElement } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayState } from '@client/domain/member-display'
import {
  deriveWorkerSurfaceSummary,
  resolveSwarmDisplayTitle,
  type WorkerSurfaceSummary,
} from '@client/domain/swarm-surface-state'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import { isRecord, readSessionList, readSwarmProjection, sessionProjections } from './host-state.ts'
import { withSlotErrorBoundary } from './slots.ts'

export interface RegisterActivitySourceOptions {
  readonly ctx: ClientContext
  readonly t: Translate<SwarmLocaleKey>
  readonly openBoard: (swarmId: string) => void
}

interface LocaleObservable {
  readonly getSnapshot?: () => { readonly revision?: number }
  readonly subscribe?: (listener: () => void) => () => void
}

interface PartitionedLiveWorkers {
  readonly paused: readonly SwarmMemberView[]
  readonly working: readonly SwarmMemberView[]
  readonly waiting: readonly SwarmMemberView[]
}

const UNINITIALIZED = Symbol('uninitialized')
const EMPTY_ITEMS: readonly SessionPanelActivityItem[] = []

const STATUS_LABEL_KEY: Readonly<Record<SessionPanelActivityItemStatus, SwarmLocaleKey>> = {
  done: 'board.status.finished',
  attention: 'activity.status.attention',
  running: 'board.status.running',
  waiting: 'board.status.waiting',
  failed: 'activity.status.inactive',
  canceled: 'activity.status.inactive',
  inactive: 'activity.status.inactive',
}

function readLocaleRevision(locale: LocaleObservable | undefined): number {
  if (typeof locale?.getSnapshot !== 'function') return 0
  const snapshot: unknown = locale.getSnapshot()
  if (!isRecord(snapshot)) return 0
  const revision = snapshot['revision']
  return typeof revision === 'number' ? revision : 0
}

function subscribeLocale(locale: LocaleObservable | undefined, listener: () => void): () => void {
  return typeof locale?.subscribe === 'function' ? locale.subscribe(listener) : () => {}
}

function partitionLiveWorkers(liveWorkers: readonly SwarmMemberView[]): PartitionedLiveWorkers {
  const paused: SwarmMemberView[] = []
  const working: SwarmMemberView[] = []
  const waiting: SwarmMemberView[] = []
  for (const member of liveWorkers) {
    const state = resolveMemberDisplayState(member)
    if (state === 'paused') paused.push(member)
    else if (state === 'working') working.push(member)
    else if (state === 'waiting') waiting.push(member)
  }
  return { paused, working, waiting }
}

function aggregateActivityStatus(
  finished: boolean,
  partitioned: PartitionedLiveWorkers,
): SessionPanelActivityItemStatus {
  if (finished) return 'done'
  if (partitioned.paused.length > 0) return 'attention'
  if (partitioned.working.length > 0) return 'running'
  if (partitioned.waiting.length > 0) return 'waiting'
  return 'inactive'
}

function formatActivityText(
  projection: SwarmProjectionSnapshot,
  summary: WorkerSurfaceSummary,
  partitioned: PartitionedLiveWorkers,
  t: Translate<SwarmLocaleKey>,
): string {
  if (projection.finished) return t('section.finished')
  const parts: string[] = []
  if (partitioned.paused.length > 0) {
    parts.push(`${String(partitioned.paused.length)} ${t('state.paused')}`)
  }
  if (partitioned.working.length > 0) {
    parts.push(`${String(partitioned.working.length)} ${t('state.working')}`)
  }
  if (partitioned.waiting.length > 0) {
    parts.push(`${String(partitioned.waiting.length)} ${t('state.waiting')}`)
  }
  if (parts.length > 0) return parts.join(' · ')
  return summary.liveWorkers.length > 0 ? t('section.active') : t('activity.idle')
}

function buildDescriptionLines(
  projection: SwarmProjectionSnapshot,
  summary: WorkerSurfaceSummary,
  partitioned: PartitionedLiveWorkers,
  t: Translate<SwarmLocaleKey>,
): readonly string[] {
  const colon = t('activity.colon')
  const lines: string[] = [
    `${t('activity.workers')}${colon}${String(summary.counts.live)}/${String(summary.counts.total)} ${t('activity.liveSuffix')}`,
  ]
  if (partitioned.paused.length > 0) {
    lines.push(
      `${t('activity.pausedLabel')}${colon}${partitioned.paused.map((m) => `@${m.name}`).join(', ')}`,
    )
  }
  if (partitioned.waiting.length > 0) {
    lines.push(
      `${t('board.status.waiting')}${colon}${partitioned.waiting.map((m) => `@${m.name}`).join(', ')}`,
    )
  }
  const latest = projection.latest_post ?? null
  if (latest !== null) {
    const preview = latest.preview.replace(/\s+/g, ' ').trim()
    const head = `${t('dock.latestPrefix')} #${String(latest.seq)} @${latest.agent}`
    lines.push(preview.length > 0 ? `${head}: ${preview}` : head)
  }
  return lines
}

function buildSwarmActivityItems(
  projection: SwarmProjectionSnapshot | null,
  t: Translate<SwarmLocaleKey>,
  openBoard: (swarmId: string) => void,
): readonly SessionPanelActivityItem[] {
  if (projection === null) return EMPTY_ITEMS
  const summary = deriveWorkerSurfaceSummary(projection)
  if (!summary.hasWorkersOrHistory) return EMPTY_ITEMS

  const partitioned = partitionLiveWorkers(summary.liveWorkers)
  const status = aggregateActivityStatus(projection.finished, partitioned)
  return [
    {
      id: 'swarm',
      status,
      text: formatActivityText(projection, summary, partitioned, t),
      time: `#${String(projection.head)}`,
      action: {
        kind: 'goto',
        onClick: () => openBoard(projection.swarmId),
      },
      details: {
        title: resolveSwarmDisplayTitle(projection, t('section.title')),
        statusText: t(STATUS_LABEL_KEY[status]),
        description: buildDescriptionLines(projection, summary, partitioned, t),
      },
    },
  ]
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

export function registerActivitySource({ ctx, t, openBoard }: RegisterActivitySourceOptions): void {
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
  const locale: LocaleObservable | undefined = ctx.locale
  ctx.inject(['sessions', 'sessionPanelActivities'], (scope) => {
    const sessions = readSessionList(scope.get('sessions'))
    if (!sessions) return
    scope.effect(() =>
      scope.sessionPanelActivities.register({
        id: 'agy-swarm',
        title,
        order: 150,
        uncounted: true,
        observe(sessionId: SessionId) {
          let cachedList: unknown = UNINITIALIZED
          let cachedLocaleRevision: number | undefined
          let cached: readonly SessionPanelActivityItem[] = EMPTY_ITEMS
          return {
            getSnapshot() {
              const list = sessions.getSnapshot()
              const localeRevision = readLocaleRevision(locale)
              if (list !== cachedList || localeRevision !== cachedLocaleRevision) {
                cachedList = list
                cachedLocaleRevision = localeRevision
                const projection = readSwarmProjection(sessionProjections(list), sessionId)
                cached = buildSwarmActivityItems(projection, t, openBoard)
              }
              return cached
            },
            subscribe: (listener: () => void) => {
              const unsubSessions = sessions.subscribe(listener)
              const unsubLocale = subscribeLocale(locale, listener)
              return () => {
                unsubSessions()
                unsubLocale()
              }
            },
          }
        },
      }),
    )
  })
}
