import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { MilestoneView, SwarmMemberView } from '@shared'
import { formatClock, type AnnotatedBoardMessage } from '@client/domain/board-message-format'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { BoardStatusTag, renderBoardMarkdown } from '@client/components/BoardMarkdown'
import { MemberAvatar } from '@client/components/MemberAvatar'
import { ChevronIcon } from '@client/components/SwarmIcons'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmMilestonesTimeline.module.css'
import {
  extractMilestonePreviewLine,
  isDeterministicallyCollapsibleMilestone,
  normalizeMilestone,
  type NormalizedMilestoneItem,
} from './milestone-timeline.ts'

export interface SwarmMilestonesTimelineProps {
  readonly milestones: readonly MilestoneView[]
  readonly annotatedMessages: readonly AnnotatedBoardMessage[]
  readonly members: readonly SwarmMemberView[]
  readonly knownSeqs: ReadonlySet<number>
  readonly collapsed: boolean
  readonly expandedIds: ReadonlySet<string>
  readonly onToggleSection: () => void
  readonly onToggleExpanded: (id: string) => void
  readonly onJumpSeq: (seq: number) => void
  readonly t: Translate<SwarmLocaleKey>
}

const DEFAULT_VISIBLE_COUNT = 5

interface MilestoneTimelineItemProps {
  readonly item: NormalizedMilestoneItem
  readonly bodyId: string
  readonly knownSeqs: ReadonlySet<number>
  readonly jumpPrefix: string
  readonly isCollapsible: boolean
  readonly isExpanded: boolean
  readonly expandLabel: string
  readonly collapseLabel: string
  readonly onJumpSeq: (seq: number) => void
  readonly onToggleExpanded: (id: string) => void
  readonly onMeasureOverflow: (id: string, el: HTMLElement) => void
}

