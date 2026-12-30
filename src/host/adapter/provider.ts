import type { Context, Plugin } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {
  DshRuntimeLine,
  isNarratorMember,
  isVerifierMember,
  MemberConfinementState,
  memberWorkspacesOf,
  SwarmMemberRecord,
  SwarmWorkspaceMode,
  WorkspaceDescriptor,
} from '@shared'
import type { CreateMemberSpec } from '@host/swarm'
import {
  lookupOptionalService,
  type readAgentWorkingDirectory,
  type requireDshAgents,
  type requireDshSubagents,
} from '@host/compat'
import type { canonicalizePath, errorMessage, isSamePath } from '@host/platform'
import type * as isolation from './isolation.ts'
import type { drainDisposers } from './sessions.ts'
import type { applyDshModelSelection, toDshSelection } from './spawn/catalog.ts'

export const DSH_RUNTIME_PROVIDER_SERVICE = 'agySwarmRuntime' as const

export interface DshMemberSeedInput {
  readonly sourceName: string
  readonly sourceSessionId: string
  readonly events: readonly SessionEvent[]
  readonly inheritedEventCount: number
  readonly parentEndSeq: number
  readonly repaired: boolean
}

export interface DshCreateMemberSessionInput {
  readonly workspaceAuthority?: isolation.WorkspaceAuthority | undefined
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly parentAgent: Agent
  readonly childId: SessionId
  readonly dshSubagentName: string
  readonly spec: CreateMemberSpec
  readonly seed: DshMemberSeedInput | null
  readonly initialTurnViaSubagent: boolean
  readonly signal?: AbortSignal
}

export interface DshCreatedMemberSession {
  readonly sessionId: SessionId
  readonly initialTurnDelivered?: boolean
  readonly cleanup: () => Promise<void>
}

export interface DshResumeMemberSessionInput {
  readonly workspaceAuthority?: isolation.WorkspaceAuthority | undefined
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly referenceParent: Agent
  readonly member: SwarmMemberRecord
  readonly sessionId: SessionId
  readonly signal?: AbortSignal
}

export interface DshResumedMemberSession {
  readonly agent: Agent
  dispose(): Promise<void>
}

export interface DshMemberWorkspaceBindingInput {
  readonly workspaceAuthority?: isolation.WorkspaceAuthority | undefined
  readonly ctx: Context
  readonly agent: Agent
  readonly memberName: string
  readonly forked: boolean
  readonly verifier: boolean
  readonly narrator: boolean
  readonly workspace: WorkspaceDescriptor | null
  readonly workspaces?: readonly WorkspaceDescriptor[]
  readonly overviewFile?: string
}

export interface DshRequestFailureEvent {
  readonly turn: number | undefined
  readonly failure: unknown
}

export type DshRequestFailureHandler = (
  event: DshRequestFailureEvent,
) => Promise<'handled' | 'delegate'>

export interface DshWorkspaceActivityEntry {
  readonly id: string
  readonly label?: string
}

export interface DshWorkspaceActivityItem {
  readonly kind: 'subagent'
  readonly items?: readonly DshWorkspaceActivityEntry[]
}

export interface DshWorkspaceLifecycleHandlers {
  readonly reportActivity: (sessionId: string) => readonly DshWorkspaceActivityItem[]
  readonly onSessionsStopped: (sessionIds: readonly string[]) => Promise<void>
  readonly onSessionsDeleted?: ((sessionIds: readonly string[]) => Promise<void>) | undefined
}

export interface DshPreStepBoundaryCheckInput {
  readonly ctx: Context
  readonly agent: Agent
  readonly memberName: string
  readonly step: number
  readonly signal: AbortSignal
}

export type DshPreStepBoundaryCheckResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: string }

export interface DshWorkspacePreflightInput {
  readonly ctx: Context
  readonly rootAgent: Agent
  readonly parentAgent: Agent
  readonly workspaceMode: SwarmWorkspaceMode
}

export interface DshRuntimeProvider {
  readonly line: DshRuntimeLine
  canActivateViaSubagent(ctx: Context, spec: CreateMemberSpec, parentAgent: Agent): boolean
  checkWorkspacePreflight?(input: DshWorkspacePreflightInput): void
  createMemberSession(input: DshCreateMemberSessionInput): Promise<DshCreatedMemberSession>
  resumeMemberSession(input: DshResumeMemberSessionInput): Promise<DshResumedMemberSession>
  resolveVerifierConfinement(ctx: Context, session: Agent['session']): MemberConfinementState
  bindMemberWorkspaces(input: DshMemberWorkspaceBindingInput): Promise<readonly (() => void)[]>
  registerRequestFailureHook(agent: Agent, handler: DshRequestFailureHandler): () => void
  registerWorkspaceLifecycleHooks?(
    ctx: Context,
    handlers: DshWorkspaceLifecycleHandlers,
  ): () => void
  verifyPreStepBoundary?(
    input: DshPreStepBoundaryCheckInput,
  ): Promise<DshPreStepBoundaryCheckResult> | DshPreStepBoundaryCheckResult
}

export interface DshProviderToolkit {
  readonly serviceName: typeof DSH_RUNTIME_PROVIDER_SERVICE
  readonly lookupOptionalService: typeof lookupOptionalService
  readonly readAgentWorkingDirectory: typeof readAgentWorkingDirectory
  readonly requireDshAgents: typeof requireDshAgents
  readonly requireDshSubagents: typeof requireDshSubagents
  readonly isolation: typeof isolation
  readonly canonicalizePath: typeof canonicalizePath
  readonly errorMessage: typeof errorMessage
  readonly isSamePath: typeof isSamePath
  readonly isNarratorMember: typeof isNarratorMember
  readonly isVerifierMember: typeof isVerifierMember
  readonly memberWorkspacesOf: typeof memberWorkspacesOf
  readonly drainDisposers: typeof drainDisposers
  readonly createForkBoundaryError: (message: string, cause?: unknown) => Error
  readonly createInvalidRequestError: (message: string, cause?: unknown) => Error
  readonly createMultiDirWorkspaceError: (message: string, cause?: unknown) => Error
  readonly assertValidMemberSeed: (seed: DshMemberSeedInput) => void
  readonly applyDshModelSelection: typeof applyDshModelSelection
  readonly toDshSelection: typeof toDshSelection
}

export interface DshRuntimeProviderService {
  readonly provider: DshRuntimeProvider
}

export interface HostProviderModule {
  readonly createProviderPlugin: (toolkit: DshProviderToolkit) => Plugin<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agySwarmRuntime?: DshRuntimeProviderService
  }
}

export function lookupDshRuntimeProvider(ctx: Context): DshRuntimeProvider | undefined {
  const service = lookupOptionalService<DshRuntimeProviderService>(
    ctx,
    DSH_RUNTIME_PROVIDER_SERVICE,
  )
  return service?.provider
}

export function requireDshRuntimeProvider(ctx: Context): DshRuntimeProvider {
  const provider = lookupDshRuntimeProvider(ctx)
  if (provider === undefined) {
    throw new Error('SwarmBeat DSH runtime provider is not active on this host.')
  }
  return provider
}
