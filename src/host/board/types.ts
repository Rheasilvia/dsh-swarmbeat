import {
  NATIVE_MEMBER_KEYS,
  WorkspaceDescriptorSchema,
  type BoardPostKind,
  type BoardPostRecord,
  type BoardRecord,
  type BoardSearchDirection,
  type DecoratedBoardMessage,
  type DeliveryOutcomeStatus,
  type MemberConfinementState,
  type MemberManualPause,
  type MemberTaskReference,
  type PostRoute,
  type RuntimeMemberRecord,
  type SwarmChannelInfo,
  type SwarmMemberDuty,
  type SwarmMemberPhase,
  type SwarmMemberRecord,
  type SwarmMemberRole,
  type SwarmMonitorMode,
  type SwarmPromptSuggestionView,
  type SwarmPublicRole,
  type SwarmStallAlert,
  type SwarmStatusSnapshot,
  type SwarmWakeMode,
  type WorkspaceDescriptor,
} from '@shared'
import {
  isControlRecord,
  postsFromMessages,
  type BoardFormatPolicy,
  type PersistedSwarmStatus,
} from '@host/persistence'

import type { BoardRateLimiter } from './messaging/limiter.ts'

export { isControlRecord, postsFromMessages, type PersistedSwarmStatus }

export interface BoardOptions {
  readonly canDeliverMonitorAlert?: (seq: number, member: SwarmMemberRecord) => boolean
  readonly dir: string
  readonly swarmId?: string
  readonly workspaceRoot?: string
  readonly fallbackWorkspaceRoot?: string
  readonly readOnly?: boolean
  readonly recoverOnMount?: boolean
  readonly liveMemberStates?: ReadonlyMap<string, 'idle' | 'running'>
  readonly rateLimiter?: BoardRateLimiter
  readonly formatPolicy?: BoardFormatPolicy
  readonly onMigrationInvalidated?: (dir: string) => void
}

export interface BoardRosterOptions {
  readonly readOnly: boolean
  readonly records: readonly BoardRecord[]
  readonly swarmId: string
  readonly workspaceRoot: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly recoverOnMount?: boolean
  readonly assertWritable?: () => void
  readonly liveMemberStates?: ReadonlyMap<string, 'idle' | 'running'>
  readonly formatPolicy?: BoardFormatPolicy
  readonly onChange: () => void
}

export interface AddMemberInput extends MemberTaskReference {
  readonly name: string
  readonly role?: SwarmMemberRole
  readonly conversation_id?: string | null
  readonly model?: string
  readonly desired_state?: string
  readonly desired_model?: string
  readonly applied_model?: string
  readonly phase?: SwarmMemberPhase
  readonly wake_mode?: SwarmWakeMode
  readonly wait_since?: number
  readonly last_read_seq?: number
  readonly last_nudged_seq?: number
  readonly last_park_blocked_seq?: number
  readonly killed?: boolean
  readonly channels?: readonly string[]
  readonly added_by?: string | null
  readonly status?: RuntimeMemberRecord['status']
  readonly paused?: boolean
  readonly finished?: boolean
  readonly workspace?: WorkspaceDescriptor | null
  readonly workspaces?: readonly WorkspaceDescriptor[]
  readonly fork_of?: string | null
  readonly boardToolsUnlocked?: boolean
  readonly step_count?: number
  readonly dsh_subagent_name?: string
  readonly dsh_session_id?: string
  readonly duty?: SwarmMemberDuty
  readonly public_role?: SwarmPublicRole
  readonly confinement?: MemberConfinementState
  readonly legacy_role_origin?: 'verifier'
}

export interface MutableMemberRecord extends MemberTaskReference {
  name: string
  role: SwarmMemberRole
  conversation_id: string | null
  model: string
  desired_state: string
  desired_model: string
  applied_model: string
  phase: SwarmMemberPhase
  wake_mode: SwarmWakeMode
  wait_since: number
  last_read_seq: number
  last_nudged_seq: number
  last_park_blocked_seq: number
  killed: boolean
  channels: string[]
  added_by: string | null
  status: RuntimeMemberRecord['status']
  paused: boolean
  finished: boolean
  workspace: WorkspaceDescriptor | null
  workspaces?: readonly WorkspaceDescriptor[]
  fork_of: string | null
  boardToolsUnlocked: boolean
  manual_pause?: MemberManualPause | null
  notified_seqs?: readonly number[]
  step_count: number
  created_at: string
  updated_at: string
  dsh_subagent_name?: string
  dsh_session_id?: string
  dsh_last_turn_end?: number
  sees_all_channels?: boolean
  board_tools_unlock_pending?: boolean
  duty?: SwarmMemberDuty
  public_role?: SwarmPublicRole
  confinement?: MemberConfinementState
  legacy_role_origin?: 'verifier'
  retired?: boolean
  retired_at?: string
  retired_seq?: number
}

export interface MemberMetadataPatch {
  readonly notified_seqs?: readonly number[]
  readonly conversation_id?: string | null
  readonly dsh_subagent_name?: string
  readonly dsh_session_id?: string
  readonly dsh_last_turn_end?: number
  readonly fork_of?: string | null
  readonly workspace?: WorkspaceDescriptor | null
  readonly workspaces?: readonly WorkspaceDescriptor[]
  readonly step_count?: number
  readonly sees_all_channels?: boolean
  readonly last_read_seq?: number
  readonly last_nudged_seq?: number
  readonly last_park_blocked_seq?: number
  readonly desired_state?: string
  readonly confinement?: MemberConfinementState
  readonly duty?: SwarmMemberDuty
  readonly public_role?: SwarmPublicRole
}

