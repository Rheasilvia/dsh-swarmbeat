import type { Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'

export type AllowedHost =
  | { readonly kind: 'local' }
  | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }

export declare class ExecHostPolicyService extends Service {
  readonly localAlias: string
  canSwitchHosts(session: Session): boolean
  allowedHosts(session: Session): readonly AllowedHost[]
  setAllowedHosts(session: Session, hosts: readonly AllowedHost[]): void
  currentHost(session: Session): AllowedHost
  setCurrentHost(agent: Agent, host: AllowedHost, signal?: AbortSignal): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    execHostPolicy: ExecHostPolicyService
  }
}
