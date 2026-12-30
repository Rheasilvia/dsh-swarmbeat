import type {
  DecoratedBoardMessage,
  ForkSourceState,
  MemberConfinementState,
  MemberManualPause,
  SwarmMemberDuty,
  SwarmMemberRecord,
  SwarmMemberRole,
  SwarmModelDescriptor,
  SwarmModelEffortOption,
  SwarmProjectionSnapshot,
  SwarmPublicRole,
  SwarmWorkspaceMode,
  WorkspaceDescriptor,
} from '@shared'
import type { AssembledPromptSection } from '@host/agent'

export interface SwarmPromptTarget {
  readonly name: string
  readonly role: SwarmMemberRole
  readonly duty?: SwarmMemberDuty
  readonly publicRole?: SwarmPublicRole
  readonly confinement?: MemberConfinementState
  readonly workspace: WorkspaceDescriptor | null
  readonly channels?: readonly string[]
  readonly homeChannel?: string
}

export interface SwarmMemberPrompt {
  readonly fullText: string
  readonly sections: readonly AssembledPromptSection[]
  readonly overviewFile?: string
}

export interface SwarmTurnDelivery {
  readonly kind: 'user' | 'assignment' | 'wake' | 'monitor_tick'
  readonly reason: string
  readonly text: string
  readonly messages: readonly DecoratedBoardMessage[]
  readonly triggerSeq: number | null
  readonly seqs: readonly number[]
  readonly briefSeq?: number
  readonly deliveryId?: string
}

export interface CreatedMemberBinding {
  readonly conversationId: string
  readonly dshSubagentName?: string
  readonly dshSessionId?: string
  readonly initialTurnDelivered?: boolean
  readonly confinement?: MemberConfinementState
}

export interface CreateCoordinatorSpec {
  readonly model: string
  readonly systemPrompt: string
  readonly promptSections?: readonly AssembledPromptSection[]
  readonly overviewFile?: string
  readonly workspace: WorkspaceDescriptor
}

export type { ForkSourceState }

export interface CapturedForkCursor {
  readonly sourceName: string
  readonly sourceSessionId: string
  readonly exclusiveOffset: number | null
  readonly requiredTurnEnd?: number
  readonly sourceState: ForkSourceState
}

export interface PreparedForkSnapshot {
  readonly sourceName: string
  readonly sourceSessionId: string
  readonly endSeq: number
  readonly inheritedEventCount?: number
  readonly repaired?: boolean
  readonly sourceState: ForkSourceState
  readonly payload?: unknown
}

export type ForkBoundaryResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false
      readonly code: 'source_unavailable' | 'no_ended_turn' | 'fork_boundary_unsupported'
      readonly reason: string
    }

export interface ForkSourceSpec {
  readonly name: string
  readonly conversationId: string | null
  readonly dshSessionId?: string
  readonly forkNotice: string
  readonly forkPreamble: string
  readonly snapshot?: PreparedForkSnapshot
  readonly sourceState?: ForkSourceState
}

export interface SwarmModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface SwarmModelCatalog {
  readonly models: readonly SwarmModelDescriptor[]
  readonly unavailable_providers?: readonly string[]
}

export interface ModelCatalogQuery {
  readonly provider?: string | undefined
  readonly forCoordinator?: boolean
  readonly forSettings?: boolean
}

export interface CreateMemberSpec {
  readonly name: string
  readonly role: SwarmMemberRole
  readonly duty?: SwarmMemberDuty
  readonly publicRole?: SwarmPublicRole
  readonly selection: SwarmModelSelection
  readonly brief: string
  readonly beforeActivate?: () => Promise<string>
  readonly systemPrompt: string
  readonly promptSections?: readonly AssembledPromptSection[]
  readonly overviewFile?: string
  readonly workspace: WorkspaceDescriptor
  readonly workspaces?: readonly WorkspaceDescriptor[]
  readonly addedBy: string
  readonly forkFrom: ForkSourceSpec | null
}

export interface SwitchModelOptions {
  readonly isSelf?: boolean
}

export interface PreparedModelSwitch {
  select(): void
  notify(): void
}

export interface SwarmWorkspacePreflightInput {
  readonly addedBy: string
  readonly workspaceMode: SwarmWorkspaceMode
}

export interface SwarmAgentAdapter {
  readonly tracksHandoffAdmission?: boolean
  memberTurn?(member: SwarmMemberRecord): number | null
  interruptMember?(member: SwarmMemberRecord, pause: MemberManualPause): Promise<boolean>
  isMemberStopped?(member: SwarmMemberRecord, pause?: MemberManualPause): Promise<boolean> | boolean
  checkWorkspacePreflight?(input: SwarmWorkspacePreflightInput): void
  createCoordinator?(spec: CreateCoordinatorSpec): CreatedMemberBinding
  createMember(spec: CreateMemberSpec): Promise<CreatedMemberBinding> | CreatedMemberBinding
  captureForkCursor?(source: SwarmMemberRecord): ForkBoundaryResult<CapturedForkCursor>
  prepareForkSnapshot?(
    cursor: CapturedForkCursor,
  ): Promise<ForkBoundaryResult<PreparedForkSnapshot>> | ForkBoundaryResult<PreparedForkSnapshot>
  deliverTurn(
    member: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
    refresh?: () => SwarmTurnDelivery | null,
  ): Promise<void> | void
  injectNotice?(
    member: SwarmMemberRecord,
    notice: string,
    options?: { readonly summary?: string; readonly reason?: string },
  ): Promise<void> | void
  prepareModelSwitch(
    member: SwarmMemberRecord,
    selection: SwarmModelSelection,
    notice: string,
    options?: SwitchModelOptions,
  ): Promise<PreparedModelSwitch> | PreparedModelSwitch
  stopMember(member: SwarmMemberRecord): Promise<void> | void
  cleanupFailedMember?(memberName: string): Promise<void> | void
  currentModel(member: SwarmMemberRecord): SwarmModelSelection | undefined
  listModels(query?: ModelCatalogQuery): Promise<SwarmModelCatalog> | SwarmModelCatalog
  resolveModelInfo?(
    provider: string,
    model: string,
  ): Promise<
    | { readonly efforts: readonly SwarmModelEffortOption[]; readonly defaultEffort?: string }
    | undefined
  >
  validateModel?(selection: SwarmModelSelection): Promise<void> | void
  snapshotLiveMemberStates?(): ReadonlyMap<string, 'idle' | 'running'>
  onBoardToolsUnlocked?(member: SwarmMemberRecord): void
  onStateChanged?(snapshot: SwarmProjectionSnapshot): void
  onSwarmFinished?(): Promise<void> | void
  onSwarmReopened?(): void
}
