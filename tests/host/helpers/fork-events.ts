import {
  createAssistantMessage,
  createUserMessage,
  type AssistantMessage,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'

export function makeUserEvent(
  seq: number,
  text: string,
  time = 1_700_000_000_000 + seq,
): SessionEvent {
  const message: UserMessage = createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  })
  return {
    type: 'user/message',
    seq: SessionSeq(seq),
    time,
    data: message,
    surfaceOp: 'append',
  }
}

export function makeAssistantTextEvent(
  seq: number,
  turn: number,
  step: number,
  text: string,
  time = 1_700_000_000_000 + seq,
): SessionEvent {
  const message: AssistantMessage = createAssistantMessage({
    content: [{ type: 'text', text }],
    source: { provider: 'mock', model: 'mock-fast' },
  })
  return {
    type: 'assistant/message',
    seq: SessionSeq(seq),
    time,
    data: { turn, step, message, stream: [] },
    surfaceOp: 'append',
  }
}
