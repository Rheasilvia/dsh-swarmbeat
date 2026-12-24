import type {
  BoardEventRecord,
  TaskGoal,
  TaskRecord,
  TaskSubmission,
  TaskThread,
  TaskVerdict,
} from './tasks.ts'
import type { SwarmMemberDuty, SwarmMemberRole, SwarmPublicRole } from './types.ts'

export interface ReplayedMemberSummary {
  readonly name: string
  readonly role: SwarmMemberRole
  readonly duty?: SwarmMemberDuty | undefined
  readonly public_role?: SwarmPublicRole | undefined
  readonly killed: boolean
  readonly retired?: boolean | undefined
  readonly retired_at?: string | undefined
  readonly retired_seq?: number | undefined
}

export interface ReconstructBoardCutOptions {
  readonly targetBoardSeq: number
  readonly includeBetweenPosts?: boolean | undefined
  readonly maxEventSeq?: number | undefined
  readonly sourceIncomplete?: boolean | undefined
}

export interface ReconstructedBoardCut {
  readonly targetBoardSeq: number
  readonly includeBetweenPosts: boolean
  readonly eventSeq: number
  readonly goal: TaskGoal | null
  readonly threads: readonly TaskThread[]
  readonly tasks: readonly TaskRecord[]
  readonly submissions: readonly TaskSubmission[]
  readonly verdicts: readonly TaskVerdict[]
  readonly members: readonly ReplayedMemberSummary[]
  readonly finished: boolean
  readonly historyIncomplete: boolean
  readonly missingFields: readonly string[]
}

function isIncludedInCut(event: BoardEventRecord, opts: ReconstructBoardCutOptions): boolean {
  if (opts.maxEventSeq !== undefined && event.event_seq > opts.maxEventSeq) return false
  if (event.board_seq < opts.targetBoardSeq) return true
  if (event.board_seq > opts.targetBoardSeq) return false
  return opts.includeBetweenPosts === true ? true : event.cut_phase !== 'between_posts'
}

function upsertById<T extends { readonly id: string }>(map: Map<string, T>, raw: unknown): void {
  if (typeof raw !== 'object' || raw === null || !('id' in raw)) return
  const rec = raw as T
  if (typeof rec.id === 'string') map.set(rec.id, rec)
}

function seedFromCheckpoint(
  cp: Readonly<Record<string, unknown>>,
  state: {
    goal: TaskGoal | null
    threads: Map<string, TaskThread>
    tasks: Map<string, TaskRecord>
    submissions: Map<string, TaskSubmission>
    verdicts: Map<string, TaskVerdict>
    members: Map<string, ReplayedMemberSummary>
    finished: boolean
  },
  missingFields: string[],
): boolean {
  let incomplete = false
  if ('goal' in cp) state.goal = (cp['goal'] as TaskGoal | null) ?? null
  if (Array.isArray(cp['threads'])) {
    state.threads.clear()
    for (const item of cp['threads']) upsertById(state.threads, item)
  }
  if (Array.isArray(cp['tasks'])) {
    state.tasks.clear()
    for (const item of cp['tasks']) upsertById(state.tasks, item)
  }
  const needsReviewRecords = [...state.tasks.values()].some(
    (task) =>
      task.active_submission_id !== null ||
      task.accepted_submission_id !== null ||
      task.review_policy === 'independent',
  )
  if (Array.isArray(cp['submissions'])) {
    state.submissions.clear()
    for (const item of cp['submissions']) upsertById(state.submissions, item)
  } else if (needsReviewRecords) {
    incomplete = true
    missingFields.push('submissions')
  }
  if (Array.isArray(cp['verdicts'])) {
    state.verdicts.clear()
    for (const item of cp['verdicts']) upsertById(state.verdicts, item)
  } else if (needsReviewRecords) {
    incomplete = true
    missingFields.push('verdicts')
  }
  if (
    typeof cp['members'] === 'object' &&
    cp['members'] !== null &&
    !Array.isArray(cp['members'])
  ) {
    state.members.clear()
    for (const entry of Object.values(cp['members'] as Record<string, unknown>)) {
      if (typeof entry === 'object' && entry !== null && 'name' in entry) {
        const m = entry as ReplayedMemberSummary
        state.members.set(m.name.toLowerCase(), m)
      }
    }
  } else {
    incomplete = true
    missingFields.push('members')
  }
  if (typeof cp['finished'] === 'boolean') state.finished = cp['finished']
  return incomplete
}

