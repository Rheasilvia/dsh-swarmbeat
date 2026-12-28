import type {
  MEMBER_MANUAL_PAUSE_STATES,
  STAGE_ARTIFACT_KINDS,
  STAGE_ARTIFACT_SOURCES,
  SWARM_ACTION_NAMES,
  SWARM_ADD_ERROR_CODES,
  SWARM_ADDABLE_ROLES,
  SWARM_CHANNEL_OPS,
  SWARM_DISPLAY_COMMANDS,
  SWARM_MEMBER_DUTIES,
  SWARM_MEMBER_PHASES,
  SWARM_MEMBER_ROLES,
  SWARM_MEMBER_STATES,
  SWARM_MONITOR_MODES,
  SWARM_POST_KINDS,
  SWARM_PROMPT_VARIANTS,
  SWARM_PUBLIC_ROLES,
  SWARM_REGISTERED_COMMANDS,
  SWARM_THREAD_OPS,
  SWARM_TOOL_NAMES,
  SWARM_WAKE_MODES,
  SWARM_WORKSPACE_MODES,
} from './constants.ts'
import type { PostRoute } from './delivery.ts'

export type SwarmMemberRole = (typeof SWARM_MEMBER_ROLES)[number]
export type SwarmPublicRole = (typeof SWARM_PUBLIC_ROLES)[number]
export type SwarmAddableRole = (typeof SWARM_ADDABLE_ROLES)[number]
export type SwarmMemberDuty = (typeof SWARM_MEMBER_DUTIES)[number]
export type MemberConfinementState = 'verified' | 'unverified'
export type BoardPostKind = (typeof SWARM_POST_KINDS)[number]
export type SwarmMonitorMode = (typeof SWARM_MONITOR_MODES)[number]
export type SwarmMemberState = (typeof SWARM_MEMBER_STATES)[number]
export type SwarmMemberPhase = (typeof SWARM_MEMBER_PHASES)[number]
export type SwarmWakeMode = (typeof SWARM_WAKE_MODES)[number]
export type SwarmWorkspaceMode = (typeof SWARM_WORKSPACE_MODES)[number]
export type SwarmPromptVariant = (typeof SWARM_PROMPT_VARIANTS)[number]
export type ForkSourceState = 'active' | 'stopped' | 'killed'
export type SwarmToolName = (typeof SWARM_TOOL_NAMES)[number]
export type StageArtifactKind = (typeof STAGE_ARTIFACT_KINDS)[number]
export type StageArtifactSource = (typeof STAGE_ARTIFACT_SOURCES)[number]
export type MemberManualPauseState = (typeof MEMBER_MANUAL_PAUSE_STATES)[number]

export interface MemberManualPause {
  readonly id: string
  readonly session: string
  readonly turn: number
  readonly state: MemberManualPauseState
  readonly brief: string
}
export type SwarmActionName = (typeof SWARM_ACTION_NAMES)[number]
export type SwarmThreadOp = (typeof SWARM_THREAD_OPS)[number]
export type SwarmChannelOp = (typeof SWARM_CHANNEL_OPS)[number]
export type SwarmAddErrorCode = (typeof SWARM_ADD_ERROR_CODES)[number]
export type SwarmRegisteredCommand = (typeof SWARM_REGISTERED_COMMANDS)[number]
export type SwarmDisplayCommand = (typeof SWARM_DISPLAY_COMMANDS)[number]

export interface WorkspaceDescriptor {
  readonly id?: string
  readonly source_id?: string
  readonly baseline_id?: string
  readonly kind: SwarmWorkspaceMode
  readonly path: string
  readonly owned: boolean
  readonly worktree?: boolean
  readonly note?: string
  readonly forked_from?: string
}

export interface NativeMemberRecord {
  readonly conversation_id: string | null
  readonly model: string
  readonly role: SwarmMemberRole
  readonly wake_mode: SwarmWakeMode
  readonly wait_since: number
  readonly last_read_seq: number
  readonly last_nudged_seq: number
  readonly last_park_blocked_seq: number
  readonly killed: boolean
  readonly added_by: string | null
  readonly channels: readonly string[]
  readonly desired_state: string
  readonly desired_model: string
  readonly applied_model: string
  readonly phase: SwarmMemberPhase
}

export interface NativeMembersFile {
  readonly title: string
  readonly members: Readonly<Record<string, NativeMemberRecord>>
}

