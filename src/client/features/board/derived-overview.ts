import type { DecoratedBoardMessage, SwarmOverviewView, SwarmProjectionSnapshot } from '@shared'
import { extractLeadingBoardStatusTag } from '@client/domain/board-wake-parser'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayRole, resolveMemberDisplayState } from '@client/domain/member-display'
import { isEligibleWorkstreamOwner, workstreamIdForMember } from '@client/domain/workstream-owners'

export type SwarmWorkstreamState = SwarmOverviewView['workstreams'][number]['state']

type DerivedWorkstream = SwarmOverviewView['workstreams'][number]
type DerivedMilestone = SwarmOverviewView['milestones'][number]

export function workstreamStateLocaleKey(state: SwarmWorkstreamState): SwarmLocaleKey {
  switch (state) {
    case 'active':
      return 'workstream.active'
    case 'queued':
      return 'workstream.queued'
    case 'blocked':
      return 'workstream.blocked'
    case 'review':
      return 'workstream.review'
    case 'done':
      return 'workstream.done'
    case 'failed':
      return 'workstream.failed'
  }
}

function firstLinePreview(text: string, maxLen = 110): string {
  const line =
    text
      .split(/\r?\n/u)
      .map((entry) => entry.replace(/\s+/gu, ' ').trim())
      .find((entry) => entry.length > 0) ?? ''
  if (line.length <= maxLen) return line
  return `${line.slice(0, maxLen - 1).trimEnd()}…`
}

function balanceInlineMarkdown(text: string): string {
  const hasEllipsis = text.endsWith('…')
  let body = hasEllipsis ? text.slice(0, -1) : text
  let openBoldIdx: number | null = null
  let i = 0

  while (i < body.length) {
    if (body[i] === '`') {
      const closeIdx = body.indexOf('`', i + 1)
      if (closeIdx === -1) {
        const trailing = body.slice(i + 1)
        if (trailing.trim().length === 0) {
          body = `${body.slice(0, i)}${trailing}`.trimEnd()
        } else {
          body = `${body}\``
        }
        break
      }
      i = closeIdx + 1
      continue
    }

    if (body[i] === '*' && body[i + 1] === '*') {
      openBoldIdx = openBoldIdx === null ? i : null
      i += 2
      continue
    }

    i += 1
  }

  if (openBoldIdx !== null) {
    const trailing = body.slice(openBoldIdx + 2)
    if (trailing.trim().length === 0) {
      body = `${body.slice(0, openBoldIdx)}${trailing}`.trimEnd()
    } else if (trailing.endsWith('*') && !trailing.slice(0, -1).includes('*')) {
      body = `${body}*`
    } else if (trailing.includes('*')) {
      body = `${body.slice(0, openBoldIdx)}${trailing}`
    } else {
      body = `${body}**`
    }
  }

  return hasEllipsis ? `${body}…` : body
}

function workstreamLineForPost(text: string): string {
  const extracted = extractLeadingBoardStatusTag(text)
  const previewSource = extracted.body.trim().length > 0 ? extracted.body : text
  return balanceInlineMarkdown(firstLinePreview(previewSource, 140))
}

function workstreamStateForMember(
  member: SwarmProjectionSnapshot['members'][number],
  latestPostText: string | undefined,
): DerivedWorkstream['state'] {
  if (member.killed || member.finished) return 'done'
  if (member.paused || member.pauseState !== undefined) return 'blocked'
  if (member.state === 'working') return 'active'
  if (
    latestPostText !== undefined &&
    extractLeadingBoardStatusTag(latestPostText).statusTag === '[done]'
  ) {
    return 'done'
  }
  return 'queued'
}

const RECONCILE_DONE_WORKSTREAM_STATES = new Set<SwarmWorkstreamState>([
  'active',
  'queued',
  'review',
])

