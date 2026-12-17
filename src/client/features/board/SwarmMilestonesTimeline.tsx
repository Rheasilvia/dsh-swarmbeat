import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useMemo, useState } from 'react'
import type { MilestoneView, SwarmMemberView } from '@shared'
import { extractLeadingBoardStatusTag } from '@client/domain/board-wake-parser'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveBoardAuthorAppearance, type MemberDisplayRole } from '@client/domain/member-display'
import { BoardStatusTag, renderBoardMarkdown } from '@client/components/BoardMarkdown'
import { MemberAvatar } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import { formatClock } from './SwarmBoardPostRow.tsx'
import css from './SwarmMilestonesTimeline.module.css'
import type { AnnotatedBoardMessage } from './filter.ts'

export interface SwarmMilestonesTimelineProps {
  readonly milestones: readonly MilestoneView[]
  readonly annotatedMessages: readonly AnnotatedBoardMessage[]
  readonly members: readonly SwarmMemberView[]
  readonly knownSeqs: ReadonlySet<number>
  readonly onJumpSeq: (seq: number) => void
  readonly t: Translate<SwarmLocaleKey>
}

interface NormalizedMilestoneItem {
  readonly id: string
  readonly seq: number | null
  readonly agent: string | null
  readonly displayRole: MemberDisplayRole | null
  readonly killed: boolean
  readonly statusTag: '[done]' | '[checkpoint]' | null
  readonly markerStatus: 'done' | 'checkpoint' | 'default'
  readonly time: string | null
  readonly body: string
}

const DEFAULT_VISIBLE_COUNT = 5
const DERIVED_TITLE_PREFIX = /^#\d+\s+@\S+:\s*/u

function resolveMilestoneSeq(ms: MilestoneView): number | null {
  if (ms.seq !== undefined) return ms.seq
  for (const ref of ms.refs ?? []) {
    const match = /^#(\d+)$/u.exec(ref.trim())
    if (match?.[1] !== undefined) {
      return Number(match[1])
    }
  }
  return null
}

function resolveRefAgent(refs: readonly string[] | undefined): string | null {
  for (const ref of refs ?? []) {
    const trimmed = ref.trim()
    if (trimmed.startsWith('@') && !trimmed.startsWith('@#') && trimmed.length > 1) {
      return trimmed.slice(1)
    }
  }
  return null
}

function normalizeMilestone(
  ms: MilestoneView,
  annotatedBySeq: ReadonlyMap<number, AnnotatedBoardMessage>,
  membersByLowerName: ReadonlyMap<string, Pick<SwarmMemberView, 'name' | 'role' | 'killed'>>,
): NormalizedMilestoneItem {
  const seq = resolveMilestoneSeq(ms)
  const matched = seq !== null ? annotatedBySeq.get(seq) : undefined
  const agent = matched?.message.agent ?? resolveRefAgent(ms.refs)

  const appearance =
    matched !== undefined
      ? { displayRole: matched.displayRole, killed: matched.killed }
      : agent !== null
        ? agent.trim().toLowerCase() === 'system'
          ? { displayRole: null, killed: false }
          : resolveBoardAuthorAppearance(agent, membersByLowerName)
        : { displayRole: null, killed: false }

  const prefixMatch = DERIVED_TITLE_PREFIX.exec(ms.title)
  let statusTag: '[done]' | '[checkpoint]' | null
  let body: string

  if (prefixMatch !== null) {
    if (matched !== undefined) {
      statusTag = matched.statusTag
      body = matched.displayBody
    } else {
      const remainder = ms.title.slice(prefixMatch[0].length)
      const extracted = extractLeadingBoardStatusTag(remainder)
      statusTag = extracted.statusTag
      body = extracted.body.length > 0 ? extracted.body : remainder
    }
  } else {
    const extracted = extractLeadingBoardStatusTag(ms.title)
    statusTag = matched?.statusTag ?? extracted.statusTag
    body = extracted.statusTag !== null && extracted.body.length > 0 ? extracted.body : ms.title
  }

  return {
    id: ms.id,
    seq,
    agent,
    displayRole: appearance.displayRole,
    killed: appearance.killed,
    statusTag,
    markerStatus:
      statusTag === '[done]' ? 'done' : statusTag === '[checkpoint]' ? 'checkpoint' : 'default',
    time: matched?.message.time ?? null,
    body,
  }
}

export function SwarmMilestonesTimeline({
  milestones,
  annotatedMessages,
  members,
  knownSeqs,
  onJumpSeq,
  t,
}: SwarmMilestonesTimelineProps) {
  const [expanded, setExpanded] = useState(false)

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

  return (
    <section
      className={cx(primitives['col'], primitives['minW0'], css['section'])}
      aria-label={t('overview.milestones')}
    >
      <div className={cx(primitives['row'], primitives['minW0'], css['sectionHeader'])}>
        <h4 className={css['heading']}>
          {`${t('overview.milestones')} (${String(normalizedItems.length)})`}
        </h4>
        {hasOverflow ? (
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

      <ol className={cx(primitives['col'], primitives['minW0'], css['timelineList'])}>
        {visibleItems.map((item) => {
          const itemSeq = item.seq
          const canJump = itemSeq !== null && knownSeqs.has(itemSeq)
          return (
            <li
              key={item.id}
              className={cx(primitives['col'], primitives['minW0'], css['timelineItem'])}
            >
              <span
                className={css['timelineMarker']}
                data-status={item.markerStatus}
                aria-hidden="true"
              />
              <div className={cx(primitives['rowWrap'], primitives['minW0'], css['timelineMeta'])}>
                {itemSeq !== null ? (
                  canJump ? (
                    <button
                      type="button"
                      className={cx(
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
                    <span
                      className={cx(primitives['mono'], primitives['tabular'], css['seqLabel'])}
                    >
                      {`#${String(itemSeq)}`}
                    </span>
                  )
                ) : null}
                {item.agent !== null ? (
                  <span
                    className={cx(
                      primitives['inlineRow'],
                      primitives['minW0'],
                      css['timelineAuthorWrap'],
                    )}
                  >
                    {item.displayRole !== null ? (
                      <MemberAvatar
                        memberRole={item.displayRole}
                        name={item.agent}
                        size={16}
                        killed={item.killed}
                      />
                    ) : null}
                    <span
                      className={cx(primitives['mono'], css['timelineAuthor'])}
                    >{`@${item.agent}`}</span>
                  </span>
                ) : null}
                {item.statusTag !== null ? <BoardStatusTag tag={item.statusTag} /> : null}
                {item.time !== null ? (
                  <time
                    className={cx(primitives['tabular'], css['timelineTime'])}
                    dateTime={item.time}
                  >
                    {formatClock(item.time)}
                  </time>
                ) : null}
              </div>
              <div className={cx(primitives['minW0'], css['timelineBody'])}>
                {renderBoardMarkdown(item.body, {
                  knownSeqs,
                  jumpPrefix,
                  onJumpSeq,
                  asPhrasing: true,
                })}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
