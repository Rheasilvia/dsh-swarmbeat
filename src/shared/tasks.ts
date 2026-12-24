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

export const TaskWaitingSchema = z.object({
  reason: z.string().min(1),
  missing_input: z.string().optional(),
  provider_type: InputProviderTypeSchema.default('unknown'),
  provider_id: z.string().optional(),
  source_seq: z.number().int().positive().optional(),
})
export type TaskWaiting = z.infer<typeof TaskWaitingSchema>

export const TaskGoalSchema = z.object({
  title: z.string().trim().min(1),
  line: z.string().optional(),
  revision: z.number().int().min(1),
  updated_at: z.string(),
})
export type TaskGoal = z.infer<typeof TaskGoalSchema>

export const TaskThreadSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1),
  goal: z.string().optional(),
  revision: z.number().int().min(1),
  updated_at: z.string(),
})
export type TaskThread = z.infer<typeof TaskThreadSchema>

export const TaskEvidenceRefSchema = z.object({
  artifact_id: z.string().optional(),
  revision: z.number().int().positive().optional(),
  generation_id: z.string().optional(),
  content_sha256: z.string().optional(),
  file_identity: z.string().optional(),
  seq: z.number().int().positive().optional(),
  label: z.string().optional(),
})
export type TaskEvidenceRef = z.infer<typeof TaskEvidenceRefSchema>

export function isVerifiableEvidenceRef(ref: TaskEvidenceRef): boolean {
  return (
    (typeof ref.artifact_id === 'string' && ref.artifact_id.trim().length > 0) ||
    (typeof ref.seq === 'number' && Number.isSafeInteger(ref.seq) && ref.seq > 0)
  )
}

export const AssignRequestRecordSchema = z.object({
  actor: z.string().min(1),
  task_id: z.string().min(1),
  owner: z.string().min(1),
  brief_seq: z.number().int().positive().nullable(),
  task_revision: z.number().int().min(1),
  assignment_version: z.number().int().min(1),
  request_hash: z.string().min(1),
})
export type AssignRequestRecord = z.infer<typeof AssignRequestRecordSchema>

export const TaskSubmissionSchema = z.object({
  id: z.string().min(1),
  task_id: z.string().min(1),
  task_revision: z.number().int().min(1),
  assignment_version: z.number().int().min(1).optional(),
  acceptance: z.string().optional(),
  submitted_by: z.string().min(1),
  summary: z.string().optional(),
  evidence: z.array(TaskEvidenceRefSchema),
  created_at: z.string(),
  seq: z.number().int().positive().optional(),
})
export type TaskSubmission = z.infer<typeof TaskSubmissionSchema>

export const TaskVerdictSchema = z.object({
  id: z.string().min(1),
  task_id: z.string().min(1),
  submission_id: z.string().min(1),
  assignment_version: z.number().int().min(1),
  reviewer_id: z.string().min(1),
  decision: VerdictDecisionSchema,
  reason: z.string().trim().min(1),
  evidence: z.array(TaskEvidenceRefSchema),
  decided_at: z.string(),
  request_id: z.string().optional(),
})
export type TaskVerdict = z.infer<typeof TaskVerdictSchema>

export const TaskRecordSchema = z.object({
  id: z.string().min(1),
  thread_id: z.string().min(1),
  title: z.string().trim().min(1),
  acceptance: z.string().optional(),
  state: TaskStateSchema,
  owner: z.string().nullable(),
  review_policy: ReviewPolicySchema,
  reviewer_id: z.string().nullable(),
  assignment_version: z.number().int().min(1),
  revision: z.number().int().min(1),
  waiting: TaskWaitingSchema.nullable(),
  brief_seq: z.number().int().positive().nullable(),
  refs: z.array(z.number().int().positive()),
  progress: z
    .object({
      done: z.number().int().min(0),
      total: z.number().int().min(0),
    })
    .nullable(),
  active_submission_id: z.string().nullable(),
  accepted_submission_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
})
export type TaskRecord = z.infer<typeof TaskRecordSchema>

export const TaskBoardSnapshotSchema = z.object({
  swarmId: z.string(),
  version: z.number().int().min(0),
  eventHead: z.number().int().min(0),
  goal: TaskGoalSchema.nullable(),
  threads: z.array(TaskThreadSchema),
  tasks: z.array(TaskRecordSchema),
  submissions: z.array(TaskSubmissionSchema),
  verdicts: z.array(TaskVerdictSchema),
  assign_requests: z.record(z.string(), AssignRequestRecordSchema).optional(),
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
