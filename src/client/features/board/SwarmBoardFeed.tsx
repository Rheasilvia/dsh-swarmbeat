import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  elementScroll as defaultElementScroll,
  observeElementRect as defaultObserveElementRect,
  useVirtualizer,
} from '@tanstack/react-virtual'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef } from 'react'
import type { TaskThread } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import { useBoardActions, useBoardState } from './BoardViewContext.tsx'
import { SwarmBoardControls } from './SwarmBoardControls.tsx'
import css from './SwarmBoardFeed.module.css'
import { BoardPostRow } from './SwarmBoardPostRow.tsx'
import { filterBoardMessages } from './filter.ts'

export interface SwarmBoardFeedProps {
  readonly t: Translate<SwarmLocaleKey>
  readonly initialScrollOffset?: number
  readonly threads?: readonly TaskThread[] | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

const INITIAL_FEED_RECT = { width: 480, height: 640 } as const
const ESTIMATED_POST_HEIGHT = 132
const VIRTUAL_OVERSCAN = 6

export function SwarmBoardFeed({
  t,
  initialScrollOffset,
  threads,
  fetchImpl,
}: SwarmBoardFeedProps) {
  const {
    snapshot,
    annotatedMessages,
    messages,
    channels,
    authors,
    knownSeqs,
    channelFilter,
    quickFilter,
    threadFilter,
    memberDirection,
    searchQuery,
    follow,
    highlightedSeq,
    expandedSeqs,
  } = useBoardState()
  const {
    setScrollOffset,
    setChannelFilter,
    toggleQuickFilter,
    setMemberDirection,
    setThreadFilter,
    setSearchQuery,
    toggleFollow,
    toggleExpandedSeq,
    jumpSeq,
    getInitialScrollOffset,
  } = useBoardActions()

  const feedRef = useRef<HTMLDivElement | null>(null)
  const restoredOffsetRef = useRef(false)
  const deferredQuery = useDeferredValue(searchQuery)

  const hasCheckpointPosts = useMemo(
    () => annotatedMessages.some((item) => item.statusTag === '[checkpoint]'),
    [annotatedMessages],
  )

  const rosterNames = useMemo(
    () => snapshot.members.map((member) => member.name),
    [snapshot.members],
  )

  const threadTitlesById = useMemo(
    () => new Map((threads ?? []).map((th) => [th.id, th.title])),
    [threads],
  )

  const filteredMessages = useMemo(
    () =>
      filterBoardMessages(annotatedMessages, {
        channel: channelFilter,
        quick: quickFilter,
        query: deferredQuery,
        threadId: threadFilter,
        memberDirection,
        rosterNames,
      }),
    [
      annotatedMessages,
      channelFilter,
      deferredQuery,
      memberDirection,
      quickFilter,
      rosterNames,
      threadFilter,
    ],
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

    const savedOffset = getInitialScrollOffset()
    const resolvedOffset = savedOffset > 0 ? savedOffset : (initialScrollOffset ?? 0)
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
      <SwarmBoardControls
        channels={channels}
        authors={authors}
        hasMessages={messages.length > 0}
        hasCheckpointPosts={hasCheckpointPosts}
        channelFilter={channelFilter}
        quickFilter={quickFilter}
        memberDirection={memberDirection}
        searchQuery={searchQuery}
        follow={follow}
        t={t}
        onChannelFilterChange={setChannelFilter}
        onSearchQueryChange={setSearchQuery}
        onToggleFollow={toggleFollow}
        onToggleQuickFilter={toggleQuickFilter}
        onMemberDirectionChange={setMemberDirection}
      />

      {threadFilter !== null ? (
        <div
          className={cx(primitives['row'], primitives['shrink0'], css['threadFocusBar'])}
          data-testid="swarm-board-thread-focus"
        >
          <span
            className={cx(primitives['ellipsis'], primitives['tabular'], css['threadFocusText'])}
          >
            {`${t('board.threadFocus')} · ${threadTitlesById.get(threadFilter) ?? threadFilter} (${String(filteredMessages.length)})`}
          </span>
          <button
            type="button"
            className={cx(
              primitives['pill'],
              primitives['shrink0'],
              primitives['focusRingInset'],
              css['exitThreadBtn'],
            )}
            onClick={() => setThreadFilter(null)}
          >
            {t('board.exitThread')}
          </button>
        </div>
      ) : null}

      {filteredMessages.length === 0 ? (
        <div className={cx(primitives['minW0'], css['emptyScroll'])}>
          <div className={primitives['emptyBox']}>{t('board.empty')}</div>
        </div>
      ) : (
        <div
          ref={feedRef}
          data-testid="swarm-board-feed"
          className={cx(primitives['minW0'], css['feed'])}
          onScroll={(event) => setScrollOffset(event.currentTarget.scrollTop)}
        >
          <div
            className={cx(primitives['minW0'], css['virtualTrack'])}
            style={{ height: `${String(totalSize)}px` }}
          >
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
                  className={cx(primitives['minW0'], css['virtualRow'])}
                  style={{ transform: `translateY(${String(virtualRow.start)}px)` }}
                >
                  <BoardPostRow
                    item={item}
                    swarmId={snapshot.swarmId}
                    t={t}
                    isHighlighted={isHighlighted}
                    expanded={expanded}
                    knownSeqs={knownSeqs}
                    jumpPrefix={jumpPrefix}
                    showMoreLabel={showMoreLabel}
                    showLessLabel={showLessLabel}
                    onJumpSeq={jumpSeq}
                    onToggleExpandedSeq={toggleExpandedSeq}
                    fetchImpl={fetchImpl}
                    threadTitle={
                      item.message.thread_id !== undefined
                        ? (threadTitlesById.get(item.message.thread_id) ?? item.message.thread_id)
                        : undefined
                    }
                    onFocusThread={setThreadFilter}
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
