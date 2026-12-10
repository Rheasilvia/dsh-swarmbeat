import type { UserTextRule } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useState } from 'react'
import {
  colorForBoardAgent,
  isStrictLegacyBoardWakeEnvelope,
  parseBoardWakePayload,
} from './board-wake-parser.ts'
import type { SwarmLocaleKey } from './locales.ts'
import { renderBoardMarkdown } from './markdown.tsx'
import css from './SwarmLegacyWakeBubble.module.css'

export const SWARM_LEGACY_WAKE_RULE_ID = 'agy-swarm-board-wake' as const

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    'agy-swarm-board-wake': {
      readonly kind: 'board-wake'
    }
  }
}

export const swarmLegacyWakeUserTextRule: UserTextRule<typeof SWARM_LEGACY_WAKE_RULE_ID> = {
  id: SWARM_LEGACY_WAKE_RULE_ID,
  order: 10,
  match(text, from) {
    if (from !== 0 || !isStrictLegacyBoardWakeEnvelope(text)) return undefined
    return {
      id: SWARM_LEGACY_WAKE_RULE_ID,
      start: 0,
      end: text.length,
      data: { kind: 'board-wake' },
    }
  },
}

export interface SwarmLegacyWakeBubbleProps {
  readonly raw: string
  readonly interactive?: boolean
  readonly t?: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
}

function LegacyWakeGlyph() {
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

function LegacyWakeChevron({ open }: { readonly open: boolean }) {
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

export function SwarmLegacyWakeBubble({
  raw,
  interactive = false,
  t,
  onOpenBoard,
}: SwarmLegacyWakeBubbleProps) {
  const [open, setOpen] = useState(false)
  const [showRaw, setShowRaw] = useState(false)
  const bodyId = useId()
  const parsed = parseBoardWakePayload(raw)

  if (parsed === null) {
    return <span>{raw}</span>
  }

  if (!interactive) {
    return (
      <span data-testid="swarm-legacy-wake-inline" className={css['inlineSummary']}>
        {parsed.summary}
      </span>
    )
  }

  const boardLabel = t !== undefined ? t('chat.wakeOpenBoard') : 'Board'
  const showRawLabel = t !== undefined ? t('chat.wakeShowRaw') : 'Raw'
  const hideRawLabel = t !== undefined ? t('chat.wakeHideRaw') : 'Hide raw'

  return (
    <span data-testid="swarm-legacy-wake-card" className={css['wrap']}>
      <span className={css['headerRow']}>
        <button
          type="button"
          className={css['headerToggle']}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span className={css['glyph']} aria-hidden="true">
            <LegacyWakeGlyph />
          </span>
          <span className={css['summaryText']}>{parsed.summary}</span>
          <LegacyWakeChevron open={open} />
        </button>
        {onOpenBoard !== undefined ? (
          <button type="button" className={css['boardButton']} onClick={onOpenBoard}>
            {boardLabel}
          </button>
        ) : null}
      </span>
      {open ? (
        <span id={bodyId} className={css['body']} data-testid="swarm-legacy-wake-parsed">
          {parsed.items.length > 0 ? (
            <span className={css['itemsList']}>
              {parsed.items.map((item, idx) => (
                <span
                  key={`${String(item.seq)}-${item.agent}-${String(idx)}`}
                  className={css['item']}
                >
                  <span className={css['itemMeta']}>
                    <span
                      className={css['agentDot']}
                      style={{ backgroundColor: colorForBoardAgent(item.agent) }}
                      aria-hidden="true"
                    />
                    <span className={css['itemAuthor']}>{`@${item.agent}`}</span>
                    {item.seq > 0 ? (
                      <span className={css['itemSeq']}>{`#${String(item.seq)}`}</span>
                    ) : null}
                    {item.channel !== 'main' ? (
                      <span className={css['itemChannel']}>{`#${item.channel}`}</span>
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
                  </span>
                  <span className={css['itemBody']}>
                    {renderBoardMarkdown(item.body, { asPhrasing: true, styles: css })}
                  </span>
                </span>
              ))}
            </span>
          ) : (
            <span className={css['headerFallback']}>{parsed.header}</span>
          )}
          <span className={css['footer']}>
            <button
              type="button"
              className={css['rawToggle']}
              data-testid="swarm-legacy-wake-raw-toggle"
              aria-expanded={showRaw}
              onClick={() => setShowRaw((prev) => !prev)}
            >
              {showRaw ? hideRawLabel : showRawLabel}
            </button>
          </span>
          {showRaw ? <span className={css['rawBody']}>{parsed.raw}</span> : null}
        </span>
      ) : null}
    </span>
  )
}
