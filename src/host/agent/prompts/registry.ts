import coordinatorOpenBoardCapability from './capabilities/coordinator-open-board.md'
import channelsObserverCapability from './capabilities/channels-observer.md'
import coordinatorCoreCoordinationRole from './roles/coordinator-core-coordination.md'
import coordinatorCoreSizingRole from './roles/coordinator-core-sizing.md'
import coordinatorCoreRole from './roles/coordinator-core.md'
import coordinatorLifecycleSizingRole from './roles/coordinator-lifecycle-sizing.md'
import coordinatorLifecycleRole from './roles/coordinator-lifecycle.md'
import monitorCoreRole from './roles/monitor-core.md'
import narratorCoreRole from './roles/narrator-core.md'
import verifierCoreRole from './roles/verifier-core.md'
import workerCoreCoordinationRole from './roles/worker-core-coordination.md'
import workerCoreSizingRole from './roles/worker-core-sizing.md'
import workerCoreRole from './roles/worker-core.md'
import memberRuntimeTemplate from './runtime/member.md'
import narratorRuntimeTemplate from './runtime/narrator.md'
import workerChannelsRuntimeTemplate from './runtime/worker-channels.md'
import workspaceRuntimeTemplate from './runtime/workspace.md'

export const PROMPT_FRAGMENTS = {
  roles: {
    coordinatorCore: coordinatorCoreRole,
    coordinatorCoreCoordination: coordinatorCoreCoordinationRole,
    coordinatorCoreSizing: coordinatorCoreSizingRole,
    coordinatorLifecycle: coordinatorLifecycleRole,
    coordinatorLifecycleSizing: coordinatorLifecycleSizingRole,
    workerCore: workerCoreRole,
    workerCoreCoordination: workerCoreCoordinationRole,
    workerCoreSizing: workerCoreSizingRole,
    monitorCore: monitorCoreRole,
    narratorCore: narratorCoreRole,
    verifierCore: verifierCoreRole,
  },
  capabilities: {
    channelsObserver: channelsObserverCapability,
    coordinatorOpenBoard: coordinatorOpenBoardCapability,
  },
  runtime: {
    member: memberRuntimeTemplate,
    workspace: workspaceRuntimeTemplate,
    narrator: narratorRuntimeTemplate,
    workerChannels: workerChannelsRuntimeTemplate,
  },
} as const
