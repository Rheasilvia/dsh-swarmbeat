import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  elementScroll as defaultElementScroll,
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
} from '@tanstack/react-virtual'
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef } from 'react'
import {
  filterBoardMessages,
  type AnnotatedBoardMessage,
  type BoardQuickFilter as DomainBoardQuickFilter,
} from '../../domain/board-filter.ts'
import type { SwarmLocaleKey } from '../../domain/locales.ts'
import { BoardStatusTag, renderBoardMarkdown } from '../../primitives/BoardMarkdown.tsx'
import css from './SwarmBoardFeed.module.css'

export type BoardQuickFilterToken =
  '__all__' | '__milestones__' | '__checkpoint__' | '__done__' | `agent:${string}`

export interface SwarmBoardFeedProps {
  readonly annotatedMessages: readonly AnnotatedBoardMessage[]
  readonly totalMessageCount: number
  readonly channels: readonly string[]
  readonly authors: readonly string[]
  readonly knownSeqs: ReadonlySet<number>
  readonly channelFilter: string
  readonly quickFilter: BoardQuickFilterToken
  readonly searchQuery: string
  readonly follow: boolean
  readonly highlightedSeq: number | null
  readonly expandedSeqs: ReadonlySet<number>
  readonly initialScrollOffset?: number
  readonly getInitialScrollOffset?: () => number
  readonly t: Translate<SwarmLocaleKey>
  readonly onScrollOffsetChange?: (offset: number) => void
  readonly onChannelFilterChange: (next: string) => void
  readonly onQuickFilterChange: (next: BoardQuickFilterToken) => void
  readonly onSearchQueryChange: (next: string) => void
  readonly onToggleFollow: () => void
  readonly onToggleExpandedSeq: (seq: number) => void
  readonly onJumpSeq: (seq: number) => void
}

const INITIAL_FEED_RECT = { width: 480, height: 640 } as const
const ESTIMATED_POST_HEIGHT = 132
const VIRTUAL_OVERSCAN = 6

function toDomainQuickFilter(value: BoardQuickFilterToken): DomainBoardQuickFilter {
  if (value === '__all__') return { kind: 'all' }
  if (value === '__milestones__') return { kind: 'milestones' }
  if (value === '__checkpoint__') return { kind: 'checkpoint' }
  if (value === '__done__') return { kind: 'done' }
  return { kind: 'agent', agent: value.slice('agent:'.length) }
}

