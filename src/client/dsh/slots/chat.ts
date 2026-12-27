import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  UserTextNodeProps,
  UserTextRule,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
  Translate,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useSyncExternalStore, type ReactNode } from 'react'
import { SWARM_DISPLAY_COMMANDS, SWARM_TOOL_NAMES, type SwarmDisplayCommand } from '@shared'
import { isStrictLegacyBoardWakeEnvelope } from '@client/domain/messages'
import { SWARM_LOCALE_NAMESPACE, type SwarmLocaleKey } from '@client/domain/locales'
import { SwarmCommandCard, SwarmToolCard } from '@client/features/chat/SwarmChatCards'
import { SwarmCommandPill } from '@client/features/chat/SwarmCommandPill'
import { SwarmLegacyWakeBubble } from '@client/features/chat/SwarmLegacyWakeBubble'
import { SwarmTurnTriggerView } from '@client/features/chat/SwarmTurnTriggerView'
import { SwarmSettingsPopover } from '@client/features/session/settings/SwarmSettingsPopover'
import type { BoardSyncStore } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import type { ComposerBridge } from '@client/dsh/bridges/composer'
import { SwarmCommandMenuIconSlot } from './SwarmCommandMenuIcon.tsx'
import { createStagePipSlot } from './StagePipSlot.tsx'
import { createDockSlot } from './SwarmDockSlot.tsx'
import { useLiveSwarmSnapshot, type SwarmLiveStore } from '@client/dsh/bridges/live'
import { isRecord } from '@client/dsh/bridges/projection'
import type { SwarmSettingsController } from '@client/dsh/bridges/settings'
import {
  readOptionalLocaleString,
  withSlotErrorBoundary,
  type OpenSwarmBoardHandler,
  type OpenSwarmSurfaceHandlers,
} from './registry.ts'

const SWARM_COMMAND_RULE_ID = 'agy-swarm-command' as const
const SWARM_LEGACY_WAKE_RULE_ID = 'agy-swarm-board-wake' as const

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    'agy-swarm-command': {
      readonly name: SwarmDisplayCommand
    }
    'agy-swarm-board-wake': {
      readonly kind: 'board-wake'
    }
  }
}

const swarmCommandUserTextRule: UserTextRule<typeof SWARM_COMMAND_RULE_ID> = {
  id: SWARM_COMMAND_RULE_ID,
  order: 15,
  match(text, from) {
    const trimmedStart = text.search(/\S/u)
    if (trimmedStart < 0 || from > trimmedStart) return undefined
    const name = SWARM_DISPLAY_COMMANDS.find((command) =>
      text.startsWith(`/${command}`, trimmedStart),
    )
    if (name === undefined) return undefined
    const end = trimmedStart + name.length + 1
    if (end < text.length && !/\s/u.test(text.slice(end, end + 1))) return undefined
    return {
      id: SWARM_COMMAND_RULE_ID,
      start: trimmedStart,
      end,
      data: { name },
    }
  },
}

const swarmLegacyWakeUserTextRule: UserTextRule<typeof SWARM_LEGACY_WAKE_RULE_ID> = {
  id: SWARM_LEGACY_WAKE_RULE_ID,
  order: 10,
  match(text, from) {
    if (from !== 0 || !isStrictLegacyBoardWakeEnvelope(text)) return undefined
    return {
      id: SWARM_LEGACY_WAKE_RULE_ID,
      start: 0,
      end: text.length,
      data: { kind: 'board-wake' },
    }
  },
}

type SwarmCommandPillSlotProps = UserTextNodeProps<typeof SWARM_COMMAND_RULE_ID> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

type SwarmLegacyWakeSlotProps = UserTextNodeProps<typeof SWARM_LEGACY_WAKE_RULE_ID> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

type SwarmTurnTriggerSlotProps = PropsRuntime<'conversation.chat.node', 'turn-trigger'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

type SwarmCommandSlotProps = PropsRuntime<'conversation.chat.commandview'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type SwarmToolSlotProps = PropsRuntime<'tool.call.toolview'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type SwarmSettingsOverlaySlotProps = PropsRuntime<'conversation.input.overlay'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

