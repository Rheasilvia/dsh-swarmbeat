import type { MemberConfinementState, SwarmMemberRecord } from '@shared'
import type {
  PreStepContext,
  PreStepOutcome,
  StopBlockReason,
  SwarmMemberPrompt,
  SwarmPromptTarget,
  SwarmToolExecutor,
} from '@host/swarm'
import type { WorkspaceAuthority } from './isolation.ts'

export interface DshAdapterRuntime {
  readonly workspaceAuthority?: WorkspaceAuthority
  readonly channelsEnabled?: boolean
  readonly isFinished?: () => boolean
  readonly resolveMember: (memberName: string) => SwarmMemberRecord | null
  readonly resolveMemberBySessionId?: (sessionId: string) => SwarmMemberRecord | null
  readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
  readonly recordLastTurnEnd: (memberName: string, lastTurnEnd: number) => void
  readonly onConfinementResolved?: (memberName: string, state: MemberConfinementState) => void
  readonly onTurnStart: (memberName: string) => void
  readonly onTurnEnd?: (memberName: string, turn?: number, aborted?: boolean) => void
  readonly onHandoff?: (
    memberName: string,
    kind: 'claimed' | 'discarded' | 'idle',
    deliveryId?: string,
    detail?: number | boolean,
  ) => void
  readonly onAssistantText?: (memberName: string, hasVisibleText: boolean) => void
  readonly onUserInput?: (id: string, text: string) => void
  readonly onMentionsAdmitted?: (
    memberName: string,
    seqs: readonly number[],
    inTurn: boolean,
    deliveryId?: string,
  ) => void
  readonly onPreStep?: (memberName: string, context: PreStepContext) => PreStepOutcome | null
  readonly onTurnStopping: (
    memberName: string,
    onBlocked: (
      note: string,
      reason?: StopBlockReason,
      read?: { seq: number; text: string; confirm: () => void },
    ) => void,
  ) => Promise<void>
  readonly onTurnError: (memberName: string, error: unknown) => Promise<void>
  readonly onTurnAborted: (memberName: string) => void
  readonly executeTool: SwarmToolExecutor
}
