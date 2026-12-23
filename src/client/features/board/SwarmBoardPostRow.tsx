import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { memo, useState } from 'react'
import { BoardStatusTag, renderBoardMarkdown } from '@client/components/BoardMarkdown'
import { MemberAvatar } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { BoardDeliveryDrawer } from './BoardDeliveryDrawer.tsx'
import css from './SwarmBoardPostRow.module.css'
import type { AnnotatedBoardMessage } from './filter.ts'

export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export interface BoardPostRowProps {
  readonly item: AnnotatedBoardMessage
  readonly swarmId?: string
  readonly t?: Translate<SwarmLocaleKey>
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
  swarmId,
  t,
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
  const [deliveryOpen, setDeliveryOpen] = useState(false)
  const targetTokens = [
    ...(msg.all ? ['@all'] : []),
    ...msg.mentions.map((name) => `@${name}`),
    ...(msg.channel_mentions ?? []).map((ch) => `@#${ch}`),
  ]
  const canShowDelivery = swarmId !== undefined && t !== undefined && targetTokens.length > 0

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
        {targetTokens.length > 0 ? (
          <span className={cx(primitives['mono'], css['postTargets'])}>
            {`→ ${targetTokens.slice(0, 3).join(' ')}${targetTokens.length > 3 ? ` +${String(targetTokens.length - 3)}` : ''}`}
          </span>
        ) : null}
        <span
          className={cx(primitives['mono'], primitives['tabular'], css['postSeq'])}
        >{`#${String(msg.seq)}`}</span>
        {msg.channel !== 'main' ? (
          <span className={cx(primitives['pill'], css['postChannel'])}>{`#${msg.channel}`}</span>
        ) : null}
        {statusTag !== null ? <BoardStatusTag tag={statusTag} /> : null}
        {msg.targeting_incomplete === true && t !== undefined ? (
          <span className={cx(primitives['pill'], css['deliveryBadgeWarn'])}>
            {t('board.targetingIncomplete')}
          </span>
        ) : null}
        {canShowDelivery ? (
          <button
            type="button"
            aria-expanded={deliveryOpen}
            className={cx(primitives['pill'], primitives['focusRingInset'], css['deliveryToggle'])}
            onClick={() => setDeliveryOpen((prev) => !prev)}
          >
            {t('board.delivery.toggle')}
          </button>
        ) : null}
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
      {deliveryOpen && swarmId !== undefined && t !== undefined ? (
        <BoardDeliveryDrawer swarmId={swarmId} seq={msg.seq} t={t} />
      ) : null}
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