function MilestoneTimelineItem({
  item,
  bodyId,
  knownSeqs,
  jumpPrefix,
  isCollapsible,
  isExpanded,
  expandLabel,
  collapseLabel,
  onJumpSeq,
  onToggleExpanded,
  onMeasureOverflow,
}: MilestoneTimelineItemProps) {
  const previewElRef = useRef<HTMLElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)

  useEffect(
    () => () => {
      observerRef.current?.disconnect()
      observerRef.current = null
      previewElRef.current = null
    },
    [],
  )

  const attachPreviewRef = useCallback(
    (el: HTMLElement | null): void => {
      if (previewElRef.current === el) return
      observerRef.current?.disconnect()
      observerRef.current = null
      previewElRef.current = el
      if (el === null) return
      onMeasureOverflow(item.id, el)
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(() => {
          onMeasureOverflow(item.id, el)
        })
        observer.observe(el)
        observerRef.current = observer
      }
    },
    [item.id, onMeasureOverflow],
  )

  const itemSeq = item.seq
  const canJump = itemSeq !== null && knownSeqs.has(itemSeq)
  const showMetaEnd = item.time !== null || isCollapsible

  return (
    <li className={cx(primitives['col'], primitives['minW0'], css['timelineItem'])}>
      <span className={css['timelineMarker']} data-status={item.markerStatus} aria-hidden="true" />
      <div className={cx(primitives['rowWrap'], primitives['minW0'], css['timelineMeta'])}>
        {itemSeq !== null ? (
          canJump ? (
            <button
              type="button"
              className={cx(
                primitives['inlineRow'],
                primitives['mono'],
                primitives['tabular'],
                primitives['focusRing'],
                css['seqJumpBtn'],
              )}
              aria-label={`${jumpPrefix} #${String(itemSeq)}`}
              onClick={() => onJumpSeq(itemSeq)}
            >
              {`#${String(itemSeq)}`}
            </button>
          ) : (
            <span className={cx(primitives['mono'], primitives['tabular'], css['seqLabel'])}>
              {`#${String(itemSeq)}`}
            </span>
          )
        ) : null}
        {item.agent !== null ? (
          <span
            className={cx(primitives['inlineRow'], primitives['minW0'], css['timelineAuthorWrap'])}
          >
            {item.displayRole !== null ? (
              <MemberAvatar
                memberRole={item.displayRole}
                name={item.agent}
                size={22}
                killed={item.killed}
              />
            ) : null}
            <span className={cx(primitives['mono'], css['timelineAuthor'])}>
              {`@${item.agent}`}
            </span>
          </span>
        ) : null}
        {item.statusTag !== null ? <BoardStatusTag tag={item.statusTag} /> : null}
        {showMetaEnd ? (
          <span className={cx(primitives['inlineRow'], css['timelineMetaEnd'])}>
            {item.time !== null ? (
              <time className={cx(primitives['tabular'], css['timelineTime'])} dateTime={item.time}>
                {formatClock(item.time)}
              </time>
            ) : null}
            {isCollapsible ? (
              <button
                type="button"
                className={cx(
                  primitives['inlineRow'],
                  primitives['focusRingTight'],
                  css['itemToggleBtn'],
                )}
                aria-expanded={isExpanded}
                aria-controls={bodyId}
                aria-label={isExpanded ? collapseLabel : expandLabel}
                onClick={() => onToggleExpanded(item.id)}
              >
                <ChevronIcon open={isExpanded} direction="down" />
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      {isCollapsible && !isExpanded ? (
        <button
          id={bodyId}
          type="button"
          className={cx(primitives['minW0'], primitives['focusRingTight'], css['previewButton'])}
          aria-expanded={false}
          onClick={() => onToggleExpanded(item.id)}
        >
          <span ref={attachPreviewRef} className={css['collapsedPreviewText']}>
            {renderBoardMarkdown(extractMilestonePreviewLine(item.body), { asPhrasing: true })}
          </span>
        </button>
      ) : (
        <div
          ref={isCollapsible ? undefined : attachPreviewRef}
          id={isCollapsible ? bodyId : undefined}
          data-clamped={isCollapsible ? undefined : 'true'}
          className={cx(primitives['minW0'], css['timelineBody'])}
        >
          {renderBoardMarkdown(item.body, {
            knownSeqs,
            jumpPrefix,
            onJumpSeq,
            asPhrasing: true,
          })}
        </div>
      )}
    </li>
  )
}

export function SwarmMilestonesTimeline({
  milestones,
  annotatedMessages,
  members,
  knownSeqs,
  collapsed: milestonesSectionCollapsed,
  expandedIds: expandedMilestoneIds,
  onToggleSection: toggleMilestonesSection,
  onToggleExpanded: toggleExpandedMilestone,
  onJumpSeq,
  t,
}: SwarmMilestonesTimelineProps) {
  const [expanded, setExpanded] = useState(false)
  const [overflowingIds, setOverflowingIds] = useState<ReadonlySet<string>>(() => new Set())
  const timelineId = useId()
  const listId = `${timelineId}-list`

  const measureOverflow = useCallback((id: string, el: HTMLElement): void => {
    const overflows = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1
    setOverflowingIds((prev) => {
      const has = prev.has(id)
      if (has === overflows) return prev
      const next = new Set(prev)
      if (overflows) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const normalizedItems = useMemo(() => {
    const annotatedBySeq = new Map<number, AnnotatedBoardMessage>()
    for (const item of annotatedMessages) {
      annotatedBySeq.set(item.message.seq, item)
    }
    const membersByLowerName = new Map<string, Pick<SwarmMemberView, 'name' | 'role' | 'killed'>>()
    for (const member of members) {
      membersByLowerName.set(member.name.toLowerCase(), member)
    }
    return milestones.map((ms) => normalizeMilestone(ms, annotatedBySeq, membersByLowerName))
  }, [annotatedMessages, members, milestones])

  if (normalizedItems.length === 0) return null

  const hasOverflow = normalizedItems.length > DEFAULT_VISIBLE_COUNT
  const visibleItems =
    hasOverflow && !expanded ? normalizedItems.slice(-DEFAULT_VISIBLE_COUNT) : normalizedItems
  const jumpPrefix = t('board.jumpTo')
  const expandLabel = t('overview.milestoneExpandItem')
  const collapseLabel = t('overview.milestoneCollapseItem')

  return (
    <section
      className={cx(primitives['col'], primitives['minW0'], css['section'])}
      aria-label={t('overview.milestones')}
    >
      <div className={cx(primitives['row'], primitives['minW0'], css['sectionHeader'])}>
        <div className={cx(primitives['row'], primitives['minW0'], css['sectionHeadingGroup'])}>
          <button
            type="button"
            className={cx(
              primitives['inlineRow'],
              primitives['focusRingTight'],
              css['sectionToggle'],
            )}
            aria-expanded={!milestonesSectionCollapsed}
            aria-controls={!milestonesSectionCollapsed ? listId : undefined}
            aria-label={
              milestonesSectionCollapsed
                ? t('overview.milestonesExpandSection')
                : t('overview.milestonesCollapseSection')
            }
            onClick={toggleMilestonesSection}
          >
            <ChevronIcon open={!milestonesSectionCollapsed} direction="right" />
          </button>
          <h4 className={css['heading']}>
            {`${t('overview.milestones')} (${String(normalizedItems.length)})`}
          </h4>
        </div>
        {hasOverflow && !milestonesSectionCollapsed ? (
          <button
            type="button"
            className={cx(
              primitives['pill'],
              primitives['tabular'],
              primitives['focusRing'],
              css['toggleButton'],
            )}
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded
              ? t('overview.milestonesShowFewer')
              : `${t('overview.milestonesShowAll')} (${String(normalizedItems.length)})`}
          </button>
        ) : null}
      </div>

      {!milestonesSectionCollapsed ? (
        <ol id={listId} className={cx(primitives['col'], primitives['minW0'], css['timelineList'])}>
          {visibleItems.map((item, index) => {
            const isCollapsible =
              isDeterministicallyCollapsibleMilestone(item.body) || overflowingIds.has(item.id)
            return (
              <MilestoneTimelineItem
                key={item.id}
                item={item}
                bodyId={`${timelineId}-item-${String(index)}`}
                knownSeqs={knownSeqs}
                jumpPrefix={jumpPrefix}
                isCollapsible={isCollapsible}
                isExpanded={isCollapsible && expandedMilestoneIds.has(item.id)}
                expandLabel={expandLabel}
                collapseLabel={collapseLabel}
                onJumpSeq={onJumpSeq}
                onToggleExpanded={toggleExpandedMilestone}
                onMeasureOverflow={measureOverflow}
              />
            )
          })}
        </ol>
      ) : null}
    </section>
  )
}
