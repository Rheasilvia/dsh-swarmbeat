import { z } from 'zod'
import {
  MEMBER_MANUAL_PAUSE_STATES,
  SWARM_MEMBER_ROLES,
  SWARM_MEMBER_STATES,
  SWARM_MONITOR_MODES,
  SWARM_POST_KINDS,
  SWARM_PROMPT_SUGGESTION_MAX_CHARS,
} from './constants.ts'
import {
  MemberManualPauseSchema,
  omitUndefined,
  StageArtifactKindSchema,
  StageArtifactViewSchema,
  StageSnapshotSchema,
  SwarmChannelInfoSchema,
  WorkspaceDescriptorSchema,
} from './stream-schemas.ts'
import type {
  DecoratedBoardMessage,
  StageSnapshot,
  SwarmGraphEdge,
  SwarmGraphNode,
  SwarmGraphSnapshot,
  SwarmLatestPostSummary,
  SwarmMemberView,
  SwarmProjectionSnapshot,
  SwarmPromptSuggestionView,
  SwarmStallAlert,
} from './types.ts'
import { SwarmOverviewViewSchema, type SwarmOverviewView } from './view-schema.ts'
import { normalizePromptSuggestionText } from './prompt-suggestion.ts'

export {
  MemberManualPauseSchema,
  normalizePromptSuggestionText,
  StageArtifactKindSchema,
  StageArtifactViewSchema,
  StageSnapshotSchema,
  SwarmChannelInfoSchema,
  WorkspaceDescriptorSchema,
}

export interface BoardMessagesResponse {
  readonly messages: readonly DecoratedBoardMessage[]
  readonly head: number
  readonly tail_from_seq: number
  readonly trimmed: boolean
  readonly note?: string | null
  readonly incomplete_history?: boolean
}

export type BoardOverviewResponse =
  | {
      readonly ok: true
      readonly view: SwarmOverviewView | null
      readonly head: number
    }
  | {
      readonly ok: false
      readonly error: string
      readonly view: null
      readonly head: number
    }

export type SwarmSseFrame =
  | { readonly event: 'snapshot'; readonly data: SwarmProjectionSnapshot }
  | { readonly event: 'message'; readonly data: DecoratedBoardMessage }
  | { readonly event: 'stage'; readonly data: StageSnapshot }

export type SwarmMultiplexedSseFrame =
  | { readonly event: 'snapshot'; readonly swarmId: string; readonly data: SwarmProjectionSnapshot }
  | { readonly event: 'message'; readonly swarmId: string; readonly data: DecoratedBoardMessage }
  | { readonly event: 'stage'; readonly swarmId: string; readonly data: StageSnapshot }

export interface SwarmStateEventRecord {
  readonly type: 'plugin:agy-swarm/state'
  readonly data: SwarmProjectionSnapshot
}

export const SwarmMemberViewSchema: z.ZodType<SwarmMemberView> = z
  .object({
    name: z.string(),
    role: z.enum(SWARM_MEMBER_ROLES),
    state: z.enum(SWARM_MEMBER_STATES),
    status: z.enum(['starting', 'working', 'waiting', 'stopped']),
    paused: z.boolean(),
    pauseState: z.enum(MEMBER_MANUAL_PAUSE_STATES).optional(),
    finished: z.boolean(),
    parked_on: z.string(),
    read: z.number(),
    last_post: z.string(),
    last_park_blocked_seq: z.number().optional(),
    unread: z.number().optional(),
    node: z.string().optional(),
    last_seen: z.string().optional(),
    model: z.string(),
    channels: z.array(z.string()),
    home_channel: z.string(),
    workspace: WorkspaceDescriptorSchema.nullable(),
    workspaces: z.array(WorkspaceDescriptorSchema).optional(),
    fork_of: z.string().nullable(),
    killed: z.boolean(),
    conversation_id: z.string().nullable(),
    dsh_session_id: z.string().optional(),
    duty: z.literal('verifier').optional(),
    public_role: z.enum(['coordinator', 'worker', 'verifier', 'monitor', 'narrator']).optional(),
    confinement: z.enum(['verified', 'unverified']).optional(),
    legacy_role_origin: z.literal('verifier').optional(),
    retired: z.boolean().optional(),
  })
  .transform((value) => omitUndefined<SwarmMemberView>(value))

export const SwarmLatestPostSummarySchema: z.ZodType<SwarmLatestPostSummary> = z.object({
  seq: z.number(),
  agent: z.string(),
  channel: z.string(),
  time: z.string(),
  preview: z.string(),
})

export const SwarmPromptSuggestionViewSchema: z.ZodType<SwarmPromptSuggestionView> = z
  .object({
    text: z.preprocess(
      (value) => normalizePromptSuggestionText(value) ?? '',
      z.string().min(1).max(SWARM_PROMPT_SUGGESTION_MAX_CHARS),
    ),
    seq: z.number().int().min(0),
    updatedAt: z.string().min(1).optional(),
  })
  .transform((value) => omitUndefined<SwarmPromptSuggestionView>(value))

