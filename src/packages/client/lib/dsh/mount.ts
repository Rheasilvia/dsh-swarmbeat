import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SwarmMemberView } from '#protocol'
import { en, SWARM_LOCALE_NAMESPACE, zh } from '#client/domain/locales'
import { canOpenWorkerChat, workerChatResourceUri } from '#client/domain/member-display'
import { createBoardSyncStore } from '#client/state/board-sync-store'
import type { SwarmBoardViewTab } from '#client/state/board-sync-types'
import { createUiPreferencesStore } from '#client/state/ui-preferences-store'
import { registerActivitySource } from './register-activity-source.ts'
import { registerChatSlots } from './register-chat-slots.ts'
import { registerRunPanel } from './register-run-panel.ts'
import { registerSidebarSlots } from './register-sidebar-slots.ts'
import {
  SWARM_RESOURCE_PREFIX,
  type OpenSwarmBoardHandler,
  type SwarmClientRegistryDeps,
} from './slot-types.ts'

export const clientInject = ['slots', 'locale'] as const

export function registerSwarmClientUi(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(SWARM_LOCALE_NAMESPACE, { en, zh }),
    'dsh-agy-swarm: dictionaries',
  )
  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)

  const syncStore = createBoardSyncStore()
  const uiPrefsStore = createUiPreferencesStore()
  ctx.effect(() => () => syncStore.dispose(), 'dsh-agy-swarm: board sync store')
  ctx.effect(() => () => uiPrefsStore.dispose(), 'dsh-agy-swarm: ui preferences store')

  let sidebarOpener: ((address: string) => void) | null = null
  const openSwarmBoard = (swarmId: string, tab: SwarmBoardViewTab = 'board'): void => {
    syncStore.requestTab(swarmId, tab)
    sidebarOpener?.(`${SWARM_RESOURCE_PREFIX}${swarmId}`)
  }
  const openWorkerChat = (member: SwarmMemberView): void => {
    if (canOpenWorkerChat(member)) {
      sidebarOpener?.(workerChatResourceUri(member.dsh_session_id))
    }
  }
  const injectOpenBoard = (): OpenSwarmBoardHandler => ({
    openBoard: (swarmId: string) => openSwarmBoard(swarmId, 'board'),
  })

  const deps: SwarmClientRegistryDeps = {
    ctx,
    syncStore,
    uiPrefsStore,
    t,
    openSwarmBoard,
    openWorkerChat,
    injectOpenBoard,
    setSidebarOpener: (opener) => {
      sidebarOpener = opener
    },
  }

  registerSidebarSlots(deps)
  registerActivitySource(deps)
  registerChatSlots(deps)
  registerRunPanel(deps)
}
