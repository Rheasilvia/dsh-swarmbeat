import type { Events } from '@deepseek-ai/cordis'
import type {
  AgentRegistry,
  AgentStartOptions,
  CreateAgentOptions,
  RequestFinishAction,
  RequestFinishPayload,
  TurnBoundaryProjection,
} from '@deepseek-ai/dsh-agent'
import type { OptionalSessionSeq, SessionSeq } from '@deepseek-ai/dsh-session'
import type { ExecHostPolicyService } from '@deepseek-ai/dsh-exec-host-policy'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import type { HostProviderModule } from '@host/adapter'
import type {
  DshExecHostPolicyService,
  DshSandboxPolicyService,
  DshSessionDataService,
  DshWorkingDirectoryService,
} from '@host/compat'
import type * as dsh04ProviderModule from '@dsh04-provider/dsh-04'
import type {
  Dsh04AgentRegistry,
  Dsh04RequestFinishAction,
  Dsh04RequestFinishPayload,
  Dsh04WorkingDirectoryAccessRequest,
} from '@dsh04-provider/v04/sdk'

type Assert<T extends true> = T
type IsAssignable<From, To> = [From] extends [To] ? true : false
type IsExactFalse<T extends false> = T

type CheckAgentRegistry = Assert<IsAssignable<AgentRegistry, Dsh04AgentRegistry<SessionData>>>
type CheckSessionDataService = Assert<IsAssignable<SessionDataService, DshSessionDataService>>
type CheckWorkingDirectoryService = Assert<
  IsAssignable<WorkingDirectoryService, DshWorkingDirectoryService>
>
type CheckExecHostPolicyService = Assert<
  IsAssignable<ExecHostPolicyService, DshExecHostPolicyService>
>
type CheckSandboxPolicyService = Assert<IsAssignable<SandboxPolicyService, DshSandboxPolicyService>>
type CheckRequestFinishPayload = Assert<
  IsAssignable<RequestFinishPayload, Dsh04RequestFinishPayload>
>
type CheckRequestFinishAction = Assert<IsAssignable<Dsh04RequestFinishAction, RequestFinishAction>>
type CheckWdAccessRequest = Assert<
  IsAssignable<
    Parameters<Events['working-directory/access']>[0],
    Dsh04WorkingDirectoryAccessRequest
  >
>
type CheckCreateRejectsSeed = IsExactFalse<'seed' extends keyof CreateAgentOptions ? true : false>
type CheckCreateRejectsIsSeeded = IsExactFalse<
  'isSeeded' extends keyof NonNullable<CreateAgentOptions['meta']> ? true : false
>
type CheckStartOptionsRejectsMode = IsExactFalse<
  'mode' extends keyof AgentStartOptions ? true : false
>
type CheckNoRequestErrorEvent = IsExactFalse<
  'agent/request-error' extends keyof Events ? true : false
>
type CheckHasRequestFinishEvent = Assert<'agent/request-finish' extends keyof Events ? true : false>

type ExpectedTurnBoundaryProjection = {
  readonly openTurnStartSeq: OptionalSessionSeq
  readonly lastStepStartSeq: OptionalSessionSeq
  readonly lastStepBoundary: { readonly kind: 'start' | 'end'; readonly seq: SessionSeq } | null
  readonly lastTurn: number
}
type CheckTurnBoundaryProjectionToExpected = Assert<
  IsAssignable<TurnBoundaryProjection, ExpectedTurnBoundaryProjection>
>
type CheckExpectedToTurnBoundaryProjection = Assert<
  IsAssignable<ExpectedTurnBoundaryProjection, TurnBoundaryProjection>
>
type CheckTurnBoundaryProjectionNoLegacyTurn = IsExactFalse<
  'turn' extends keyof TurnBoundaryProjection ? true : false
>

type CheckDsh04ProviderModule = Assert<IsAssignable<typeof dsh04ProviderModule, HostProviderModule>>

export type Dsh04SdkContractAssertions = readonly [
  CheckDsh04ProviderModule,
  CheckAgentRegistry,
  CheckSessionDataService,
  CheckWorkingDirectoryService,
  CheckExecHostPolicyService,
  CheckSandboxPolicyService,
  CheckRequestFinishPayload,
  CheckRequestFinishAction,
  CheckWdAccessRequest,
  CheckCreateRejectsSeed,
  CheckCreateRejectsIsSeeded,
  CheckStartOptionsRejectsMode,
  CheckNoRequestErrorEvent,
  CheckHasRequestFinishEvent,
  CheckTurnBoundaryProjectionToExpected,
  CheckExpectedToTurnBoundaryProjection,
  CheckTurnBoundaryProjectionNoLegacyTurn,
]