export const SwarmStallAlertSchema: z.ZodType<SwarmStallAlert> = z
  .object({
    incident_key: z.string().min(1),
    since_iso: z.string().min(1),
    board_seq: z.number().int().min(0),
    reason: z.string().min(1),
    idle_ms: z.number().int().nonnegative().optional(),
  })
  .transform((value) => omitUndefined<SwarmStallAlert>(value))

export const SwarmProjectionSnapshotSchema: z.ZodType<SwarmProjectionSnapshot> = z
  .object({
    swarmId: z.string(),
    title: z.string(),
    head: z.number(),
    round_start_seq: z.number().int().min(0).optional(),
    finished: z.boolean(),
    counts: z.object({
      members: z.number(),
      live: z.number(),
      waiting: z.number(),
      working: z.number(),
      killed: z.number(),
    }),
    members: z.array(SwarmMemberViewSchema),
    channels: z.array(SwarmChannelInfoSchema),
    latest_post: SwarmLatestPostSummarySchema.nullable().optional(),
    prompt_suggestion: SwarmPromptSuggestionViewSchema.nullable().optional(),
    task_version: z.number().int().min(0).optional(),
    event_head: z.number().int().min(0).optional(),
    monitor_mode: z.enum(SWARM_MONITOR_MODES).optional(),
    monitor_threshold_ms: z.number().int().positive().optional(),
    stall_alert: SwarmStallAlertSchema.nullable().optional(),
    monitor_status_note: z.string().nullable().optional(),
  })
  .transform((value) => omitUndefined<SwarmProjectionSnapshot>(value))

export const NullableSwarmProjectionSnapshotSchema: z.ZodType<SwarmProjectionSnapshot | null> =
  SwarmProjectionSnapshotSchema.nullable()

export const DecoratedBoardMessageSchema: z.ZodType<DecoratedBoardMessage> = z
  .object({
    seq: z.number().int().min(0),
    agent: z.string(),
    text: z.string(),
    time: z.string(),
    channel: z.string(),
    mentions: z.array(z.string()),
    all: z.literal(true).optional(),
    channel_mentions: z.array(z.string()).optional(),
    via_channel: z.array(z.string()).optional(),
    kind: z.enum(SWARM_POST_KINDS).optional(),
    task_id: z.string().optional(),
    thread_id: z.string().optional(),
    targeting_incomplete: z.boolean().optional(),
    addressed_members: z.array(z.string()).optional(),
  })
  .transform((value) => omitUndefined<DecoratedBoardMessage>(value))

export const SwarmGraphNodeSchema: z.ZodType<SwarmGraphNode> = z.object({
  id: z.string(),
  role: z.enum(SWARM_MEMBER_ROLES),
  state: z.enum(SWARM_MEMBER_STATES),
})

export const SwarmGraphEdgeSchema: z.ZodType<SwarmGraphEdge> = z.object({
  from: z.string(),
  to: z.string(),
  weight: z.number(),
})

export const SwarmGraphSnapshotSchema: z.ZodType<SwarmGraphSnapshot> = z.object({
  nodes: z.array(SwarmGraphNodeSchema),
  edges: z.array(SwarmGraphEdgeSchema),
})

export const BoardMessagesResponseSchema: z.ZodType<BoardMessagesResponse> = z
  .object({
    messages: z.array(DecoratedBoardMessageSchema),
    head: z.number(),
    tail_from_seq: z.number(),
    trimmed: z.boolean(),
    note: z.string().nullable().optional(),
    incomplete_history: z.boolean().optional(),
  })
  .transform((value) => omitUndefined<BoardMessagesResponse>(value))

export const BoardOverviewResponseSchema: z.ZodType<BoardOverviewResponse> = z.discriminatedUnion(
  'ok',
  [
    z.object({
      ok: z.literal(true),
      view: SwarmOverviewViewSchema.nullable(),
      head: z.number(),
    }),
    z.object({
      ok: z.literal(false),
      error: z.string(),
      view: z.null(),
      head: z.number(),
    }),
  ],
)

export const SwarmSseFrameSchema: z.ZodType<SwarmSseFrame> = z.discriminatedUnion('event', [
  z.object({
    event: z.literal('snapshot'),
    data: SwarmProjectionSnapshotSchema,
  }),
  z.object({
    event: z.literal('message'),
    data: DecoratedBoardMessageSchema,
  }),
  z.object({
    event: z.literal('stage'),
    data: StageSnapshotSchema,
  }),
])

export const SwarmMultiplexedSseFrameSchema: z.ZodType<SwarmMultiplexedSseFrame> =
  z.discriminatedUnion('event', [
    z.object({
      event: z.literal('snapshot'),
      swarmId: z.string().min(1),
      data: SwarmProjectionSnapshotSchema,
    }),
    z.object({
      event: z.literal('message'),
      swarmId: z.string().min(1),
      data: DecoratedBoardMessageSchema,
    }),
    z.object({
      event: z.literal('stage'),
      swarmId: z.string().min(1),
      data: StageSnapshotSchema,
    }),
  ])

export const SwarmStateEventRecordSchema: z.ZodType<SwarmStateEventRecord> = z.object({
  type: z.literal('plugin:agy-swarm/state'),
  data: SwarmProjectionSnapshotSchema,
})
