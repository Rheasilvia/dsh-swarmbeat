import type { MilestoneView, SwarmMemberView } from '@shared'
import type { AnnotatedBoardMessage } from '@client/domain/board-message-format'
import { extractLeadingBoardStatusTag } from '@client/domain/board-wake-parser'
import { resolveBoardAuthorAppearance, type MemberDisplayRole } from '@client/domain/member-display'

export interface NormalizedMilestoneItem {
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

const MILESTONE_COLLAPSE_CHAR_THRESHOLD = 96
const DERIVED_TITLE_PREFIX = /^#\d+\s+@\S+:\s*/u
const FENCE_ONLY_LINE = /^(?:`{3,}|~{3,})/u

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

export function normalizeMilestone(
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

export function isDeterministicallyCollapsibleMilestone(body: string): boolean {
  return body.includes('\n') || body.length > MILESTONE_COLLAPSE_CHAR_THRESHOLD
}

export function extractMilestonePreviewLine(body: string): string {
  const lines = body.split(/\r?\n/u)
  const contentLine = lines.find(
    (line) => line.trim().length > 0 && !FENCE_ONLY_LINE.test(line.trim()),
  )
  if (contentLine !== undefined) return contentLine
  const nonEmptyLine = lines.find((line) => line.trim().length > 0)
  return nonEmptyLine ?? body
}
