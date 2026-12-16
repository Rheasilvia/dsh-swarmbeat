import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { en, SWARM_LOCALE_NAMESPACE, zh } from '@client/domain/locales'
import { createBoardSyncStore } from '@client/state/board-sync'
import { createUiPreferencesStore } from '@client/state/preferences'
import { createSwarmNavigation } from './navigation.ts'
import { registerActivitySource } from './register-activity-source.ts'
import { registerChatSlots } from './register-chat-slots.ts'
import { registerSidebarSlots } from './register-sidebar-slots.ts'
import { registerTurnSlots } from './register-turn-slots.ts'
import { createSwarmSettingsController } from './settings-controller.ts'
import type {} from './slots.ts'

declare const swarmbeatMetadata: () => {
  readonly stylesheets: Record<string, { text: () => string }>
}

function registerLegacyStyles(ctx: ClientContext): void {
  if (typeof swarmbeatMetadata !== 'function') return
  ctx.inject(['modules'], (scope) => {
    const modules: unknown = scope.reflect.get('modules')
    if (!modules || typeof modules !== 'object' || 'activeRecords' in modules) return
    scope.effect(() => {
      const style = document.createElement('style')
      style.dataset['plugin'] = 'dsh-swarmbeat'
      style.dataset['pluginCss'] = 'dsh-swarmbeat/client'
      style.textContent = Object.values(swarmbeatMetadata().stylesheets)
        .map((sheet) => sheet.text())
        .join('\n')
      document.head.appendChild(style)
      return () => style.remove()
    }, 'dsh-swarmbeat: legacy client styles')
  })
}

export const clientInject = ['slots', 'locale'] as const

export function registerSwarmClientUi(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(SWARM_LOCALE_NAMESPACE, { en, zh }),
    'dsh-swarmbeat: dictionaries',
  )
  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)

  registerLegacyStyles(ctx)
  const syncStore = createBoardSyncStore()
  const uiPrefsStore = createUiPreferencesStore()
  ctx.effect(() => () => syncStore.dispose(), 'dsh-swarmbeat: board sync store')
  ctx.effect(() => () => uiPrefsStore.dispose(), 'dsh-swarmbeat: ui preferences store')

  const navigation = createSwarmNavigation(ctx, syncStore)
  const settingsController = createSwarmSettingsController(ctx)
  ctx.effect(() => () => settingsController.dispose(), 'dsh-swarmbeat: settings controller')

  registerSidebarSlots({
    ctx,
    syncStore,
    uiPrefsStore,
    t,
    openWorkerInTab: navigation.openWorkerInTab,
  })
  registerActivitySource({
    ctx,
    t,
    openBoard: navigation.openBoard,
    openWorkerChat: navigation.openWorkerChat,
    injectOpenSurface: navigation.injectOpenSurface,
  })
  registerChatSlots({
    ctx,
    injectOpenBoard: navigation.injectOpenBoard,
    injectOpenSurface: navigation.injectOpenSurface,
    settingsController,
    fallbackT: t,
  })
  registerTurnSlots(ctx)
}
