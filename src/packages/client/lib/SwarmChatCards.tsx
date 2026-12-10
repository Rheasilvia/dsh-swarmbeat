import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import type { SwarmProjectionSnapshot } from '../../protocol/index.ts'
import type { SwarmLocaleKey } from './locales.ts'
import css from './SwarmChatCards.module.css'

export interface SwarmCommandCardProps {
  readonly node: {
    readonly args: string | null
    readonly outcome: { readonly kind: 'success' | 'error'; readonly text?: string } | null
  }
  readonly t: Translate<SwarmLocaleKey>
}

export interface SwarmToolCardProps {
  readonly phase: 'preparing' | 'start' | 'result'
  readonly toolName: string
  readonly block: {
    readonly argsRaw?: string
    readonly call?: { readonly argsRaw?: string }
    readonly kind?: string
    readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
    readonly error?: { readonly name?: string; readonly code?: string }
    readonly isError?: boolean
  }
  readonly t: Translate<SwarmLocaleKey>
}

export interface SwarmTurnTailCardProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard: () => void
}

function SwarmSmallGlyph() {
  return (
    <svg
      width={14}
      height={14}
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

function safeParseArgs(raw: string | undefined): Record<string, unknown> | null {
  if (raw === undefined || raw.trim().length === 0) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function toolTitleKey(toolName: string): SwarmLocaleKey {
  switch (toolName) {
    case 'swarm':
      return 'chat.tool.swarm'
    case 'post_message':
      return 'chat.tool.postMessage'
    case 'read_board':
      return 'chat.tool.readBoard'
    case 'swarm_wait':
      return 'chat.tool.swarmWait'
    default:
      return 'section.title'
  }
}

function summarizeToolArgs(toolName: string, raw: string | undefined): string {
  const args = safeParseArgs(raw)
  if (args === null) return raw?.trim().slice(0, 80) ?? ''
  if (toolName === 'swarm') {
    const action = typeof args['action'] === 'string' ? args['action'] : ''
    const name = typeof args['name'] === 'string' ? args['name'] : ''
    const title = typeof args['title'] === 'string' ? args['title'] : ''
    if (name.length > 0) return `${action} @${name}`
    if (title.length > 0) return `${action} · ${title}`
    return action
  }
  if (toolName === 'post_message') {
    const text = typeof args['text'] === 'string' ? args['text'].replace(/\s+/gu, ' ').trim() : ''
    return text.length > 72 ? `${text.slice(0, 71)}…` : text
  }
  if (toolName === 'read_board' || toolName === 'swarm_wait') {
    const since = args['since']
    return typeof since === 'number' ? `since #${String(since)}` : ''
  }
  return ''
}

export function SwarmCommandCard({ node, t }: SwarmCommandCardProps) {
  const [expanded, setExpanded] = useState(false)
  const running = node.outcome === null
  const failed = node.outcome?.kind === 'error'
  const state = running ? 'running' : failed ? 'error' : 'ok'
  const statusText = running
    ? t('chat.commandRunning')
    : failed
      ? t('chat.commandFailed')
      : t('chat.commandDone')
  const goalPreview = node.args?.trim() ?? ''
  const detailText = node.outcome?.text ?? ''
  const canExpand = detailText.length > 0 && (failed || detailText.includes('\n'))

  return (
    <div className={css['cardRow']} data-testid="swarm-command-card" data-state={state}>
      <button
        type="button"
        className={css['rowButton']}
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={() => {
          if (canExpand) setExpanded((prev) => !prev)
        }}
      >
        <span className={css['iconBox']}>
          <SwarmSmallGlyph />
        </span>
        <span className={css['cardTitle']}>{t('chat.commandTitle')}</span>
        <span className={css['cardSummary']}>
          {goalPreview.length > 0 ? `${statusText} · ${goalPreview}` : statusText}
        </span>
        <span className={css['cardState']}>{statusText}</span>
      </button>
      {expanded && canExpand ? <pre className={css['detailsPre']}>{detailText}</pre> : null}
    </div>
  )
}

export function SwarmToolCard({ phase, toolName, block, t }: SwarmToolCardProps) {
  const [expanded, setExpanded] = useState(false)
  const settled = phase === 'result' && block.kind !== undefined
  const state =
    phase === 'preparing'
      ? 'preparing'
      : !settled
        ? 'running'
        : block.error?.code === 'interrupted'
          ? 'stopped'
          : block.isError
            ? 'error'
            : 'ok'

  const rawArgs = settled ? block.call?.argsRaw : block.argsRaw
  const summary = phase === 'preparing' ? '' : summarizeToolArgs(toolName, rawArgs)
  const outputLines = settled
    ? (block.content ?? []).map((item) =>
        item.type === 'text' && item.text !== undefined ? item.text : JSON.stringify(item),
      )
    : []
  const outputText =
    outputLines.join('\n') ||
    (settled && block.error !== undefined
      ? `${block.error.name ?? 'Error'}: ${block.error.code ?? ''}`
      : '')
  const canExpand = outputText.length > 0 || (rawArgs !== undefined && rawArgs.trim().length > 0)

  return (
    <div className={css['cardRow']} data-testid={`swarm-tool-card-${toolName}`} data-state={state}>
      <button
        type="button"
        className={css['rowButton']}
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={() => {
          if (canExpand) setExpanded((prev) => !prev)
        }}
      >
        <span className={css['iconBox']}>
          <SwarmSmallGlyph />
        </span>
        <span className={css['cardTitle']}>{t(toolTitleKey(toolName))}</span>
        <span className={css['cardSummary']}>{summary}</span>
        <span className={css['cardState']}>{t(`chat.tool.${state}` as SwarmLocaleKey)}</span>
      </button>
      {expanded && canExpand ? (
        <pre className={css['detailsPre']}>
          {outputText.length > 0 ? outputText : (rawArgs ?? '')}
        </pre>
      ) : null}
    </div>
  )
}

export function SwarmTurnTailCard({ snapshot, t, onOpenBoard }: SwarmTurnTailCardProps) {
  if (snapshot === null) return null

  const activeMembers = snapshot.members
    .filter((member) => member.role !== 'coordinator' && !member.killed)
    .slice(0, 5)
  const latestPost = snapshot.latest_post ?? null

  return (
    <aside
      className={css['turnTailCard']}
      data-testid="swarm-turn-tail-card"
      data-finished={snapshot.finished ? 'true' : 'false'}
      aria-label={t('chat.turnTailTitle')}
    >
      <div className={css['turnTailHeader']}>
        <div className={css['turnTailHeading']}>
          <span className={css['iconBox']}>
            <SwarmSmallGlyph />
          </span>
          <span className={css['turnTailTitle']}>
            {`${snapshot.finished ? t('chat.turnTailFinished') : t('chat.turnTailTitle')} · ${snapshot.title || snapshot.swarmId}`}
          </span>
        </div>
        <button type="button" className={css['turnTailAction']} onClick={onOpenBoard}>
          {t('section.openBoard')}
        </button>
      </div>

      {activeMembers.length > 0 ? (
        <div className={css['turnTailChips']}>
          {activeMembers.map((member) => (
            <span key={member.name} className={css['turnTailChip']}>
              {`@${member.name} · ${t(`state.${member.finished ? 'done' : member.state}`)}`}
            </span>
          ))}
        </div>
      ) : null}

      {latestPost !== null ? (
        <p className={css['turnTailLatest']}>
          {`#${String(latestPost.seq)} @${latestPost.agent}: ${latestPost.preview}`}
        </p>
      ) : null}
    </aside>
  )
}
