import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {
  ConversationNodeContext,
  ConversationNodeDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '../../protocol/index.ts'

export const SWARM_RUN_NODE_KIND = 'agy-swarm-run' as const
export const SWARM_STATE_RECORD_TYPE = 'plugin:agy-swarm/state' as const

export interface SwarmRunChatData {
  readonly snapshot: SwarmProjectionSnapshot
  readonly firstSeq: number
  readonly lastSeq: number
  readonly updatedAt: number
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'agy-swarm-run': SwarmRunChatData
  }
}

export function readSwarmStateEvent(event: SessionEventLike): SwarmProjectionSnapshot | null {
  const rawEvent = event as { readonly type?: unknown; readonly data?: unknown }
  if (rawEvent.type !== SWARM_STATE_RECORD_TYPE) return null
  const data = rawEvent.data
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
  const record = data as Record<string, unknown>
  if (typeof record['swarmId'] !== 'string' || !Array.isArray(record['members'])) return null
  return data as SwarmProjectionSnapshot
}

function mergeHistoricalMembers(
  previous: readonly SwarmMemberView[],
  next: readonly SwarmMemberView[],
): readonly SwarmMemberView[] {
  const seen = new Set(next.map((member) => member.name.toLowerCase()))
  const retained: SwarmMemberView[] = []
  for (const prev of previous) {
    if (seen.has(prev.name.toLowerCase())) continue
    seen.add(prev.name.toLowerCase())
    retained.push({
      ...prev,
      state: 'killed',
      status: 'stopped',
      paused: false,
      killed: true,
    })
  }
  return retained.length === 0 ? next : [...next, ...retained]
}

export const swarmRunConversationDefinition: ConversationNodeDefinition<SwarmRunChatData> = {
  kind: SWARM_RUN_NODE_KIND,
  target: 'chat',
  match(event) {
    const snapshot = readSwarmStateEvent(event)
    if (snapshot === null) return null
    return { id: snapshot.swarmId, role: 'start' }
  },
  start(_context, match) {
    const snapshot = readSwarmStateEvent(match.event)
    if (snapshot === null) {
      throw new Error('agy-swarm-run start requires plugin:agy-swarm/state')
    }
    return {
      snapshot,
      firstSeq: match.event.seq,
      lastSeq: match.event.seq,
      updatedAt: match.event.time,
    }
  },
  update(context, match) {
    const snapshot = readSwarmStateEvent(match.event)
    if (snapshot === null) return context.state
    const mergedSnapshot: SwarmProjectionSnapshot = {
      ...snapshot,
      members: mergeHistoricalMembers(context.state.snapshot.members, snapshot.members),
    }
    return {
      snapshot: mergedSnapshot,
      firstSeq: context.state.firstSeq,
      lastSeq: match.event.seq,
      updatedAt: match.event.time,
    }
  },
  buildViewNode(
    context: ConversationNodeContext<SwarmRunChatData>,
  ): ChatConversationViewNode | null {
    if (context.start === undefined || context.state === undefined) return null
    return {
      key: context.key,
      kind: SWARM_RUN_NODE_KIND,
      id: context.id,
      target: 'chat',
      anchorSeq: context.start.event.seq,
      location: context.start.location,
      groupTree: 'turn',
      visibility: 'visible',
      data: context.state,
    }
  },
}