export interface MemberTaskReference {
  readonly thread_id?: string
  readonly task_id?: string
}

export interface RuntimeMemberRecord extends MemberTaskReference {
  readonly status: 'starting' | 'working' | 'waiting' | 'stopped'
  readonly paused: boolean
  readonly finished: boolean
  readonly fork_of: string | null
  readonly workspace: WorkspaceDescriptor | null
  readonly workspaces?: readonly WorkspaceDescriptor[]
  readonly boardToolsUnlocked: boolean
  readonly manual_pause?: MemberManualPause | null
  readonly notified_seqs?: readonly number[]
  readonly step_count: number
  readonly created_at: string
  readonly updated_at: string
  readonly dsh_subagent_name?: string
  readonly dsh_session_id?: string
  readonly dsh_last_turn_end?: number
  readonly board_tools_unlock_pending?: boolean
  readonly duty?: SwarmMemberDuty
  readonly public_role?: SwarmPublicRole
  readonly confinement?: MemberConfinementState
  readonly legacy_role_origin?: 'verifier'
  readonly retired?: boolean
  readonly retired_at?: string
  readonly retired_seq?: number
}

export interface SwarmStallAlert {
  readonly incident_key: string
  readonly since_iso: string
  readonly board_seq: number
  readonly reason: string
  readonly idle_ms?: number
}

export interface RuntimeStateFile {
  readonly lifecycle?: {
    readonly event_seq: number
    readonly board_seq: number
    readonly done_seq?: number
  }
  readonly format_version?: number
  readonly legacy_through_seq?: number
  readonly swarm_id: string
  readonly workspace_root?: string
  readonly created_at: string
  readonly finished: boolean
  readonly members: Readonly<Record<string, RuntimeMemberRecord>>
  readonly prompt_suggestion?: SwarmPromptSuggestionView | null
  readonly monitor_mode?: SwarmMonitorMode
  readonly monitor_mode_explicit?: boolean
  readonly monitor_tick_key?: string
  readonly monitor_threshold_ms?: number
  readonly stall_alert?: SwarmStallAlert | null
}

export interface SwarmMemberRecord extends NativeMemberRecord, RuntimeMemberRecord {
  readonly name: string
  readonly sees_all_channels?: boolean
}

export interface BoardPostRecord {
  readonly route?: PostRoute
  readonly seq: number
  readonly agent: string
  readonly text: string
  readonly time: string
  readonly channel?: string
  readonly request_id?: string
  readonly request_hash?: string
  readonly kind?: BoardPostKind
  readonly task_id?: string
  readonly thread_id?: string
  readonly assign_ver?: number
  readonly directed_brief?: true
  readonly broadcast?: true
}

export type BoardControlOperation =
  | {
      readonly op: 'create'
      readonly channel: string
      readonly topic: string
    }
  | {
      readonly op: 'archive'
      readonly channel: string
    }
  | {
      readonly op: 'subscribe' | 'unsubscribe'
      readonly channel: string
      readonly members: readonly string[]
      readonly prev: Readonly<Record<string, readonly string[]>>
      readonly next: Readonly<Record<string, readonly string[]>>
    }

export interface BoardControlRecord {
  readonly seq: number
  readonly agent: string
  readonly time: string
  readonly control: BoardControlOperation
}

export type BoardRecord = BoardPostRecord | BoardControlRecord

export type DeliveryOutcomeStatus =
  'unknown_target' | 'suppressed' | 'queued' | 'admitted' | 'failed' | 'unknown'

export type RecipientReadStatus = 'read' | 'unread' | 'unknown'

export interface RecipientDeliveryReceipt {
  readonly recipient: string
  readonly status: DeliveryOutcomeStatus
  readonly read_status: RecipientReadStatus
  readonly path?: 'wake' | 'in_turn' | 'brief'
  readonly reason?: string
  readonly updated_at?: string
}

export interface PostDeliveryDetail {
  readonly seq: number
  readonly legacy: boolean
  readonly unresolved: readonly string[]
  readonly recipients: readonly RecipientDeliveryReceipt[]
  readonly warnings: readonly string[]
}

export type BoardSearchDirection = 'authored' | 'addressed' | 'either'

export interface DecoratedBoardMessage {
  readonly seq: number
  readonly agent: string
  readonly text: string
  readonly time: string
  readonly channel: string
  readonly mentions: readonly string[]
  readonly all?: true
  readonly channel_mentions?: readonly string[]
  readonly via_channel?: readonly string[]
  readonly kind?: BoardPostKind
  readonly task_id?: string
  readonly thread_id?: string
  readonly targeting_incomplete?: boolean
  readonly addressed_members?: readonly string[]
}

