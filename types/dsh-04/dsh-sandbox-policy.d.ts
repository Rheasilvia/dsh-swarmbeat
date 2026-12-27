import type { Service } from '@deepseek-ai/cordis'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

export interface SandboxExecutionPolicy {
  readonly mode: SandboxMode
  readonly workspaceRoot: string
  readonly additionalWritableRoots?: readonly string[]
  readonly sessionId?: SessionId
}

export interface SandboxPolicyRequest {
  readonly session?: Session
  readonly mode?: SandboxMode
  readonly parent?: symbol
}

export declare class SandboxPolicyService extends Service {
  readonly defaultMode: SandboxMode
  readonly workspaceRoot: string
  readonly additionalWritableRoots: readonly string[] | undefined
  registerExecutionMode(token: symbol, mode: SandboxMode): () => void
  resolve(request?: SandboxPolicyRequest): SandboxExecutionPolicy
  registerWritableRoot(session: Session, directory: string): () => void
  overrideOf(session: Session): SandboxMode | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    sandboxPolicy: SandboxPolicyService
  }
}
