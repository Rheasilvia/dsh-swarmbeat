import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRuntime, Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { StageArtifactView, SwarmMemberView } from '@shared'
import { SWARM_LOCALE_NAMESPACE, type SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberSessionId } from '@client/domain/token-usage'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'
import { SwarmBoardTab } from '@client/features/board/SwarmBoardTab'
import { useBoardSync } from '@client/hooks/useBoardSync'
import { isSettledSwarmSnapshot, type BoardSyncStore } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import { buildStageArtifactCitation, type ComposerBridge } from '@client/dsh/bridges/composer'
import {
  readSidebarTabView,
  readSwarmProjection,
  sessionProjections,
  type SidebarTabView,
} from '@client/dsh/bridges/host-projection-adapter'
import {
  createSessionsHolder,
  useSessionTokenUsage,
  type SessionsHolder,
} from '@client/dsh/bridges/session-usage'
import {
  SWARM_RESOURCE_PREFIX,
  SWARM_TAB_PROVIDER_ID,
  withSlotErrorBoundary,
} from './register-all.ts'
import { createDshStageDocumentRenderers } from '@client/dsh/bridges/stage-renderers'

type SwarmSidebarTabSlotProps = PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

export interface RegisterSidebarSlotsOptions {
  readonly ctx: ClientContext
  readonly syncStore: BoardSyncStore
  readonly uiPrefsStore: UiPreferencesStore
  readonly composerBridge: ComposerBridge
  readonly t: Translate<SwarmLocaleKey>
  readonly openWorkerInTab: (tab: SidebarTabView | null, member: SwarmMemberView) => void
}

interface SettledTracker {
  track(swarmId: string, sessionId: string): () => void
  dispose(): void
}

function createSettledTracker(
  syncStore: BoardSyncStore,
  sessionsHolder: SessionsHolder,
): SettledTracker {
  const tracked = new Map<string, { readonly sessionId: string; count: number }>()
  let unsubList: (() => void) | null = null

  const syncEntry = (swarmId: string, sessionId: string): void => {
    const handle = sessionsHolder.get()
    if (handle === null) return
    const projections = sessionProjections(handle.list.getSnapshot())
    const projection =
      readSwarmProjection(projections, swarmId) ?? readSwarmProjection(projections, sessionId)
    if (projection !== null) {
      syncStore.setSettled(swarmId, isSettledSwarmSnapshot(projection))
    }
  }

  const syncAll = (): void => {
    for (const [swarmId, entry] of tracked) {
      syncEntry(swarmId, entry.sessionId)
    }
  }

  const bindList = (): void => {
    unsubList?.()
    unsubList = sessionsHolder.get()?.list.subscribe(syncAll) ?? null
    syncAll()
  }

  bindList()
  const unsubHolder = sessionsHolder.subscribe(bindList)

  return {
    track(swarmId, sessionId) {
      const existing = tracked.get(swarmId)
      if (existing !== undefined) {
        existing.count += 1
      } else {
        tracked.set(swarmId, { sessionId, count: 1 })
      }
      syncEntry(swarmId, sessionId)
      let released = false
      return () => {
        if (released) return
        released = true
        const current = tracked.get(swarmId)
        if (current === undefined) return
        current.count -= 1
        if (current.count <= 0) tracked.delete(swarmId)
      }
    },
    dispose() {
      unsubHolder()
      unsubList?.()
      unsubList = null
      tracked.clear()
    },
  }
}

function createSwarmSidebarBoardContainer(
  syncStore: BoardSyncStore,
  prefsStore: UiPreferencesStore,
  sessionsHolder: SessionsHolder,
  settledTracker: SettledTracker,
  composerBridge: ComposerBridge,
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
      useLayoutEffect(() => settledTracker.track(swarmId, sessionId), [swarmId, sessionId])
      const syncState = useBoardSync(syncStore, swarmId)
      const documentRenderers = useMemo(() => createDshStageDocumentRenderers(t), [t])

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
  uiPrefsStore,
  composerBridge,
  t,
  openWorkerInTab,
}: RegisterSidebarSlotsOptions): void {
  const sessionsHolder = createSessionsHolder(ctx)
  const settledTracker = createSettledTracker(syncStore, sessionsHolder)
  ctx.effect(() => () => settledTracker.dispose())
  const SwarmSidebarBoardContainer = createSwarmSidebarBoardContainer(
    syncStore,
    uiPrefsStore,
    sessionsHolder,
    settledTracker,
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
