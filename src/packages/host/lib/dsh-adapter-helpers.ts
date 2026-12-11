import { mkdirSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { boundContextSummary, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { CreateMemberSpec, SwarmTurnDelivery } from '@host/swarm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'agy-swarm/board-wake': {
      readonly kind: 'agy-swarm/board-wake'
      readonly form: 'notice'
      readonly summary: string
      readonly reason?: string
      readonly seqs?: readonly number[]
    }
  }
}

export interface PendingMemberSetup {
  readonly spec: CreateMemberSpec
  readonly dshSubagentName: string
  readonly viaStartActivation: boolean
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

export function safeSectionOrder(agentCtx: Context): number {
  const promptSvc = (
    agentCtx as {
      readonly systemPrompt?: { getSectionOrder?: (name: string) => number }
    }
  ).systemPrompt
  if (promptSvc !== undefined && typeof promptSvc.getSectionOrder === 'function') {
    try {
      return promptSvc.getSectionOrder('TEAM_POLICY') + 10
    } catch {
      return 610
    }
  }
  return 610
}

export function formatInitialAssignmentPrompt(spec: CreateMemberSpec): string {
  const parts = [`@${spec.name} ${spec.brief}`]
  if (spec.forkFrom !== null) {
    parts.unshift(spec.forkFrom.forkNotice, spec.forkFrom.forkPreamble)
  }
  return parts.join('\n\n')
}

export function truncateToCompletedTurnPrefix(
  events: readonly SessionEvent[],
): readonly SessionEvent[] {
  let lastBoundary = events.length
  let openTurnStartIndex: number | null = null
  for (let i = 0; i < events.length; i += 1) {
    const type = events[i]?.type
    if (type === 'turn/start') {
      openTurnStartIndex = i
    } else if (type === 'turn/end') {
      openTurnStartIndex = null
      lastBoundary = i + 1
    }
  }
  return openTurnStartIndex !== null
    ? events.slice(0, openTurnStartIndex)
    : events.slice(0, lastBoundary)
}

export function grantSessionWritableRoot(
  ctx: Context,
  session: Agent['session'],
  directory: string,
  disposers: Array<() => void>,
): void {
  const sandboxPolicy = ctx.reflect.get('sandboxPolicy') as
    | {
        readonly registerWritableRoot?: (targetSession: Agent['session'], dir: string) => () => void
      }
    | undefined
  if (sandboxPolicy === undefined || typeof sandboxPolicy.registerWritableRoot !== 'function') {
    return
  }
  mkdirSync(directory, { recursive: true })
  const dispose = sandboxPolicy.registerWritableRoot(session, directory)
  disposers.push(dispose)
}
