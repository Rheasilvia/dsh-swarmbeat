import { memo } from 'react'
import { BoardStatusTag, renderBoardMarkdown } from '@client/components/BoardMarkdown'
import { MemberAvatar } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmBoardPostRow.module.css'
import type { AnnotatedBoardMessage } from './filter.ts'

export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export interface BoardPostRowProps {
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

export const BoardPostRow = memo(function BoardPostRow({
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
  const { message: msg, accent, displayRole, killed, statusTag, displayBody, collapsible } = item

  return (
    <article
      data-seq={msg.seq}
      data-testid="swarm-board-post"
      className={cx(primitives['col'], primitives['minW0'], css['postCard'])}
      data-highlighted={isHighlighted ? 'true' : undefined}
    >
      <div className={cx(primitives['rowWrap'], primitives['minW0'], css['postMeta'])}>
        {displayRole === null ? (
          <span
            className={primitives['dot']}
            style={{ backgroundColor: accent }}
            aria-hidden="true"
          />
        ) : (
          <MemberAvatar memberRole={displayRole} name={msg.agent} size={22} killed={killed} />
        )}
        <span className={cx(primitives['mono'], css['postAuthor'])}>{`@${msg.agent}`}</span>
        <span
          className={cx(primitives['mono'], primitives['tabular'], css['postSeq'])}
        >{`#${String(msg.seq)}`}</span>
        {msg.channel !== 'main' ? (
          <span className={cx(primitives['pill'], css['postChannel'])}>{`#${msg.channel}`}</span>
        ) : null}
        {statusTag !== null ? <BoardStatusTag tag={statusTag} /> : null}
        <time className={cx(primitives['tabular'], css['postTime'])} dateTime={msg.time}>
          {formatClock(msg.time)}
        </time>
      </div>
      <div
        className={cx(primitives['col'], primitives['minW0'], css['postBody'])}
        data-clamped={collapsible && !expanded ? 'true' : 'false'}
      >
        {renderBoardMarkdown(displayBody, {
          knownSeqs,
          jumpPrefix,
          onJumpSeq,
        })}
      </div>
      {collapsible ? (
        <button
          type="button"
          className={cx(primitives['inlineRow'], primitives['focusRing'], css['expandToggle'])}
          aria-expanded={expanded}
          onClick={() => onToggleExpandedSeq(msg.seq)}
        >
          {expanded ? showLessLabel : showMoreLabel}
        </button>
      ) : null}
    </article>
  )
})
