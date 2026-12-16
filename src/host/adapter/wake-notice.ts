import { boundContextSummary, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SwarmTurnDelivery } from '@host/swarm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'agy-swarm/board-wake': {
      readonly kind: 'agy-swarm/board-wake'
      readonly form: 'notice'
      readonly summary: string
      readonly reason?: string
      readonly seqs?: readonly number[]
    }
    'agy-swarm/head-hook': {
      readonly kind: 'agy-swarm/head-hook'
      readonly form: 'notice'
      readonly summary: string
    }
  }
}

function summarizeWakeText(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line.length > 0) ?? 'Swarm board update'
  return boundContextSummary(firstLine)
}

export function summarizeDelivery(delivery: SwarmTurnDelivery): string {
  if (delivery.messages.length === 1) {
    const msg = delivery.messages[0]
    if (msg !== undefined) {
      const preview = summarizeWakeText(msg.text)
      return boundContextSummary(`#${String(msg.seq)} @${msg.agent}: ${preview}`)
    }
  }
  if (delivery.messages.length > 1) {
    const first = delivery.messages[0]
    const last = delivery.messages[delivery.messages.length - 1]
    const senders = [...new Set(delivery.messages.map((msg) => `@${msg.agent}`))]
    if (first !== undefined && last !== undefined) {
      return boundContextSummary(
        `${String(delivery.messages.length)} updates · ${senders.join(', ')} (#${String(first.seq)}–#${String(last.seq)})`,
      )
    }
  }
  return summarizeWakeText(delivery.text)
}

export function makeBoardWakeMessage(
  text: string,
  options?: {
    readonly summary?: string
    readonly reason?: string
    readonly seqs?: readonly number[]
  },
): UserMessage {
  const summary = boundContextSummary(options?.summary ?? summarizeWakeText(text))
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'agy-swarm/board-wake',
      form: 'notice',
      summary,
      ...(options?.reason !== undefined ? { reason: options.reason } : {}),
      ...(options?.seqs !== undefined && options.seqs.length > 0 ? { seqs: options.seqs } : {}),
    },
  })
}

export function makeHeadHookMessage(text: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'agy-swarm/head-hook',
      form: 'notice',
      summary: boundContextSummary(text),
    },
  })
}
