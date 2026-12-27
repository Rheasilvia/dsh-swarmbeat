import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createElement } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayState } from '@client/domain/members'
import { deriveWorkerSurfaceSummary, resolveSwarmDisplayTitle } from '@client/domain/surface'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import type { SwarmLiveStore } from '@client/dsh/bridges/live'
import {
  isRecord,
  readSessionList,
  readSwarmProjection,
  sessionProjections,
} from '@client/dsh/bridges/projection'
import { withSlotErrorBoundary } from './registry.ts'

export interface RegisterActivitySourceOptions {
  readonly ctx: ClientContext
  readonly liveStore: SwarmLiveStore
  readonly t: Translate<SwarmLocaleKey>
  readonly openBoard: (swarmId: string) => void
}

interface LocaleObservable {
  readonly getSnapshot?: () => { readonly revision?: number }
  readonly subscribe?: (listener: () => void) => () => void
}

type SwarmActivityStatus = 'done' | 'attention' | 'running' | 'waiting' | 'inactive'

const UNINITIALIZED = Symbol('uninitialized')
const EMPTY_ITEMS: readonly SessionPanelActivityItem[] = []
const COUNT_STATES = ['failed', 'unconfirmed', 'stopping', 'paused', 'working', 'waiting'] as const

const STATUS_LABEL_KEY: Readonly<Record<SwarmActivityStatus, SwarmLocaleKey>> = {
  done: 'board.status.finished',
  attention: 'activity.attn',
  running: 'board.status.running',
  waiting: 'board.status.waiting',
  inactive: 'activity.off',
}

const formatHandles = (members: readonly SwarmMemberView[]): string =>
  members.map((m) => `@${m.name}`).join(', ')

function buildSwarmActivityItems(
  projection: SwarmProjectionSnapshot | null,
  t: Translate<SwarmLocaleKey>,
  openBoard: (swarmId: string) => void,
): readonly SessionPanelActivityItem[] {
  if (projection === null) return EMPTY_ITEMS
  const summary = deriveWorkerSurfaceSummary(projection)
  if (!summary.hasWorkersOrHistory) return EMPTY_ITEMS

  const byState: Record<(typeof COUNT_STATES)[number], SwarmMemberView[]> = {
    failed: [],
    unconfirmed: [],
    stopping: [],
    paused: [],
    working: [],
    waiting: [],
  }
  for (const member of summary.liveWorkers) {
    const state = resolveMemberDisplayState(member)
    if (state in byState) byState[state as (typeof COUNT_STATES)[number]].push(member)
  }

  const attentionCount =
    byState.failed.length +
    byState.paused.length +
    byState.stopping.length +
    byState.unconfirmed.length
  const status: SwarmActivityStatus = projection.finished
    ? 'done'
    : attentionCount > 0
      ? 'attention'
      : byState.working.length > 0
        ? 'running'
        : byState.waiting.length > 0
          ? 'waiting'
          : 'inactive'

  const countParts = projection.finished
    ? []
    : COUNT_STATES.flatMap((key) =>
        byState[key].length > 0 ? [`${String(byState[key].length)} ${t(`state.${key}`)}`] : [],
      )
  const text = projection.finished
    ? t('section.finished')
    : countParts.length > 0
      ? countParts.join(' · ')
      : summary.liveWorkers.length > 0
        ? t('section.active')
        : t('activity.idle')

  const sep = t('activity.sep')
  const description: string[] = [
    `${t('activity.workers')}${sep}${String(summary.counts.live)}/${String(summary.counts.total)} ${t('activity.live')}`,
  ]
  for (const [group, labelKey] of [
    [byState.stopping, 'state.stopping'],
    [byState.unconfirmed, 'state.unconfirmed'],
    [byState.paused, 'activity.paused'],
    [byState.waiting, 'board.status.waiting'],
  ] as const) {
    if (group.length > 0) description.push(t(labelKey) + sep + formatHandles(group))
  }
  const latest = projection.latest_post ?? null
  if (latest !== null) {
    const preview = latest.preview.replace(/\s+/g, ' ').trim()
    const head = `${t('dock.latestPrefix')} #${String(latest.seq)} @${latest.agent}`
    description.push(preview ? `${head}: ${preview}` : head)
  }

  return [
    {
      id: 'swarm',
      status,
      text,
      time: `#${String(projection.head)}`,
      action: { kind: 'goto', onClick: () => openBoard(projection.swarmId) },
      details: {
        title: resolveSwarmDisplayTitle(projection, t('section.title')),
        statusText: t(STATUS_LABEL_KEY[status]),
        description,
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
        'aria-hidden': 'true',
      }),
  },
)

export function registerActivitySource({
  ctx,
  liveStore,
  t,
  openBoard,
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
  const locale: LocaleObservable | undefined = ctx.locale
  const readLocaleRevision = (): number => {
    const snap: unknown =
      typeof locale?.getSnapshot === 'function' ? locale.getSnapshot() : undefined
    return isRecord(snap) && typeof snap['revision'] === 'number' ? snap['revision'] : 0
  }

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
          let cachedSnapshot: SwarmProjectionSnapshot | null | typeof UNINITIALIZED = UNINITIALIZED
          let cachedLocaleRevision: number | undefined
          let cached: readonly SessionPanelActivityItem[] = EMPTY_ITEMS
          return {
            getSnapshot() {
              const list = sessions.getSnapshot()
              const legacy = readSwarmProjection(sessionProjections(list), sessionId)
              const snapshot = liveStore.getSnapshot(sessionId, legacy)
              const localeRevision = readLocaleRevision()
              if (snapshot !== cachedSnapshot || localeRevision !== cachedLocaleRevision) {
                cachedSnapshot = snapshot
                cachedLocaleRevision = localeRevision
                cached = buildSwarmActivityItems(snapshot, t, openBoard)
              }
              return cached
            },
            subscribe: (listener: () => void) => {
              const unsubLive = liveStore.subscribe(sessionId, listener)
              const unsubSessions = sessions.subscribe(listener)
              const unsubLocale =
                typeof locale?.subscribe === 'function' ? locale.subscribe(listener) : undefined
              return () => {
                unsubLive()
                unsubSessions()
                unsubLocale?.()
              }
            },
          }
        },
      }),
    )
  })
}
