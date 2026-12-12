import { createElement } from 'react'
import { SWARM_LOCALE_NAMESPACE } from '@client/domain/locales'
import { canOpenWorkerChat } from '@client/domain/member-display'
import { readSidebarTabView } from '@client/domain/projection-reader'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import { useBoardSync } from '@client/hooks/useBoardSync'
import type { BoardSyncStore } from '@client/state/board-sync/types'
import type { UiPreferencesStore } from '@client/state/preferences/store'
import { SwarmBoardTab } from '@client/features/board/SwarmBoardTab'
import {
  SWARM_RESOURCE_PREFIX,
  SWARM_TAB_PROVIDER_ID,
  type SwarmClientRegistryDeps,
  type SwarmSidebarTabSlotProps,
} from './slot-types.ts'
import { withSlotErrorBoundary } from './slot-wrappers.ts'

function createSwarmSidebarBoardContainer(
  syncStore: BoardSyncStore,
  prefsStore: UiPreferencesStore,
  workerAddress: (sessionId: string) => string,
) {
  return withSlotErrorBoundary(
    function SwarmSidebarBoardContainer({ sessionId, useTabInfo, t }: SwarmSidebarTabSlotProps) {
      const info = useTabInfo()
      const tab = readSidebarTabView(info.tab)
      const swarmId =
        tab !== null && tab.navigation.address.startsWith(SWARM_RESOURCE_PREFIX)
          ? tab.navigation.address.slice(SWARM_RESOURCE_PREFIX.length)
          : sessionId

      const syncState = useBoardSync(syncStore, swarmId)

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
          onRetry: () => syncStore.retry(swarmId),
          onOpenWorkerChat: (member) => {
            if (tab !== null && canOpenWorkerChat(member)) {
              tab.actions.openResource(workerAddress(member.dsh_session_id))
            }
          },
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
  setSidebarOpener,
  workerAddress,
}: SwarmClientRegistryDeps): void {
  const SwarmSidebarBoardContainer = createSwarmSidebarBoardContainer(
    syncStore,
    uiPrefsStore,
    workerAddress,
  )

  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
    setSidebarOpener((address: string) => {
      scope.sidebarRight.openResource(address)
    })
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
      setSidebarOpener(null)
      unregisterSlot()
      unregisterType()
    })
  })
}
