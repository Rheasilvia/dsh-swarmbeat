import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { SessionHeaderMeta, SessionId } from '@deepseek-ai/dsh-session'
import type { DshWorkingDirectoryHost, DshWritableSessionData } from '@host/compat'

export type Dsh04AgentSetup = (childCtx: Context, childAgent: Agent) => Promise<void> | void

export interface Dsh04AgentStartOptions {
  readonly agentOptions?: AgentOptions
  readonly setup?: Dsh04AgentSetup
  readonly signal?: AbortSignal
}

export type Dsh04CreateAgentMeta = Pick<
  SessionHeaderMeta,
  'cwd' | 'agentPreset' | 'parentSession' | 'origin' | 'delegationDepth'
>

export interface Dsh04CreateAgentOptions extends Dsh04AgentStartOptions {
  readonly sessionId?: SessionId
  readonly meta?: Dsh04CreateAgentMeta
}

export interface Dsh04ResumeAgentOptions extends Dsh04AgentStartOptions {
  readonly resumeSessionId: SessionId
}

export interface Dsh04AgentHandle {
  readonly agent: Agent
  dispose(): Promise<void>
}

export interface Dsh04AgentRegistry<TData = DshWritableSessionData> {
  get(id: SessionId): Agent | undefined
  create(options?: Dsh04CreateAgentOptions): Promise<Dsh04AgentHandle>
  createFromData(data: TData, options?: Dsh04AgentStartOptions): Promise<Dsh04AgentHandle>
  resume(options: Dsh04ResumeAgentOptions): Promise<Dsh04AgentHandle>
}

export interface Dsh04RequestFinishReason {
  readonly kind: string
  readonly failure?: unknown
}

export interface Dsh04RequestFinishPayload {
  readonly agent: Agent
  readonly turn: number
  readonly step: number
  readonly reason: Dsh04RequestFinishReason
  readonly signal: AbortSignal
}

export type Dsh04RequestFinishAction =
  { readonly kind: 'retry'; readonly beforeResend?: () => Promise<void> } | undefined

export interface Dsh04WorkingDirectoryAccessRequest {
  readonly agent: Agent
  readonly path: string | null
  readonly signal: AbortSignal
  readonly host?: DshWorkingDirectoryHost | null
}
