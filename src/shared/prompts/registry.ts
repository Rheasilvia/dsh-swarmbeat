import coordinatorMonitorCapability from './capabilities/coordinator-monitor.md'
import coordinatorNarratorCapability from './capabilities/coordinator-narrator.md'
import coordinatorOpenBoardCapability from './capabilities/coordinator-open-board.md'
import channelsObserverCapability from './capabilities/channels-observer.md'
import channelsCapability from './capabilities/channels.md'
import coordinatorCoreRole from './roles/coordinator-core.md'
import coordinatorLifecycleRole from './roles/coordinator-lifecycle.md'
import monitorCoreRole from './roles/monitor-core.md'
import narratorCoreRole from './roles/narrator-core.md'
import workerCoreRole from './roles/worker-core.md'
import workerHelpersRole from './roles/worker-helpers.md'
import memberRuntimeTemplate from './runtime/member-runtime.md'
import narratorRuntimeTemplate from './runtime/narrator-runtime.md'
import workspaceRuntimeTemplate from './runtime/workspace-runtime.md'
import addressingShared from './shared/addressing.md'
import boardToolsShared from './shared/board-tools.md'
import workspacesAndQuotaShared from './shared/workspaces-and-quota.md'

export const PROMPT_FRAGMENTS = {
  shared: {
    boardTools: boardToolsShared,
    addressing: addressingShared,
    workspacesAndQuota: workspacesAndQuotaShared,
  },
  roles: {
    coordinatorCore: coordinatorCoreRole,
    coordinatorLifecycle: coordinatorLifecycleRole,
    workerCore: workerCoreRole,
    workerHelpers: workerHelpersRole,
    monitorCore: monitorCoreRole,
    narratorCore: narratorCoreRole,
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
  },
} as const
