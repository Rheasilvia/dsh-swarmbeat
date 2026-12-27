import type { Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'

export interface WorkingDirectoryHost {
  readonly id: string
  readonly cwd: string
}

export declare class WorkingDirectoryService extends Service {
  readonly defaultDirectory: string
  get(session: Session): string
  host(session: Session): WorkingDirectoryHost | undefined
  ensure(agent: Agent, signal?: AbortSignal): Promise<string>
  set(
    agent: Agent,
    path: string,
    signal?: AbortSignal,
    host?: WorkingDirectoryHost | null,
  ): Promise<string>
  setHost(agent: Agent, host: WorkingDirectoryHost | null, signal?: AbortSignal): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'working-directory/access'(
      request: {
        agent: Agent
        path: string | null
        signal: AbortSignal
        host?: WorkingDirectoryHost | null
      },
      next: () => Promise<string>,
    ): Promise<string>
  }
  interface Context {
    workingDirectory: WorkingDirectoryService
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'working-directory/change': {
      cwd: string
    }
    'workspace-root/change': {
      cwd: string
      host?: {
        id: string
        cwd: string
      }
    }
  }
}
