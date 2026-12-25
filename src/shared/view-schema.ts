import { z } from 'zod'
import { normalizePromptSuggestionText } from './prompt-suggestion.ts'
import { omitUndefined } from './stream-schemas.ts'

const ID_PATTERN = /^[a-z0-9-]{1,40}$/

export interface ShortSummaryView {
  readonly title: string
  readonly line: string
}

export interface WorkstreamView {
  readonly id: string
  readonly state: 'queued' | 'active' | 'blocked' | 'review' | 'done' | 'stopped' | 'failed'
  readonly progress?: { readonly done: number; readonly total: number }
  readonly owners?: readonly string[]
  readonly short: ShortSummaryView
  readonly refs: readonly string[]
}

export type AttentionActionView =
  | { readonly kind: 'open_conv'; readonly label: string; readonly target: string }
  | { readonly kind: 'board_post'; readonly label: string; readonly seq: number }
  | { readonly kind: 'url'; readonly label: string; readonly url: string }
  | { readonly kind: 'file'; readonly label: string; readonly path: string }

export interface AttentionItemView {
  readonly id: string
  readonly kind: 'decision' | 'failure' | 'review' | 'stuck' | 'quota' | 'error' | 'fyi'
  readonly severity: 'high' | 'med' | 'low'
  readonly short: ShortSummaryView
  readonly refs: readonly string[]
  readonly actions?: readonly AttentionActionView[]
}

export interface ThreadView {
  readonly id: string
  readonly title: string
  readonly goal: string
  readonly now: string
  readonly workstreams: readonly string[]
  readonly attention: readonly string[]
}

export interface MilestoneView {
  readonly id: string
  readonly title: string
  readonly seq?: number
  readonly refs?: readonly string[]
}

export interface RiskView {
  readonly id: string
  readonly title: string
  readonly severity: 'high' | 'med' | 'low'
  readonly refs?: readonly string[]
}

export interface ReelFrameView {
  readonly path: string
  readonly seq: number
  readonly caption: string
}

export interface SwarmOverviewView {
  readonly version: 1
  readonly as_of_seq: number
  readonly updated_at: string
  readonly headline: string
  readonly phase: {
    readonly label: string
    readonly index: number
    readonly total: number
  }
  readonly goal: {
    readonly title: string
    readonly line: string
  }
  readonly running_summary: string
  readonly threads: readonly ThreadView[]
  readonly workstreams: readonly WorkstreamView[]
  readonly attention: readonly AttentionItemView[]
  readonly milestones: readonly MilestoneView[]
  readonly risks: readonly RiskView[]
  readonly reel?: {
    readonly frames: readonly ReelFrameView[]
  }
  readonly now: Readonly<Record<string, string>>
  readonly feedback_ack?: {
    readonly through_seq: number
    readonly text: string
  }
  readonly suggested_prompt?: string
}

const str = z.string()
const nonEmpty = str.min(1)
const idStr = str.regex(ID_PATTERN)
const int0 = z.number().int().min(0)
const int1 = z.number().int().min(1)
const urlStr = str.url()
const severity = z.enum(['high', 'med', 'low'])

const ViewRefSchema = z.union([
  nonEmpty,
  z.object({ seq: int1 }).transform((value) => `#${String(value.seq)}`),
  z.object({ member: nonEmpty }).transform((value) => `@${value.member}`),
])

const ShortSummarySchema = z.object({
  title: nonEmpty,
  line: str,
})

function normalizeWorkstreamOwners(
  rawOwners: readonly string[] | undefined,
): readonly string[] | undefined {
  if (rawOwners === undefined || rawOwners.length === 0) return undefined
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const entry of rawOwners) {
    const cleaned = entry.trim().replace(/^@/u, '').trim()
    if (cleaned.length === 0) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push(cleaned)
  }
  return normalized.length > 0 ? normalized : undefined
}

const WorkstreamSchema = z
  .object({
    id: idStr,
    state: z.enum(['queued', 'active', 'blocked', 'review', 'done', 'stopped', 'failed']),
    progress: z.object({ done: int0, total: int0 }).optional(),
    short: ShortSummarySchema.optional(),
    title: nonEmpty.optional(),
    owners: z.array(str).optional(),
    note: str.optional(),
    refs: z.array(ViewRefSchema).min(1),
  })
  .refine((value) => value.short !== undefined || value.title !== undefined, {
    message: 'workstream requires short or title',
  })
  .transform((value): WorkstreamView =>
    omitUndefined<WorkstreamView>({
      id: value.id,
      state: value.state,
      progress: value.progress,
      owners: normalizeWorkstreamOwners(value.owners),
      short: value.short ?? { title: value.title ?? value.id, line: value.note ?? '' },
      refs: value.refs,
    }),
  )

