import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SwarmMemberView } from '@shared'
import { canOpenWorkerChat } from '@client/domain/members'
import { activateStageHost } from '@client/features/stage/selection'
import type { BoardSyncStore } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import {
  isRecord,
  readSessionList,
  readWorkerParent,
  sessionProjections,
  type SessionList,
  type SidebarTabView,
} from './projection.ts'
import {
  SWARM_RESOURCE_PREFIX,
  type OpenSwarmBoardHandler,
  type OpenSwarmSurfaceHandlers,
} from '@client/dsh/slots/registry'

export interface SwarmNavigation {
  readonly openBoard: (swarmId: string) => void
  readonly openBoardStage: (swarmId: string, artifactId?: string) => void
  readonly openWorkerChat: (member: SwarmMemberView, parent?: string) => void
  readonly openWorkerInTab: (tab: SidebarTabView | null, member: SwarmMemberView) => void
  readonly injectOpenBoard: () => OpenSwarmBoardHandler
  readonly injectOpenSurface: () => OpenSwarmSurfaceHandlers
}

function workerChatResourceUri(sessionId: string): string {
  return `dsh-resource://subagentchat/session/${sessionId}`
}

export function createSwarmNavigation(
  ctx: ClientContext,
  syncStore: BoardSyncStore,
  uiPrefsStore?: UiPreferencesStore,
  onBoardOpen?: (swarmId: string) => void,
): SwarmNavigation {
  let list: SessionList | undefined
  ctx.inject(['sessions'], (scope) => {
    list = readSessionList(scope.get('sessions'))
    scope.effect(() => () => {
      list = undefined
    })
  })

  let sidebarOpener: ((address: string) => void) | null = null
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
    sidebarOpener = (address: string) => {
      scope.sidebarRight.openResource(address)
    }
    scope.effect(() => () => {
      sidebarOpener = null
    })
  })

  const workerAddress = (sessionId: string, parent?: string): string => {
    const projections = sessionProjections(list?.getSnapshot())
    const scope = parent && isRecord(projections) ? { [parent]: projections[parent] } : projections
    return workerChatResourceUri(sessionId) + readWorkerParent(scope, sessionId)
  }

  const openBoard = (swarmId: string): void => {
    onBoardOpen?.(swarmId)
    syncStore.requestTab(swarmId, 'overview')
    sidebarOpener?.(`${SWARM_RESOURCE_PREFIX}${swarmId}`)
  }

  const openBoardStage = (swarmId: string, artifactId?: string): void => {
    onBoardOpen?.(swarmId)
    if (uiPrefsStore !== undefined) {
      activateStageHost(uiPrefsStore, swarmId, 'board-tab', undefined, 'stage')
    }
    syncStore.requestTab(swarmId, 'stage', artifactId)
    sidebarOpener?.(`${SWARM_RESOURCE_PREFIX}${swarmId}`)
  }

  const openWorkerChat = (member: SwarmMemberView, parent?: string): void => {
    if (canOpenWorkerChat(member)) {
      sidebarOpener?.(workerAddress(member.dsh_session_id, parent))
    }
  }

  const openWorkerInTab = (tab: SidebarTabView | null, member: SwarmMemberView): void => {
    if (tab !== null && canOpenWorkerChat(member)) {
      tab.actions.openResource(workerAddress(member.dsh_session_id))
    }
  }

  const injectOpenBoard = (): OpenSwarmBoardHandler => ({ openBoard })

  const injectOpenSurface = (): OpenSwarmSurfaceHandlers => ({
    openBoard,
    openBoardStage,
    openWorkerChat,
  })

  return {
    openBoard,
    openBoardStage,
    openWorkerChat,
    openWorkerInTab,
    injectOpenBoard,
    injectOpenSurface,
  }
}
