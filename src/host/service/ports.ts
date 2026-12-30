import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type {
  SwarmExecutorModelConfig,
  SwarmSessionExecutorSnapshot,
  SwarmTurnIndexEntry,
} from '@shared'
import type { Board } from '@host/board'
import type { SwarmOrchestrator } from '@host/swarm'

export type SessionExecutorSnapshot = SwarmSessionExecutorSnapshot

export interface SaveSessionExecutorInput {
  readonly sessionId: string
  readonly rev: number
  readonly createdAt: number
  readonly provider: unknown
  readonly model: unknown
  readonly effort: unknown
}

export type SessionExecutorOutcome =
  | { readonly ok: true; readonly snapshot: SessionExecutorSnapshot }
  | { readonly ok: false; readonly status: 404 | 409 | 422 | 503 }

export type SessionExecutorStoreState =
  | 'unavailable_capability'
  | 'absent'
  | 'ready'
  | 'needs_migration'
  | 'busy'
  | 'unsupported_version'
  | 'damaged'

export interface SessionExecutorPort {
  readonly available: boolean
  readonly storeState?: () => SessionExecutorStoreState
  readonly getForSession: (
    sessionId: string,
    signal?: AbortSignal,
  ) => Promise<SessionExecutorOutcome>
  readonly saveForSession: (
    input: SaveSessionExecutorInput,
    signal?: AbortSignal,
  ) => Promise<SessionExecutorOutcome>
}

export interface TurnIndexLookupItem {
  readonly turnNumber: number
  readonly openingSeq: number
}

export interface TurnIndexRecordKey extends TurnIndexLookupItem {
  readonly rootSessionId: string
  readonly sessionCreatedAt: number
}

export interface TurnIndexLookupResult {
  readonly turns: Readonly<Record<string, SwarmTurnIndexEntry>>
}

export interface TurnIndexRepositoryPort {
  upsert(key: TurnIndexRecordKey, value: SwarmTurnIndexEntry, signal?: AbortSignal): Promise<void>
  readBatch(
    rootSessionId: string,
    sessionCreatedAt: number,
    items: readonly TurnIndexLookupItem[],
    signal?: AbortSignal,
  ): Promise<Readonly<Record<string, SwarmTurnIndexEntry>>>
  deleteRootSession(rootSessionId: string, signal?: AbortSignal): Promise<void>
}

export interface TurnIndexPort {
  readBatch(
    rootSessionId: string,
    items: readonly TurnIndexLookupItem[],
    options?: { readonly createdAt?: number; readonly signal?: AbortSignal },
  ): Promise<TurnIndexLookupResult>
}

export interface SwarmLookupProvider {
  getSwarm(swarmId?: string | null): SwarmOrchestrator | null
  getBoard?(swarmId?: string | null): Board | null
  onBoardActivation(swarmId: string, listener: (live: Board) => void): () => void
  getSessionExecutor?(): SessionExecutorPort | null
  getTurnIndex?(): TurnIndexPort | null
}

export interface SessionExecutorRepositoryPort {
  readonly readHomeDefaultSync: () => string
  readonly readHomeDefault: (signal?: AbortSignal) => Promise<string>
  readonly readRootSync: (key: string) => SwarmExecutorModelConfig & { readonly rev: number }
  readonly readRoot: (
    key: string,
    signal?: AbortSignal,
  ) => Promise<SwarmExecutorModelConfig & { readonly rev: number }>
  readonly initRoot: (key: string, rawValue: string, signal?: AbortSignal) => Promise<void>
  readonly saveRootCas: (input: {
    readonly key: string
    readonly rev: number
    readonly rawValue: string
    readonly canCommit?: () => boolean
    readonly signal?: AbortSignal
  }) => Promise<boolean>
  readonly deleteRootSession: (rootSessionId: string, signal?: AbortSignal) => Promise<void>
}

export type SessionExecutorValidator = (
  live: ModelSelection | undefined,
  config: SwarmExecutorModelConfig,
) => Promise<422 | 503 | null>

export interface SessionExecutorRuntimePorts {
  readonly repository: SessionExecutorRepositoryPort
  readonly confirmSessionDurable: (agent: Agent, signal?: AbortSignal) => Promise<void>
  readonly validateConfig?: SessionExecutorValidator
  readonly isAvailable?: () => boolean
  readonly getStoreState?: () => SessionExecutorStoreState
}
