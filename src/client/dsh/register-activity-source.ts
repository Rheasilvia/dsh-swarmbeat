import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionPanelActivityItem } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createElement } from 'react'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayState } from '@client/domain/member-display'
import {
  deriveWorkerSurfaceSummary,
  resolveSwarmDisplayTitle,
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

type SwarmActivityStatus = 'done' | 'attention' | 'running' | 'waiting' | 'inactive'

const UNINITIALIZED = Symbol('uninitialized')
const EMPTY_ITEMS: readonly SessionPanelActivityItem[] = []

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

  const stopping: SwarmMemberView[] = []
  const unconfirmed: SwarmMemberView[] = []
  const failed: SwarmMemberView[] = []
  const paused: SwarmMemberView[] = []
  const working: SwarmMemberView[] = []
  const waiting: SwarmMemberView[] = []
  for (const member of summary.liveWorkers) {
    const state = resolveMemberDisplayState(member)
    if (state === 'failed') failed.push(member)
    else if (state === 'paused') paused.push(member)
    else if (state === 'stopping') stopping.push(member)
    else if (state === 'unconfirmed') unconfirmed.push(member)
    else if (state === 'working') working.push(member)
    else if (state === 'waiting') waiting.push(member)
  }

  const status: SwarmActivityStatus = projection.finished
    ? 'done'
    : failed.length + paused.length + stopping.length + unconfirmed.length > 0
      ? 'attention'
      : working.length > 0
        ? 'running'
        : waiting.length > 0
          ? 'waiting'
          : 'inactive'

  const countParts: string[] = []
  if (!projection.finished) {
    for (const [count, key] of [
      [failed.length, 'state.failed'],
      [unconfirmed.length, 'state.unconfirmed'],
      [stopping.length, 'state.stopping'],
      [paused.length, 'state.paused'],
      [working.length, 'state.working'],
      [waiting.length, 'state.waiting'],
    ] as const) {
      if (count > 0) countParts.push(`${String(count)} ${t(key)}`)
    }
  }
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
  for (const group of [stopping, unconfirmed]) {
    if (group[0]?.pauseState)
      description.push(t(`state.${group[0].pauseState}`) + sep + formatHandles(group))
  }
  if (paused.length > 0) description.push(`${t('activity.paused')}${sep}${formatHandles(paused)}`)
  if (waiting.length > 0) {
    description.push(`${t('board.status.waiting')}${sep}${formatHandles(waiting)}`)
  }
  const latest = projection.latest_post ?? null
  if (latest !== null) {
    const preview = latest.preview.replace(/\s+/g, ' ').trim()
    const head = `${t('dock.latestPrefix')} #${String(latest.seq)} @${latest.agent}`
    description.push(preview.length > 0 ? `${head}: ${preview}` : head)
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
          let cachedList: unknown = UNINITIALIZED
          let cachedLocaleRevision: number | undefined
          let cached: readonly SessionPanelActivityItem[] = EMPTY_ITEMS
          return {
            getSnapshot() {
              const list = sessions.getSnapshot()
              const localeRevision = readLocaleRevision()
              if (list !== cachedList || localeRevision !== cachedLocaleRevision) {
                cachedList = list
                cachedLocaleRevision = localeRevision
                cached = buildSwarmActivityItems(
                  readSwarmProjection(sessionProjections(list), sessionId),
                  t,
                  openBoard,
                )
              }
              return cached
            },
            subscribe: (listener: () => void) => {
              const unsubSessions = sessions.subscribe(listener)
              const unsubLocale =
                typeof locale?.subscribe === 'function' ? locale.subscribe(listener) : undefined
              return () => {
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
