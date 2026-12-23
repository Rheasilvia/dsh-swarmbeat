import { z } from 'zod'
import {
  SWARM_ACTION_NAMES,
  SWARM_ADDABLE_ROLES,
  SWARM_CHANNEL_OPS,
  SWARM_POST_KINDS,
  SWARM_WORKSPACE_MODES,
  type SwarmChannelOp,
} from '@shared'

const optionalNonEmptyString = z.preprocess((value) => {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}, z.string().optional())

export const PostMessageArgsSchema = z.object({
  text: z.string(),
  channel: z.preprocess(
    (value) => (typeof value === 'string' && value.length === 0 ? null : value),
    z.string().nullable().optional(),
  ),
  suggest_prompt: z.string().nullable().optional(),
  request_id: optionalNonEmptyString,
  kind: z.enum(SWARM_POST_KINDS).optional(),
  task_id: optionalNonEmptyString,
  thread_id: optionalNonEmptyString,
})

export const ReadBoardArgsSchema = z.object({
  status: z.boolean().optional(),
  since: z.number().nullable().optional(),
  limit: z.number().nullable().optional(),
  seqs: z.array(z.coerce.number()).nullable().optional(),
  channel: z.preprocess(
    (value) => (typeof value === 'string' && value.length === 0 ? null : value),
    z.string().nullable().optional(),
  ),
  member: optionalNonEmptyString,
  direction: z.enum(['authored', 'addressed', 'either']).optional(),
  kind: z.enum(SWARM_POST_KINDS).optional(),
  task_id: optionalNonEmptyString,
  thread_id: optionalNonEmptyString,
  query: optionalNonEmptyString,
  include_delivery: z.boolean().optional(),
})

export const SwarmWaitArgsSchema = z.object({
  since: z
    .number({ error: 'swarm_wait requires since: the highest board sequence number you have read' })
    .finite()
    .nonnegative('swarm_wait requires since: the highest board sequence number you have read'),
  mentions_only: z.boolean().optional(),
  suggest_prompt: z.string().nullable().optional(),
})

export const StageArtifactArgsSchema = z
  .object({
    path: optionalNonEmptyString,
    url: optionalNonEmptyString,
    title: optionalNonEmptyString,
  })
  .superRefine((value, ctx) => {
    const hasPath = value.path !== undefined
    const hasUrl = value.url !== undefined
    if (hasPath === hasUrl) {
      ctx.addIssue({
        code: 'custom',
        message: 'stage_artifact requires exactly one of path or url',
      })
    }
  })

export type StageArtifactArgs = z.infer<typeof StageArtifactArgsSchema>

export const SwarmActionNameSchema = z.enum(SWARM_ACTION_NAMES)

export const SwarmActionEnvelopeSchema = z.object({
  action: z.string(),
})

export const SwarmTitleArgsSchema = z.object({
  title: z.string(),
})

export const SwarmStatusArgsSchema = z.object({})

export const SwarmModelsArgsSchema = z.object({})

const optionalPositiveInt = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.number().int().positive().optional(),
)

const taskSliceSchema = z.preprocess(
  (value) => (value === null || value === undefined ? '' : value),
  z.coerce.string(),
)

const optionalTaskList = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.array(taskSliceSchema).optional(),
)

export function validateBatchAddArgs(
  n: number | undefined,
  tasks: readonly string[] | undefined,
): string | null {
  if (tasks !== undefined) {
    for (let index = 0; index < tasks.length; index += 1) {
      const slice = tasks[index]
      if (slice === undefined || slice.trim().length === 0) {
        return `tasks[${String(index)}] is empty: every worker needs an assignment`
      }
    }
    if (n !== undefined && n !== tasks.length) {
      return `n (${String(n)}) must match len(tasks) (${String(tasks.length)}), or omit n`
    }
  }
  return null
}

export const SwarmAddArgsSchema = z
  .object({
    name: z.string(),
    brief: z.string(),
    role: z.enum(SWARM_ADDABLE_ROLES).optional(),
    n: optionalPositiveInt,
    tasks: optionalTaskList,
    workspace: z.preprocess(
      (value) => (value === undefined || value === null || value === '' ? undefined : value),
      z.enum(SWARM_WORKSPACE_MODES).optional(),
    ),
    fork: z.string().optional(),
    model: z.string().optional(),
    channels: z.array(z.coerce.string()).optional(),
  })
  .superRefine((value, ctx) => {
    const error = validateBatchAddArgs(value.n, value.tasks)
    if (error !== null) {
      ctx.addIssue({
        code: 'custom',
        message: error,
      })
    }
  })

export type SwarmAddArgs = z.infer<typeof SwarmAddArgsSchema>

export const SwarmKillArgsSchema = z.object({
  name: z.string(),
})

export type SwarmKillArgs = z.infer<typeof SwarmKillArgsSchema>

export const SwarmModelArgsSchema = z.object({
  name: z.preprocess(
    (value) =>
      value === null || (typeof value === 'string' && value.trim().length === 0)
        ? undefined
        : value,
    z.string().optional(),
  ),
  model: optionalNonEmptyString,
})

export type SwarmModelArgs = z.infer<typeof SwarmModelArgsSchema>

export const SwarmChannelOpSchema = z.enum(SWARM_CHANNEL_OPS)

const CHANNEL_OP_SCHEMAS = {
  create: z.object({
    op: z.literal('create'),
    channel: z.string(),
    topic: z.string().optional().default(''),
  }),
  archive: z.object({
    op: z.literal('archive'),
    channel: z.string(),
  }),
  subscribe: z.object({
    op: z.literal('subscribe'),
    channel: z.string(),
    name: optionalNonEmptyString,
  }),
  unsubscribe: z.object({
    op: z.literal('unsubscribe'),
    channel: z.string(),
    name: optionalNonEmptyString,
  }),
  list: z.object({ op: z.literal('list') }),
} as const satisfies { readonly [K in SwarmChannelOp]: z.ZodType<{ readonly op: K }> }

export type SwarmChannelArgs = z.infer<(typeof CHANNEL_OP_SCHEMAS)[SwarmChannelOp]>

export const SwarmChannelArgsSchema: z.ZodType<SwarmChannelArgs> = z.discriminatedUnion('op', [
  CHANNEL_OP_SCHEMAS.create,
  CHANNEL_OP_SCHEMAS.archive,
  CHANNEL_OP_SCHEMAS.subscribe,
  CHANNEL_OP_SCHEMAS.unsubscribe,
  CHANNEL_OP_SCHEMAS.list,
])

export function formatCommandValidationError(error: z.ZodError): string {
  const first = error.issues[0]
  if (first === undefined) {
    return error.message
  }
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : ''
  return `${path}${first.message}`
}

export function parseCommandArgs<T>(
  schema: z.ZodType<T>,
  rawArgs: Readonly<Record<string, unknown>>,
): T {
  const parsed = schema.safeParse(rawArgs)
  if (!parsed.success) {
    throw new Error(formatCommandValidationError(parsed.error))
  }
  return parsed.data
}
