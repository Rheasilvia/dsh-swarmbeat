import { z } from 'zod'
import {
  MEMBER_MANUAL_PAUSE_STATES,
  SWARM_MEMBER_ROLES,
  SWARM_MEMBER_STATES,
  SWARM_MONITOR_MODES,
  SWARM_PROMPT_SUGGESTION_MAX_CHARS,
} from './constants.ts'
import {
  MemberManualPauseSchema,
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
  .transform((value): SwarmMemberView => {
    return {
      name: value.name,
      role: value.role,
      state: value.state,
      status: value.status,
      paused: value.paused,
      ...(value.pauseState ? { pauseState: value.pauseState } : {}),
      finished: value.finished,
      parked_on: value.parked_on,
      read: value.read,
      last_post: value.last_post,
      ...(value.last_park_blocked_seq !== undefined
        ? { last_park_blocked_seq: value.last_park_blocked_seq }
        : {}),
      ...(value.unread !== undefined ? { unread: value.unread } : {}),
      ...(value.node !== undefined ? { node: value.node } : {}),
      ...(value.last_seen !== undefined ? { last_seen: value.last_seen } : {}),
      model: value.model,
      channels: value.channels,
      home_channel: value.home_channel,
      workspace: value.workspace,
      ...(value.workspaces !== undefined ? { workspaces: value.workspaces } : {}),
      fork_of: value.fork_of,
      killed: value.killed,
      conversation_id: value.conversation_id,
      ...(value.dsh_session_id !== undefined ? { dsh_session_id: value.dsh_session_id } : {}),
      ...(value.duty !== undefined ? { duty: value.duty } : {}),
      ...(value.public_role !== undefined ? { public_role: value.public_role } : {}),
      ...(value.confinement !== undefined ? { confinement: value.confinement } : {}),
      ...(value.legacy_role_origin !== undefined
        ? { legacy_role_origin: value.legacy_role_origin }
        : {}),
      ...(value.retired !== undefined ? { retired: value.retired } : {}),
    }
  })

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
  .transform((value): SwarmPromptSuggestionView => ({
    text: value.text,
    seq: value.seq,
    ...(value.updatedAt !== undefined ? { updatedAt: value.updatedAt } : {}),
  }))

export const SwarmStallAlertSchema: z.ZodType<SwarmStallAlert> = z
  .object({
    incident_key: z.string().min(1),
    since_iso: z.string().min(1),
    board_seq: z.number().int().min(0),
    reason: z.string().min(1),
    idle_ms: z.number().int().nonnegative().optional(),
  })
  .transform((value): SwarmStallAlert => ({
    incident_key: value.incident_key,
    since_iso: value.since_iso,
    board_seq: value.board_seq,
    reason: value.reason,
    ...(value.idle_ms !== undefined ? { idle_ms: value.idle_ms } : {}),
  }))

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
  .transform((value): SwarmProjectionSnapshot => ({
    swarmId: value.swarmId,
    title: value.title,
    head: value.head,
    ...(value.round_start_seq !== undefined ? { round_start_seq: value.round_start_seq } : {}),
    finished: value.finished,
    counts: value.counts,
    members: value.members,
    channels: value.channels,
    ...(value.latest_post !== undefined ? { latest_post: value.latest_post } : {}),
    ...(value.prompt_suggestion !== undefined
      ? { prompt_suggestion: value.prompt_suggestion }
      : {}),
    ...(value.task_version !== undefined ? { task_version: value.task_version } : {}),
    ...(value.event_head !== undefined ? { event_head: value.event_head } : {}),
    ...(value.monitor_mode !== undefined ? { monitor_mode: value.monitor_mode } : {}),
    ...(value.monitor_threshold_ms !== undefined
      ? { monitor_threshold_ms: value.monitor_threshold_ms }
      : {}),
    ...(value.stall_alert !== undefined ? { stall_alert: value.stall_alert } : {}),
    ...(value.monitor_status_note !== undefined
      ? { monitor_status_note: value.monitor_status_note }
      : {}),
  }))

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
  })
  .transform((value): DecoratedBoardMessage => ({
    seq: value.seq,
    agent: value.agent,
    text: value.text,
    time: value.time,
    channel: value.channel,
    mentions: value.mentions,
    ...(value.all !== undefined ? { all: value.all } : {}),
    ...(value.channel_mentions !== undefined ? { channel_mentions: value.channel_mentions } : {}),
    ...(value.via_channel !== undefined ? { via_channel: value.via_channel } : {}),
  }))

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
  .transform((value): BoardMessagesResponse => ({
    messages: value.messages,
    head: value.head,
    tail_from_seq: value.tail_from_seq,
    trimmed: value.trimmed,
    ...(value.note !== undefined ? { note: value.note } : {}),
    ...(value.incomplete_history !== undefined
      ? { incomplete_history: value.incomplete_history }
      : {}),
  }))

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
