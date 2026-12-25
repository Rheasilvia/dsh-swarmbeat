import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { en, SWARM_LOCALE_NAMESPACE, zh } from '@client/domain/locales'
import { createBoardSyncStore } from '@client/state/board-sync'
import { createUiPreferencesStore } from '@client/state/preferences'
import { createComposerBridge } from './composer-bridge.ts'
import { installConnectionBridge } from './connection-bridge.ts'
import { createSwarmNavigation } from './navigation.ts'
import { registerActivitySource } from './register-activity-source.ts'
import { registerChatSlots } from './register-chat-slots.ts'
import { registerSidebarSlots } from './register-sidebar-slots.ts'
import { registerTurnSlots } from './register-turn-slots.ts'
import { createSwarmSettingsController } from './settings-controller.ts'
import type {} from './register-all-slots.ts'

export const clientInject = ['slots', 'locale'] as const

export function registerSwarmClientUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(SWARM_LOCALE_NAMESPACE, { en, zh }))
  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)

  const syncStore = createBoardSyncStore({ lingerMs: 4_000 })
  const uiPrefsStore = createUiPreferencesStore()
  installConnectionBridge(ctx, syncStore)

  const navigation = createSwarmNavigation(ctx, syncStore, uiPrefsStore)
  const composerBridge = createComposerBridge()
  const settingsController = createSwarmSettingsController(ctx)
  ctx.effect(() => () => {
    settingsController.dispose()
    uiPrefsStore.dispose()
    syncStore.dispose()
  })

  registerSidebarSlots({
    ctx,
    syncStore,
    uiPrefsStore,
    composerBridge,
    t,
    openWorkerInTab: navigation.openWorkerInTab,
  })
  registerActivitySource({
    ctx,
    t,
    openBoard: navigation.openBoard,
  })
  registerChatSlots({
    ctx,
    injectOpenBoard: navigation.injectOpenBoard,
    injectOpenSurface: navigation.injectOpenSurface,
    settingsController,
    syncStore,
    uiPrefsStore,
    composerBridge,
    fallbackT: t,
    onOpenBoardStage: navigation.openBoardStage,
  })
  registerTurnSlots(ctx, syncStore)
}
