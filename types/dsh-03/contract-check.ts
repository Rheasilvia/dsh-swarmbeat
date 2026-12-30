import type { Events } from '@deepseek-ai/cordis'
import type { AgentRegistry, CreateAgentOptions, RequestErrorAction } from '@deepseek-ai/dsh-agent'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SlotFactoryMap } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-subagent'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace'
import type { SlotSnapshotRegistry } from '@client/dsh/bridges/stage'
import type { HostProviderModule, WorkingDirectoryAccessRequest } from '@host/adapter'
import type { DshSandboxPolicyService, DshWorkingDirectoryService } from '@host/compat'
import type * as dsh03ProviderModule from '@host/adapter/dsh-03'
import type {
  Dsh03AgentRegistry,
  Dsh03CreateAgentOptions,
  Dsh03RequestErrorAction,
  Dsh03RequestErrorPayload,
  Dsh03SessionActivityListener,
  Dsh03SessionActivityRequest,
  Dsh03SessionStopRequest,
} from '@host/adapter/dsh-03'

type Assert<T extends true> = T
type IsAssignable<From, To> = [From] extends [To] ? true : false

export type Dsh03SdkContractAssertions = readonly [
  Assert<IsAssignable<typeof dsh03ProviderModule, HostProviderModule>>,
  Assert<IsAssignable<AgentRegistry, Dsh03AgentRegistry>>,
  Assert<IsAssignable<Dsh03CreateAgentOptions, CreateAgentOptions>>,
  Assert<IsAssignable<CreateAgentOptions, Dsh03CreateAgentOptions>>,
  Assert<IsAssignable<'seed' | 'inheritedEventCount' | 'parentSource', keyof CreateAgentOptions>>,
  Assert<IsAssignable<'isSeeded', keyof NonNullable<CreateAgentOptions['meta']>>>,
  Assert<IsAssignable<Parameters<Events['agent/request-error']>[0], Dsh03RequestErrorPayload>>,
  Assert<IsAssignable<Dsh03RequestErrorAction, RequestErrorAction>>,
  Assert<IsAssignable<RequestErrorAction, Dsh03RequestErrorAction>>,
  Assert<
    IsAssignable<Parameters<Events['working-directory/access']>[0], WorkingDirectoryAccessRequest>
  >,
  Assert<'agent/request-finish' extends keyof Events ? false : true>,
  Assert<IsAssignable<SandboxPolicyService, DshSandboxPolicyService>>,
  Assert<IsAssignable<WorkingDirectoryService, DshWorkingDirectoryService>>,
  Assert<'host' extends keyof Parameters<Events['working-directory/access']>[0] ? false : true>,
  Assert<
    IsAssignable<Parameters<Events['workspace/session-activity']>[0], Dsh03SessionActivityRequest>
  >,
  Assert<IsAssignable<Dsh03SessionActivityListener, Events['workspace/session-activity']>>,
  Assert<IsAssignable<Parameters<Events['workspace/session-stop']>[0], Dsh03SessionStopRequest>>,
  Assert<'workspace/session-deleted' extends keyof Events ? false : true>,
  Assert<IsAssignable<SlotRegistry, SlotSnapshotRegistry>>,
  Assert<'code.viewer' extends keyof SlotFactoryMap ? false : true>,
]
