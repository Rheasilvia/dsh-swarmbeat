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
import type {
  CodeViewerInput,
  CodeViewerScrollNavigation,
} from '@deepseek-ai/dsh-client-ui-code-viewer/client'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SlotFactoryMap } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ExecHostPolicyService } from '@deepseek-ai/dsh-exec-host-policy'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-subagent'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import type { EnvironmentId, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import type {
  DshCodeViewerInput,
  SlotSnapshotRegistry,
  StageCodeScrollNavigation,
} from '@client/dsh/bridges/stage'
import type { HostProviderModule, WorkingDirectoryAccessRequest } from '@host/adapter'
import type { DshSandboxPolicyService } from '@host/compat'
import type * as dsh04ProviderModule from '@host/adapter/dsh-04'
import type {
  DshExecHostPolicyService,
  DshSessionDataService,
  Dsh04WorkingDirectoryService,
  Dsh04WorkspaceRegistry,
  Dsh04AgentRegistry,
  Dsh04RequestFinishAction,
  Dsh04RequestFinishPayload,
  Dsh04SessionActivityListener,
  Dsh04SessionActivityRequest,
  Dsh04SessionDeletionRequest,
  Dsh04SessionStopRequest,
} from '@host/adapter/dsh-04'

type Assert<T extends true> = T
type IsAssignable<From, To> = [From] extends [To] ? true : false
type IsExactFalse<T extends false> = T

type CheckAgentRegistry = Assert<IsAssignable<AgentRegistry, Dsh04AgentRegistry<SessionData>>>
type CheckSessionDataService = Assert<IsAssignable<SessionDataService, DshSessionDataService>>
type CheckWorkingDirectoryService = Assert<
  IsAssignable<WorkingDirectoryService, Dsh04WorkingDirectoryService>
>
type CheckWorkspaceRegistry = Assert<
  IsAssignable<WorkspaceRegistry, Dsh04WorkspaceRegistry<EnvironmentId>>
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
  IsAssignable<Parameters<Events['working-directory/access']>[0], WorkingDirectoryAccessRequest>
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
type CheckCodeViewerInputToSdk = Assert<IsAssignable<DshCodeViewerInput, CodeViewerInput>>
type CheckSdkToCodeViewerInput = Assert<IsAssignable<CodeViewerInput, DshCodeViewerInput>>
type CheckCodeScrollNavToSdk = Assert<
  IsAssignable<StageCodeScrollNavigation, CodeViewerScrollNavigation>
>
type CheckSdkToCodeScrollNav = Assert<
  IsAssignable<CodeViewerScrollNavigation, StageCodeScrollNavigation>
>
type CheckCodeFactorySlotToSdk = Assert<
  IsAssignable<DshCodeViewerInput, SlotFactoryMap['code.viewer']['props']>
>
type CheckSdkToCodeFactorySlot = Assert<
  IsAssignable<SlotFactoryMap['code.viewer']['props'], DshCodeViewerInput>
>
type CheckSlotSnapshotRegistry = Assert<IsAssignable<SlotRegistry, SlotSnapshotRegistry>>

export type Dsh04SdkContractAssertions = readonly [
  CheckDsh04ProviderModule,
  CheckCodeViewerInputToSdk,
  CheckSdkToCodeViewerInput,
  CheckCodeScrollNavToSdk,
  CheckSdkToCodeScrollNav,
  CheckCodeFactorySlotToSdk,
  CheckSdkToCodeFactorySlot,
  CheckSlotSnapshotRegistry,
  CheckAgentRegistry,
  CheckSessionDataService,
  CheckWorkingDirectoryService,
  CheckWorkspaceRegistry,
  CheckExecHostPolicyService,
  CheckSandboxPolicyService,
  CheckRequestFinishPayload,
  CheckRequestFinishAction,
  CheckWdAccessRequest,
  Assert<IsAssignable<'host', keyof Parameters<Events['working-directory/access']>[0]>>,
  Assert<IsAssignable<Parameters<Events['agent/request-finish']>[0], Dsh04RequestFinishPayload>>,
  Assert<IsAssignable<RequestFinishAction, Dsh04RequestFinishAction>>,
  CheckCreateRejectsSeed,
  CheckCreateRejectsIsSeeded,
  CheckStartOptionsRejectsMode,
  CheckNoRequestErrorEvent,
  CheckHasRequestFinishEvent,
  CheckTurnBoundaryProjectionToExpected,
  CheckExpectedToTurnBoundaryProjection,
  CheckTurnBoundaryProjectionNoLegacyTurn,
  Assert<
    IsAssignable<Parameters<Events['workspace/session-activity']>[0], Dsh04SessionActivityRequest>
  >,
  Assert<IsAssignable<Dsh04SessionActivityListener, Events['workspace/session-activity']>>,
  Assert<IsAssignable<Parameters<Events['workspace/session-stop']>[0], Dsh04SessionStopRequest>>,
  Assert<
    IsAssignable<Parameters<Events['workspace/session-deleted']>[0], Dsh04SessionDeletionRequest>
  >,
  Assert<'workspace/session-deleted' extends keyof Events ? true : false>,
]
