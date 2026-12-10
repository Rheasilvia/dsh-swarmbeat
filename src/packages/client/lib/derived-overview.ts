import type {
  DecoratedBoardMessage,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
} from '../../protocol/index.ts'

type DerivedWorkstream = SwarmOverviewView['workstreams'][number]
type DerivedMilestone = SwarmOverviewView['milestones'][number]

function firstLinePreview(text: string, maxLen = 110): string {
  const line =
    text
      .split(/\r?\n/u)
      .map((entry) => entry.replace(/\s+/gu, ' ').trim())
      .find((entry) => entry.length > 0) ?? ''
  if (line.length <= maxLen) return line
  return `${line.slice(0, maxLen - 1)}…`
}

function workstreamStateForMember(
  member: SwarmProjectionSnapshot['members'][number],
  latestPostText: string | undefined,
): DerivedWorkstream['state'] {
  if (member.killed || member.finished) return 'done'
  if (latestPostText !== undefined && /\[done\]/u.test(latestPostText)) return 'done'
  if (member.paused) return 'blocked'
  if (member.state === 'working') return 'active'
  return 'queued'
}

export function deriveOverviewFromBoard(
  snapshot: SwarmProjectionSnapshot,
  messages: readonly DecoratedBoardMessage[],
  headlineText: string,
): SwarmOverviewView {
  const postsByAgent = new Map<string, DecoratedBoardMessage>()
  for (const msg of messages) {
    postsByAgent.set(msg.agent.toLowerCase(), msg)
  }

  const workstreams: DerivedWorkstream[] = snapshot.members
    .filter((member) => member.role !== 'coordinator' && member.role !== 'narrator')
    .map((member) => {
      const latestPost = postsByAgent.get(member.name.toLowerCase())
      const state = workstreamStateForMember(member, latestPost?.text)
      const safeId = member.name.replace(/[^a-z0-9-]/gu, '-') || 'member'
      const line =
        latestPost !== undefined
          ? `#${String(latestPost.seq)} · ${firstLinePreview(latestPost.text, 96)}`
          : `${member.role} · ${member.state}`
      return {
        id: `ws-${safeId}`,
        state,
        short: {
          title: `@${member.name}`,
          line,
        },
        refs: [latestPost !== undefined ? `#${String(latestPost.seq)}` : `@${member.name}`],
      }
    })

  const milestones: DerivedMilestone[] = messages
    .filter((msg) => /\[(?:done|checkpoint)\]/u.test(msg.text))
    .slice(-8)
    .map((msg) => ({
      id: `ms-${String(msg.seq)}`,
      title: `#${String(msg.seq)} @${msg.agent}: ${firstLinePreview(msg.text, 96)}`,
      seq: msg.seq,
      refs: [`#${String(msg.seq)}`],
    }))

  const nowMap: Record<string, string> = {}
  for (const member of snapshot.members) {
    nowMap[member.name] = member.killed
      ? 'Retired'
      : member.finished
        ? 'Done'
        : member.state === 'working'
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
    running_summary: `${String(snapshot.counts.working)}/${String(snapshot.counts.live)} working · ${String(snapshot.counts.killed)} killed · #${String(snapshot.head)}`,
    threads: [],
    workstreams,
    attention: [],
    milestones,
    risks: [],
    now: nowMap,
  }
}
