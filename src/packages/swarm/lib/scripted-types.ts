import type { BoardSnapshot } from '#board'
import type { BoardPostRecord, SwarmMemberRecord, SwarmWorkspaceMode } from '#protocol'
import type { SwarmTurnDelivery } from './adapter.ts'
import type { SwarmOrchestrator } from './orchestrator.ts'

export interface ScriptedMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool'
  readonly content: string
  readonly meta?: Readonly<Record<string, unknown>>
}

export interface ScriptedConversationSnapshot {
  readonly id: string
  readonly memberName: string
  readonly messages: readonly ScriptedMessage[]
  readonly fork: {
    readonly fromMember: string
    readonly fromConversationId: string | null
    readonly atMessage: number
  } | null
}

export type MutableConversationEntry = ScriptedConversationSnapshot & {
  mutableMessages: ScriptedMessage[]
}

export interface ScenarioSliceSpec {
  readonly name: string
  readonly label?: string
  readonly brief: string
  readonly workspace?: SwarmWorkspaceMode
  readonly files?: string
  readonly check?: string
  readonly fork?: string
  readonly model?: string
  readonly quotaFailOnce?: boolean
  readonly seedFactText?: string
}

export interface ScenarioForkProbe {
  readonly source: string
}

export interface ScenarioSpec {
  readonly mode: 'default' | 'fork' | 'quota' | 'stall'
  readonly title: string
  readonly goal: string
  readonly summary?: string
  readonly verifier?: boolean
  readonly narrator?: boolean
  readonly monitor?: boolean
  readonly quotaTarget?: string
  readonly forkProbe?: ScenarioForkProbe
  readonly slices: readonly ScenarioSliceSpec[]
}

export interface PolicyToolCall {
  readonly name: 'swarm' | 'post_message' | 'read_board' | 'swarm_wait'
  readonly args: Readonly<Record<string, unknown>>
}

export interface PolicyDecision {
  readonly text: string
  readonly calls: readonly PolicyToolCall[]
  readonly done: boolean
}

export interface ScriptedSwarmAdapterOptions {
  readonly swarmDir: string
  readonly workspaceRoot: string
  readonly models?: readonly string[]
  readonly taskSpec?: ScenarioSpec
  readonly scripted?: boolean
  readonly onDeliverTurn?: (
    member: SwarmMemberRecord,
    delivery: SwarmTurnDelivery,
  ) => Promise<void> | void
}

export interface RunScriptedScenarioOptions {
  readonly dir: string
  readonly workspaceRoot: string
  readonly swarmId: string
  readonly monitorIntervalMs?: number
  readonly timeoutMs?: number
  readonly spec: ScenarioSpec
}

export interface RunScriptedScenarioResult {
  readonly finished: boolean
  readonly snapshot: BoardSnapshot
  readonly messages: readonly BoardPostRecord[]
  readonly conversations: Readonly<Record<string, ScriptedConversationSnapshot>>
}

export interface ScriptedSimulationState {
  readonly conversationsMap: Map<string, MutableConversationEntry>
  readonly simState: Map<string, { checkpointed?: boolean }>
  coordinatorReadOnce: boolean
  resumeHandled: boolean
  forkProbeAdded: boolean
  monitorAlerted: boolean
  verifierResult: { readonly ok: boolean; readonly detail: string } | null
}

export function doneMessage(orchestrator: SwarmOrchestrator, name: string): boolean {
  const post = orchestrator.board.lastPostOf(name)
  return post !== null && /\[done\]/.test(post.text)
}

export function donePost(orchestrator: SwarmOrchestrator, name: string): BoardPostRecord | null {
  const post = orchestrator.board.lastPostOf(name)
  return post !== null && /\[done\]/.test(post.text) ? post : null
}
