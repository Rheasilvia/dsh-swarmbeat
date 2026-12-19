import { z } from 'zod'
import { normalizePromptSuggestionText } from './prompt-suggestion.ts'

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

const ViewRefSchema = z.union([
  z.string().min(1),
  z.object({ seq: z.number().int().min(1) }).transform((value) => `#${String(value.seq)}`),
  z.object({ member: z.string().min(1) }).transform((value) => `@${value.member}`),
])

const ShortSummarySchema = z.object({
  title: z.string().min(1),
  line: z.string(),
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
    id: z.string().regex(ID_PATTERN),
    state: z.enum(['queued', 'active', 'blocked', 'review', 'done', 'stopped', 'failed']),
    progress: z
      .object({
        done: z.number().int().min(0),
        total: z.number().int().min(0),
      })
      .optional(),
    short: ShortSummarySchema.optional(),
    title: z.string().min(1).optional(),
    owners: z.array(z.string()).optional(),
    note: z.string().optional(),
    refs: z.array(ViewRefSchema).min(1),
  })
  .refine((value) => value.short !== undefined || value.title !== undefined, {
    message: 'workstream requires short or title',
  })
  .transform((value): WorkstreamView => {
    const short: ShortSummaryView = value.short ?? {
      title: value.title ?? value.id,
      line: value.note ?? '',
    }
    const owners = normalizeWorkstreamOwners(value.owners)
    return {
      id: value.id,
      state: value.state,
      ...(value.progress !== undefined ? { progress: value.progress } : {}),
      ...(owners !== undefined ? { owners } : {}),
      short,
      refs: value.refs,
    }
  })

const AttentionActionSchema = z.union([
  z.object({ kind: z.literal('open_conv'), label: z.string().min(1), target: z.string().min(1) }),
  z
    .object({ type: z.literal('open_conv'), label: z.string().min(1), target: z.string().min(1) })
    .transform((value): AttentionActionView => ({
      kind: 'open_conv',
      label: value.label,
      target: value.target,
    })),
  z.object({
    kind: z.literal('board_post'),
    label: z.string().min(1),
    seq: z.number().int().min(1),
  }),
  z
    .object({
      type: z.literal('board_post'),
      label: z.string().min(1),
      target: z.number().int().min(1),
    })
    .transform((value): AttentionActionView => ({
      kind: 'board_post',
      label: value.label,
      seq: value.target,
    })),
  z.object({ kind: z.literal('url'), label: z.string().min(1), url: z.string().url() }),
  z
    .object({ type: z.literal('url'), label: z.string().min(1), target: z.string().url() })
    .transform((value): AttentionActionView => ({
      kind: 'url',
      label: value.label,
      url: value.target,
    })),
  z.object({ kind: z.literal('file'), label: z.string().min(1), path: z.string().min(1) }),
  z
    .object({ type: z.literal('file'), label: z.string().min(1), target: z.string().min(1) })
    .transform((value): AttentionActionView => ({
      kind: 'file',
      label: value.label,
      path: value.target,
    })),
])

const AttentionItemSchema = z
  .object({
    id: z.string().regex(ID_PATTERN),
    kind: z.enum(['decision', 'failure', 'review', 'stuck', 'quota', 'error', 'fyi']),
    severity: z.enum(['high', 'med', 'low']),
    short: ShortSummarySchema.optional(),
    title: z.string().min(1).optional(),
    why: z.string().optional(),
    refs: z.array(ViewRefSchema).min(1),
    actions: z.array(AttentionActionSchema).optional(),
  })
  .refine((value) => value.short !== undefined || value.title !== undefined, {
    message: 'attention item requires short or title',
  })
  .transform((value): AttentionItemView => {
    const short: ShortSummaryView = value.short ?? {
      title: value.title ?? value.id,
      line: value.why ?? '',
    }
    return {
      id: value.id,
      kind: value.kind,
      severity: value.severity,
      short,
      refs: value.refs,
      ...(value.actions !== undefined ? { actions: value.actions } : {}),
    }
  })

const ThreadSchema = z.object({
  id: z.string().regex(ID_PATTERN),
  title: z.string().min(1),
  goal: z.string(),
  now: z.string(),
  workstreams: z.array(z.string().regex(ID_PATTERN)),
  attention: z.array(z.string().regex(ID_PATTERN)),
})

const MilestoneSchema = z
  .object({
    id: z.string().regex(ID_PATTERN),
    title: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    seq: z.number().int().min(1).optional(),
    refs: z.array(ViewRefSchema).optional(),
  })
  .refine((value) => value.title !== undefined || value.text !== undefined, {
    message: 'milestone requires title or text',
  })
  .transform((value): MilestoneView => ({
    id: value.id,
    title: value.title ?? value.text ?? value.id,
    ...(value.seq !== undefined ? { seq: value.seq } : {}),
    ...(value.refs !== undefined ? { refs: value.refs } : {}),
  }))

const RiskSchema = z
  .object({
    id: z.string().regex(ID_PATTERN),
    title: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    severity: z.enum(['high', 'med', 'low']).optional(),
    refs: z.array(ViewRefSchema).optional(),
  })
  .refine((value) => value.title !== undefined || value.text !== undefined, {
    message: 'risk requires title or text',
  })
  .transform((value): RiskView => ({
    id: value.id,
    title: value.title ?? value.text ?? value.id,
    severity: value.severity ?? 'med',
    ...(value.refs !== undefined ? { refs: value.refs } : {}),
  }))

const ReelFrameSchema = z.object({
  path: z.string().min(1),
  seq: z.number().int().min(1),
  caption: z.string().min(1),
})

export const SwarmOverviewViewSchema = z
  .object({
    version: z.literal(1),
    as_of_seq: z.number().int().min(0),
    updated_at: z.string().min(1),
    headline: z.string().min(1),
    phase: z.object({
      label: z.string().min(1),
      index: z.number().int().min(0),
      total: z.number().int().min(1),
    }),
    goal: z
      .object({
        title: z.string().min(1),
        line: z.string(),
      })
      .optional(),
    running_summary: z.string().default(''),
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
    now: z.record(z.string(), z.string()).default({}),
    feedback_ack: z
      .object({
        through_seq: z.number().int().min(0),
        text: z.string(),
      })
      .optional(),
    suggested_prompt: z.string().nullable().optional(),
  })
  .transform((value): SwarmOverviewView => {
    const suggestedPrompt = normalizePromptSuggestionText(value.suggested_prompt)
    return {
      version: value.version,
      as_of_seq: value.as_of_seq,
      updated_at: value.updated_at,
      headline: value.headline,
      phase: value.phase,
      goal: value.goal ?? { title: value.headline, line: '' },
      running_summary: value.running_summary,
      threads: value.threads,
      workstreams: value.workstreams,
      attention: value.attention,
      milestones: value.milestones,
      risks: value.risks,
      ...(value.reel !== undefined ? { reel: value.reel } : {}),
      now: value.now,
      ...(value.feedback_ack !== undefined ? { feedback_ack: value.feedback_ack } : {}),
      ...(suggestedPrompt !== undefined ? { suggested_prompt: suggestedPrompt } : {}),
    }
  })

export function parseSwarmOverviewView(input: unknown): SwarmOverviewView {
  return SwarmOverviewViewSchema.parse(input)
}
