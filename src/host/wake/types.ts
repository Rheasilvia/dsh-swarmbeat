import type { Board } from '@host/board'
import type { DecoratedBoardMessage, SwarmMemberRecord } from '@shared'

export interface WakeLogger {
  readonly warn: (message: string) => void
  readonly error: (message: string) => void
}

export interface WakeDelivery {
  readonly text: string
  readonly messages: readonly DecoratedBoardMessage[]
  readonly reason: string
  readonly triggerSeq: number | null
  readonly seqs: readonly number[]
}

export interface WakeEngineOptions {
  readonly board: Board
  readonly swarmId?: string
  readonly coordinatorCoalesceMs?: number
  readonly logger?: WakeLogger
  readonly onWake?: (member: SwarmMemberRecord, delivery: WakeDelivery) => Promise<void> | void
}

export type ParkResult =
  | {
      readonly parked: true
      readonly since: number
      readonly mentionsOnly: boolean
    }
  | {
      readonly parked: false
      readonly blocked: true
      readonly reason: 'unread_before_since'
      readonly messages: readonly DecoratedBoardMessage[]
      readonly note: string
    }
  | {
      readonly parked: false
      readonly blocked: false
      readonly reason: 'unread'
      readonly messages: readonly DecoratedBoardMessage[]
    }

export type StopCheckResult =
  | { readonly allow: true }
  | {
      readonly allow: false
      readonly unread: readonly DecoratedBoardMessage[]
      readonly note: string
    }

export type SettleTurnResult =
  | { readonly action: 'none' }
  | { readonly action: 'parked'; readonly bypassed?: true }
  | {
      readonly action: 'woke'
      readonly blocked?: true
      readonly messages: readonly DecoratedBoardMessage[]
      readonly note?: string
    }

export interface NudgeResult {
  readonly name: string
  readonly seq: number
  readonly working: boolean
}

export interface ParkOptions {
  readonly since: number
  readonly mentionsOnly?: boolean
  readonly bypassWaitCheck?: boolean
}

export interface SettleTurnOptions {
  readonly finished?: boolean
  readonly bypassParkGuard?: boolean
  readonly deferredPark?: boolean
  readonly deferredMentionsOnly?: boolean
}

export interface WakeContext {
  readonly reason: string
  readonly triggerSeq: number | null
  readonly pausedMember?: SwarmMemberRecord
}