export interface SwarmChannelInfo {
  readonly name: string
  readonly topic: string
  readonly created_by: string
  readonly archived: boolean
  readonly default: boolean
  readonly subscribers?: readonly string[]
}

export interface SwarmMemberView extends MemberTaskReference {
  readonly name: string
  readonly role: SwarmMemberRole
  readonly state: SwarmMemberState
  readonly phase?: SwarmMemberPhase
  readonly pauseState?: MemberManualPauseState
  readonly status: RuntimeMemberRecord['status']
  readonly paused: boolean
  readonly finished: boolean
  readonly parked_on: string
  readonly read: number
  readonly last_post: string
  readonly last_park_blocked_seq?: number
  readonly unread?: number
  readonly node?: string
  readonly last_seen?: string
  readonly model: string
  readonly channels: readonly string[]
  readonly home_channel: string
  readonly workspace: WorkspaceDescriptor | null
  readonly workspaces?: readonly WorkspaceDescriptor[]
  readonly fork_of: string | null
  readonly killed: boolean
  readonly conversation_id: string | null
  readonly dsh_session_id?: string
  readonly duty?: SwarmMemberDuty
  readonly public_role?: SwarmPublicRole
  readonly confinement?: MemberConfinementState
  readonly legacy_role_origin?: 'verifier'
  readonly retired?: boolean
}

export interface SwarmStatusCounts {
  readonly members: number
  readonly live: number
  readonly waiting: number
  readonly working: number
  readonly killed: number
}

export interface SwarmStatusSnapshot {
  readonly title: string
  readonly head: number
  readonly tail_from_seq?: number
  readonly finished: boolean
  readonly killedCount: number
  readonly counts: SwarmStatusCounts
  readonly members: readonly SwarmMemberView[]
}

export interface SwarmGraphNode {
  readonly id: string
  readonly role: SwarmMemberRole
  readonly state: SwarmMemberState
}

export interface SwarmGraphEdge {
  readonly from: string
  readonly to: string
  readonly weight: number
}

export interface SwarmGraphSnapshot {
  readonly nodes: readonly SwarmGraphNode[]
  readonly edges: readonly SwarmGraphEdge[]
}

export interface SwarmLatestPostSummary {
  readonly seq: number
  readonly agent: string
  readonly channel: string
  readonly time: string
  readonly preview: string
}

export interface SwarmPromptSuggestionView {
  readonly text: string
  readonly seq: number
  readonly updatedAt?: string
}

export interface SwarmProjectionSnapshot {
  readonly swarmId: string
  readonly title: string
  readonly head: number
  readonly round_start_seq?: number
  readonly finished: boolean
  readonly counts: SwarmStatusCounts
  readonly members: readonly SwarmMemberView[]
  readonly channels: readonly SwarmChannelInfo[]
  readonly latest_post?: SwarmLatestPostSummary | null
  readonly prompt_suggestion?: SwarmPromptSuggestionView | null
  readonly task_version?: number
  readonly event_head?: number
  readonly monitor_mode?: SwarmMonitorMode
  readonly monitor_threshold_ms?: number
  readonly stall_alert?: SwarmStallAlert | null
  readonly monitor_status_note?: string | null
}

export interface SwarmModelDescriptor {
  readonly provider: string
  readonly id: string
  readonly display_name: string
  readonly quota_remaining: number | null
  readonly quota_resets: string | null
}

export interface StageArtifactView {
  readonly source?: StageArtifactSource | undefined
  readonly explicit?: boolean | undefined
  readonly fileMissing?: boolean | undefined
  readonly id: string
  readonly dedupeKey: string
  readonly member: string
  readonly workspaceMode: SwarmWorkspaceMode
  readonly workspaceId?: string | undefined
  readonly workspaceIdentity?: string | undefined
  readonly target: string
  readonly title: string
  readonly kind: StageArtifactKind
  readonly revision: number
  readonly seq: number
  readonly updatedAt: string
  readonly workspaceReleased: boolean
  readonly generationId?: string | undefined
}

export interface StageSnapshot {
  readonly swarmId: string
  readonly head: number
  readonly stageVersion?: number | undefined
  readonly artifacts: readonly StageArtifactView[]
}
