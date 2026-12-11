import type {
  DecoratedBoardMessage,
  SwarmMemberRecord,
  SwarmMemberRole,
  SwarmModelDescriptor,
  SwarmProjectionSnapshot,
  WorkspaceDescriptor,
} from '@shared'
import type { AssembledPromptSection } from '@shared/prompts'

export interface SwarmTurnDelivery {
  readonly kind: 'user' | 'assignment' | 'wake' | 'monitor_tick'
  readonly reason: string
  readonly text: string
  readonly messages: readonly DecoratedBoardMessage[]
  readonly triggerSeq: number | null
  readonly seqs: readonly number[]
  readonly briefSeq?: number
}

export interface CreatedMemberBinding {
  readonly conversationId: string
  readonly dshSubagentName?: string
  readonly dshSessionId?: string
}

export interface CreateCoordinatorSpec {
  readonly model: string
  readonly systemPrompt: string
  readonly promptSections?: readonly AssembledPromptSection[]
  readonly workspace: WorkspaceDescriptor
}

export interface ForkSourceSpec {
  readonly name: string
  readonly conversationId: string | null
  readonly dshSessionId?: string
  readonly forkNotice: string
  readonly forkPreamble: string
}

export interface CreateMemberSpec {
  readonly name: string
  readonly role: SwarmMemberRole
  readonly model: string
  readonly brief: string
  readonly systemPrompt: string
  readonly promptSections?: readonly AssembledPromptSection[]
  readonly workspace: WorkspaceDescriptor
  readonly addedBy: string
  readonly forkFrom: ForkSourceSpec | null
}

export interface SwarmAgentAdapter {
  createCoordinator?(spec: CreateCoordinatorSpec): CreatedMemberBinding
  createMember(spec: CreateMemberSpec): Promise<CreatedMemberBinding> | CreatedMemberBinding
  deliverTurn(member: SwarmMemberRecord, delivery: SwarmTurnDelivery): Promise<void> | void
  switchModel(member: SwarmMemberRecord, model: string, notice: string): Promise<void> | void
  stopMember(member: SwarmMemberRecord): Promise<void> | void
  listModels(): Promise<readonly SwarmModelDescriptor[]> | readonly SwarmModelDescriptor[]
  startMonitorTimer(name: string, intervalMs: number, onTick: () => void): void
  stopMonitorTimer(name: string): void
  onBoardToolsUnlocked?(member: SwarmMemberRecord): void
  onStateChanged?(snapshot: SwarmProjectionSnapshot): void
  onSwarmFinished?(): Promise<void> | void
  onSwarmReopened?(): void
}