export interface RegisterChatSlotsOptions {
  readonly ctx: ClientContext
  readonly injectOpenBoard: () => OpenSwarmBoardHandler
  readonly injectOpenSurface: () => OpenSwarmSurfaceHandlers
  readonly settingsController: SwarmSettingsController
  readonly syncStore: BoardSyncStore
  readonly liveStore: SwarmLiveStore
  readonly uiPrefsStore: UiPreferencesStore
  readonly composerBridge: ComposerBridge
  readonly fallbackT: Translate<SwarmLocaleKey>
  readonly onOpenBoardStage: (swarmId: string, artifactId?: string) => void
}

function renderTurnTriggerPlainFallback(props: unknown): ReactNode {
  const fallbackTitle =
    readOptionalLocaleString(props, 'slot.errorFallback') ?? 'Swarm view failed to render'
  let plainText = ''
  try {
    if (isRecord(props)) {
      const node = props['node']
      const data = isRecord(node) ? node['data'] : undefined
      const content = isRecord(data) ? data['content'] : undefined
      if (Array.isArray(content)) {
        const parts: string[] = []
        for (const item of content) {
          if (isRecord(item) && item['type'] === 'text' && typeof item['text'] === 'string') {
            parts.push(item['text'])
          }
        }
        plainText = parts.join('\n')
      }
    }
  } catch {
    plainText = ''
  }

  return createElement(
    'section',
    { 'aria-label': fallbackTitle },
    createElement('div', null, fallbackTitle),
    plainText.length > 0 ? createElement('pre', null, plainText) : null,
  )
}

function createCommandPillSlot(liveStore: SwarmLiveStore) {
  return withSlotErrorBoundary(
    function SwarmCommandPillSlot({
      sessionId,
      raw,
      interactive,
      useSessions,
      openBoard,
      t,
    }: SwarmCommandPillSlotProps) {
      const snapshot = useLiveSwarmSnapshot(liveStore, sessionId, useSessions)
      return createElement(SwarmCommandPill, {
        raw,
        interactive,
        t,
        onOpenBoard: () => openBoard(snapshot?.swarmId ?? sessionId),
      })
    },
    { getResetKeys: (props) => [props.sessionId, props.raw] },
  )
}

function createLegacyWakeSlot(liveStore: SwarmLiveStore) {
  return withSlotErrorBoundary(
    function SwarmLegacyWakeSlot({
      sessionId,
      raw,
      interactive,
      useSessions,
      openBoard,
      t,
    }: SwarmLegacyWakeSlotProps) {
      const snapshot = useLiveSwarmSnapshot(liveStore, sessionId, useSessions)
      return createElement(SwarmLegacyWakeBubble, {
        raw,
        interactive,
        t,
        onOpenBoard: () => openBoard(snapshot?.swarmId ?? sessionId),
      })
    },
    { getResetKeys: (props) => [props.sessionId, props.raw] },
  )
}

function createTurnTriggerSlot(liveStore: SwarmLiveStore) {
  return withSlotErrorBoundary(
    function SwarmTurnTriggerSlot({
      sessionId,
      node,
      useSessions,
      openBoard,
      t,
    }: SwarmTurnTriggerSlotProps) {
      const snapshot = useLiveSwarmSnapshot(liveStore, sessionId, useSessions)
      return createElement(SwarmTurnTriggerView, {
        node,
        t,
        ...(snapshot !== null ? { onOpenBoard: () => openBoard(snapshot.swarmId) } : {}),
      })
    },
    {
      fallback: (props) => renderTurnTriggerPlainFallback(props),
      getResetKeys: (props) => [props.sessionId, props.node],
    },
  )
}

const SwarmCommandSlot = withSlotErrorBoundary<SwarmCommandSlotProps>(SwarmCommandCard, {
  getResetKeys: (props) => [props.sessionId, props.node],
})

const SwarmToolSlot = withSlotErrorBoundary<SwarmToolSlotProps>(SwarmToolCard, {
  getResetKeys: (props) => [props.sessionId, props.toolName, props.phase, props.block],
})

