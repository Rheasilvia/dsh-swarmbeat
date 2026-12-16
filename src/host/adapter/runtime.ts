import type { SwarmMemberRecord } from '@shared'
import type { SwarmMemberPrompt, SwarmPromptTarget, SwarmToolExecutor } from '@host/swarm'

export interface DshAdapterRuntime {
  readonly channelsEnabled?: boolean
  readonly resolveMember: (memberName: string) => SwarmMemberRecord | null
  readonly assembleMemberPrompt: (target: SwarmPromptTarget) => SwarmMemberPrompt
  readonly recordLastTurnEnd: (memberName: string, lastTurnEnd: number) => void
  readonly onTurnStart: (memberName: string) => void
  readonly onTurnEnd?: (memberName: string) => void
  readonly onTurnStopping: (memberName: string, onBlocked: (note: string) => void) => Promise<void>
  readonly onTurnError: (memberName: string, error: unknown) => Promise<void>
  readonly onTurnAborted: (memberName: string) => void
  readonly executeTool: SwarmToolExecutor
}
