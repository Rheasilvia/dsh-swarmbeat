import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
  Translate,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, useSyncExternalStore } from 'react'
import { SWARM_DISPLAY_COMMANDS, SWARM_TELL_COMMAND, SWARM_TOOL_NAMES } from '@shared'
import { SWARM_LOCALE_NAMESPACE, type SwarmLocaleKey } from '@client/domain/locales'
import { SwarmCommandCard, SwarmToolCard } from '@client/features/chat/SwarmChatCards'
import { TellReceipt } from '@client/features/chat/TellReceipt'
import { SwarmTurnTriggerView } from '@client/features/chat/SwarmTurnTriggerView'
import { SwarmSettingsPopover } from '@client/features/session/settings/SwarmSettingsPopover'
import type { BoardSyncStore } from '@client/state/board-sync'
import type { UiPreferencesStore } from '@client/state/preferences'
import {
  SWARM_HISTORICAL_COMMAND_NODE_KIND,
  swarmHistoricalCommandDefinition,
} from '@client/dsh/bridges/commands'
import type { ComposerBridge } from '@client/dsh/bridges/composer'
import { useLiveSwarmSnapshot, type SwarmLiveStore } from '@client/dsh/bridges/live'
import type { SwarmNavigation } from '@client/dsh/bridges/navigation'
import { useSessionSwarmProjection } from '@client/dsh/bridges/projection'
import type { SwarmSettingsController } from '@client/dsh/bridges/settings'
import type { SessionsHolder } from '@client/dsh/bridges/usage'
import { WORKING_TELL_NODE, workingTellDefinition } from '@client/dsh/bridges/working-tell'
import { SwarmCommandMenuIconSlot } from './SwarmCommandMenuIcon.tsx'
import { createStagePipSlot } from './StagePipSlot.tsx'
import { createDockSlot } from './SwarmDockSlot.tsx'
import { useMemberTells } from './member-tell.ts'
import {
  withSlotErrorBoundary,
  type OpenSwarmBoardHandler,
  type OpenSwarmSurfaceHandlers,
} from './registry.ts'
import {
  createCommandPillSlot,
  createHistoricalCommandSlot,
  createLegacyWakeSlot,
  renderTurnTriggerPlainFallback,
  SWARM_COMMAND_RULE_ID,
  SWARM_LEGACY_WAKE_RULE_ID,
  swarmCommandUserTextRule,
  swarmLegacyWakeUserTextRule,
} from './user-text.ts'

type SwarmTurnTriggerSlotProps = PropsRuntime<
  'conversation.chat.node',
  'turn-trigger' | typeof WORKING_TELL_NODE
> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

type SwarmCommandSlotProps = PropsRuntime<'conversation.chat.commandview'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

type TellSlotProps = SwarmCommandSlotProps & InjectFace<Pick<SwarmNavigation, 'openWorkerChat'>>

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
  readonly sessionsHolder: SessionsHolder
  readonly uiPrefsStore: UiPreferencesStore
  readonly composerBridge: ComposerBridge
  readonly fallbackT: Translate<SwarmLocaleKey>
  readonly onOpenBoardStage: (swarmId: string, artifactId?: string) => void
}

function createTurnTriggerSlot(liveStore: SwarmLiveStore, sessionsHolder: SessionsHolder) {
  return withSlotErrorBoundary(
    function SwarmTurnTriggerSlot({
      sessionId,
      node,
      useSessions,
      openBoard,
      t,
    }: SwarmTurnTriggerSlotProps) {
      const parentId = useSessions((state) => {
        const child = state.byId?.[sessionId]
        return child?.origin === 'subagent' ? child.parentId : undefined
      })
      const snapshot = useLiveSwarmSnapshot(liveStore, parentId ?? sessionId, useSessions)
      const tells = useMemberTells(sessionsHolder, sessionId, parentId, snapshot, node.data)
      return createElement(SwarmTurnTriggerView, {
        node,
        t,
        tells,
        working: node.kind === WORKING_TELL_NODE,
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
  sessionsHolder,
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
  const SwarmHistoricalCommandSlot = createHistoricalCommandSlot(sessionsHolder)
  const SwarmLegacyWakeSlot = createLegacyWakeSlot(liveStore)
  const SwarmTurnTriggerSlot = createTurnTriggerSlot(liveStore, sessionsHolder)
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
  const observeTellRoster = (notify: () => void) => liveStore.subscribeAny(notify)
  ctx.slots.inject('conversation.chat.commandview', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.commandview',
        key: SWARM_TELL_COMMAND,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenSurface,
      },
      withSlotErrorBoundary(
        function TellSlot({ node, sessionId, useSessions, openWorkerChat, t }: TellSlotProps) {
          const projection = useSessionSwarmProjection(useSessions, sessionId)
          const getSnapshot = () => liveStore.getSnapshot(sessionId, projection)
          const snapshot = useSyncExternalStore(observeTellRoster, getSnapshot, getSnapshot)
          return createElement(TellReceipt, {
            node,
            sessionId,
            snapshot,
            onOpen: (member) => openWorkerChat(member, sessionId),
            t,
          })
        },
        { getResetKeys: (props) => [props.sessionId, props.node] },
      ),
    ),
  )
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
    scope.effect(() => scope.uiConversation.events.register(swarmHistoricalCommandDefinition))
    scope.effect(() => scope.uiConversation.events.register(workingTellDefinition))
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
        key: SWARM_HISTORICAL_COMMAND_NODE_KIND,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: injectOpenBoard,
      },
      SwarmHistoricalCommandSlot,
    ),
  )

  for (const key of ['turn-trigger', WORKING_TELL_NODE] as const) {
    ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots.register(
        {
          name: 'conversation.chat.node',
          key,
          priority: -10,
          locale: SWARM_LOCALE_NAMESPACE,
          inject: injectOpenBoard,
        },
        SwarmTurnTriggerSlot,
      ),
    )
  }
}
