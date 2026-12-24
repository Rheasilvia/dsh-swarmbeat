import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DecoratedBoardMessage } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import type { GraphViewMode } from '@client/state/preferences'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmGraphInspector.module.css'

export interface SwarmGraphInspectorProps {
  readonly viewMode: GraphViewMode
  readonly selectedGroupTitle: string | null
  readonly selectedGroupThreadId?: string | null | undefined
  readonly selectedGroupSubtitle?: string | null | undefined
  readonly previewPost: DecoratedBoardMessage | null
  readonly targetAgent: string | null
  readonly allBroadcastCount: number
  readonly expandAll: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly onToggleExpandAll: () => void
  readonly onJumpToBoardSeq?: (seq: number) => void
  readonly onFilterBoardAgent?: (agent: string) => void
  readonly onFilterBoardThread?: (threadId: string) => void
}

function summarizeInlineText(text: string, maxLen = 96): string {
  const clean = text.replace(/\s+/gu, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

export function SwarmGraphInspector({
  viewMode,
  selectedGroupTitle,
  selectedGroupThreadId = null,
  selectedGroupSubtitle = null,
  previewPost,
  targetAgent,
  allBroadcastCount,
  expandAll,
  t,
  onToggleExpandAll,
  onJumpToBoardSeq,
  onFilterBoardAgent,
  onFilterBoardThread,
}: SwarmGraphInspectorProps) {
  const threadBtn =
    onFilterBoardThread !== undefined && selectedGroupThreadId !== null ? (
      <button
        type="button"
        data-testid="swarm-graph-filter-thread"
        className={cx(
          primitives['inlineRow'],
          primitives['shrink0'],
          primitives['focusRing'],
          css['filterAgentButton'],
        )}
        onClick={() => onFilterBoardThread(selectedGroupThreadId)}
      >
        {t('graph.filterThread')}
      </button>
    ) : null

  return (
    <>
      <div
        className={cx(primitives['row'], primitives['minW0'], css['previewBar'])}
        data-testid="swarm-graph-preview"
      >
        {previewPost !== null ? (
          <>
            <span className={cx(primitives['shrink0'], primitives['tabular'], css['previewMeta'])}>
              {selectedGroupTitle !== null
                ? `${selectedGroupTitle} · #${String(previewPost.seq)} @${previewPost.agent}`
                : `#${String(previewPost.seq)} @${previewPost.agent}`}
            </span>
            <span className={cx(primitives['grow'], primitives['ellipsis'], css['previewText'])}>
              {summarizeInlineText(previewPost.text)}
            </span>
            {threadBtn}
            {onFilterBoardAgent !== undefined && targetAgent !== null ? (
              <button
                type="button"
                data-testid="swarm-graph-filter-agent"
                className={cx(
                  primitives['inlineRow'],
                  primitives['shrink0'],
                  primitives['focusRing'],
                  css['filterAgentButton'],
                )}
                onClick={() => onFilterBoardAgent(targetAgent)}
              >
                {`${t('graph.filterAgent')} @${targetAgent}`}
              </button>
            ) : null}
            {onJumpToBoardSeq !== undefined ? (
              <button
                type="button"
                className={cx(
                  primitives['inlineRow'],
                  primitives['shrink0'],
                  primitives['focusRing'],
                  css['jumpButton'],
                )}
                onClick={() => onJumpToBoardSeq(previewPost.seq)}
              >
                {`${t('board.jumpTo')} #${String(previewPost.seq)}`}
              </button>
            ) : null}
          </>
        ) : selectedGroupTitle !== null ? (
          <>
            <span className={cx(primitives['shrink0'], css['previewMeta'])}>
              {selectedGroupTitle}
            </span>
            <span className={cx(primitives['grow'], primitives['ellipsis'], css['previewEmpty'])}>
              {selectedGroupSubtitle ?? t('graph.noPreview')}
            </span>
            {threadBtn}
          </>
        ) : (
          <span className={css['previewEmpty']}>{t('graph.noPreview')}</span>
        )}
      </div>

      <footer className={cx(primitives['col'], css['legendBar'])}>
        {viewMode === 'hive' ? (
          <div className={cx(primitives['rowWrap'], css['legendItems'])}>
            <span className={cx(primitives['inlineRow'], css['legendItem'])}>
              <span className={css['legendLineDone']} aria-hidden="true" />
              <span>{t('graph.hiveLegendDone')}</span>
            </span>
            <span className={cx(primitives['inlineRow'], css['legendItem'])}>
              <span className={css['legendLineSignal']} aria-hidden="true" />
              <span>{t('graph.hiveLegendSent')}</span>
            </span>
          </div>
        ) : (
          <>
            <div className={cx(primitives['rowWrap'], css['legendItems'])}>
              <span className={cx(primitives['inlineRow'], css['legendItem'])}>
                {`→ ${t('graph.legendMention')}`}
              </span>
              <span className={cx(primitives['inlineRow'], css['legendItem'])}>
                <span className={css['legendDashedLine']} aria-hidden="true" />
                <span>{t('graph.legendAll')}</span>
              </span>
              <span className={cx(primitives['inlineRow'], css['legendItem'])}>
                <span className={css['legendDashedPill']} aria-hidden="true" />
                <span>{t('graph.legendNoMention')}</span>
              </span>
            </div>

            {allBroadcastCount > 0 ? (
              <div className={cx(primitives['rowWrap'], css['allSummaryRow'])}>
                <button
                  type="button"
                  data-testid="swarm-graph-all-badge"
                  className={cx(
                    primitives['pill'],
                    primitives['tabular'],
                    primitives['focusRing'],
                    css['allBadge'],
                  )}
                  aria-pressed={expandAll}
                  onClick={onToggleExpandAll}
                >
                  {`@all ${String(allBroadcastCount)}`}
                </button>
                <span>{t('graph.allBadgeHint')}</span>
              </div>
            ) : null}
          </>
        )}
      </footer>
    </>
  )
}
