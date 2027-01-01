import { SWARM_USER_TELL_PREFIX } from '@shared'
import { parseBoardWakePayload, type ParsedBoardWakePayload } from '@client/domain/messages'
import type { SwarmLocaleKey } from '@client/domain/locales'
import type { parseSentTell } from '@client/features/chat/tell'

export type SentTell = NonNullable<ReturnType<typeof parseSentTell>>

export function matchesTellDelivery(
  parsed: ParsedBoardWakePayload | null,
  sent: SentTell,
  working = false,
): boolean {
  if (!parsed) return false
  const prefix = SWARM_USER_TELL_PREFIX + '@' + sent.target + ' '
  const expected = prefix + sent.message.replace(/\r\n/gu, '\n')
  const marker = `… [omitted, read_board with seqs=[${String(sent.seq)}]]`
  let body: string
  if (working) {
    const header = `\n#${String(sent.seq)} @coordinator `
    const raw = parsed.raw.replace(/\r\n/gu, '\n')
    const at = raw.indexOf(header)
    if (at < 0) return false
    const line = raw.slice(at + header.length)
    if (line.startsWith(expected + '\n')) return true
    const omitted = line.indexOf(marker + '\n')
    if (omitted < 0) return false
    body = line.slice(0, omitted + marker.length)
  } else {
    const item = parsed.items.find((row) => row.seq === sent.seq)
    if (!item || item.agent !== 'coordinator' || item.statusTag !== null) return false
    body = item.body
    if (body === expected) return true
  }
  return (
    body.endsWith(marker) &&
    body.startsWith(prefix) &&
    expected.startsWith(body.slice(0, -marker.length))
  )
}

export interface TurnTriggerNodeData {
  readonly time: number
  readonly content: ReadonlyArray<{
    readonly type: string
    readonly text?: string
  }>
  readonly source: unknown
}

export type TurnTriggerViewModel =
  | {
      readonly kind: 'board-wake'
      readonly parsed: ParsedBoardWakePayload | null
      readonly bodyText: string
      readonly summary: string
      readonly clock: string
      readonly iso?: string
    }
  | {
      readonly kind: 'compact'
      readonly titleKey: SwarmLocaleKey
    }
  | {
      readonly kind: 'fallback-card'
      readonly titleKey: SwarmLocaleKey
      readonly bodyText: string
      readonly clock: string
      readonly iso?: string
    }

const SUBAGENT_STOP_REASON_KEYS: Readonly<Record<string, SwarmLocaleKey>> = {
  completed: 'chat.trigger.subagent.completed',
  aborted: 'chat.trigger.subagent.aborted',
  error: 'chat.trigger.subagent.error',
  'max-tokens': 'chat.trigger.subagent.maxTokens',
  refusal: 'chat.trigger.subagent.refusal',
}

type FallbackTriggerResolver = (
  source: Readonly<Record<string, unknown>>,
  hasContent: boolean,
) => { readonly key: SwarmLocaleKey; readonly compact: boolean }

function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}
}

function fieldString(source: Readonly<Record<string, unknown>>, key: string): string {
  const val = source[key]
  return typeof val === 'string' ? val : ''
}

function formatClock(ms: number): string {
  if (!Number.isFinite(ms)) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function formatIso(ms: number): string | undefined {
  if (!Number.isFinite(ms)) return undefined
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

function flattenContent(content: TurnTriggerNodeData['content']): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    } else {
      parts.push(JSON.stringify(block))
    }
  }
  return parts.join('')
}

function firstTextLine(content: TurnTriggerNodeData['content']): string {
  const full = flattenContent(content)
  return (
    full
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line.length > 0) ?? ''
  )
}

function resolveSubagentStopReasonKey(reason: unknown): SwarmLocaleKey {
  if (typeof reason !== 'string' || reason.length === 0) return 'chat.trigger.subagent'
  return SUBAGENT_STOP_REASON_KEYS[reason] ?? 'chat.trigger.subagent.unknown'
}

const FALLBACK_TRIGGER_RESOLVERS: Readonly<Record<string, FallbackTriggerResolver>> = {
  retry: (_source, hasContent) =>
    hasContent
      ? { key: 'chat.trigger.request', compact: false }
      : { key: 'chat.trigger.continuation', compact: true },
  goal: () => ({ key: 'chat.trigger.goal', compact: false }),
  'agent-message': () => ({ key: 'chat.trigger.agent', compact: false }),
  'team-message': () => ({ key: 'chat.trigger.team', compact: false }),
  'subagent-settled': (source) => ({
    key: resolveSubagentStopReasonKey(source['stopReason']),
    compact: false,
  }),
  webhook: (source) => ({
    key:
      fieldString(source, 'provider') === 'github' ? 'chat.trigger.github' : 'chat.trigger.webhook',
    compact: false,
  }),
  schedule: () => ({ key: 'chat.trigger.schedule', compact: false }),
  'tool-jobs': () => ({ key: 'chat.trigger.job', compact: false }),
  'cordis-host-runner': () => ({ key: 'chat.trigger.plugin', compact: false }),
}

export function resolveTurnTriggerViewModel(
  data: TurnTriggerNodeData,
  fallbackWakeTitle: string,
): TurnTriggerViewModel {
  const source = asRecord(data.source)
  const kind = fieldString(source, 'kind')
  const clock = formatClock(data.time)
  const iso = formatIso(data.time)
  const bodyText = flattenContent(data.content)

  if (kind === 'agy-swarm/board-wake') {
    const parsed = parseBoardWakePayload(bodyText)
    const rawSummary = fieldString(source, 'summary').trim()
    const summary =
      parsed !== null && parsed.items.length > 1
        ? parsed.summary
        : rawSummary.length > 0
          ? rawSummary
          : parsed?.summary || firstTextLine(data.content) || fallbackWakeTitle
    return {
      kind: 'board-wake',
      parsed,
      bodyText,
      summary,
      clock,
      ...(iso !== undefined ? { iso } : {}),
    }
  }

  const resolver = FALLBACK_TRIGGER_RESOLVERS[kind]
  const details =
    resolver !== undefined
      ? resolver(source, data.content.length > 0)
      : { key: 'chat.trigger.request' as const, compact: false }
  if (details.compact) {
    return {
      kind: 'compact',
      titleKey: details.key,
    }
  }
  return {
    kind: 'fallback-card',
    titleKey: details.key,
    bodyText,
    clock,
    ...(iso !== undefined ? { iso } : {}),
  }
}
