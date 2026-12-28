import type { MemberControlResult } from '../members/control.ts'
import type { ReadBoardResult } from '@host/board'
import type { ParkResult } from '@host/wake'
import type {
  PostDeliveryDetail,
  SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
  SwarmChannelInfo,
  SwarmStatusSnapshot,
  SwarmToolName,
  TaskGoal,
  TaskRecord,
  TaskSubmission,
  TaskThread,
  TaskVerdict,
} from '@shared'
import type { SwarmModelCatalog } from '../adapter.ts'
import type { SwarmMonitorToolOutcome } from '../stall.ts'
import type { SwarmRetireToolOutcome } from '../members/retire.ts'
import type { SwarmAddFailure, SwarmAddPreflightErrorCode } from '../members/preflight.ts'
import type { SwarmAddPartialFailure, SwarmAddSuccess } from '../members/spawn.ts'

export type {
  SwarmAddFailure,
  SwarmAddPartialFailure,
  SwarmAddPreflightErrorCode,
  SwarmAddSuccess,
  SwarmMonitorToolOutcome,
  SwarmRetireToolOutcome,
}

export type SwarmChannelActionResult =
  | { readonly ok: true; readonly channels: readonly SwarmChannelInfo[] }
  | { readonly ok: true; readonly channel: SwarmChannelInfo }
  | { readonly ok: true; readonly archived: string }
  | { readonly ok: true; readonly name: string; readonly channels: readonly string[] }

export type SwarmTitleToolOutcome = {
  readonly ok: true
  readonly title: string
  readonly open_board: string
}

export type SwarmStatusToolOutcome = {
  readonly ok: true
  readonly text: string
  readonly note?: string
  readonly open_board: string
} & SwarmStatusSnapshot

export type SwarmModelsToolOutcome = SwarmModelCatalog & {
  readonly ok: true
  readonly note: string
}

export type SwarmAddToolOutcome =
  (SwarmAddSuccess & { readonly open_board: string }) | SwarmAddFailure | SwarmAddPartialFailure

export type SwarmKillToolOutcome = {
  readonly ok: true
  readonly killed: readonly string[]
  readonly retained: readonly {
    readonly member: string
    readonly path: string
    readonly reason: string
  }[]
  readonly stop_failed: readonly { readonly member: string; readonly reason: string }[]
  readonly open_board: string
}

export interface SwarmModelSwitchResultItem {
  readonly name: string
  readonly model: string
  readonly conversation_id: string | null
}

export type SwarmModelToolOutcome = {
  readonly ok: true
  readonly name: string
  readonly model: string
  readonly targets: readonly string[]
  readonly results: readonly SwarmModelSwitchResultItem[]
  readonly conversation_id: string | null
  readonly open_board: string
}

export type SwarmChannelToolOutcome = SwarmChannelActionResult & { readonly open_board: string }

export type SwarmTaskToolOutcome = {
  readonly ok: true
  readonly open_board: string
  readonly task?: TaskRecord
  readonly next_action?: string
  readonly tasks?: readonly TaskRecord[]
  readonly thread?: TaskThread
  readonly threads?: readonly TaskThread[]
  readonly goal?: TaskGoal | null
  readonly version?: number
  readonly eventHead?: number
  readonly brief_seq?: number
  readonly duplicate?: boolean
  readonly submission?: TaskSubmission
  readonly verdict?: TaskVerdict
  readonly submissions?: readonly TaskSubmission[]
  readonly verdicts?: readonly TaskVerdict[]
}

export type SwarmActionToolOutcome =
  | MemberControlResult
  | SwarmTitleToolOutcome
  | SwarmStatusToolOutcome
  | SwarmModelsToolOutcome
  | SwarmAddToolOutcome
  | SwarmKillToolOutcome
  | SwarmModelToolOutcome
  | SwarmChannelToolOutcome
  | SwarmTaskToolOutcome
  | SwarmMonitorToolOutcome
  | SwarmRetireToolOutcome

export type SwarmPostMessageToolOutcome = {
  readonly ok: true
  readonly seq: number
  readonly warnings: readonly string[]
  readonly head: number
  readonly read_seq: number
  readonly queued?: readonly string[]
  readonly suppressed?: readonly string[]
  readonly unresolved?: readonly string[]
  readonly duplicate?: true
  readonly delivery_seq?: number
  readonly open_board: string
}

export type SwarmReadBoardStatusResult = {
  readonly ok: true
  readonly status: SwarmStatusSnapshot
  readonly text: string
}

export type SwarmReadBoardResult =
  | SwarmReadBoardStatusResult
  | ({
      readonly ok: true
      readonly delivery?: Readonly<Record<string, PostDeliveryDetail>>
    } & ReadBoardResult)

export type SwarmReadBoardToolOutcome = SwarmReadBoardResult & { readonly open_board: string }

export type SwarmWaitDeferredResult = {
  readonly ok: true
  readonly parked: false
  readonly blocked?: false
  readonly deferred: true
  readonly reminder: string
  readonly text: string
  readonly marker: typeof SWARM_SILENT_USER_WAIT_REMINDER_MARKER
  readonly note: string
}

export type SwarmWaitDeferredOutcome = SwarmWaitDeferredResult & { readonly open_board: string }

export type SwarmWaitResult = ({ readonly ok: true } & ParkResult) | SwarmWaitDeferredResult

export type SwarmWaitToolOutcome = SwarmWaitResult & { readonly open_board: string }

export type SwarmStageArtifactToolOutcome = {
  readonly ok: true
  readonly unchanged?: true
  readonly artifactId: string
  readonly revision: number
  readonly hotReload: boolean
  readonly invalidatedTaskIds?: readonly string[]
  readonly note: string
}

export interface SwarmToolOutcomeMap {
  readonly swarm: SwarmActionToolOutcome
  readonly swarm_thread: SwarmTaskToolOutcome
  readonly swarm_task: SwarmTaskToolOutcome
  readonly post_message: SwarmPostMessageToolOutcome
  readonly read_board: SwarmReadBoardToolOutcome
  readonly swarm_wait: SwarmWaitToolOutcome
  readonly stage_artifact: SwarmStageArtifactToolOutcome
}

export type SwarmToolOutcome<T extends SwarmToolName = SwarmToolName> = SwarmToolOutcomeMap[T]

export interface SwarmToolExecutor {
  <T extends SwarmToolName>(
    memberName: string,
    toolName: T,
    rawArgs: Readonly<Record<string, unknown>>,
  ): Promise<SwarmToolOutcome<T>>
}
