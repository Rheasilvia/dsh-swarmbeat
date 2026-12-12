import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-subagent/client'
import type { SwarmMemberView } from '@shared'
import { en, SWARM_LOCALE_NAMESPACE, zh } from '@client/domain/locales'
import { canOpenWorkerChat, workerChatResourceUri } from '@client/domain/member-display'
import { createBoardSyncStore } from '@client/state/board-sync/store'
import type { SwarmBoardViewTab } from '@client/state/board-sync/types'
import { createUiPreferencesStore } from '@client/state/preferences/store'
import { registerActivitySource, SwarmSessionSectionSlot } from './register-activity-source.ts'
import { registerChatSlots } from './register-chat-slots.ts'
import { registerSidebarSlots } from './register-sidebar-slots.ts'
import { registerTurnSlots } from './register-turn-slots.ts'
import {
  SWARM_RESOURCE_PREFIX,
  type OpenSwarmBoardHandler,
  type OpenSwarmSurfaceHandlers,
  type SwarmClientRegistryDeps,
} from './slot-types.ts'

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

  let sessions: ISessions | undefined
  ctx.inject(['sessions'], (scope) => {
    sessions = (scope as unknown as { readonly sessions: ISessions }).sessions
    scope.effect(() => () => {
      sessions = undefined
    })
  })
  const workerAddress = (sessionId: string): string => {
    const base = workerChatResourceUri(sessionId)
    const projections = sessions?.list.getSnapshot().projectionsBySession
    if (projections) {
      for (const [parent, snapshot] of Object.entries(projections)) {
        const entry = snapshot.values.subagentCatalog?.find((child) => child.id === sessionId)
        if (entry && entry.mode !== 'external') {
          return base + '?' + new URLSearchParams({ parent, mode: entry.mode }).toString()
        }
      }
    }
    return base
  }
  let sidebarOpener: ((address: string) => void) | null = null
  const openSwarmBoard = (swarmId: string, tab: SwarmBoardViewTab = 'board'): void => {
    syncStore.requestTab(swarmId, tab)
    sidebarOpener?.(`${SWARM_RESOURCE_PREFIX}${swarmId}`)
  }
  const openWorkerChat = (member: SwarmMemberView): void => {
    if (canOpenWorkerChat(member)) {
      sidebarOpener?.(workerAddress(member.dsh_session_id))
    }
  }
  const injectOpenBoard = (): OpenSwarmBoardHandler => ({
    openBoard: (swarmId: string) => openSwarmBoard(swarmId, 'board'),
  })
  const injectOpenSurface = (): OpenSwarmSurfaceHandlers => ({
    openBoard: (swarmId: string) => openSwarmBoard(swarmId, 'board'),
    openWorkerChat,
  })

  const deps: SwarmClientRegistryDeps = {
    ctx,
    syncStore,
    uiPrefsStore,
    t,
    openSwarmBoard,
    openWorkerChat,
    workerAddress,
    injectOpenBoard,
    injectOpenSurface,
    setSidebarOpener: (opener) => {
      sidebarOpener = opener
    },
  }

  registerSidebarSlots(deps)
  registerActivitySource(deps)
  ctx.slots.inject('conversation.session.header.actions.subagent.footer', () =>
    ctx.slots.register(
      {
        name: 'conversation.session.header.actions.subagent.footer',
        id: 'agy-swarm',
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenSurface,
      },
      SwarmSessionSectionSlot,
    ),
  )
  registerChatSlots(deps)
  registerTurnSlots(deps)
}
