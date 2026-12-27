import type {
  SessionEvent,
  SessionHeaderMeta,
  SessionId,
  SessionLogOffset,
} from '@deepseek-ai/dsh-session'

export type AnchorLine = '0.3' | '0.4'
export type PersistenceBackend = 'jsonl' | 'sqlite'

export interface AnchorTarget {
  readonly key: 'rc3' | 'rc4'
  readonly line: AnchorLine
  readonly version: string
  readonly revision: string
  readonly modulesDir: string
  readonly cliBin: string
  readonly sourceDir: string
}

export interface LowerBoundTarget {
  readonly version: string
  readonly revision: string
  readonly modulesDir: string
}

export interface CheckRecord {
  readonly id: string
  readonly status: 'pass' | 'fail'
  readonly detail: string
  readonly evidence?: Record<string, unknown>
}

export interface RealSessionHandle {
  readonly id: SessionId
  readonly header: {
    readonly id: SessionId
    readonly cwd?: string
    readonly createdAt?: number
    readonly isSeeded?: boolean
    readonly inheritedEventCount?: number
    readonly parentSession?: string
    readonly parentSource?: { readonly sessionId: string; readonly endSeq: number }
    readonly origin?: string
    readonly delegationDepth?: number
  }
  snapshotEvents(): readonly SessionEvent[]
  append(type: string, data: unknown, options?: Record<string, unknown>): unknown
}

export interface RealAgentHandle {
  readonly id: SessionId
  readonly ctx: RealCordisContext
  readonly session: RealSessionHandle
  readonly inbox?: {
    readonly hasPending?: boolean
    enqueue?(input: unknown, delivery?: string): void
    clear?(): void
    snapshot?(): unknown
  }
  followup(message: unknown): void
  interrupt?(reason?: string): void
  whenIdle?(): Promise<void>
}

export interface RealAgentRegistryHandle {
  get(id: SessionId | string): RealAgentHandle | undefined
  list(): readonly RealAgentHandle[]
  create(options: Record<string, unknown>): Promise<{
    readonly agent: RealAgentHandle
    dispose(): Promise<void>
  }>
  createFromData?(
    data: unknown,
    options?: Record<string, unknown>,
  ): Promise<{
    readonly agent: RealAgentHandle
    dispose(): Promise<void>
  }>
  resume(options: Record<string, unknown>): Promise<{
    readonly agent: RealAgentHandle
    dispose(): Promise<void>
  }>
}

export interface RealSessionPersistenceHandle {
  open(
    id: SessionId | string,
    mode: 'read' | 'write',
  ): Promise<{
    readonly header: RealSessionHandle['header']
    readonly inheritedEventCount: number
    read(offset?: number, length?: number): Promise<{ readonly events: readonly SessionEvent[] }>
    close(): Promise<void>
  }>
}

export interface RealSessionDataService {
  create(
    id: SessionId | string,
    meta?: SessionHeaderMeta,
    options?: {
      readonly seed?: readonly SessionEvent[]
      readonly inheritedEventCount?: SessionLogOffset
      readonly parentSource?: { readonly sessionId: SessionId; readonly endSeq: SessionLogOffset }
      readonly signal?: AbortSignal
    },
  ): Promise<{ close(): Promise<void> }>
}

export interface RealCommandRuntime {
  execute(
    agent: RealAgentHandle,
    line: string,
    attachments: readonly unknown[],
    signal: AbortSignal,
  ): Promise<{ readonly status?: string; readonly result?: unknown } | undefined>
  list?(): readonly { readonly name: string }[]
}

export interface RealWorkingDirectoryService {
  get(session: RealSessionHandle): string
  set(
    agent: RealAgentHandle,
    path: string,
    signal?: AbortSignal,
    host?: { readonly id: string } | null,
  ): Promise<void>
  host?(session: RealSessionHandle): { readonly id: string } | undefined
  ensure?(agent: RealAgentHandle, signal?: AbortSignal): Promise<string>
}

export interface RealSandboxPolicyService {
  resolve(input: { readonly session?: RealSessionHandle }): {
    readonly mode: string
    readonly workspaceRoot?: string
    readonly additionalWritableRoots?: readonly string[]
  }
  registerWritableRoot?(session: RealSessionHandle, dir: string): () => void
}

export interface RealExecHostPolicyService {
  currentHost(session: RealSessionHandle): {
    readonly kind: string
    readonly host?: { readonly id: string }
  }
  allowedHosts(session: RealSessionHandle): readonly { readonly kind: string }[]
  setAllowedHosts(session: RealSessionHandle, hosts: readonly Record<string, unknown>[]): void
  setCurrentHost(
    agent: RealAgentHandle,
    host: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void>
  canSwitchHosts(session: RealSessionHandle): boolean
}

export interface RealSwarmService {
  getSwarm(rootId?: string): {
    readonly rootId: string
    readonly boardDir: string
    readonly board: {
      posts(): readonly {
        readonly seq: number
        readonly agent: string
        readonly text: string
      }[]
      snapshot(): {
        readonly head: number
        readonly finished: boolean
        readonly members: readonly {
          readonly name: string
          readonly status: string
          readonly state?: string
          readonly phase?: string
          readonly paused?: boolean
          readonly conversation_id: string
          readonly role?: string
          readonly workspace?: {
            readonly kind: string
            readonly path: string
            readonly owned?: boolean
          } | null
        }[]
      }
    }
    dispose(): Promise<void>
  } | null
  inspectTurnStatuses?(
    rootSessionId: string,
    turns: readonly { readonly turn: number; readonly openingSeq: number }[],
  ): Promise<Record<string, { readonly finished: boolean; readonly hasWorkers: boolean }>>
}

export interface RealCordisContext {
  readonly fiber: { dispose(): Promise<void> }
  readonly logger?: { warn?: (...args: unknown[]) => void }
  provide(name: string, value: unknown): void
  get(name: string): unknown
  on(event: string, listener: (...args: unknown[]) => unknown): () => void
  plugin(plugin: unknown, config?: unknown): Promise<{ dispose(): Promise<void> }>
}

export interface CapturedLlmCall {
  readonly sessionId: string
  readonly model: string
  readonly messages: readonly {
    readonly role: string
    readonly content: readonly {
      readonly type?: string
      readonly text?: string
      readonly name?: string
    }[]
  }[]
  readonly tools: readonly { readonly name: string }[]
}

export type ScriptedLlmHandler = (
  options: CapturedLlmCall,
) => Promise<readonly Record<string, unknown>[]>
