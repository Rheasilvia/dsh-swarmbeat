import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  PropsLocale,
  PropsRenderFactories,
  PropsRuntime,
  Translate,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { StageArtifactView, SwarmMemberView } from '@shared'
import { SWARM_LOCALE_NAMESPACE, type SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberSessionId } from '@client/domain/usage'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import { SwarmBoardTab } from '@client/features/board/SwarmBoardTab'
import { useBoardSync } from '@client/hooks/useBoardSync'
import type { BoardSyncStore } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import { buildStageArtifactCitation, type ComposerBridge } from '@client/dsh/bridges/composer'
import type { SwarmLiveStore } from '@client/dsh/bridges/live'
import { readSidebarTabView, type SidebarTabView } from '@client/dsh/bridges/projection'
import {
  createSessionsHolder,
  useSessionTokenUsage,
  type SessionsHolder,
} from '@client/dsh/bridges/usage'
import { SWARM_RESOURCE_PREFIX, SWARM_TAB_PROVIDER_ID, withSlotErrorBoundary } from './registry.ts'
import {
  createDshStageDocumentRenderers,
  type SlotSnapshotRegistry,
} from '@client/dsh/bridges/stage'

type SwarmSidebarTabSlotProps = PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  Partial<PropsRenderFactories>

export interface RegisterSidebarSlotsOptions {
  readonly ctx: ClientContext
  readonly syncStore: BoardSyncStore
  readonly liveStore: SwarmLiveStore
  readonly sessionsHolder?: SessionsHolder
  readonly uiPrefsStore: UiPreferencesStore
  readonly composerBridge: ComposerBridge
  readonly t: Translate<SwarmLocaleKey>
  readonly openWorkerInTab: (tab: SidebarTabView | null, member: SwarmMemberView) => void
}

function createSwarmSidebarBoardContainer(
  slots: SlotSnapshotRegistry | undefined,
  syncStore: BoardSyncStore,
  liveStore: SwarmLiveStore,
  prefsStore: UiPreferencesStore,
  sessionsHolder: SessionsHolder,
  composerBridge: ComposerBridge,
  openWorkerInTab: (tab: SidebarTabView | null, member: SwarmMemberView) => void,
) {
  return withSlotErrorBoundary(
    function SwarmSidebarBoardContainer({
      sessionId,
      useTabInfo,
      t,
      renderFactorySlot,
    }: SwarmSidebarTabSlotProps) {
      const info = useTabInfo()
      const tab = readSidebarTabView(info.tab)
      const swarmId =
        tab !== null && tab.navigation.address.startsWith(SWARM_RESOURCE_PREFIX)
          ? tab.navigation.address.slice(SWARM_RESOURCE_PREFIX.length)
          : sessionId

      const [overviewActive, setOverviewActive] = useState(false)
      useLayoutEffect(() => liveStore.trackBoardOpen(swarmId, sessionId), [swarmId, sessionId])
      const syncState = useBoardSync(syncStore, swarmId)
      const documentRenderers = useMemo(
        () =>
          createDshStageDocumentRenderers(t, {
            renderFactorySlot,
            slots,
          }),
        [renderFactorySlot, t],
      )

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

      const tabRef = useRef<SidebarTabView | null>(tab)
      useLayoutEffect(() => {
        tabRef.current = tab
      })

      const sessionUsage = useSessionTokenUsage(sessionsHolder, memberSessionIds, overviewActive)

      const handleReferenceArtifact = useCallback(
        (artifact: StageArtifactView): void => {
          composerBridge.insertReference(
            [swarmId, sessionId],
            buildStageArtifactCitation(artifact, t),
          )
        },
        [sessionId, swarmId, t],
      )

      const handleRetry = useCallback(() => {
        syncStore.retry(swarmId)
      }, [swarmId])

      const handleOpenWorkerChat = useCallback((member: SwarmMemberView): void => {
        openWorkerInTab(tabRef.current, member)
      }, [])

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
          documentRenderers,
          ...(sessionUsage !== undefined ? { sessionUsage } : {}),
          onOverviewActiveChange: setOverviewActive,
          onRetry: handleRetry,
          onOpenWorkerChat: handleOpenWorkerChat,
          onReferenceArtifact: handleReferenceArtifact,
        }),
      )
    },
    { getResetKeys: (props) => [props.sessionId] },
  )
}

export function registerSidebarSlots({
  ctx,
  syncStore,
  liveStore,
  sessionsHolder: providedSessionsHolder,
  uiPrefsStore,
  composerBridge,
  t,
  openWorkerInTab,
}: RegisterSidebarSlotsOptions): void {
  const sessionsHolder = providedSessionsHolder ?? createSessionsHolder(ctx)
  const SwarmSidebarBoardContainer = createSwarmSidebarBoardContainer(
    ctx.slots,
    syncStore,
    liveStore,
    uiPrefsStore,
    sessionsHolder,
    composerBridge,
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