const actionPair = <
  K extends AttentionActionView['kind'],
  F extends 'target' | 'seq' | 'url' | 'path',
>(
  kind: K,
  field: F,
  val: z.ZodTypeAny,
) => [
  z.object({ kind: z.literal(kind), label: nonEmpty, [field]: val }),
  z
    .object({ type: z.literal(kind), label: nonEmpty, target: val })
    .transform(
      (v): AttentionActionView =>
        ({ kind, label: v['label'] as string, [field]: v['target'] }) as AttentionActionView,
    ),
]

const AttentionActionSchema = z.union([
  ...actionPair('open_conv', 'target', nonEmpty),
  ...actionPair('board_post', 'seq', int1),
  ...actionPair('url', 'url', urlStr),
  ...actionPair('file', 'path', nonEmpty),
] as unknown as [z.ZodType<AttentionActionView>, z.ZodType<AttentionActionView>])

const AttentionItemSchema = z
  .object({
    id: idStr,
    kind: z.enum(['decision', 'failure', 'review', 'stuck', 'quota', 'error', 'fyi']),
    severity,
    short: ShortSummarySchema.optional(),
    title: nonEmpty.optional(),
    why: str.optional(),
    refs: z.array(ViewRefSchema).min(1),
    actions: z.array(AttentionActionSchema).optional(),
  })
  .refine((value) => value.short !== undefined || value.title !== undefined, {
    message: 'attention item requires short or title',
  })
  .transform((value): AttentionItemView =>
    omitUndefined<AttentionItemView>({
      id: value.id,
      kind: value.kind,
      severity: value.severity,
      short: value.short ?? { title: value.title ?? value.id, line: value.why ?? '' },
      refs: value.refs,
      actions: value.actions,
    }),
  )

const ThreadSchema = z.object({
  id: idStr,
  title: nonEmpty,
  goal: str,
  now: str,
  workstreams: z.array(idStr),
  attention: z.array(idStr),
})

const titledBase = {
  id: idStr,
  title: nonEmpty.optional(),
  text: nonEmpty.optional(),
  refs: z.array(ViewRefSchema).optional(),
}

const MilestoneSchema = z
  .object({ ...titledBase, seq: int1.optional() })
  .refine((value) => value.title !== undefined || value.text !== undefined, {
    message: 'milestone requires title or text',
  })
  .transform((value): MilestoneView =>
    omitUndefined<MilestoneView>({
      id: value.id,
      title: value.title ?? value.text ?? value.id,
      seq: value.seq,
      refs: value.refs,
    }),
  )

const RiskSchema = z
  .object({ ...titledBase, severity: severity.optional() })
  .refine((value) => value.title !== undefined || value.text !== undefined, {
    message: 'risk requires title or text',
  })
  .transform((value): RiskView =>
    omitUndefined<RiskView>({
      id: value.id,
      title: value.title ?? value.text ?? value.id,
      severity: value.severity ?? 'med',
      refs: value.refs,
    }),
  )

const ReelFrameSchema = z.object({
  path: nonEmpty,
  seq: int1,
  caption: nonEmpty,
})

export const SwarmOverviewViewSchema = z
  .object({
    version: z.literal(1),
    as_of_seq: int0,
    updated_at: nonEmpty,
    headline: nonEmpty,
    phase: z.object({
      label: nonEmpty,
      index: int0,
      total: int1,
    }),
    goal: z
      .object({
        title: nonEmpty,
        line: str,
      })
      .optional(),
    running_summary: str.default(''),
    threads: z.array(ThreadSchema).default([]),
    workstreams: z.array(WorkstreamSchema).default([]),
    attention: z.array(AttentionItemSchema).default([]),
    milestones: z.array(MilestoneSchema).default([]),
    risks: z.array(RiskSchema).default([]),
    reel: z
      .object({
        frames: z.array(ReelFrameSchema),
      })
      .optional(),
    now: z.record(str, str).default({}),
    feedback_ack: z
      .object({
        through_seq: int0,
        text: str,
      })
      .optional(),
    suggested_prompt: str.nullable().optional(),
  })
  .transform((value): SwarmOverviewView =>
    omitUndefined<SwarmOverviewView>({
      ...value,
      goal: value.goal ?? { title: value.headline, line: '' },
      suggested_prompt: normalizePromptSuggestionText(value.suggested_prompt),
    }),
  )

export function parseSwarmOverviewView(input: unknown): SwarmOverviewView {
  return SwarmOverviewViewSchema.parse(input)
}
