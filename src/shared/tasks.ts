import { z } from 'zod'

export const TASK_STATES = ['todo', 'in_progress', 'waiting', 'review', 'done', 'blocked'] as const
export type TaskState = (typeof TASK_STATES)[number]

const TaskStateSchema: z.ZodEnum<{
  todo: 'todo'
  in_progress: 'in_progress'
  waiting: 'waiting'
  review: 'review'
  done: 'done'
  blocked: 'blocked'
}> = z.enum(TASK_STATES)

export const REVIEW_POLICIES = ['ordinary', 'independent'] as const
export type ReviewPolicy = (typeof REVIEW_POLICIES)[number]

const ReviewPolicySchema: z.ZodEnum<{
  ordinary: 'ordinary'
  independent: 'independent'
}> = z.enum(REVIEW_POLICIES)

export const INPUT_PROVIDER_TYPES = ['member', 'user', 'external', 'unknown'] as const
export type InputProviderType = (typeof INPUT_PROVIDER_TYPES)[number]

const InputProviderTypeSchema: z.ZodEnum<{
  member: 'member'
  user: 'user'
  external: 'external'
  unknown: 'unknown'
}> = z.enum(INPUT_PROVIDER_TYPES)

export const VERDICT_DECISIONS = ['accepted', 'returned'] as const
export type VerdictDecision = (typeof VERDICT_DECISIONS)[number]

const VerdictDecisionSchema: z.ZodEnum<{
  accepted: 'accepted'
  returned: 'returned'
}> = z.enum(VERDICT_DECISIONS)

export const TASK_OPS = [
  'set_goal',
  'create_thread',
  'update_thread',
  'create',
  'assign',
  'update',
  'move',
  'assign_reviewer',
  'reopen',
  'list',
  'get',
  'submit',
  'verdict',
] as const
export type TaskOp = (typeof TASK_OPS)[number]

const str = z.string()
const nonEmpty = str.min(1)
const trimmed = str.trim().min(1)
const optStr = str.optional()
const nullStr = str.nullable()
const posInt = z.number().int().positive()
const min1 = z.number().int().min(1)
const min0 = z.number().int().min(0)

export const TaskWaitingSchema = z.object({
  reason: nonEmpty,
  missing_input: optStr,
  provider_type: InputProviderTypeSchema.default('unknown'),
  provider_id: optStr,
  source_seq: posInt.optional(),
})
export type TaskWaiting = z.infer<typeof TaskWaitingSchema>

export const TaskGoalSchema = z.object({
  title: trimmed,
  line: optStr,
  revision: min1,
  updated_at: str,
})
export type TaskGoal = z.infer<typeof TaskGoalSchema>

export const TaskThreadSchema = z.object({
  id: nonEmpty,
  title: trimmed,
  goal: optStr,
  revision: min1,
  updated_at: str,
})
export type TaskThread = z.infer<typeof TaskThreadSchema>

export const TaskEvidenceRefSchema = z.object({
  artifact_id: optStr,
  revision: posInt.optional(),
  generation_id: optStr,
  content_sha256: optStr,
  file_identity: optStr,
  seq: posInt.optional(),
  label: optStr,
})
export type TaskEvidenceRef = z.infer<typeof TaskEvidenceRefSchema>

export function isVerifiableEvidenceRef(ref: TaskEvidenceRef): boolean {
  return (
    (typeof ref.artifact_id === 'string' && ref.artifact_id.trim().length > 0) ||
    (typeof ref.seq === 'number' && Number.isSafeInteger(ref.seq) && ref.seq > 0)
  )
}

export const AssignRequestRecordSchema = z.object({
  actor: nonEmpty,
  task_id: nonEmpty,
  owner: nonEmpty,
  brief_seq: posInt.nullable(),
  task_revision: min1,
  assignment_version: min1,
  request_hash: nonEmpty,
})
export type AssignRequestRecord = z.infer<typeof AssignRequestRecordSchema>

export const TaskSubmissionSchema = z.object({
  id: nonEmpty,
  task_id: nonEmpty,
  task_revision: min1,
  assignment_version: min1.optional(),
  acceptance: optStr,
  submitted_by: nonEmpty,
  summary: optStr,
  evidence: z.array(TaskEvidenceRefSchema),
  created_at: str,
  seq: posInt.optional(),
})
export type TaskSubmission = z.infer<typeof TaskSubmissionSchema>

export const TaskVerdictSchema = z.object({
  id: nonEmpty,
  task_id: nonEmpty,
  submission_id: nonEmpty,
  assignment_version: min1,
  reviewer_id: nonEmpty,
  decision: VerdictDecisionSchema,
  reason: trimmed,
  evidence: z.array(TaskEvidenceRefSchema),
  decided_at: str,
  request_id: optStr,
})
export type TaskVerdict = z.infer<typeof TaskVerdictSchema>

