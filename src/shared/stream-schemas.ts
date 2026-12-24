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
  SwarmChannelInfo,
  WorkspaceDescriptor,
} from './types.ts'

export function omitUndefined<T>(value: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

const str = z.string()
const nonEmpty = str.min(1)
const bool = z.boolean()

export const WorkspaceDescriptorSchema: z.ZodType<WorkspaceDescriptor> = z
  .object({
    kind: z.enum(SWARM_WORKSPACE_MODES),
    path: str,
    owned: bool,
    worktree: bool.optional(),
    note: str.optional(),
    forked_from: str.optional(),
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
  target: nonEmpty,
  title: nonEmpty,
  kind: StageArtifactKindSchema,
  revision: z.number().int().min(1),
  seq: z.number().int().min(0),
  updatedAt: nonEmpty,
  workspaceReleased: bool,
  generationId: nonEmpty.optional(),
})
