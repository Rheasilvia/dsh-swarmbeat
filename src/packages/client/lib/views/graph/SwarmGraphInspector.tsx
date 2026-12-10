import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DecoratedBoardMessage } from '#protocol'
import type { SwarmLocaleKey } from '#client/domain/locales'
import css from './SwarmGraphPanel.module.css'

export interface SwarmGraphInspectorProps {
  readonly previewPost: DecoratedBoardMessage | null
  readonly targetAgent: string | null
  readonly allBroadcastCount: number
  readonly expandAll: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly onToggleExpandAll: () => void
  readonly onJumpToBoardSeq?: (seq: number) => void
  readonly onFilterBoardAgent?: (agent: string) => void
}

function summarizeInlineText(text: string, maxLen = 96): string {
  const clean = text.replace(/\s+/gu, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

export function SwarmGraphInspector({
  previewPost,
  targetAgent,
  allBroadcastCount,
  expandAll,
  t,
  onToggleExpandAll,
  onJumpToBoardSeq,
  onFilterBoardAgent,
}: SwarmGraphInspectorProps) {
  return (
    <>
      <div className={css['previewBar']} data-testid="swarm-graph-preview">
        {previewPost !== null ? (
          <>
            <span className={css['previewMeta']}>
              {`#${String(previewPost.seq)} @${previewPost.agent}`}
            </span>
            <span className={css['previewText']}>{summarizeInlineText(previewPost.text)}</span>
            {onFilterBoardAgent !== undefined && targetAgent !== null ? (
              <button
                type="button"
                data-testid="swarm-graph-filter-agent"
                className={css['filterAgentButton']}
                onClick={() => onFilterBoardAgent(targetAgent)}
              >
                {`${t('graph.filterAgent')} @${targetAgent}`}
              </button>
            ) : null}
            {onJumpToBoardSeq !== undefined ? (
              <button
                type="button"
                className={css['jumpButton']}
                onClick={() => onJumpToBoardSeq(previewPost.seq)}
              >
                {`${t('board.jumpTo')} #${String(previewPost.seq)}`}
              </button>
            ) : null}
          </>
        ) : (
          <span className={css['previewEmpty']}>{t('graph.noPreview')}</span>
        )}
      </div>

      <footer className={css['legendBar']}>
        <div className={css['legendItems']}>
          <span className={css['legendItem']}>{`→ ${t('graph.legendMention')}`}</span>
          <span className={css['legendItem']}>
            <span className={css['legendDashedLine']} aria-hidden="true" />
            <span>{t('graph.legendAll')}</span>
          </span>
          <span className={css['legendItem']}>
            <span className={css['legendDashedPill']} aria-hidden="true" />
            <span>{t('graph.legendNoMention')}</span>
          </span>
        </div>

        {allBroadcastCount > 0 ? (
          <div className={css['allSummaryRow']}>
            <button
              type="button"
              data-testid="swarm-graph-all-badge"
              className={css['allBadge']}
              aria-pressed={expandAll}
              onClick={onToggleExpandAll}
            >
              {`@all ${String(allBroadcastCount)}`}
            </button>
            <span>{t('graph.allBadgeHint')}</span>
          </div>
        ) : null}
      </footer>
    </>
  )
}