export function reconstructBoardCut(
  events: readonly BoardEventRecord[],
  options: ReconstructBoardCutOptions,
): ReconstructedBoardCut {
  const includeBetweenPosts = options.includeBetweenPosts === true
  const sorted = [...events]
    .filter((event) => isIncludedInCut(event, options))
    .sort((a, b) => a.event_seq - b.event_seq)

  const missingFields: string[] = []
  let historyIncomplete = options.sourceIncomplete === true

  if (sorted.length === 0) {
    if (options.targetBoardSeq > 0) {
      historyIncomplete = true
      missingFields.push('events', 'tasks', 'members')
    }
    return {
      targetBoardSeq: options.targetBoardSeq,
      includeBetweenPosts,
      eventSeq: 0,
      goal: null,
      threads: [],
      tasks: [],
      submissions: [],
      verdicts: [],
      members: [],
      finished: false,
      historyIncomplete,
      missingFields,
    }
  }

  let startIndex = 0
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    if (sorted[i]!.checkpoint !== undefined) {
      startIndex = i
      break
    }
  }

  const startEvent = sorted[startIndex]!
  const state = {
    goal: null as TaskGoal | null,
    threads: new Map<string, TaskThread>(),
    tasks: new Map<string, TaskRecord>(),
    submissions: new Map<string, TaskSubmission>(),
    verdicts: new Map<string, TaskVerdict>(),
    members: new Map<string, ReplayedMemberSummary>(),
    finished: false,
  }

  if (startEvent.checkpoint !== undefined) {
    if (seedFromCheckpoint(startEvent.checkpoint, state, missingFields)) {
      historyIncomplete = true
    }
    startIndex += 1
  } else if (startEvent.event_seq > 1) {
    historyIncomplete = true
    missingFields.push('checkpoint')
  }

  for (let i = startIndex; i < sorted.length; i += 1) {
    const ev = sorted[i]!
    const d = ev.data
    switch (ev.type) {
      case 'goal_updated':
        state.goal = (d['goal'] as TaskGoal | null) ?? state.goal
        break
      case 'thread_created':
      case 'thread_updated':
        upsertById(state.threads, d['thread'])
        break
      case 'task_created':
      case 'task_updated':
      case 'task_assigned':
      case 'task_reviewer_assigned':
      case 'task_moved':
      case 'task_reopened':
      case 'task_acceptance_invalidated':
        upsertById(state.tasks, d['task'])
        break
      case 'task_submitted':
        upsertById(state.submissions, d['submission'])
        upsertById(state.tasks, d['task'])
        break
      case 'task_verdict':
        upsertById(state.verdicts, d['verdict'])
        upsertById(state.tasks, d['task'])
        break
      case 'member_added': {
        const m = d['member'] as ReplayedMemberSummary | undefined
        if (m !== undefined && typeof m.name === 'string') {
          state.members.set(m.name.toLowerCase(), m)
        }
        break
      }
      case 'member_killed': {
        const key =
          typeof d['name'] === 'string' ? d['name'].toLowerCase() : ev.object_id?.toLowerCase()
        const existing = key !== undefined ? state.members.get(key) : undefined
        if (existing !== undefined) {
          state.members.set(existing.name.toLowerCase(), { ...existing, killed: true })
        }
        break
      }
      case 'member_retired': {
        const key =
          typeof d['name'] === 'string' ? d['name'].toLowerCase() : ev.object_id?.toLowerCase()
        const existing = key !== undefined ? state.members.get(key) : undefined
        if (existing !== undefined) {
          state.members.set(existing.name.toLowerCase(), {
            ...existing,
            retired: true,
            ...(typeof d['retired_at'] === 'string' ? { retired_at: d['retired_at'] } : {}),
            ...(typeof d['retired_seq'] === 'number' ? { retired_seq: d['retired_seq'] } : {}),
          })
        }
        break
      }
      case 'swarm_finished':
        state.finished = true
        break
      case 'swarm_reopened':
        state.finished = false
        break
      default:
        break
    }
  }

  return {
    targetBoardSeq: options.targetBoardSeq,
    includeBetweenPosts,
    eventSeq: sorted[sorted.length - 1]!.event_seq,
    goal: state.goal,
    threads: [...state.threads.values()],
    tasks: [...state.tasks.values()],
    submissions: [...state.submissions.values()],
    verdicts: [...state.verdicts.values()],
    members: [...state.members.values()],
    finished: state.finished,
    historyIncomplete,
    missingFields,
  }
}
