import { z } from 'zod'
import { SWARM_MEMBER_ROLES, SWARM_MEMBER_STATES, SWARM_POST_KINDS } from './constants.ts'
import {
  NullableSwarmProjectionSnapshotSchema,
  SwarmLatestPostSummarySchema,
  SwarmMemberViewSchema,
  SwarmProjectionSnapshotSchema,
  SwarmPromptSuggestionViewSchema,
  SwarmStallAlertSchema,
} from './projection-schemas.ts'
import {
  MemberManualPauseSchema,
  omitUndefined,
  StageArtifactKindSchema,
  StageArtifactViewSchema,
  SwarmChannelInfoSchema,
  WorkspaceDescriptorSchema,
} from './stream-schemas.ts'
import type {
  DecoratedBoardMessage,
  StageSnapshot,
  SwarmGraphEdge,
  SwarmGraphNode,
  SwarmGraphSnapshot,
  SwarmProjectionSnapshot,
} from './types.ts'
import { SwarmOverviewViewSchema, type SwarmOverviewView } from './view-schema.ts'
import { normalizePromptSuggestionText } from './prompt-suggestion.ts'

export {
  MemberManualPauseSchema,
  normalizePromptSuggestionText,
  NullableSwarmProjectionSnapshotSchema,
  StageArtifactKindSchema,
  StageArtifactViewSchema,
  SwarmChannelInfoSchema,
  SwarmLatestPostSummarySchema,
  SwarmMemberViewSchema,
  SwarmProjectionSnapshotSchema,
  SwarmPromptSuggestionViewSchema,
  SwarmStallAlertSchema,
  WorkspaceDescriptorSchema,
}

export const StageSnapshotSchema: z.ZodType<StageSnapshot> = z.object({
  swarmId: z.string(),
  head: z.number().int().min(0),
  stageVersion: z.number().int().min(0).optional(),
  artifacts: z.array(StageArtifactViewSchema),
})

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
