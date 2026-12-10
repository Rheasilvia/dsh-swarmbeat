import { z } from 'zod'

const ID_PATTERN = /^[a-z0-9-]{1,40}$/

const ShortSummarySchema = z.object({
  title: z.string().min(1),
  line: z.string(),
})

const WorkstreamSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  state: z.enum(['queued', 'active', 'blocked', 'review', 'done', 'failed']),
  progress: z
    .object({
      done: z.number().int().min(0),
      total: z.number().int().min(0),
    })
    .optional(),
  short: ShortSummarySchema,
  refs: z.array(z.string()).min(1),
})

const AttentionActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open_conv'), label: z.string().min(1), target: z.string().min(1) }),
  z.object({
    kind: z.literal('board_post'),
    label: z.string().min(1),
    seq: z.number().int().min(1),
  }),
  z.object({ kind: z.literal('url'), label: z.string().min(1), url: z.string().url() }),
  z.object({ kind: z.literal('file'), label: z.string().min(1), path: z.string().min(1) }),
])

const AttentionItemSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  kind: z.enum(['decision', 'failure', 'review', 'stuck', 'quota', 'error', 'fyi']),
  severity: z.enum(['high', 'med', 'low']),
  short: ShortSummarySchema,
  refs: z.array(z.string()).min(1),
  actions: z.array(AttentionActionSchema).optional(),
})

const ThreadSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  title: z.string().min(1),
  goal: z.string(),
  now: z.string(),
  workstreams: z.array(z.string().regex(ID_PATTERN)),
  attention: z.array(z.string().regex(ID_PATTERN)),
})

const MilestoneSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  title: z.string().min(1),
  seq: z.number().int().min(1).optional(),
  refs: z.array(z.string()).optional(),
})

const RiskSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  title: z.string().min(1),
  severity: z.enum(['high', 'med', 'low']),
  refs: z.array(z.string()).optional(),
})

const ReelFrameSchema = z.object({
  path: z.string().min(1),
  seq: z.number().int().min(1),
  caption: z.string().min(1),
})

export const SwarmOverviewViewSchema = z.object({
  version: z.literal(1),
  as_of_seq: z.number().int().min(0),
  updated_at: z.string().min(1),
  headline: z.string().min(1),
  phase: z.object({
    label: z.string().min(1),
    index: z.number().int().min(0),
    total: z.number().int().min(1),
  }),
  goal: z.object({
    title: z.string().min(1),
    line: z.string(),
  }),
  running_summary: z.string(),
  threads: z.array(ThreadSchema),
  workstreams: z.array(WorkstreamSchema),
  attention: z.array(AttentionItemSchema),
  milestones: z.array(MilestoneSchema),
  risks: z.array(RiskSchema),
  reel: z
    .object({
      frames: z.array(ReelFrameSchema),
    })
    .optional(),
  now: z.record(z.string(), z.string()),
  feedback_ack: z
    .object({
      through_seq: z.number().int().min(0),
      text: z.string(),
    })
    .optional(),
})

export type SwarmOverviewView = z.infer<typeof SwarmOverviewViewSchema>

export function parseSwarmOverviewView(input: unknown): SwarmOverviewView {
  return SwarmOverviewViewSchema.parse(input)
}
