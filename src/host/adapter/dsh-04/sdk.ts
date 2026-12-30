import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type {
  Session,
  SessionEvent,
  SessionHeader,
  SessionHeaderMeta,
  SessionId,
  SessionLogOffset,
} from '@deepseek-ai/dsh-session'
import type { DshWorkspaceActivityItem } from '@host/adapter'
import type { DshWorkingDirectoryHost, DshWorkingDirectoryService } from '@host/compat'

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

export interface Dsh04WorkingDirectoryService extends DshWorkingDirectoryService {
  readonly set?: (
    target: Agent,
    path: string,
    signal?: AbortSignal,
    host?: DshWorkingDirectoryHost | null,
  ) => Promise<string>
}

export type DshAllowedExecHost =
  | { readonly kind: 'local' }
  | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }

export interface DshExecHostPolicyService {
  readonly canSwitchHosts?: (session: Session) => boolean
  readonly allowedHosts?: (session: Session) => readonly DshAllowedExecHost[]
  readonly setAllowedHosts?: (session: Session, hosts: readonly DshAllowedExecHost[]) => void
  readonly currentHost?: (session: Session) => DshAllowedExecHost
}

export interface DshWritableSessionData {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  close(): Promise<void>
}

export interface DshSessionDataCreateOptions {
  readonly seed?: readonly SessionEvent[]
  readonly inheritedEventCount?: SessionLogOffset
  readonly parentSource?: {
    readonly sessionId: SessionId
    readonly endSeq: SessionLogOffset
  }
  readonly signal?: AbortSignal
}

export interface DshSessionDataService {
  readonly create?: (
    id: SessionId,
    meta?: SessionHeaderMeta,
    options?: DshSessionDataCreateOptions,
  ) => Promise<DshWritableSessionData>
}

export interface Dsh04SessionActivityRequest {
  readonly sessionId: SessionId
}

export interface Dsh04SessionActivityItem {
  readonly id: string
  readonly label?: string
}

export interface Dsh04SessionActivity {
  readonly kind: string
  readonly items?: readonly Dsh04SessionActivityItem[]
}

export type Dsh04SessionActivityListener = <T extends Dsh04SessionActivity>(
  request: Dsh04SessionActivityRequest,
  next: () => Promise<readonly T[]>,
) => Promise<readonly (T | DshWorkspaceActivityItem)[]>

export interface Dsh04SessionStopRequest {
  readonly sessionIds: readonly SessionId[]
}

export interface Dsh04SessionDeletionRequest {
  readonly sessionIds: readonly SessionId[]
}

export interface Dsh04EnvironmentResource {
  readonly kind: string
  readonly path?: string
}

export interface Dsh04Environment<TEnvId extends string = string> {
  readonly id: TEnvId
  readonly resources: readonly Dsh04EnvironmentResource[]
}

export interface Dsh04EnvironmentStore<TEnvId extends string = string> {
  get(id: TEnvId): Dsh04Environment<TEnvId> | undefined
}

export interface Dsh04Workspace<TEnvId extends string = string> {
  readonly defaultEnvironmentId: TEnvId
}

export interface Dsh04WorkspaceRegistry<TEnvId extends string = string> {
  readonly environments: Dsh04EnvironmentStore<TEnvId>
  resolveBySession(sessionId: SessionId): Dsh04Workspace<TEnvId> | undefined
}
