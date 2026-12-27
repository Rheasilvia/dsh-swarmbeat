import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement } from 'react'
import type { SWARM_LOCALE_NAMESPACE } from '@client/domain/locales'
import { activateStageHost } from '@client/features/stage/selection'
import { SwarmStatusBar } from '@client/features/session/SwarmStatusBar'
import { useBoardSync } from '@client/hooks/useBoardSync'
import { useStageSwarmRuntime, useUiPreferences } from '@client/hooks/useUiPreferences'
import { isSettledSwarmSnapshot, type BoardSyncStore } from '@client/state/board-sync'
import { resolveStageHost, type UiPreferencesStore } from '@client/state/preferences'
import { useLiveSwarmSnapshot, type SwarmLiveStore } from '@client/dsh/bridges/live'
import { withSlotErrorBoundary, type OpenSwarmSurfaceHandlers } from './registry.ts'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots/client'

type SwarmDockSlotProps = PropsRuntime<'conversation.input.dock'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmSurfaceHandlers>

export function createDockSlot(
  syncStore: BoardSyncStore,
  liveStore: SwarmLiveStore,
  uiPrefsStore: UiPreferencesStore,
) {
  return withSlotErrorBoundary(
    function SwarmDockSlot({
      sessionId,
      useSessions,
      openBoard,
      openBoardStage,
      openWorkerChat,
      t,
    }: SwarmDockSlotProps) {
      const snapshot = useLiveSwarmSnapshot(liveStore, sessionId, useSessions)
      const activeSwarmId =
        snapshot !== null && !isSettledSwarmSnapshot(snapshot) ? snapshot.swarmId : null
      const syncState = useBoardSync(syncStore, activeSwarmId)
      const prefs = useUiPreferences(uiPrefsStore)
      const runtime = useStageSwarmRuntime(uiPrefsStore, activeSwarmId)
      const stage = syncState.status === 'ready' ? syncState.data.stage : null
      return createElement(SwarmStatusBar, {
        snapshot,
        t,
        onOpenBoard: () => {
          if (snapshot !== null) openBoard(snapshot.swarmId)
        },
        onOpenWorkerChat: openWorkerChat,
        stage,
        stageHost: resolveStageHost(prefs, activeSwarmId),
        stageOpen: runtime.open,
        stageMinimized: runtime.minimized,
        selectedStageArtifactId: runtime.selectedArtifactId,
        onOpenStagePip:
          snapshot !== null
            ? () => activateStageHost(uiPrefsStore, snapshot.swarmId, 'pip')
            : undefined,
        onOpenStageBoard: snapshot !== null ? () => openBoardStage(snapshot.swarmId) : undefined,
      })
    },
    { getResetKeys: (props) => [props.sessionId] },
  )
}
