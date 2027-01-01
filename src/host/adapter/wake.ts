import { boundContextSummary, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { fitUtf8JsonSlice } from '@host/wake'
import type { SwarmTurnDelivery } from '@host/swarm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'agy-swarm/board-wake': {
      readonly kind: 'agy-swarm/board-wake'
      readonly form: 'notice'
      readonly summary: string
      readonly reason?: string
      readonly seqs?: readonly number[]
      readonly deliveryId?: string
    }
    'agy-swarm/head-hook': {
      readonly kind: 'agy-swarm/head-hook'
      readonly form: 'notice'
      readonly summary: string
    }
    'agy-swarm/worker-card': {
      readonly kind: 'agy-swarm/worker-card'
      readonly form: 'notice'
      readonly summary: string
      readonly members?: readonly string[]
    }
  }
}

const capSummaryBytes = (raw: string): string => fitUtf8JsonSlice(boundContextSummary(raw), 140)

function summarizeWakeText(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line.length > 0) ?? 'Swarm board update'
  return capSummaryBytes(firstLine)
}

export function summarizeDelivery(delivery: SwarmTurnDelivery): string {
  const { messages } = delivery
  const first = messages[0]
  if (messages.length === 1 && first !== undefined) {
    return capSummaryBytes(
      `#${String(first.seq)} @${first.agent}: ${summarizeWakeText(first.text)}`,
    )
  }
  const last = messages[messages.length - 1]
  if (messages.length > 1 && first !== undefined && last !== undefined) {
    const senders = [...new Set(messages.map((msg) => `@${msg.agent}`))]
    return capSummaryBytes(
      `${String(messages.length)} updates · ${senders.join(', ')} (#${String(first.seq)}–#${String(last.seq)})`,
    )
  }
  return summarizeWakeText(delivery.text)
}

export function makeBoardWakeMessage(
  text: string,
  options?: {
    readonly summary?: string
    readonly reason?: string
    readonly seqs?: readonly number[]
    readonly deliveryId?: string
  },
): UserMessage {
  const summary = capSummaryBytes(options?.summary ?? summarizeWakeText(text))
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'agy-swarm/board-wake',
      form: 'notice',
      summary,
      ...(options?.reason !== undefined ? { reason: options.reason } : {}),
      ...(options?.seqs !== undefined && options.seqs.length > 0 ? { seqs: options.seqs } : {}),
      ...(options?.deliveryId !== undefined ? { deliveryId: options.deliveryId } : {}),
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

export function makeWorkerCardMessage(text: string, members: readonly string[]): UserMessage {
  const label = members.map((name) => `@${name}`).join(', ')
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'agy-swarm/worker-card',
      form: 'notice',
      summary: capSummaryBytes(`SwarmBeat context: ${label}`),
      members: [...members],
    },
  })
}