export interface AppendPostInput {
  readonly to: readonly string[]
  readonly monitorAlert?: true
  readonly agent: string
  readonly text: string
  readonly channel?: string | null
  readonly system?: boolean
  readonly request_id?: string | null
  readonly suggest_prompt?: string | null
  readonly kind?: BoardPostKind | null
  readonly task_id?: string | null
  readonly thread_id?: string | null
  readonly assign_ver?: number
  readonly directed_brief?: true
  readonly deferBroadcast?: boolean
  readonly closesRound?: boolean
  readonly skipSelfRead?: boolean
  readonly validateRoute?: (route: PostRoute) => void
  readonly beforeCommit?: () => void
  readonly onCommitted?: (record: BoardPostRecord) => void
}

export interface AppendPostResult {
  readonly seq: number
  readonly message: DecoratedBoardMessage
  readonly warnings: readonly string[]
  readonly duplicate?: boolean
}

export interface ReadBoardOptions {
  readonly since?: number | null
  readonly limit?: number
  readonly seqs?: readonly number[] | null
  readonly channel?: string | null
  readonly maxBytes?: number
  readonly advance?: boolean
  readonly acknowledgeMentions?: 'tool' | 'park_guard'
  readonly member?: string | null
  readonly direction?: BoardSearchDirection
  readonly kind?: BoardPostKind | null
  readonly task_id?: string | null
  readonly thread_id?: string | null
  readonly query?: string | null
  readonly include_delivery?: boolean
}

export interface ReadBoardResult {
  readonly messages: readonly DecoratedBoardMessage[]
  readonly head: number
  readonly tail_from_seq: number
  readonly next_since?: number
  readonly trimmed: boolean
  readonly cut_note: string | null
  readonly missed_note: string | null
  readonly note: string | null
  readonly targeting_incomplete?: boolean
}

export interface BoardSnapshot {
  readonly swarm_id: string
  readonly title: string
  readonly finished: boolean
  readonly head: number
  readonly created_at: string
  readonly killedCount: number
  readonly counts: SwarmStatusSnapshot['counts']
  readonly members: readonly SwarmStatusSnapshot['members'][number][]
  readonly channels: readonly SwarmChannelInfo[]
}

export interface InternalChannelState {
  name: string
  topic: string
  created_by: string
  archived: boolean
  default: boolean
}

export interface ChannelCreateInput {
  readonly name: string
  readonly topic?: string
  readonly by?: string
  readonly archived?: boolean
}

export interface ChannelSubscriptionInput {
  readonly name?: string
  readonly channel: string
  readonly by?: string
}

export interface ChannelArchiveInput {
  readonly name: string
  readonly by?: string
}

export interface ValidatedPostOutput {
  readonly body: string
  readonly channel: string
}

export interface DetailedMemberTransition {
  readonly member: SwarmMemberRecord
  readonly unlockedBoardTools: boolean
}

export interface ValidatePostInput {
  readonly agent: string
  readonly text: string
  readonly channel?: string | null
}

export interface BoardReadView {
  readonly swarmId: string
  readonly title: string
  readonly finished: boolean
  readonly promptSuggestion: SwarmPromptSuggestionView | null
  readonly createdAt: string
  readonly head: number
  readonly records: readonly BoardRecord[]
  readonly membersMap: ReadonlyMap<string, MutableMemberRecord>
  readonly channelsMap: ReadonlyMap<string, InternalChannelState>
  readonly taskVersion?: number
  readonly eventHead?: number
  readonly firstMissingSeq?: number | null
  readonly allowsDelivery?: (member: SwarmMemberRecord, seq: number) => boolean
  readonly getRecordedTargets?: (seq: number) => readonly string[] | null
  readonly roundStartSeq?: number
  readonly isUnread: (seq: number, name: string, cursor: number) => boolean
  readonly monitorMode?: SwarmMonitorMode
  readonly monitorThresholdMs?: number
  readonly stallAlert?: SwarmStallAlert | null
  readonly monitorStatusNote?: string | null
}

export const NATIVE_KEY_SET = new Set<string>(NATIVE_MEMBER_KEYS)

export function summarizePostText(text: string): string {
  const firstLine =
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, ' ').trim())
      .find((line) => line.length > 0) ?? ''
  if (firstLine.length <= 140) return firstLine
  return `${firstLine.slice(0, 139)}…`
}

export interface LookupRequestInput {
  readonly to?: readonly string[]
  readonly directed_brief?: true
  readonly agent: string
  readonly request_id?: string | null
  readonly text: string
  readonly channel?: string | null
  readonly suggest_prompt?: string | null
  readonly kind?: AppendPostInput['kind']
  readonly task_id?: string | null
  readonly thread_id?: string | null
  readonly assign_ver?: number
  readonly deferBroadcast?: boolean
  readonly closesRound?: boolean
}

export interface RecordDeliveryInput {
  readonly delivery_id?: string
  readonly seq: number
  readonly recipient: string
  readonly status: DeliveryOutcomeStatus
  readonly path?: 'wake' | 'in_turn' | 'brief'
  readonly reason?: string
  readonly roundStartSeq?: number
}

export function parseRuntimeWorkspaces(raw: unknown): readonly WorkspaceDescriptor[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const parsed = WorkspaceDescriptorSchema.array().safeParse(raw)
  return parsed.success && parsed.data.length > 0 ? parsed.data : undefined
}
