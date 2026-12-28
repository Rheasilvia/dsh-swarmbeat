import { z } from 'zod'
import {
  SWARM_ACTION_NAMES,
  SWARM_ADDABLE_ROLES,
  SWARM_POST_KINDS,
  SWARM_WORKSPACE_MODES,
  type SwarmChannelOp,
} from '@shared'

const str = z.string()
const optStr = str.optional()
const optBool = z.boolean().optional()

const optionalNonEmptyString = z.preprocess((value) => {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}, optStr)

const nullableChannel = z.preprocess(
  (value) => (typeof value === 'string' && value.length === 0 ? null : value),
  str.nullable().optional(),
)

const postKindOpt = z.enum(SWARM_POST_KINDS).optional()

export const PostMessageArgsSchema = z
  .object({
    to: z.array(str).optional(),
    text: str,
    channel: nullableChannel,
    suggest_prompt: str.nullable().optional(),
    request_id: optionalNonEmptyString,
    kind: postKindOpt,
    task_id: optionalNonEmptyString,
    thread_id: optionalNonEmptyString,
  })
  .refine((input) => input.to !== undefined || input.request_id !== undefined, {
    path: ['to'],
    message: 'to is required. Use [] for a board-only post or ["@name"] for direct delivery.',
  })

export const ReadBoardArgsSchema = z.object({
  status: optBool,
  since: z.number().nullable().optional(),
  limit: z.number().nullable().optional(),
  seqs: z.array(z.coerce.number()).nullable().optional(),
  channel: nullableChannel,
  member: optionalNonEmptyString,
  direction: z.enum(['authored', 'addressed', 'either']).optional(),
  kind: postKindOpt,
  task_id: optionalNonEmptyString,
  thread_id: optionalNonEmptyString,
  query: optionalNonEmptyString,
  include_delivery: optBool,
})

const WAIT_SINCE_ERR = 'swarm_wait requires since: the highest board sequence number you have read'

export const SwarmWaitArgsSchema = z.object({
  since: z.number({ error: WAIT_SINCE_ERR }).finite().nonnegative(WAIT_SINCE_ERR),
  mentions_only: optBool,
  suggest_prompt: str.nullable().optional(),
})

export const StageArtifactArgsSchema = z
  .object({
    path: optionalNonEmptyString,
    url: optionalNonEmptyString,
    title: optionalNonEmptyString,
  })
  .superRefine((value, ctx) => {
    if ((value.path !== undefined) === (value.url !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'stage_artifact requires exactly one of path or url',
      })
    }
  })

export type StageArtifactArgs = z.infer<typeof StageArtifactArgsSchema>

export const SwarmActionNameSchema = z.enum(SWARM_ACTION_NAMES)

export const SwarmActionEnvelopeSchema = z.object({ action: str })

export const SwarmTitleArgsSchema = z.object({ title: str })

const emptyObj = z.object({})
export const SwarmStatusArgsSchema = emptyObj
export const SwarmModelsArgsSchema = emptyObj

const optionalPositiveInt = z.preprocess(
  (value) => (value === null ? undefined : value),
  z.number().int().positive().optional(),
)

const taskSliceSchema = z.preprocess((value) => (value == null ? '' : value), z.coerce.string())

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

const memberReference = str.max(128).optional()

const modelField = str.trim().min(1).optional()
const modelChoice = z
  .object({ provider: modelField, model: modelField })
  .refine(
    ({ provider, model }) => provider === undefined || model !== undefined,
    'provider requires model',
  )

export const SwarmAddArgsSchema = z
  .object({
    name: str,
    brief: str,
    role: z.enum(SWARM_ADDABLE_ROLES).optional(),
    n: optionalPositiveInt,
    tasks: optionalTaskList,
    thread_id: memberReference,
    task_id: memberReference,
    workspace: z.preprocess(
      (value) => (value == null || value === '' ? undefined : value),
      z.enum(SWARM_WORKSPACE_MODES).optional(),
    ),
    paths: z.array(str.min(1)).min(1).optional(),
    fork: optStr,
    channels: z.array(z.coerce.string()).optional(),
    provider: z.unknown().optional(),
    model: z.unknown().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.provider !== undefined || value.model !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message:
          'add does not accept provider or model; configure Executor model in /swarmit settings or switch later with swarm model',
      })
    }
    if (value.workspace === 'share' && value.paths === undefined)
      ctx.addIssue({
        code: 'custom',
        message:
          'share requires nonempty relative input paths; use ["."] for the whole eligible tree',
      })
    if (value.workspace !== undefined && value.workspace !== 'share' && value.paths !== undefined)
      ctx.addIssue({
        code: 'custom',
        message: 'paths are only valid when creating a new share workspace',
      })
    const error = validateBatchAddArgs(value.n, value.tasks)
    if (error !== null) ctx.addIssue({ code: 'custom', message: error })
  })

export type SwarmAddArgs = z.infer<typeof SwarmAddArgsSchema>

export const SwarmKillArgsSchema = z.object({ name: str })

export type SwarmKillArgs = z.infer<typeof SwarmKillArgsSchema>

export const SwarmModelArgsSchema = modelChoice.safeExtend({
  name: z.preprocess((value) => (value === null ? undefined : value), optionalNonEmptyString),
})

export type SwarmModelArgs = z.infer<typeof SwarmModelArgsSchema>

const channelSubOp = <T extends 'subscribe' | 'unsubscribe'>(op: T) =>
  z.object({ op: z.literal(op), channel: str, name: optionalNonEmptyString })

const CHANNEL_OP_SCHEMAS = {
  create: z.object({ op: z.literal('create'), channel: str, topic: optStr.default('') }),
  archive: z.object({ op: z.literal('archive'), channel: str }),
  subscribe: channelSubOp('subscribe'),
  unsubscribe: channelSubOp('unsubscribe'),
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
