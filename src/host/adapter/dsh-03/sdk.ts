import type { AgentOptions, AgentSetup } from '@deepseek-ai/dsh-agent'
import type {
  SessionEvent,
  SessionHeaderMeta,
  SessionId,
  SessionLogOffset,
} from '@deepseek-ai/dsh-session'
import type { DshResumedMemberSession, DshWorkspaceActivityItem } from '@host/adapter'

export interface Dsh03CreateAgentOptions {
  readonly sessionId: SessionId
  readonly meta?: Pick<
    SessionHeaderMeta,
    'cwd' | 'parentSession' | 'isSeeded' | 'origin' | 'delegationDepth' | 'agentPreset'
  >
  readonly seed?: readonly SessionEvent[]
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    readonly endSeq: SessionLogOffset
  }
  readonly agentOptions?: AgentOptions
  readonly signal?: AbortSignal
  readonly setup?: AgentSetup
}

export interface Dsh03AgentRegistry {
  create(options: Dsh03CreateAgentOptions): Promise<DshResumedMemberSession>
}

export interface Dsh03RequestErrorPayload {
  readonly turn: number
  readonly failure: unknown
}

export type Dsh03RequestErrorAction = { readonly kind: 'retry' } | undefined

export interface Dsh03SessionActivityRequest {
  readonly sessionId: SessionId
}

export interface Dsh03SessionActivityItem {
  readonly id: string
  readonly label?: string
}

export interface Dsh03SessionActivity {
  readonly kind: string
  readonly items?: readonly Dsh03SessionActivityItem[]
}

export type Dsh03SessionActivityListener = <T extends Dsh03SessionActivity>(
  request: Dsh03SessionActivityRequest,
  next: () => Promise<readonly T[]>,
) => Promise<readonly (T | DshWorkspaceActivityItem)[]>

export interface Dsh03SessionStopRequest {
  readonly sessionId: SessionId
}
