import coordinatorMonitorCapability from './capabilities/coordinator-monitor.md'
import coordinatorNarratorCapability from './capabilities/coordinator-narrator.md'
import coordinatorOpenBoardCapability from './capabilities/coordinator-open-board.md'
import channelsObserverCapability from './capabilities/channels-observer.md'
import channelsCapability from './capabilities/channels.md'
import coordinatorCoreCoordinationRole from './roles/coordinator-core-coordination.md'
import coordinatorCoreSizingRole from './roles/coordinator-core-sizing.md'
import coordinatorCoreRole from './roles/coordinator-core.md'
import coordinatorLifecycleSizingRole from './roles/coordinator-lifecycle-sizing.md'
import coordinatorLifecycleRole from './roles/coordinator-lifecycle.md'
import coordinatorControlRole from './roles/coordinator-control.md'
import coordinatorStageRole from './roles/coordinator-stage.md'
import monitorCoreRole from './roles/monitor-core.md'
import narratorCoreRole from './roles/narrator-core.md'
import verifierCoreRole from './roles/verifier-core.md'
import workerStageRole from './roles/worker-stage.md'
import workerCoreSizingRole from './roles/worker-core-sizing.md'
import workerCoreRole from './roles/worker-core.md'
import workerHelpersCoordinationRole from './roles/worker-helpers-coordination.md'
import workerHelpersRole from './roles/worker-helpers.md'
import memberRuntimeTemplate from './runtime/member.md'
import narratorRuntimeTemplate from './runtime/narrator.md'
import workerChannelsRuntimeTemplate from './runtime/worker-channels.md'
import workspaceRuntimeTemplate from './runtime/workspace.md'
import addressingShared from './shared/addressing.md'
import boardToolsShared from './shared/board-tools.md'
import workspacesAndQuotaCoordinationShared from './shared/workspaces-and-quota-coordination.md'
import workspacesAndQuotaShared from './shared/workspaces-and-quota.md'

export const PROMPT_FRAGMENTS = {
  shared: {
    boardTools: boardToolsShared,
    addressing: addressingShared,
    workspacesAndQuota: workspacesAndQuotaShared,
    workspacesAndQuotaCoordination: workspacesAndQuotaCoordinationShared,
  },
  roles: {
    coordinatorCore: coordinatorCoreRole,
    coordinatorCoreCoordination: coordinatorCoreCoordinationRole,
    coordinatorCoreSizing: coordinatorCoreSizingRole,
    coordinatorControl: coordinatorControlRole,
    coordinatorLifecycle: coordinatorLifecycleRole,
    coordinatorLifecycleSizing: coordinatorLifecycleSizingRole,
    workerCore: workerCoreRole,
    workerCoreSizing: workerCoreSizingRole,
    workerHelpers: workerHelpersRole,
    workerHelpersCoordination: workerHelpersCoordinationRole,
    monitorCore: monitorCoreRole,
    narratorCore: narratorCoreRole,
    verifierCore: verifierCoreRole,
    coordinatorStage: coordinatorStageRole,
    workerStage: workerStageRole,
  },
  capabilities: {
    channels: channelsCapability,
    channelsObserver: channelsObserverCapability,
    coordinatorMonitor: coordinatorMonitorCapability,
    coordinatorNarrator: coordinatorNarratorCapability,
    coordinatorOpenBoard: coordinatorOpenBoardCapability,
  },
  runtime: {
    member: memberRuntimeTemplate,
    workspace: workspaceRuntimeTemplate,
    narrator: narratorRuntimeTemplate,
    workerChannels: workerChannelsRuntimeTemplate,
  },
} as const
