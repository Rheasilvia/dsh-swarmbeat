import { z } from 'zod'
import {
  STAGE_ARTIFACT_KINDS,
  SWARM_MEMBER_ROLES,
  SWARM_MEMBER_STATES,
  SWARM_PROMPT_SUGGESTION_MAX_CHARS,
  SWARM_WORKSPACE_MODES,
} from './constants.ts'
import type {
  DecoratedBoardMessage,
  StageArtifactView,
  StageSnapshot,
  SwarmChannelInfo,
  SwarmGraphEdge,
  SwarmGraphNode,
  SwarmGraphSnapshot,
  SwarmLatestPostSummary,
  SwarmMemberView,
  SwarmProjectionSnapshot,
  SwarmPromptSuggestionView,
  WorkspaceDescriptor,
} from './types.ts'
import { SwarmOverviewViewSchema, type SwarmOverviewView } from './view-schema.ts'

export interface BoardMessagesResponse {
  readonly messages: readonly DecoratedBoardMessage[]
  readonly head: number
  readonly tail_from_seq: number
  readonly trimmed: boolean
  readonly note?: string | null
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

export interface SwarmStateEventRecord {
  readonly type: 'plugin:agy-swarm/state'
  readonly data: SwarmProjectionSnapshot
}

export const WorkspaceDescriptorSchema: z.ZodType<WorkspaceDescriptor> = z
  .object({
    kind: z.enum(SWARM_WORKSPACE_MODES),
    path: z.string(),
    owned: z.boolean(),
    worktree: z.boolean().optional(),
    note: z.string().optional(),
    forked_from: z.string().optional(),
  })
  .transform((value): WorkspaceDescriptor => {
    return {
      kind: value.kind,
      path: value.path,
      owned: value.owned,
      ...(value.worktree !== undefined ? { worktree: value.worktree } : {}),
      ...(value.note !== undefined ? { note: value.note } : {}),
      ...(value.forked_from !== undefined ? { forked_from: value.forked_from } : {}),
    }
  })

export const SwarmMemberViewSchema: z.ZodType<SwarmMemberView> = z
  .object({
    name: z.string(),
    role: z.enum(SWARM_MEMBER_ROLES),
    state: z.enum(SWARM_MEMBER_STATES),
    status: z.enum(['starting', 'working', 'waiting', 'stopped']),
    paused: z.boolean(),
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
  })
  .transform((value): SwarmMemberView => {
    return {
      name: value.name,
      role: value.role,
      state: value.state,
      status: value.status,
      paused: value.paused,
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
    }
  })

export const SwarmChannelInfoSchema: z.ZodType<SwarmChannelInfo> = z
  .object({
    name: z.string(),
    topic: z.string(),
    created_by: z.string(),
    archived: z.boolean(),
    default: z.boolean(),
    subscribers: z.array(z.string()).optional(),
  })
  .transform((value): SwarmChannelInfo => {
    return {
      name: value.name,
      topic: value.topic,
      created_by: value.created_by,
      archived: value.archived,
      default: value.default,
      ...(value.subscribers !== undefined ? { subscribers: value.subscribers } : {}),
    }
  })

export const SwarmLatestPostSummarySchema: z.ZodType<SwarmLatestPostSummary> = z.object({
  seq: z.number(),
  agent: z.string(),
  channel: z.string(),
  time: z.string(),
  preview: z.string(),
})

function replaceControlCharsWithSpace(raw: string): string {
  let out = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    out += code <= 0x1f || code === 0x7f ? ' ' : ch
  }
  return out
}

export function normalizePromptSuggestionText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const singleLine = replaceControlCharsWithSpace(raw).replace(/\s+/gu, ' ').trim()
  if (singleLine.length === 0) return undefined
  return singleLine.slice(0, SWARM_PROMPT_SUGGESTION_MAX_CHARS).trimEnd()
}

export const SwarmPromptSuggestionViewSchema: z.ZodType<SwarmPromptSuggestionView> = z.object({
  text: z.preprocess(
    (value) => normalizePromptSuggestionText(value) ?? '',
    z.string().min(1).max(SWARM_PROMPT_SUGGESTION_MAX_CHARS),
  ),
  seq: z.number().int().min(0),
})

export const SwarmProjectionSnapshotSchema: z.ZodType<SwarmProjectionSnapshot> = z
  .object({
    swarmId: z.string(),
    title: z.string(),
    head: z.number(),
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
  })
  .transform((value): SwarmProjectionSnapshot => ({
    swarmId: value.swarmId,
    title: value.title,
    head: value.head,
    finished: value.finished,
    counts: value.counts,
    members: value.members,
    channels: value.channels,
    ...(value.latest_post !== undefined ? { latest_post: value.latest_post } : {}),
    ...(value.prompt_suggestion !== undefined
      ? { prompt_suggestion: value.prompt_suggestion }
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
  })
  .transform((value): BoardMessagesResponse => ({
    messages: value.messages,
    head: value.head,
    tail_from_seq: value.tail_from_seq,
    trimmed: value.trimmed,
    ...(value.note !== undefined ? { note: value.note } : {}),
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

export const StageArtifactKindSchema = z.enum(STAGE_ARTIFACT_KINDS)

export const StageArtifactViewSchema: z.ZodType<StageArtifactView> = z.object({
  id: z.string().min(1),
  dedupeKey: z.string().min(1),
  member: z.string().min(1),
  workspaceMode: z.enum(SWARM_WORKSPACE_MODES),
  target: z.string().min(1),
  title: z.string().min(1),
  kind: StageArtifactKindSchema,
  revision: z.number().int().min(1),
  seq: z.number().int().min(0),
  updatedAt: z.string().min(1),
  workspaceReleased: z.boolean(),
})

export const StageSnapshotSchema: z.ZodType<StageSnapshot> = z.object({
  swarmId: z.string(),
  head: z.number().int().min(0),
  artifacts: z.array(StageArtifactViewSchema),
})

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

export const SwarmStateEventRecordSchema: z.ZodType<SwarmStateEventRecord> = z.object({
  type: z.literal('plugin:agy-swarm/state'),
  data: SwarmProjectionSnapshotSchema,
})
