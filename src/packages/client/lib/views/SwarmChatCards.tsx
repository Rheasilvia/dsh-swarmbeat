import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import type { SwarmLocaleKey } from '#client/domain/locales'
import { SwarmGlyph } from '#client/primitives/SwarmIcons'
import tokensCss from '#client/primitives/tokens.module.css'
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

function toolStateKey(state: 'preparing' | 'running' | 'stopped' | 'error' | 'ok'): SwarmLocaleKey {
  switch (state) {
    case 'preparing':
      return 'chat.tool.preparing'
    case 'running':
      return 'chat.tool.running'
    case 'stopped':
      return 'chat.tool.stopped'
    case 'error':
      return 'chat.tool.error'
    case 'ok':
      return 'chat.tool.ok'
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
    <div
      className={`${tokensCss['swarmTokens']} ${css['cardRow']}`}
      data-testid="swarm-command-card"
      data-state={state}
    >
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
          <SwarmGlyph size={14} />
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
    <div
      className={`${tokensCss['swarmTokens']} ${css['cardRow']}`}
      data-testid={`swarm-tool-card-${toolName}`}
      data-state={state}
    >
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
          <SwarmGlyph size={14} />
        </span>
        <span className={css['cardTitle']}>{t(toolTitleKey(toolName))}</span>
        <span className={css['cardSummary']}>{summary}</span>
        <span className={css['cardState']}>{t(toolStateKey(state))}</span>
      </button>
      {expanded && canExpand ? (
        <pre className={css['detailsPre']}>
          {outputText.length > 0 ? outputText : (rawArgs ?? '')}
        </pre>
      ) : null}
    </div>
  )
}
