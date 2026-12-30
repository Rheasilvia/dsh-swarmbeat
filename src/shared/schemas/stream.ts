import { z } from 'zod'
import {
  MEMBER_MANUAL_PAUSE_STATES,
  STAGE_ARTIFACT_KINDS,
  STAGE_ARTIFACT_SOURCES,
  SWARM_WORKSPACE_MODES,
} from '../constants.ts'
import type {
  MemberManualPause,
  StageArtifactView,
  SwarmChannelInfo,
  WorkspaceDescriptor,
} from '../types.ts'

export function omitUndefined<T>(value: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

const str = z.string()
const nonEmpty = str.min(1)
const bool = z.boolean()
const nonNegInt = z.number().int().min(0)

export const WorkspaceDescriptorSchema: z.ZodType<WorkspaceDescriptor> = z
  .object({
    kind: z.enum(SWARM_WORKSPACE_MODES),
    path: str,
    owned: bool,
    worktree: bool.optional(),
    note: str.optional(),
    forked_from: str.optional(),
    id: nonEmpty.optional(),
    source_id: nonEmpty.optional(),
    baseline_id: nonEmpty.optional(),
  })
  .transform((value) => omitUndefined<WorkspaceDescriptor>(value))

export const MemberManualPauseSchema: z.ZodType<MemberManualPause> = z.object({
  id: nonEmpty,
  session: nonEmpty,
  turn: z.number().int().nonnegative(),
  state: z.enum(MEMBER_MANUAL_PAUSE_STATES),
  brief: str,
})

export const SwarmChannelInfoSchema: z.ZodType<SwarmChannelInfo> = z
  .object({
    name: str,
    topic: str,
    created_by: str,
    archived: bool,
    default: bool,
    subscribers: z.array(str).optional(),
  })
  .transform((value) => omitUndefined<SwarmChannelInfo>(value))

export const StageArtifactKindSchema = z.enum(STAGE_ARTIFACT_KINDS)

export const StageArtifactViewSchema: z.ZodType<StageArtifactView> = z.object({
  source: z.enum(STAGE_ARTIFACT_SOURCES).optional(),
  explicit: bool.optional(),
  fileMissing: bool.optional(),
  id: nonEmpty,
  dedupeKey: nonEmpty,
  member: nonEmpty,
  workspaceMode: z.enum(SWARM_WORKSPACE_MODES),
  workspaceId: nonEmpty.optional(),
  workspaceIdentity: nonEmpty.optional(),
  target: nonEmpty,
  title: nonEmpty,
  kind: StageArtifactKindSchema,
  revision: z.number().int().min(1),
  seq: z.number().int().min(0),
  updatedAt: nonEmpty,
  workspaceReleased: bool,
  generationId: nonEmpty.optional(),
})

export interface SwarmExecutorModelConfig {
  readonly provider: string
  readonly model: string
  readonly effort: string
}

export function formatExecutorRootKey(sessionId: string, createdAt: number): string {
  return JSON.stringify([sessionId, createdAt])
}

export function parseExecutorRootSessionId(key: string): string | null {
  try {
    const parsed: unknown = JSON.parse(key)
    return Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : null
  } catch {
    return null
  }
}

export interface SwarmModelEffortOption {
  readonly id: string
  readonly name: string
}

export type SwarmModelMetadataStatus = 'ready' | 'unavailable'

export interface SwarmCatalogModel {
  readonly provider: string
  readonly id: string
  readonly display_name: string
  readonly efforts: readonly SwarmModelEffortOption[]
  readonly defaultEffort?: string
  readonly metadata_status: SwarmModelMetadataStatus
}

export interface SwarmSessionExecutorSnapshot extends SwarmExecutorModelConfig {
  readonly createdAt: number
  readonly rev: number
}

export interface SwarmModelsApiResponse {
  readonly models: readonly SwarmCatalogModel[]
  readonly unavailable_providers?: readonly string[]
}

export const SwarmSessionExecutorSchema: z.ZodType<SwarmSessionExecutorSnapshot> = z.object({
  provider: str,
  model: str,
  effort: str,
  createdAt: nonNegInt,
  rev: nonNegInt,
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