export const TaskRecordSchema = z.object({
  id: nonEmpty,
  thread_id: nonEmpty,
  title: trimmed,
  acceptance: optStr,
  state: TaskStateSchema,
  owner: nullStr,
  review_policy: ReviewPolicySchema,
  reviewer_id: nullStr,
  assignment_version: min1,
  revision: min1,
  waiting: TaskWaitingSchema.nullable(),
  brief_seq: posInt.nullable(),
  refs: z.array(posInt),
  progress: z.object({ done: min0, total: min0 }).nullable(),
  active_submission_id: nullStr,
  accepted_submission_id: nullStr,
  created_at: str,
  updated_at: str,
})
export type TaskRecord = z.infer<typeof TaskRecordSchema>

export const TaskBoardSnapshotSchema = z.object({
  swarmId: str,
  version: min0,
  eventHead: min0,
  goal: TaskGoalSchema.nullable(),
  threads: z.array(TaskThreadSchema),
  tasks: z.array(TaskRecordSchema),
  submissions: z.array(TaskSubmissionSchema),
  verdicts: z.array(TaskVerdictSchema),
  assign_requests: z.record(str, AssignRequestRecordSchema).optional(),
})
export type TaskBoardSnapshot = z.infer<typeof TaskBoardSnapshotSchema>

export const BOARD_EVENT_CUT_PHASES = ['pre_post', 'post_commit', 'between_posts'] as const
export type BoardEventCutPhase = (typeof BOARD_EVENT_CUT_PHASES)[number]

export interface BoardEventRecord {
  readonly event_seq: number
  readonly board_seq: number
  readonly cut_phase: BoardEventCutPhase
  readonly time: string
  readonly actor: string
  readonly type: string
  readonly object_id?: string
  readonly data: Readonly<Record<string, unknown>>
  readonly checkpoint?: Readonly<Record<string, unknown>>
}

export const ALLOWED_TASK_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = {
  todo: ['in_progress', 'waiting', 'blocked', 'review', 'done'],
  in_progress: ['todo', 'waiting', 'blocked', 'review', 'done'],
  waiting: ['todo', 'in_progress', 'blocked', 'review', 'done'],
  blocked: ['todo', 'in_progress', 'waiting', 'review', 'done'],
  review: ['in_progress', 'waiting', 'blocked', 'done'],
  done: ['in_progress', 'todo'],
}

export interface ThreadTaskSummary {
  readonly id: string
  readonly title: string
  readonly total: number
  readonly done: number
  readonly waiting: number
  readonly review: number
  readonly blocked: number
  readonly inProgress: number
  readonly todo: number
  readonly percentComplete: number | null
}

export interface TaskProgressSummary {
  readonly total: number
  readonly done: number
  readonly waiting: number
  readonly review: number
  readonly blocked: number
  readonly inProgress: number
  readonly todo: number
  readonly percentComplete: number | null
  readonly pendingTasks: readonly TaskRecord[]
  readonly doneTasks: readonly TaskRecord[]
  readonly threads: readonly ThreadTaskSummary[]
}

function roundPercent(done: number, total: number): number | null {
  if (total <= 0) return null
  return Math.round((done / total) * 1000) / 10
}

export function computeTaskProgressSummary(
  snapshot: TaskBoardSnapshot | null | undefined,
): TaskProgressSummary {
  const tasks = snapshot?.tasks ?? []
  const threads = snapshot?.threads ?? []
  let done = 0
  let waiting = 0
  let review = 0
  let blocked = 0
  let inProgress = 0
  let todo = 0
  const pendingTasks: TaskRecord[] = []
  const doneTasks: TaskRecord[] = []

  for (const task of tasks) {
    if (task.state === 'done') {
      done += 1
      doneTasks.push(task)
    } else {
      pendingTasks.push(task)
      if (task.state === 'waiting') waiting += 1
      else if (task.state === 'review') review += 1
      else if (task.state === 'blocked') blocked += 1
      else if (task.state === 'in_progress') inProgress += 1
      else todo += 1
    }
  }

  const threadSummaries: ThreadTaskSummary[] = threads.map((th) => {
    const bucket = tasks.filter((t) => t.thread_id === th.id)
    const thDone = bucket.filter((t) => t.state === 'done').length
    return {
      id: th.id,
      title: th.title,
      total: bucket.length,
      done: thDone,
      waiting: bucket.filter((t) => t.state === 'waiting').length,
      review: bucket.filter((t) => t.state === 'review').length,
      blocked: bucket.filter((t) => t.state === 'blocked').length,
      inProgress: bucket.filter((t) => t.state === 'in_progress').length,
      todo: bucket.filter((t) => t.state === 'todo').length,
      percentComplete: roundPercent(thDone, bucket.length),
    }
  })

  return {
    total: tasks.length,
    done,
    waiting,
    review,
    blocked,
    inProgress,
    todo,
    percentComplete: roundPercent(done, tasks.length),
    pendingTasks,
    doneTasks,
    threads: threadSummaries,
  }
}
