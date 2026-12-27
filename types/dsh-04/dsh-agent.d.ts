import type { Context, Service } from '@deepseek-ai/cordis'
import type {
  ContextFormed,
  FinishReason,
  LlmAttemptId,
  LlmCallConfig,
  LlmFailure,
  ReasoningEffort,
  ResolvedRetryPolicy,
  StreamChunk,
  TokenUsage,
  UserMessage,
} from '@deepseek-ai/dsh-llm'
import type {
  OptionalSessionSeq,
  Session,
  SessionHeaderMeta,
  SessionId,
  SessionSeq,
} from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'

export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: ReasoningEffort
}

export interface AgentOptions {
  provider?: string
  model?: string
  reasoningEffort?: ReasoningEffort
  maxTokens?: number
  subagentDepth?: number
}

export type AgentStatus = 'idle' | 'running'

export type InboxTarget = 'next-turn' | 'next-step'

export interface Inbox {
  readonly nextTurn: readonly UserMessage[]
  readonly nextStep: readonly UserMessage[]
  readonly hasPending: boolean
  clear(): void
}

export interface Model {
  current(): ModelSelection | undefined
  select(selection: Readonly<ModelSelection>): void
}

export type AgentCancelCause =
  | { readonly kind: 'user' }
  | { readonly kind: 'disposed' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'other'; readonly reason?: string }

export interface CancelOptions {
  readonly keepInbox?: boolean
}

export interface Agent {
  readonly id: SessionId
  readonly options: AgentOptions
  readonly session: Session
  readonly model: Model
  readonly inbox: Inbox
  readonly status: AgentStatus
  readonly ctx: Context
  cancel(cause: AgentCancelCause, options?: CancelOptions): void
  whenIdle(): Promise<void>
  runMaintenance<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>
  wake(): void
  send(message: UserMessage, target: InboxTarget, wakeup: boolean): void
  followup(message: UserMessage): void
  steer(message: UserMessage): void
  inject(message: UserMessage): void
}

export interface AgentSetupCommit {
  commit(): void
}

export type AgentSetup = (
  agentCtx: Context,
  agent: Agent,
) => AgentSetupCommit | Promise<AgentSetupCommit | void> | void

export interface AgentStartOptions {
  readonly agentOptions?: AgentOptions
  readonly setup?: AgentSetup
  readonly signal?: AbortSignal
}

export interface CreateAgentOptions extends AgentStartOptions {
  readonly sessionId?: SessionId
  readonly meta?: Pick<
    SessionHeaderMeta,
    'cwd' | 'agentPreset' | 'parentSession' | 'origin' | 'delegationDepth'
  >
}

export interface ResumeAgentOptions extends AgentStartOptions {
  readonly resumeSessionId: SessionId
}

export interface AgentHandle {
  agent: Agent
  dispose(): Promise<void>
}

export type PreStepDecision =
  | { kind: 'reject' }
  | {
      kind: 'enter'
      messages: UserMessage[]
      startsRequestSeries?: true
    }

export type RequestFinishAction = { kind: 'retry'; beforeResend?: () => Promise<void> } | undefined

export type Dsh04FinishReason =
  | Exclude<FinishReason, { kind: 'aborted' } | { kind: 'error' }>
  | { kind: 'aborted'; failure: LlmFailure }
  | { kind: 'error'; failure: LlmFailure }

export interface RequestFinishPayload {
  agent: Agent
  turn: number
  step: number
  attemptId: LlmAttemptId
  config: Readonly<LlmCallConfig>
  reason: Dsh04FinishReason
  usage?: Readonly<TokenUsage>
  startTime: number
  endTime: number
  retryPolicy: ResolvedRetryPolicy | undefined
  signal: AbortSignal
}

export type SessionStartSource = 'startup' | 'resume' | 'clear' | 'compact'

export type AssistantStreamFrame =
  | {
      readonly type: 'start'
      readonly attemptId: LlmAttemptId
      readonly revision: number
      readonly turn: number
      readonly step: number
    }
  | {
      readonly type: 'chunk'
      readonly attemptId: LlmAttemptId
      readonly revision: number
      readonly index: number
      readonly time: number
      readonly chunk: StreamChunk
    }
  | {
      readonly type: 'end'
      readonly attemptId: LlmAttemptId
      readonly revision: number
      readonly index: number
      readonly outcome:
        | {
            readonly kind: 'committed'
            readonly eventType: 'assistant/message' | 'assistant/attempt'
            readonly seq: SessionSeq
          }
        | { readonly kind: 'abandoned' }
    }

export interface TurnBoundaryProjection {
  readonly openTurnStartSeq: OptionalSessionSeq
  readonly lastStepStartSeq: OptionalSessionSeq
  readonly lastStepBoundary: { readonly kind: 'start' | 'end'; readonly seq: SessionSeq } | null
  readonly lastTurn: number
}

export interface ConsumedWork {
  readonly messages: readonly UserMessage[]
}

export interface ConsumedWorkFoldState {
  readonly work: ConsumedWork
}

export declare class AgentRegistry extends Service {
  turnBoundaryOf(session: Session): TurnBoundaryProjection
  create(options?: CreateAgentOptions): Promise<AgentHandle>
  resume(options: ResumeAgentOptions): Promise<AgentHandle>
  createFromData(data: SessionData, options?: AgentStartOptions): Promise<AgentHandle>
  get(id: SessionId): Agent | undefined
  list(): Agent[]
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'model-selection': { kind: 'model-selection' } & ContextFormed
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agents: AgentRegistry
  }
  interface Events {
    'agent/created'(payload: {
      agent: Agent
      source: SessionStartSource
      signal?: AbortSignal
    }): undefined | Promise<undefined>
    'agent/disposed'(payload: { agent: Agent }): void
    'agent/status'(payload: { agent: Agent; status: AgentStatus }): void
    'agent/inbox/claimed'(payload: { agent: Agent; message: UserMessage; turn: number }): void
    'agent/inbox/discarded'(payload: { agent: Agent; message: UserMessage }): void
    'agent/pre-step'(
      payload: {
        agent: Agent
        messages: UserMessage[]
        turn: number
        step: number
        signal: AbortSignal
        modelSelection: Readonly<ModelSelection>
      },
      next: () => Promise<PreStepDecision>,
    ): Promise<PreStepDecision>
    'agent/request-finish'(
      payload: RequestFinishPayload,
      next: () => Promise<RequestFinishAction>,
    ): Promise<RequestFinishAction>
    'agent/assistant-stream'(payload: { agent: Agent; frame: AssistantStreamFrame }): void
    'agent/turn-stopping'(payload: {
      agent: Agent
      turn: number
      signal: AbortSignal
    }): Promise<void> | void
  }
}