export function reconcileOverviewWithSnapshot(
  view: SwarmOverviewView,
  snapshot: SwarmProjectionSnapshot,
): SwarmOverviewView {
  if (!snapshot.finished) return view
  let changed = false
  const workstreams = view.workstreams.map((ws) => {
    if (!RECONCILE_DONE_WORKSTREAM_STATES.has(ws.state)) return ws
    changed = true
    return { ...ws, state: 'done' as const }
  })
  const needsPhaseUpdate =
    view.as_of_seq < snapshot.head && view.phase.label.toLowerCase() !== 'done'
  if (!changed && !needsPhaseUpdate) return view
  return {
    ...view,
    workstreams: changed ? workstreams : view.workstreams,
    phase: needsPhaseUpdate
      ? { label: 'Done', index: view.phase.total, total: view.phase.total }
      : view.phase,
  }
}

export function deriveOverviewFromBoard(
  snapshot: SwarmProjectionSnapshot,
  messages: readonly DecoratedBoardMessage[],
  headlineText: string,
  postsByAgent: ReadonlyMap<string, DecoratedBoardMessage>,
): SwarmOverviewView {
  const workstreams: DerivedWorkstream[] = snapshot.members
    .filter(isEligibleWorkstreamOwner)
    .map((member) => {
      const latestPost = postsByAgent.get(member.name.toLowerCase())
      const state = workstreamStateForMember(member, latestPost?.text)
      const line =
        latestPost !== undefined
          ? workstreamLineForPost(latestPost.text)
          : `${resolveMemberDisplayRole(member)} · ${resolveMemberDisplayState(member)}`
      return {
        id: workstreamIdForMember(member.name),
        state,
        owners: [member.name],
        short: {
          title: `@${member.name}`,
          line,
        },
        refs: [latestPost !== undefined ? `#${String(latestPost.seq)}` : `@${member.name}`],
      }
    })

  const milestones: DerivedMilestone[] = messages
    .filter((msg) => extractLeadingBoardStatusTag(msg.text).statusTag !== null)
    .map((msg) => ({
      id: `ms-${String(msg.seq)}`,
      title: `#${String(msg.seq)} @${msg.agent}: ${firstLinePreview(msg.text, 96)}`,
      seq: msg.seq,
      refs: [`#${String(msg.seq)}`],
    }))

  const nowMap: Record<string, string> = {}
  for (const member of snapshot.members) {
    const displayState = resolveMemberDisplayState(member)
    nowMap[member.name] =
      displayState === 'killed'
        ? 'Retired'
        : displayState === 'done'
          ? 'Done'
          : displayState === 'unconfirmed'
            ? 'Stop unconfirmed'
            : displayState === 'stopping'
              ? 'Stopping'
              : displayState === 'paused'
                ? 'Paused'
                : displayState === 'working'
                  ? 'Working'
                  : 'Waiting'
  }

  const latestMessage = messages[messages.length - 1] ?? snapshot.latest_post ?? null
  const updatedAt = latestMessage !== null ? latestMessage.time : new Date(0).toISOString()

  return {
    version: 1,
    as_of_seq: snapshot.head,
    updated_at: updatedAt,
    headline: headlineText,
    phase: {
      label: snapshot.finished ? 'Done' : snapshot.counts.working > 0 ? 'Running' : 'Waiting',
      index: snapshot.finished ? 2 : 1,
      total: 2,
    },
    goal: {
      title: snapshot.title || snapshot.swarmId,
      line:
        snapshot.latest_post !== undefined && snapshot.latest_post !== null
          ? `#${String(snapshot.latest_post.seq)} @${snapshot.latest_post.agent}: ${snapshot.latest_post.preview}`
          : headlineText,
    },
    running_summary: `${String(snapshot.counts.working)}/${String(snapshot.counts.live)} working · ${String(snapshot.counts.killed)} killed`,
    threads: [],
    workstreams,
    attention: [],
    milestones,
    risks: [],
    now: nowMap,
  }
}
