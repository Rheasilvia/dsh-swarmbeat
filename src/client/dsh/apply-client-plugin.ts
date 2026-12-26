import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { en, SWARM_LOCALE_NAMESPACE, zh } from '@client/domain/locales'
import { createBoardSyncStore } from '@client/state/board-sync'
import { createUiPreferencesStore } from '@client/state/preferences'
import { createComposerBridge } from '@client/dsh/bridges/composer'
import { installConnectionBridge } from '@client/dsh/bridges/connection'
import { createSwarmNavigation } from '@client/dsh/bridges/navigation'
import { registerActivitySource } from '@client/dsh/slots/register-activity-source'
import { registerChatSlots } from '@client/dsh/slots/register-chat'
import { registerSidebarSlots } from '@client/dsh/slots/register-sidebar'
import { registerTurnSlots } from '@client/dsh/slots/register-turn'
import { createSwarmSettingsController } from '@client/dsh/bridges/settings-controller'
import type {} from '@client/dsh/slots/register-all'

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
