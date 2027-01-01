import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SWARM_USER_TELL_PREFIX } from '@shared'
import type { TurnTriggerNodeData } from '@client/features/chat/turn/trigger'

export const WORKING_TELL_NODE = 'agy-swarm-working-tell'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'agy-swarm-working-tell': TurnTriggerNodeData
  }
}

export const workingTellDefinition: ConversationNodeDefinition<TurnTriggerNodeData | null> = {
  kind: WORKING_TELL_NODE,
  target: 'chat',
  match(event) {
    if (event.type !== 'user/message' || event.surfaceOp !== 'append') return null
    const {
      source,
      content: [block],
    } = event.data
    return source.kind === 'agy-swarm/board-wake' &&
      source.reason === 'working_mentions' &&
      source.form === 'notice' &&
      block?.type === 'text' &&
      Array.isArray(source.seqs) &&
      source.seqs.some(
        (seq) =>
          Number.isSafeInteger(seq) &&
          block.text.includes(`\n#${String(seq)} @coordinator ${SWARM_USER_TELL_PREFIX}@`),
      )
      ? { id: String(event.seq), role: 'start' }
      : null
  },
  start: (_context, { event }) =>
    event.type === 'user/message' ? { ...event.data, time: event.time } : null,
  update: (context) => context.state,
  buildViewNode({ key, id, start, state }): ChatConversationViewNode | null {
    if (!start || !state) return null
    return {
      key,
      id,
      kind: WORKING_TELL_NODE,
      target: 'chat',
      location: start.location,
      anchorSeq: start.event.seq,
      visibility: 'visible',
      groupTree: 'turn',
      data: state,
    }
  },
}
