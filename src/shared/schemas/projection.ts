import { z } from 'zod'
import {
  MEMBER_MANUAL_PAUSE_STATES,
  normalizePromptSuggestionText,
  SWARM_MEMBER_ROLES,
  SWARM_MEMBER_PHASES,
  SWARM_MEMBER_STATES,
  SWARM_MONITOR_MODES,
  SWARM_PROMPT_SUGGESTION_MAX_CHARS,
  SWARM_PUBLIC_ROLES,
} from '../constants.ts'
import { omitUndefined, SwarmChannelInfoSchema, WorkspaceDescriptorSchema } from './stream.ts'
import type {
  SwarmLatestPostSummary,
  SwarmMemberView,
  SwarmProjectionSnapshot,
  SwarmPromptSuggestionView,
  SwarmStallAlert,
} from '../types.ts'

const str = z.string()
const num = z.number()
const bool = z.boolean()
const nonEmpty = str.min(1)
const nonNegInt = num.int().min(0)

export const SwarmMemberViewSchema: z.ZodType<SwarmMemberView> = z
  .object({
    name: str,
    role: z.enum(SWARM_MEMBER_ROLES),
    state: z.enum(SWARM_MEMBER_STATES),
    phase: z.enum(SWARM_MEMBER_PHASES).optional(),
    status: z.enum(['starting', 'working', 'waiting', 'stopped']),
    paused: bool,
    pauseState: z.enum(MEMBER_MANUAL_PAUSE_STATES).optional(),
    finished: bool,
    parked_on: str,
    read: num,
    last_post: str,
    last_park_blocked_seq: num.optional(),
    unread: num.optional(),
    node: str.optional(),
    last_seen: str.optional(),
    model: str,
    channels: z.array(str),
    home_channel: str,
    workspace: WorkspaceDescriptorSchema.nullable(),
    workspaces: z.array(WorkspaceDescriptorSchema).optional(),
    fork_of: str.nullable(),
    killed: bool,
    conversation_id: str.nullable(),
    dsh_session_id: str.optional(),
    duty: z.literal('verifier').optional(),
    public_role: z.enum(SWARM_PUBLIC_ROLES).optional(),
    confinement: z.enum(['verified', 'unverified']).optional(),
    legacy_role_origin: z.literal('verifier').optional(),
    thread_id: str.optional(),
    task_id: str.optional(),
    retired: bool.optional(),
  })
  .transform((value) => omitUndefined<SwarmMemberView>(value))

export const SwarmLatestPostSummarySchema: z.ZodType<SwarmLatestPostSummary> = z.object({
  seq: num,
  agent: str,
  channel: str,
  time: str,
  preview: str,
})

export const SwarmPromptSuggestionViewSchema: z.ZodType<SwarmPromptSuggestionView> = z
  .object({
    text: z.preprocess(
      (value) => normalizePromptSuggestionText(value) ?? '',
      nonEmpty.max(SWARM_PROMPT_SUGGESTION_MAX_CHARS),
    ),
    seq: nonNegInt,
    updatedAt: nonEmpty.optional(),
  })
  .transform((value) => omitUndefined<SwarmPromptSuggestionView>(value))

export const SwarmStallAlertSchema: z.ZodType<SwarmStallAlert> = z
  .object({
    incident_key: nonEmpty,
    since_iso: nonEmpty,
    board_seq: nonNegInt,
    reason: nonEmpty,
    idle_ms: num.int().nonnegative().optional(),
  })
  .transform((value) => omitUndefined<SwarmStallAlert>(value))

export const SwarmProjectionSnapshotSchema: z.ZodType<SwarmProjectionSnapshot> = z
  .object({
    swarmId: str,
    title: str,
    head: num,
    round_start_seq: nonNegInt.optional(),
    finished: bool,
    counts: z.object({
      members: num,
      live: num,
      waiting: num,
      working: num,
      killed: num,
    }),
    members: z.array(SwarmMemberViewSchema),
    channels: z.array(SwarmChannelInfoSchema),
    latest_post: SwarmLatestPostSummarySchema.nullable().optional(),
    prompt_suggestion: SwarmPromptSuggestionViewSchema.nullable().optional(),
    task_version: nonNegInt.optional(),
    event_head: nonNegInt.optional(),
    monitor_mode: z.enum(SWARM_MONITOR_MODES).optional(),
    monitor_threshold_ms: num.int().positive().optional(),
    stall_alert: SwarmStallAlertSchema.nullable().optional(),
    monitor_status_note: str.nullable().optional(),
  })
  .transform((value) => omitUndefined<SwarmProjectionSnapshot>(value))

export const NullableSwarmProjectionSnapshotSchema: z.ZodType<SwarmProjectionSnapshot | null> =
  SwarmProjectionSnapshotSchema.nullable()

export type SwarmActivationProjection = number | null

export interface SwarmTurnIndexEntry {
  readonly finished: boolean
  readonly hasWorkers: boolean
}

export const SwarmActivationProjectionSchema: z.ZodType<SwarmActivationProjection> =
  nonNegInt.nullable()

export const SwarmTurnIndexEntrySchema: z.ZodType<SwarmTurnIndexEntry> = z.object({
  finished: bool,
  hasWorkers: bool,
})
