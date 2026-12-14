import type { History } from './history.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { BoardRecord, SwarmGraphSnapshot, SwarmMemberRecord } from '@shared'
import type { observeHarborPermissions } from './permissions.ts'
import type { observeHarborWording, RoleEdit } from './wording.ts'

export interface Member {
  readonly name: string
  readonly dsh_session_id?: string
}

export interface Swarm {
  readonly board: {
    readonly finished: boolean
    readonly messages: readonly BoardRecord[]
    allMembers(): readonly SwarmMemberRecord[]
    graph(): SwarmGraphSnapshot
  }
  readonly wake: {
    readonly pending: ReadonlySet<string>
    readonly timers: ReadonlyMap<string, unknown>
  }
  readonly maxLiveWorkers: number
}

interface Services {
  appReady: { onReady(callback: () => void): void }
  appExit: (status: number) => void
  profileContext: { dir: string }
  agentDefaultModel: { currentSelection(): unknown }
  agents: {
    create(input: {
      sessionId: string
      meta: { cwd: string }
      agentOptions: unknown
    }): Promise<{ agent: Agent }>
    get(id: string): Agent | undefined
  }
  commands: {
    execute(
      agent: Agent,
      message: string,
      attachments: readonly never[],
      signal: AbortSignal,
    ): Promise<{ result: { kind: string } } | undefined>
  }
  agySwarm: { getSwarm(id: string): Swarm | undefined }
  sessions: { flush(session: Agent['session']): Promise<void> }
}

export type DriverContext = Parameters<typeof observeHarborPermissions>[0] &
  Parameters<typeof observeHarborWording>[0] & {
    on(event: 'agent/created', listener: (event: { agent: Agent }) => void): void
    get<K extends keyof Services>(key: K): Services[K]
  }

export interface DriverConfig {
  history?: History
  prompt: { edits: readonly RoleEdit[] }
  installedHost: string
  maxLiveWorkers: number
  timeoutMs: number
  graceMs: number
}
