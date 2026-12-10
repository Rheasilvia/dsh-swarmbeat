import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
import { colorForBoardAgent, parseBoardWakePayload } from './board-wake-parser.ts'
import type { SwarmLocaleKey } from './locales.ts'
import { renderBoardMarkdown } from './markdown.tsx'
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

function SwarmWakeGlyph() {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx={8} cy={3.5} r={1.75} />
      <circle cx={3.5} cy={12} r={1.75} />
      <circle cx={12.5} cy={12} r={1.75} />
      <path d="M6.9 4.9 4.5 10.4M9.1 4.9l2.4 5.5M5.25 12h5.5" />
    </svg>
  )
}

function ChevronSvg({ open }: { readonly open: boolean }) {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 12 12"
      fill="none"
      className={open ? css['chevronOpen'] : css['chevron']}
      aria-hidden="true"
    >
      <path
        d="M3 4.5 6 7.5 9 4.5"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function SwarmTurnTriggerView({ node, t, onOpenBoard }: SwarmTurnTriggerViewProps) {
  const [open, setOpen] = useState(false)
  const [showRaw, setShowRaw] = useState(false)
  const bodyId = useId()
  const source = asRecord(node.data.source)
  const kind = fieldString(source, 'kind')
  const clock = formatClock(node.data.time)
  const iso = Number.isFinite(node.data.time) ? new Date(node.data.time).toISOString() : undefined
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
    const hasParsedItems = parsed !== null && parsed.items.length > 0
    return (
      <section
        className={css['compactWrap']}
        data-testid="swarm-board-wake-row"
        data-open={open ? 'true' : 'false'}
      >
        <div className={css['compactRow']}>
          <button
            type="button"
            className={css['compactToggle']}
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen((prev) => !prev)}
          >
            <span className={css['compactIcon']}>
              <SwarmWakeGlyph />
            </span>
            <span className={css['compactSummary']}>{summary}</span>
            {clock.length > 0 ? (
              <time className={css['compactTime']} dateTime={iso}>
                {clock}
              </time>
            ) : null}
            <ChevronSvg open={open} />
          </button>
          {onOpenBoard !== undefined ? (
            <button type="button" className={css['boardShortcut']} onClick={onOpenBoard}>
              {t('chat.wakeOpenBoard')}
            </button>
          ) : null}
        </div>
        {open && hasParsedItems ? (
          <div id={bodyId} className={css['parsedPanel']} data-testid="swarm-board-wake-parsed">
            <div className={css['parsedList']}>
              {parsed.items.map((item, idx) => (
                <div
                  key={`${String(item.seq)}-${item.agent}-${String(idx)}`}
                  className={css['parsedItem']}
                >
                  <div className={css['parsedMeta']}>
                    <span
                      className={css['agentDot']}
                      style={{ backgroundColor: colorForBoardAgent(item.agent) }}
                      aria-hidden="true"
                    />
                    <span className={css['parsedAuthor']}>{`@${item.agent}`}</span>
                    {item.seq > 0 ? (
                      <span className={css['parsedSeq']}>{`#${String(item.seq)}`}</span>
                    ) : null}
                    {item.channel !== 'main' ? (
                      <span className={css['parsedChannel']}>{`#${item.channel}`}</span>
                    ) : null}
                    {item.statusTag !== null ? (
                      <span
                        className={
                          item.statusTag === '[done]' ? css['doneToken'] : css['checkpointToken']
                        }
                      >
                        {item.statusTag}
                      </span>
                    ) : null}
                  </div>
                  <div className={css['parsedBody']}>
                    {renderBoardMarkdown(item.body, { styles: css })}
                  </div>
                </div>
              ))}
            </div>
            <div className={css['parsedFooter']}>
              <button
                type="button"
                className={css['rawToggle']}
                data-testid="swarm-board-wake-raw-toggle"
                aria-expanded={showRaw}
                onClick={() => setShowRaw((prev) => !prev)}
              >
                {showRaw ? t('chat.wakeHideRaw') : t('chat.wakeShowRaw')}
              </button>
            </div>
            {showRaw ? <pre className={css['rawBody']}>{parsed.raw}</pre> : null}
          </div>
        ) : open && bodyText.length > 0 ? (
          <pre id={bodyId} className={css['compactBody']}>
            {bodyText}
          </pre>
        ) : null}
      </section>
    )
  }

  const details = fallbackTitleKey(source, node.data.content.length > 0)
  if (details.compact) {
    return (
      <div className={css['continuation']} data-generation-continuation="">
        <span>{t(details.key)}</span>
      </div>
    )
  }

  return (
    <section className={css['fallbackCard']} data-turn-trigger="">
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
        <ChevronSvg open={open} />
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
