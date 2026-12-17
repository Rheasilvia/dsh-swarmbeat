import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useMemo, useState } from 'react'
import type { SwarmMemberView } from '@shared'
import { SWARM_LOCALE_NAMESPACE, type SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberSessionId } from '@client/domain/token-usage'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import { SwarmBoardTab } from '@client/features/board/SwarmBoardTab'
import { useBoardSync } from '@client/hooks/useBoardSync'
import type { BoardSyncStore } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import { readSidebarTabView, type SidebarTabView } from './host-state.ts'
import { createSessionsHolder, useSessionTokenUsage, type SessionsHolder } from './session-usage.ts'
import { SWARM_RESOURCE_PREFIX, SWARM_TAB_PROVIDER_ID, withSlotErrorBoundary } from './slots.ts'

type SwarmSidebarTabSlotProps = PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

export interface RegisterSidebarSlotsOptions {
  readonly ctx: ClientContext
  readonly syncStore: BoardSyncStore
  readonly uiPrefsStore: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly openWorkerInTab: (tab: SidebarTabView | null, member: SwarmMemberView) => void
}

function createSwarmSidebarBoardContainer(
  syncStore: BoardSyncStore,
  prefsStore: UiPreferencesStore,
  sessionsHolder: SessionsHolder,
  openWorkerInTab: (tab: SidebarTabView | null, member: SwarmMemberView) => void,
) {
  return withSlotErrorBoundary(
    function SwarmSidebarBoardContainer({ sessionId, useTabInfo, t }: SwarmSidebarTabSlotProps) {
      const info = useTabInfo()
      const tab = readSidebarTabView(info.tab)
      const swarmId =
        tab !== null && tab.navigation.address.startsWith(SWARM_RESOURCE_PREFIX)
          ? tab.navigation.address.slice(SWARM_RESOURCE_PREFIX.length)
          : sessionId

      const [overviewActive, setOverviewActive] = useState(false)
      const syncState = useBoardSync(syncStore, swarmId)

      const memberSessionIds = useMemo(() => {
        if (syncState.status !== 'ready') return [] as readonly string[]
        const ids: string[] = []
        for (const member of syncState.data.snapshot.members) {
          const resolved = resolveMemberSessionId(member, syncState.data.snapshot.swarmId)
          if (resolved !== null) {
            ids.push(resolved)
          }
        }
        return ids
      }, [syncState])

      const sessionUsage = useSessionTokenUsage(sessionsHolder, memberSessionIds, overviewActive)

      return createElement(
        SlotErrorBoundary,
        {
          resetKeys: [swarmId],
          fallbackText: t('slot.errorFallback'),
          retryLabel: t('slot.retry'),
        },
        createElement(SwarmBoardTab, {
          syncState,
          prefsStore,
          t,
          ...(sessionUsage !== undefined ? { sessionUsage } : {}),
          onOverviewActiveChange: setOverviewActive,
          onRetry: () => syncStore.retry(swarmId),
          onOpenWorkerChat: (member) => openWorkerInTab(tab, member),
        }),
      )
    },
    { getResetKeys: (props) => [props.sessionId] },
  )
}

export function registerSidebarSlots({
  ctx,
  syncStore,
  uiPrefsStore,
  t,
  openWorkerInTab,
}: RegisterSidebarSlotsOptions): void {
  const sessionsHolder = createSessionsHolder(ctx)
  const SwarmSidebarBoardContainer = createSwarmSidebarBoardContainer(
    syncStore,
    uiPrefsStore,
    sessionsHolder,
    openWorkerInTab,
  )

  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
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
      unregisterSlot()
      unregisterType()
    })
  })
}
