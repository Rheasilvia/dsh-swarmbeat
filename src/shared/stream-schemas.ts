import { z } from 'zod'
import {
  MEMBER_MANUAL_PAUSE_STATES,
  STAGE_ARTIFACT_KINDS,
  STAGE_ARTIFACT_SOURCES,
  SWARM_WORKSPACE_MODES,
} from './constants.ts'
import type {
  MemberManualPause,
  StageArtifactView,
  StageSnapshot,
  SwarmChannelInfo,
  WorkspaceDescriptor,
} from './types.ts'

export function omitUndefined<T>(value: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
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
  .transform((value) => omitUndefined<WorkspaceDescriptor>(value))

export const MemberManualPauseSchema: z.ZodType<MemberManualPause> = z.object({
  id: z.string().min(1),
  session: z.string().min(1),
  turn: z.number().int().nonnegative(),
  state: z.enum(MEMBER_MANUAL_PAUSE_STATES),
  brief: z.string(),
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
  .transform((value) => omitUndefined<SwarmChannelInfo>(value))

export const StageArtifactKindSchema = z.enum(STAGE_ARTIFACT_KINDS)

export const StageArtifactViewSchema: z.ZodType<StageArtifactView> = z.object({
  source: z.enum(STAGE_ARTIFACT_SOURCES).optional(),
  explicit: z.boolean().optional(),
  fileMissing: z.boolean().optional(),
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
  generationId: z.string().min(1).optional(),
})

export const StageSnapshotSchema: z.ZodType<StageSnapshot> = z.object({
  swarmId: z.string(),
  head: z.number().int().min(0),
  stageVersion: z.number().int().min(0).optional(),
  artifacts: z.array(StageArtifactViewSchema),
})
