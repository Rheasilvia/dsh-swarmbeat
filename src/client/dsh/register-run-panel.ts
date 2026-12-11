import { createElement } from 'react'
import { SWARM_LOCALE_NAMESPACE } from '@client/domain/locales'
import type { UiPreferencesStore } from '@client/state/preferences/store'
import { SwarmRunPanel } from '@client/features/session/SwarmRunPanel'
import type {
  OpenSwarmRunHandlers,
  SwarmClientRegistryDeps,
  SwarmRunSlotProps,
} from './slot-types.ts'
import { withSlotErrorBoundary } from './slot-wrappers.ts'
import { SWARM_RUN_NODE_KIND, swarmRunConversationDefinition } from './swarm-run-definition.ts'

function createSwarmRunSlot(prefsStore: UiPreferencesStore) {
  return withSlotErrorBoundary(
    function SwarmRunSlot({ node, openBoard, openGraph, openWorkerChat, t }: SwarmRunSlotProps) {
      const snapshot = node.data.snapshot
      return createElement(SwarmRunPanel, {
        snapshot,
        prefsStore,
        t,
        onOpenBoard: () => openBoard(snapshot.swarmId),
        onOpenGraph: () => openGraph(snapshot.swarmId),
        onOpenWorkerChat: openWorkerChat,
      })
    },
    { getResetKeys: (props) => [props.sessionId, props.node] },
  )
}

export function registerRunPanel({
  ctx,
  uiPrefsStore,
  openSwarmBoard,
  openWorkerChat,
}: SwarmClientRegistryDeps): void {
  const SwarmRunSlot = createSwarmRunSlot(uiPrefsStore)

  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(
      () => scope.uiConversation.events.register(swarmRunConversationDefinition),
      'dsh-agy-swarm: run conversation node',
    )
  })

  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.node',
        key: SWARM_RUN_NODE_KIND,
        locale: SWARM_LOCALE_NAMESPACE,
        inject: (): OpenSwarmRunHandlers => ({
          openBoard: (swarmId: string) => openSwarmBoard(swarmId, 'board'),
          openGraph: (swarmId: string) => openSwarmBoard(swarmId, 'graph'),
          openWorkerChat,
        }),
      },
      SwarmRunSlot,
    ),
  )
}