function formatTime(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

interface BoardPostRowProps {
  readonly item: AnnotatedBoardMessage
  readonly isHighlighted: boolean
  readonly expanded: boolean
  readonly knownSeqs: ReadonlySet<number>
  readonly jumpPrefix: string
  readonly showMoreLabel: string
  readonly showLessLabel: string
  readonly onJumpSeq: (seq: number) => void
  readonly onToggleExpandedSeq: (seq: number) => void
}

const BoardPostRow = memo(function BoardPostRow({
  item,
  isHighlighted,
  expanded,
  knownSeqs,
  jumpPrefix,
  showMoreLabel,
  showLessLabel,
  onJumpSeq,
  onToggleExpandedSeq,
}: BoardPostRowProps) {
  const { message: msg, statusTag, displayBody, collapsible, accent } = item
  return (
    <article
      data-seq={msg.seq}
      data-testid="swarm-board-post"
      data-highlighted={isHighlighted ? 'true' : undefined}
      className={css['postCard']}
    >
      <div className={css['postMeta']}>
        <span className={css['agentDot']} style={{ backgroundColor: accent }} aria-hidden="true" />
        <span className={css['postAuthor']}>{`@${msg.agent}`}</span>
        <span className={css['postSeq']}>{`#${String(msg.seq)}`}</span>
        {msg.channel !== 'main' ? (
          <span className={css['postChannel']}>{`#${msg.channel}`}</span>
        ) : null}
        {statusTag !== null ? <BoardStatusTag tag={statusTag} /> : null}
        <span className={css['postTime']}>{formatTime(msg.time)}</span>
      </div>
      <div className={css['postBody']} data-clamped={collapsible && !expanded ? 'true' : 'false'}>
        {renderBoardMarkdown(displayBody, {
          knownSeqs,
          jumpPrefix,
          onJumpSeq,
        })}
      </div>
      {collapsible ? (
        <button
          type="button"
          className={css['expandToggle']}
          aria-expanded={expanded}
          onClick={() => onToggleExpandedSeq(msg.seq)}
        >
          {expanded ? showLessLabel : showMoreLabel}
        </button>
      ) : null}
    </article>
  )
})

export function SwarmBoardFeed({
  annotatedMessages,
  totalMessageCount,
  channels,
  authors,
  knownSeqs,
  channelFilter,
  quickFilter,
  searchQuery,
  follow,
  highlightedSeq,
  expandedSeqs,
  initialScrollOffset,
  getInitialScrollOffset,
  t,
  onScrollOffsetChange,
  onChannelFilterChange,
  onQuickFilterChange,
  onSearchQueryChange,
  onToggleFollow,
  onToggleExpandedSeq,
  onJumpSeq,
}: SwarmBoardFeedProps) {
  const feedRef = useRef<HTMLDivElement | null>(null)
  const restoredOffsetRef = useRef(false)
  const deferredQuery = useDeferredValue(searchQuery)

  const filteredMessages = useMemo(
    () =>
      filterBoardMessages(annotatedMessages, {
        channel:
          channelFilter === '__all__'
            ? { kind: 'all' }
            : { kind: 'channel', channel: channelFilter },
        quick: toDomainQuickFilter(quickFilter),
        query: deferredQuery,
      }),
    [annotatedMessages, channelFilter, deferredQuery, quickFilter],
  )

  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: filteredMessages.length,
    getScrollElement: () => feedRef.current,
    getItemKey: (index) => filteredMessages[index]?.message.seq ?? index,
    estimateSize: () => ESTIMATED_POST_HEIGHT,
    initialRect: INITIAL_FEED_RECT,
    overscan: VIRTUAL_OVERSCAN,
    observeElementRect: (instance, cb) =>
      defaultObserveElementRect(instance, (rect) => {
        cb(rect.height > 0 ? rect : INITIAL_FEED_RECT)
      }),
    measureElement: (element) => {
      const rect = element.getBoundingClientRect()
      return rect.height > 0 ? rect.height : ESTIMATED_POST_HEIGHT
    },
    scrollToFn: (offset, scrollOptions, instance) => {
      const element = instance.scrollElement
      if (element === null) return
      if (typeof element.scrollTo === 'function') {
        defaultElementScroll(offset, scrollOptions, instance)
        return
      }
      element.scrollTop = offset + (scrollOptions.adjustments ?? 0)
    },
  })

  const measureRow = useCallback(
    (element: HTMLDivElement | null) => {
      if (element !== null) {
        virtualizer.measureElement(element)
      }
    },
    [virtualizer],
  )

  useEffect(() => {
    const feed = feedRef.current
    if (feed === null || filteredMessages.length === 0) return

    if (highlightedSeq !== null) {
      restoredOffsetRef.current = true
      const idx = filteredMessages.findIndex((item) => item.message.seq === highlightedSeq)
      if (idx >= 0) {
        virtualizer.scrollToIndex(idx, { align: 'center', behavior: 'auto' })
      }
      return
    }

    if (follow) {
      restoredOffsetRef.current = true
      virtualizer.scrollToIndex(filteredMessages.length - 1, { align: 'end', behavior: 'auto' })
      return
    }

    const resolvedOffset = getInitialScrollOffset?.() ?? initialScrollOffset ?? 0
    if (!restoredOffsetRef.current) {
      restoredOffsetRef.current = true
      if (resolvedOffset > 0) {
        feed.scrollTop = resolvedOffset
      }
    }
  }, [
    filteredMessages,
    follow,
    getInitialScrollOffset,
    highlightedSeq,
    initialScrollOffset,
    virtualizer,
  ])

  const jumpPrefix = t('board.jumpTo')
  const showMoreLabel = t('board.showMore')
  const showLessLabel = t('board.showLess')
  const virtualItems = virtualizer.getVirtualItems()
  const totalSize = virtualizer.getTotalSize()

  return (
    <>
      <div className={css['boardControls']}>
        <div className={css['toolbar']}>
          {channels.length > 1 ? (
            <select
              aria-label={t('board.channelLabel')}
              className={css['channelSelect']}
              value={channelFilter}
              onChange={(event) => onChannelFilterChange(event.target.value)}
            >
              <option value="__all__">{t('board.allChannels')}</option>
              {channels.map((ch) => (
                <option key={ch} value={ch}>
                  {`#${ch}`}
                </option>
              ))}
            </select>
          ) : null}

          <input
            type="search"
            aria-label={t('board.searchLabel')}
            placeholder={t('board.searchPlaceholder')}
            className={css['searchInput']}
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.target.value)}
          />

          <button
            type="button"
            aria-pressed={follow}
            className={css['followButton']}
            onClick={onToggleFollow}
          >
            <span className={css['followDot']} aria-hidden="true" />
            <span>{follow ? t('board.followOn') : t('board.followOff')}</span>
          </button>
        </div>

        {totalMessageCount > 0 ? (
          <div className={css['filterStrip']}>
            <button
              type="button"
              className={css['filterChip']}
              aria-pressed={quickFilter === '__all__'}
              onClick={() => onQuickFilterChange('__all__')}
            >
              {t('board.filterAll')}
            </button>
            <button
              type="button"
              className={css['filterChip']}
              aria-pressed={quickFilter === '__milestones__'}
              onClick={() =>
                onQuickFilterChange(quickFilter === '__milestones__' ? '__all__' : '__milestones__')
              }
            >
              {t('board.filterMilestones')}
            </button>
            <button
              type="button"
              className={css['filterChip']}
              aria-pressed={quickFilter === '__checkpoint__'}
              onClick={() =>
                onQuickFilterChange(quickFilter === '__checkpoint__' ? '__all__' : '__checkpoint__')
              }
            >
              {t('board.filterCheckpoint')}
            </button>
            <button
              type="button"
              className={css['filterChip']}
              aria-pressed={quickFilter === '__done__'}
              onClick={() =>
                onQuickFilterChange(quickFilter === '__done__' ? '__all__' : '__done__')
              }
            >
              {t('board.filterDone')}
            </button>
            {authors.map((author) => {
              const token: BoardQuickFilterToken = `agent:${author}`
              const isPressed = quickFilter.toLowerCase() === token.toLowerCase()
              return (
                <button
                  key={author}
                  type="button"
                  className={css['filterChip']}
                  aria-pressed={isPressed}
                  onClick={() => onQuickFilterChange(isPressed ? '__all__' : token)}
                >
                  {`@${author}`}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>

      {filteredMessages.length === 0 ? (
        <div className={css['emptyScroll']}>
          <div className={css['emptyBox']}>{t('board.empty')}</div>
        </div>
      ) : (
        <div
          ref={feedRef}
          data-testid="swarm-board-feed"
          className={css['feed']}
          onScroll={(event) => onScrollOffsetChange?.(event.currentTarget.scrollTop)}
        >
          <div className={css['virtualTrack']} style={{ height: `${String(totalSize)}px` }}>
            {virtualItems.map((virtualRow) => {
              const item = filteredMessages[virtualRow.index]
              if (item === undefined) return null
              const isHighlighted = highlightedSeq === item.message.seq
              const expanded = !item.collapsible || expandedSeqs.has(item.message.seq)
              return (
                <div
                  key={String(virtualRow.key)}
                  data-index={virtualRow.index}
                  ref={measureRow}
                  className={css['virtualRow']}
                  style={{ transform: `translateY(${String(virtualRow.start)}px)` }}
                >
                  <BoardPostRow
                    item={item}
                    isHighlighted={isHighlighted}
                    expanded={expanded}
                    knownSeqs={knownSeqs}
                    jumpPrefix={jumpPrefix}
                    showMoreLabel={showMoreLabel}
                    showLessLabel={showLessLabel}
                    onJumpSeq={onJumpSeq}
                    onToggleExpandedSeq={onToggleExpandedSeq}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}
    </>
  )
}
