import { z } from 'zod'
import {
  normalizePromptSuggestionText,
  SWARM_MEMBER_ROLES,
  SWARM_MEMBER_STATES,
  SWARM_POST_KINDS,
} from '../constants.ts'
import {
  NullableSwarmProjectionSnapshotSchema,
  SwarmLatestPostSummarySchema,
  SwarmMemberViewSchema,
  SwarmProjectionSnapshotSchema,
  SwarmPromptSuggestionViewSchema,
  SwarmStallAlertSchema,
  SwarmTurnIndexEntrySchema,
  type SwarmTurnIndexEntry,
} from './projection.ts'
import {
  MemberManualPauseSchema,
  omitUndefined,
  StageArtifactKindSchema,
  StageArtifactViewSchema,
  SwarmChannelInfoSchema,
  WorkspaceDescriptorSchema,
  type SwarmCatalogModel,
  type SwarmModelEffortOption,
  type SwarmModelsApiResponse,
  type SwarmSessionExecutorSnapshot,
} from './stream.ts'
import type {
  DecoratedBoardMessage,
  StageSnapshot,
  SwarmGraphEdge,
  SwarmGraphNode,
  SwarmGraphSnapshot,
  SwarmProjectionSnapshot,
} from '../types.ts'
import { SwarmOverviewViewSchema, type SwarmOverviewView } from './view.ts'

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

const str = z.string()
const nonEmpty = str.min(1)
const num = z.number()
const int0 = num.int().min(0)
const bool = z.boolean()
const strArr = z.array(str)

export const StageSnapshotSchema: z.ZodType<StageSnapshot> = z.object({
  swarmId: str,
  head: int0,
  stageVersion: int0.optional(),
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

export interface SwarmTurnIndexResponse {
  readonly turns: Readonly<Record<string, SwarmTurnIndexEntry>>
}

export const DecoratedBoardMessageSchema: z.ZodType<DecoratedBoardMessage> = z
  .object({
    seq: int0,
    agent: str,
    text: str,
    time: str,
    channel: str,
    mentions: strArr,
    all: z.literal(true).optional(),
    channel_mentions: strArr.optional(),
    via_channel: strArr.optional(),
    kind: z.enum(SWARM_POST_KINDS).optional(),
    task_id: str.optional(),
    thread_id: str.optional(),
    targeting_incomplete: bool.optional(),
    addressed_members: strArr.optional(),
  })
  .transform((value) => omitUndefined<DecoratedBoardMessage>(value))

export const SwarmGraphNodeSchema: z.ZodType<SwarmGraphNode> = z.object({
  id: str,
  role: z.enum(SWARM_MEMBER_ROLES),
  state: z.enum(SWARM_MEMBER_STATES),
})

export const SwarmGraphEdgeSchema: z.ZodType<SwarmGraphEdge> = z.object({
  from: str,
  to: str,
  weight: num,
})

export const SwarmGraphSnapshotSchema: z.ZodType<SwarmGraphSnapshot> = z.object({
  nodes: z.array(SwarmGraphNodeSchema),
  edges: z.array(SwarmGraphEdgeSchema),
})

export const BoardMessagesResponseSchema: z.ZodType<BoardMessagesResponse> = z
  .object({
    messages: z.array(DecoratedBoardMessageSchema),
    head: num,
    tail_from_seq: num,
    trimmed: bool,
    note: str.nullable().optional(),
    incomplete_history: bool.optional(),
  })
  .transform((value) => omitUndefined<BoardMessagesResponse>(value))

export const BoardOverviewResponseSchema: z.ZodType<BoardOverviewResponse> = z.discriminatedUnion(
  'ok',
  [
    z.object({
      ok: z.literal(true),
      view: SwarmOverviewViewSchema.nullable(),
      head: num,
    }),
    z.object({
      ok: z.literal(false),
      error: str,
      view: z.null(),
      head: num,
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
      swarmId: nonEmpty,
      data: SwarmProjectionSnapshotSchema,
    }),
    z.object({
      event: z.literal('message'),
      swarmId: nonEmpty,
      data: DecoratedBoardMessageSchema,
    }),
    z.object({
      event: z.literal('stage'),
      swarmId: nonEmpty,
      data: StageSnapshotSchema,
    }),
  ])

export const SwarmStateEventRecordSchema: z.ZodType<SwarmStateEventRecord> = z.object({
  type: z.literal('plugin:agy-swarm/state'),
  data: SwarmProjectionSnapshotSchema,
})

export const SwarmTurnIndexResponseSchema: z.ZodType<SwarmTurnIndexResponse> = z.object({
  turns: z.record(str, SwarmTurnIndexEntrySchema),
})

export const SwarmSessionExecutorSchema: z.ZodType<SwarmSessionExecutorSnapshot> = z.object({
  provider: str,
  model: str,
  effort: str,
  createdAt: int0,
  rev: int0,
})

export const SwarmModelEffortOptionSchema: z.ZodType<SwarmModelEffortOption> = z.object({
  id: nonEmpty,
  name: str,
})

export const SwarmCatalogModelSchema: z.ZodType<SwarmCatalogModel> = z
  .object({
    provider: nonEmpty,
    id: nonEmpty,
    display_name: str,
    efforts: z.array(SwarmModelEffortOptionSchema),
    defaultEffort: nonEmpty.optional(),
    metadata_status: z.enum(['ready', 'unavailable']),
  })
  .transform((value) => omitUndefined<SwarmCatalogModel>(value))

export const SwarmModelsApiResponseSchema: z.ZodType<SwarmModelsApiResponse> = z
  .object({
    models: z.array(SwarmCatalogModelSchema),
    unavailable_providers: z.array(str).optional(),
  })
  .transform((value) => omitUndefined<SwarmModelsApiResponse>(value))
