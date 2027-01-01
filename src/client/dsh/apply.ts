import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { evaluateDshRuntimeVersion } from '@shared'
import { en, SWARM_LOCALE_NAMESPACE, zh } from '@client/domain/locales'
import { createBoardSyncStore } from '@client/state/board-sync'
import { createUiPreferencesStore } from '@client/state/preferences'
import { createComposerBridge } from '@client/dsh/bridges/composer'
import { installConnectionBridge } from '@client/dsh/bridges/connection'
import { createSwarmLiveStore, type SwarmLiveStore } from '@client/dsh/bridges/live'
import { createSwarmNavigation } from '@client/dsh/bridges/navigation'
import { isRecord, readOptionalService } from '@client/dsh/bridges/projection'
import { createSwarmSettingsController } from '@client/dsh/bridges/settings'
import { createTellNavigation } from '@client/dsh/bridges/tell'
import { registerSwarmInputTriggers } from '@client/dsh/bridges/triggers'
import { createSwarmTurnIndexStore } from '@client/dsh/bridges/turns'
import { createSessionsHolder } from '@client/dsh/bridges/usage'
import { registerActivitySource } from '@client/dsh/slots/activity'
import { registerChatSlots } from '@client/dsh/slots/chat'
import { registerSidebarSlots } from '@client/dsh/slots/sidebar'
import { registerTurnSlots } from '@client/dsh/slots/turn'
import type {} from '@client/dsh/slots/registry'

export const clientInject = ['slots', 'locale'] as const

function readClientReleaseVersion(ctx: ClientContext): unknown {
  const modules = readOptionalService(ctx, 'modules')
  if (!isRecord(modules)) return undefined
  const manifest = modules['manifest']
  if (!isRecord(manifest)) return undefined
  const release = manifest['release']
  if (!isRecord(release) || !Object.hasOwn(release, 'version')) return undefined
  return release['version']
}

function warnClientAdmission(ctx: ClientContext, message: string): void {
  const logger = isRecord(ctx) ? ctx['logger'] : undefined
  if (isRecord(logger) && typeof logger['warn'] === 'function') {
    ;(logger['warn'] as (text: string) => void).call(logger, message)
  }
}

export function registerSwarmClientUi(ctx: ClientContext): void {
  const admission = evaluateDshRuntimeVersion(readClientReleaseVersion(ctx))
  if (!admission.compatible) {
    warnClientAdmission(ctx, `SwarmBeat client inactive: ${admission.detail}`)
    return
  }

  ctx.effect(() => ctx.locale.register(SWARM_LOCALE_NAMESPACE, { en, zh }))
  const t = ctx.locale.bind(SWARM_LOCALE_NAMESPACE)

  let liveStoreRef: SwarmLiveStore | null = null
  const syncStore = createBoardSyncStore({
    lingerMs: 4_000,
    onSnapshot: (swarmId, snapshot) => {
      liveStoreRef?.adoptSnapshot(swarmId, snapshot)
    },
  })
  const sessionsHolder = createSessionsHolder(ctx)
  const liveStore = createSwarmLiveStore({ syncStore, sessionsHolder })
  const turnIndexStore = createSwarmTurnIndexStore({ sessionsHolder })
  liveStoreRef = liveStore
  const uiPrefsStore = createUiPreferencesStore()
  installConnectionBridge(ctx, syncStore, {
    onReconnect: () => {
      liveStore.refreshObserved()
      turnIndexStore.reset()
    },
  })

  const navigation = createSwarmNavigation(ctx, syncStore, uiPrefsStore, (swarmId) => {
    liveStore.refresh(swarmId, { force: true })
  })
  const composerBridge = createComposerBridge()
  const settingsController = createSwarmSettingsController(
    ctx,
    (sessionId) => liveStore.notifyActivationCommand(sessionId),
    createTellNavigation(sessionsHolder, liveStore, navigation.openWorkerChat),
  )
  ctx.effect(() => () => {
    settingsController.dispose()
    turnIndexStore.dispose()
    liveStore.dispose()
    uiPrefsStore.dispose()
    syncStore.dispose()
  })

  registerSidebarSlots({
    ctx,
    syncStore,
    liveStore,
    sessionsHolder,
    uiPrefsStore,
    composerBridge,
    t,
    openWorkerInTab: navigation.openWorkerInTab,
  })
  registerActivitySource({
    ctx,
    liveStore,
    t,
    openBoard: navigation.openBoard,
  })
  registerChatSlots({
    ctx,
    injectOpenBoard: navigation.injectOpenBoard,
    injectOpenSurface: navigation.injectOpenSurface,
    settingsController,
    syncStore,
    liveStore,
    sessionsHolder,
    uiPrefsStore,
    composerBridge,
    fallbackT: t,
    onOpenBoardStage: navigation.openBoardStage,
  })
  registerTurnSlots({ ctx, syncStore, liveStore, turnIndexStore })
  const disposeInputTriggers = registerSwarmInputTriggers({
    ctx,
    liveStore,
    composerBridge,
    t,
  })
  ctx.effect(() => () => {
    disposeInputTriggers()
  })
}
