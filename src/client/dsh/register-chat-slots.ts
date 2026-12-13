import { createElement } from 'react'
import { SWARM_LOCALE_NAMESPACE } from '@client/domain/locales'
import { SwarmCommandCard, SwarmToolCard } from '@client/features/chat/SwarmChatCards'
import { SwarmCommandPill } from '@client/features/chat/SwarmCommandPill'
import { SwarmLegacyWakeBubble } from '@client/features/chat/SwarmLegacyWakeBubble'
import { SwarmStatusBar } from '@client/features/session/SwarmStatusBar'
import { SwarmTurnTriggerView } from '@client/features/chat/SwarmTurnTriggerView'
import { SwarmCommandMenuIconSlot } from './SwarmCommandMenuIcon.tsx'
import {
  SWARM_TOOL_VIEWS,
  type SwarmClientRegistryDeps,
  type SwarmCommandPillSlotProps,
  type SwarmCommandSlotProps,
  type SwarmDockSlotProps,
  type SwarmLegacyWakeSlotProps,
  type SwarmToolSlotProps,
  type SwarmTurnTriggerSlotProps,
} from './slot-types.ts'
import {
  renderTurnTriggerPlainFallback,
  useSessionSwarmProjection,
  withSlotErrorBoundary,
} from './slot-wrappers.ts'
import {
  SWARM_COMMAND_RULE_ID,
  SWARM_DISPLAY_COMMANDS,
  SWARM_LEGACY_WAKE_RULE_ID,
  swarmCommandUserTextRule,
  swarmLegacyWakeUserTextRule,
} from './user-text-rules.ts'

const SwarmDockSlot = withSlotErrorBoundary(
  function SwarmDockSlot({
    sessionId,
    useSessions,
    openBoard,
    openWorkerChat,
    t,
  }: SwarmDockSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    return createElement(SwarmStatusBar, {
      snapshot,
      t,
      onOpenBoard: () => {
        if (snapshot !== null) openBoard(snapshot.swarmId)
      },
      onOpenWorkerChat: openWorkerChat,
    })
  },
  { getResetKeys: (props) => [props.sessionId] },
)

const SwarmCommandPillSlot = withSlotErrorBoundary(
  function SwarmCommandPillSlot({
    sessionId,
    raw,
    interactive,
    useSessions,
    openBoard,
    t,
  }: SwarmCommandPillSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    return createElement(SwarmCommandPill, {
      raw,
      interactive,
      t,
      onOpenBoard: () => openBoard(snapshot?.swarmId ?? sessionId),
    })
  },
  { getResetKeys: (props) => [props.sessionId, props.raw] },
)

const SwarmLegacyWakeSlot = withSlotErrorBoundary(
  function SwarmLegacyWakeSlot({
    sessionId,
    raw,
    interactive,
    useSessions,
    openBoard,
    t,
  }: SwarmLegacyWakeSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
    return createElement(SwarmLegacyWakeBubble, {
      raw,
      interactive,
      t,
      onOpenBoard: () => openBoard(snapshot?.swarmId ?? sessionId),
    })
  },
  { getResetKeys: (props) => [props.sessionId, props.raw] },
)

const SwarmTurnTriggerSlot = withSlotErrorBoundary(
  function SwarmTurnTriggerSlot({
    sessionId,
    node,
    useSessions,
    openBoard,
    t,
  }: SwarmTurnTriggerSlotProps) {
    const snapshot = useSessionSwarmProjection(useSessions, sessionId)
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
}: SwarmClientRegistryDeps): void {
  ctx.slots.inject('conversation.input.overlay', () =>
    ctx.slots.register(
      { name: 'conversation.input.overlay', id: 'swarmbeat-command-icon' },
      SwarmCommandMenuIconSlot,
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
  for (const toolName of SWARM_TOOL_VIEWS) {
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
    scope.effect(
      () => scope.uiConversation.userText.register(swarmCommandUserTextRule),
      'dsh-swarmbeat: command user-text rule',
    )
    scope.effect(
      () => scope.uiConversation.userText.register(swarmLegacyWakeUserTextRule),
      'dsh-swarmbeat: legacy wake user-text rule',
    )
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
