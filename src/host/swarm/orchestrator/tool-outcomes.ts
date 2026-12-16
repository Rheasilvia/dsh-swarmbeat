import type { ReadBoardResult } from '@host/board'
import type { ParkResult } from '@host/wake'
import {
  SWARM_SILENT_USER_WAIT_REMINDER_MARKER,
  type SwarmChannelInfo,
  type SwarmModelDescriptor,
  type SwarmStatusSnapshot,
  type SwarmToolName,
} from '@shared'
import type { SwarmAddFailure, SwarmAddPreflightErrorCode } from './add-preflight.ts'
import type { SwarmAddPartialFailure, SwarmAddSuccess } from './worker-spawn.ts'

export type { SwarmAddFailure, SwarmAddPartialFailure, SwarmAddPreflightErrorCode, SwarmAddSuccess }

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
  readonly note?: string
  readonly open_board: string
} & SwarmStatusSnapshot

export type SwarmModelsToolOutcome = {
  readonly ok: true
  readonly models: readonly SwarmModelDescriptor[]
  readonly note: string
}

export type SwarmAddToolOutcome =
  (SwarmAddSuccess & { readonly open_board: string }) | SwarmAddFailure | SwarmAddPartialFailure

export type SwarmKillToolOutcome = {
  readonly ok: true
  readonly killed: readonly string[]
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

export type SwarmActionToolOutcome =
  | SwarmTitleToolOutcome
  | SwarmStatusToolOutcome
  | SwarmModelsToolOutcome
  | SwarmAddToolOutcome
  | SwarmKillToolOutcome
  | SwarmModelToolOutcome
  | SwarmChannelToolOutcome

export type SwarmPostMessageToolOutcome = {
  readonly ok: true
  readonly seq: number
  readonly warnings: readonly string[]
  readonly head: number
  readonly open_board: string
}

export type SwarmReadBoardToolOutcome =
  | {
      readonly ok: true
      readonly status: SwarmStatusSnapshot
      readonly open_board: string
    }
  | ({ readonly ok: true; readonly open_board: string } & ReadBoardResult)

export type SwarmWaitDeferredOutcome = {
  readonly ok: true
  readonly parked: false
  readonly deferred: true
  readonly reminder: string
  readonly text: string
  readonly marker: typeof SWARM_SILENT_USER_WAIT_REMINDER_MARKER
  readonly note: string
  readonly open_board: string
}

export type SwarmWaitToolOutcome =
  | ({
      readonly ok: true
      readonly open_board: string
    } & ParkResult)
  | SwarmWaitDeferredOutcome

export interface SwarmToolOutcomeMap {
  readonly swarm: SwarmActionToolOutcome
  readonly post_message: SwarmPostMessageToolOutcome
  readonly read_board: SwarmReadBoardToolOutcome
  readonly swarm_wait: SwarmWaitToolOutcome
}

export type SwarmToolOutcome<T extends SwarmToolName = SwarmToolName> = SwarmToolOutcomeMap[T]

export interface SwarmToolExecutor {
  <T extends SwarmToolName>(
    memberName: string,
    toolName: T,
    rawArgs: Readonly<Record<string, unknown>>,
  ): Promise<SwarmToolOutcome<T>>
}