export function registerChatSlots({
  ctx,
  injectOpenBoard,
  injectOpenSurface,
  settingsController,
  syncStore,
  liveStore,
  uiPrefsStore,
  composerBridge,
  fallbackT,
  onOpenBoardStage,
}: RegisterChatSlotsOptions): void {
  const SwarmDockSlot = createDockSlot(syncStore, liveStore, uiPrefsStore)
  const StagePipSlot = createStagePipSlot(
    syncStore,
    liveStore,
    uiPrefsStore,
    composerBridge,
    fallbackT,
    onOpenBoardStage,
  )
  const SwarmCommandPillSlot = createCommandPillSlot(liveStore)
  const SwarmLegacyWakeSlot = createLegacyWakeSlot(liveStore)
  const SwarmTurnTriggerSlot = createTurnTriggerSlot(liveStore)
  const SwarmSettingsOverlaySlot = withSlotErrorBoundary(
    function SwarmSettingsOverlaySlot({ sessionId, t }: SwarmSettingsOverlaySlotProps) {
      const state = useSyncExternalStore(
        settingsController.subscribe,
        settingsController.getSnapshot,
      )
      return createElement(SwarmSettingsPopover, {
        open: state.openSessionId === sessionId,
        openSeq: state.openSeq,
        form: state.form,
        catalog: state.catalog,
        executor: state.executor,
        t: typeof t === 'function' ? t : fallbackT,
        onReloadCatalog: settingsController.reloadCatalog,
        onReloadExecutor: settingsController.reloadExecutor,
        onSaveExecutor: settingsController.saveExecutor,
        onSave: (ops, expectedRevision) => settingsController.mutate(ops, expectedRevision),
        onClose: () => settingsController.close(sessionId),
      })
    },
    { getResetKeys: (props) => [props.sessionId] },
  )

  ctx.slots.inject('conversation.input.overlay', () =>
    ctx.slots.register(
      { name: 'conversation.input.overlay', id: 'swarmbeat-command-icon' },
      SwarmCommandMenuIconSlot,
    ),
  )

  ctx.slots.inject('conversation.input.overlay', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.overlay',
        id: 'swarmbeat-settings',
        locale: SWARM_LOCALE_NAMESPACE,
      },
      SwarmSettingsOverlaySlot,
    ),
  )

  ctx.slots.inject('conversation.input.overlay', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.overlay',
        id: 'swarmbeat-stage-pip',
        locale: SWARM_LOCALE_NAMESPACE,
      },
      StagePipSlot,
    ),
  )

  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'agy-swarm',
        order: 20,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenSurface,
      },
      SwarmDockSlot,
    ),
  )

  for (const key of SWARM_DISPLAY_COMMANDS) {
    ctx.slots.inject('conversation.chat.commandview', () =>
      ctx.slots.register(
        {
          name: 'conversation.chat.commandview',
          key,
          locale: SWARM_LOCALE_NAMESPACE,
        },
        SwarmCommandSlot,
      ),
    )
  }
  for (const toolName of SWARM_TOOL_NAMES) {
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        {
          name: 'tool.call.toolview',
          key: toolName,
          locale: SWARM_LOCALE_NAMESPACE,
        },
        SwarmToolSlot,
      ),
    )
  }

  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(() => scope.uiConversation.userText.register(swarmCommandUserTextRule))
    scope.effect(() => scope.uiConversation.userText.register(swarmLegacyWakeUserTextRule))
  })

  ctx.slots.inject('conversation.user.text.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.user.text.node',
        key: SWARM_COMMAND_RULE_ID,
        priority: 100,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenBoard,
      },
      SwarmCommandPillSlot,
    ),
  )

  ctx.slots.inject('conversation.user.text.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.user.text.node',
        key: SWARM_LEGACY_WAKE_RULE_ID,
        priority: 100,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenBoard,
      },
      SwarmLegacyWakeSlot,
    ),
  )

  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.node',
        key: 'turn-trigger',
        priority: -10,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenBoard,
      },
      SwarmTurnTriggerSlot,
    ),
  )
}
