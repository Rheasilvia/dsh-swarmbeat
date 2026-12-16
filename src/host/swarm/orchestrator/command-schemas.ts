import { z } from 'zod'
import {
  SWARM_ACTION_NAMES,
  SWARM_CHANNEL_OPS,
  SWARM_WORKSPACE_MODES,
  type SwarmChannelOp,
} from '@shared'

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.length === 0 ? undefined : value),
  z.string().optional(),
)

export const PostMessageArgsSchema = z.object({
  text: z.string(),
  channel: z.preprocess(
    (value) => (typeof value === 'string' && value.length === 0 ? null : value),
    z.string().nullable().optional(),
  ),
})

export const ReadBoardArgsSchema = z.object({
  status: z.boolean().optional(),
  since: z.number().optional(),
  limit: z.number().optional(),
  seqs: z.array(z.coerce.number()).optional(),
  channel: z.preprocess(
    (value) => (typeof value === 'string' && value.length === 0 ? null : value),
    z.string().nullable().optional(),
  ),
})

export const SwarmWaitArgsSchema = z.object({
  since: z
    .number({ error: 'swarm_wait requires since: the highest board sequence number you have read' })
    .finite()
    .nonnegative('swarm_wait requires since: the highest board sequence number you have read'),
  mentions_only: z.boolean().optional(),
})

export const SwarmActionNameSchema = z.enum(SWARM_ACTION_NAMES)

export const SwarmActionEnvelopeSchema = z.object({
  action: z.string(),
})

export const SwarmTitleArgsSchema = z.object({
  title: z.string(),
})

export const SwarmStatusArgsSchema = z.object({})

export const SwarmModelsArgsSchema = z.object({})

export const SwarmAddArgsSchema = z
  .object({
    name: z.string(),
    brief: z.string(),
    n: z.number().int().positive().optional(),
    tasks: z.array(z.coerce.string()).optional(),
    workspace: z.preprocess(
      (value) => (value === undefined || value === null || value === '' ? undefined : value),
      z.enum(SWARM_WORKSPACE_MODES).optional(),
    ),
    fork: z.string().optional(),
    model: z.string().optional(),
    channels: z.array(z.coerce.string()).optional(),
  })
  .refine(
    (value) => !(value.tasks !== undefined && value.tasks.length > 0 && value.n !== undefined),
    {
      message: 'use either tasks or n, not both',
    },
  )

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
