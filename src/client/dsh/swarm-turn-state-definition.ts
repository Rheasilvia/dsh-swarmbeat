import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  ConversationNodeContext,
  ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SwarmStateEventRecordSchema, type SwarmProjectionSnapshot } from '@shared'
import {
  deriveWorkerSurfaceSummary,
  type SwarmTurnPhaseMetadata,
} from '@client/domain/swarm-surface-state'

export const SWARM_TURN_STATE_NODE_KIND = 'agy-swarm-turn-state' as const

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'agy-swarm-turn-state': SwarmTurnPhaseMetadata
  }
}

function readStateSnapshot(event: SessionEventLike): SwarmProjectionSnapshot | null {
  const parsed = SwarmStateEventRecordSchema.safeParse(event)
  return parsed.success ? parsed.data.data : null
}

export const swarmTurnStateConversationDefinition: ConversationNodeDefinition<SwarmTurnPhaseMetadata> =
  {
    kind: SWARM_TURN_STATE_NODE_KIND,
    target: 'chat',
    match(event) {
      if (readStateSnapshot(event) === null) return null
      return { id: String(event.seq), role: 'start' }
    },
    start(_context, match) {
      const snapshot = readStateSnapshot(match.event)
      if (snapshot === null) {
        throw new Error('agy-swarm-turn-state start requires plugin:agy-swarm/state')
      }
      const summary = deriveWorkerSurfaceSummary(snapshot)
      return {
        finished: snapshot.finished,
        hasWorkers: summary.counts.total > 0,
      }
    },
    update(context) {
      return context.state
    },
    buildViewNode(
      context: ConversationNodeContext<SwarmTurnPhaseMetadata>,
    ): ChatConversationViewNode | null {
      if (context.start === undefined || context.state === undefined) return null
      const loc = context.start.location
      if (loc.kind !== 'turn' && loc.kind !== 'step') return null
      return {
        key: context.key,
        kind: SWARM_TURN_STATE_NODE_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq: context.start.event.seq,
        location: loc,
        visibility: 'hidden',
        data: context.state,
      }
    },
  }
