import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
import { parseBoardWakePayload } from '#client/domain/board-wake-parser'
import type { SwarmLocaleKey } from '#client/domain/locales'
import { BoardWakeNotice } from '#client/primitives/BoardWakeNotice'
import { ChevronIcon } from '#client/primitives/SwarmIcons'
import tokensCss from '#client/primitives/tokens.module.css'
import css from './SwarmTurnTriggerView.module.css'

export interface SwarmTurnTriggerNodeData {
  readonly time: number
  readonly content: ReadonlyArray<{
    readonly type: string
    readonly text?: string
  }>
  readonly source: unknown
}

export interface SwarmTurnTriggerViewProps {
  readonly node: { readonly data: SwarmTurnTriggerNodeData }
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function fieldString(source: Record<string, unknown>, key: string): string {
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

function flattenContent(content: SwarmTurnTriggerNodeData['content']): string {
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

function firstTextLine(content: SwarmTurnTriggerNodeData['content']): string {
  const full = flattenContent(content)
  return (
    full
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line.length > 0) ?? ''
  )
}

function subagentFallbackTitleKey(reason: unknown): SwarmLocaleKey {
  if (typeof reason !== 'string' || reason.length === 0) return 'chat.trigger.subagent'
  switch (reason) {
    case 'completed':
      return 'chat.trigger.subagent.completed'
    case 'aborted':
      return 'chat.trigger.subagent.aborted'
    case 'error':
      return 'chat.trigger.subagent.error'
    case 'max-tokens':
      return 'chat.trigger.subagent.maxTokens'
    case 'refusal':
      return 'chat.trigger.subagent.refusal'
    default:
      return 'chat.trigger.subagent.unknown'
  }
}

function fallbackTitleKey(
  source: Record<string, unknown>,
  hasContent: boolean,
): {
  readonly key: SwarmLocaleKey
  readonly compact: boolean
} {
  const kind = fieldString(source, 'kind')
  switch (kind) {
    case 'retry':
      if (!hasContent) return { key: 'chat.trigger.continuation', compact: true }
      return { key: 'chat.trigger.request', compact: false }
    case 'goal':
      return { key: 'chat.trigger.goal', compact: false }
    case 'agent-message':
      return { key: 'chat.trigger.agent', compact: false }
    case 'team-message':
      return { key: 'chat.trigger.team', compact: false }
    case 'subagent-settled':
      return { key: subagentFallbackTitleKey(source['stopReason']), compact: false }
    case 'webhook':
      return {
        key:
          fieldString(source, 'provider') === 'github'
            ? 'chat.trigger.github'
            : 'chat.trigger.webhook',
        compact: false,
      }
    case 'schedule':
      return { key: 'chat.trigger.schedule', compact: false }
    case 'tool-jobs':
      return { key: 'chat.trigger.job', compact: false }
    case 'cordis-host-runner':
      return { key: 'chat.trigger.plugin', compact: false }
    default:
      return { key: 'chat.trigger.request', compact: false }
  }
}

export function SwarmTurnTriggerView({ node, t, onOpenBoard }: SwarmTurnTriggerViewProps) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const source = asRecord(node.data.source)
  const kind = fieldString(source, 'kind')
  const clock = formatClock(node.data.time)
  const iso = formatIso(node.data.time)
  const bodyText = flattenContent(node.data.content)

  if (kind === 'agy-swarm/board-wake') {
    const parsed = parseBoardWakePayload(bodyText)
    const rawSummary = fieldString(source, 'summary').trim()
    const summary =
      parsed !== null && parsed.items.length > 1
        ? parsed.summary
        : rawSummary.length > 0
          ? rawSummary
          : parsed?.summary || firstTextLine(node.data.content) || t('chat.wakeTitle')
    return (
      <BoardWakeNotice
        parsed={parsed}
        rawBodyText={bodyText}
        summary={summary}
        surface="block"
        testIdPrefix="swarm-board-wake"
        clock={clock}
        {...(iso !== undefined ? { iso } : {})}
        boardLabel={t('chat.wakeOpenBoard')}
        showRawLabel={t('chat.wakeShowRaw')}
        hideRawLabel={t('chat.wakeHideRaw')}
        {...(onOpenBoard !== undefined ? { onOpenBoard } : {})}
      />
    )
  }

  const details = fallbackTitleKey(source, node.data.content.length > 0)
  if (details.compact) {
    return (
      <div
        className={`${tokensCss['swarmTokens']} ${css['continuation']}`}
        data-generation-continuation=""
      >
        <span>{t(details.key)}</span>
      </div>
    )
  }

  return (
    <section className={`${tokensCss['swarmTokens']} ${css['fallbackCard']}`} data-turn-trigger="">
      <button
        type="button"
        className={css['fallbackHeader']}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={css['fallbackTitle']}>{t(details.key)}</span>
        {clock.length > 0 ? (
          <time className={css['compactTime']} dateTime={iso}>
            {clock}
          </time>
        ) : null}
        <ChevronIcon open={open} direction="down" />
      </button>
      {open ? (
        <div id={bodyId} className={css['fallbackBody']}>
          <p className={css['fallbackExplanation']}>{t('chat.trigger.explanation')}</p>
          <pre className={css['fallbackPre']}>{bodyText}</pre>
        </div>
      ) : null}
    </section>
  )
}
