import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { SwarmGlyph } from '@client/components/SwarmIcons'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmChatCards.module.css'
import {
  resolveToolStateKey,
  resolveToolTitleKey,
  shouldRenderSwarmCommandCard,
  summarizeToolCardArgs,
  type ToolCardState,
} from './tool-card-descriptors.ts'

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

export function SwarmCommandCard({ node, t }: SwarmCommandCardProps) {
  const [expanded, setExpanded] = useState(false)
  if (!shouldRenderSwarmCommandCard(node)) return null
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
      className={cx(tokensCss['swarmTokens'], primitives['col'], css['cardRow'])}
      data-testid="swarm-command-card"
      data-state={state}
    >
      <button
        type="button"
        className={cx(primitives['row'], primitives['focusRing'], css['rowButton'])}
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={() => {
          if (canExpand) setExpanded((prev) => !prev)
        }}
      >
        <span className={cx(primitives['shrink0'], css['iconBox'])}>
          <SwarmGlyph size={14} />
        </span>
        <span className={cx(primitives['shrink0'], css['cardTitle'])}>
          {t('chat.commandTitle')}
        </span>
        <span className={cx(primitives['grow'], primitives['ellipsis'], css['cardSummary'])}>
          {goalPreview.length > 0
            ? goalPreview
            : state === 'ok'
              ? t('chat.commandHint')
              : statusText}
        </span>
        <span className={cx(primitives['pill'], primitives['shrink0'], css['cardState'])}>
          {statusText}
        </span>
      </button>
      {expanded && canExpand ? (
        <pre className={cx(primitives['mono'], css['detailsPre'])}>{detailText}</pre>
      ) : null}
    </div>
  )
}

export function SwarmToolCard({ phase, toolName, block, t }: SwarmToolCardProps) {
  const [expanded, setExpanded] = useState(false)
  const settled = phase === 'result' && block.kind !== undefined
  const state: ToolCardState =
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
  const summary = phase === 'preparing' ? '' : summarizeToolCardArgs(toolName, rawArgs)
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
      className={cx(tokensCss['swarmTokens'], primitives['col'], css['cardRow'])}
      data-testid={`swarm-tool-card-${toolName}`}
      data-state={state}
    >
      <button
        type="button"
        className={cx(primitives['row'], primitives['focusRing'], css['rowButton'])}
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={() => {
          if (canExpand) setExpanded((prev) => !prev)
        }}
      >
        <span className={cx(primitives['shrink0'], css['iconBox'])}>
          <SwarmGlyph size={14} />
        </span>
        <span className={cx(primitives['shrink0'], css['cardTitle'])}>
          {t(resolveToolTitleKey(toolName))}
        </span>
        <span className={cx(primitives['grow'], primitives['ellipsis'], css['cardSummary'])}>
          {summary}
        </span>
        <span className={cx(primitives['pill'], primitives['shrink0'], css['cardState'])}>
          {t(resolveToolStateKey(state))}
        </span>
      </button>
      {expanded && canExpand ? (
        <pre className={cx(primitives['mono'], css['detailsPre'])}>
          {outputText.length > 0 ? outputText : (rawArgs ?? '')}
        </pre>
      ) : null}
    </div>
  )
}
