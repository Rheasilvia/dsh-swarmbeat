import { describeBoardStore, type BoardStoreDescriptor } from '#board'
import { getSwarmProtocolDescriptor, type SwarmProtocolDescriptor } from '#protocol'
import { describeWakeEngine, type WakeEngineDescriptor } from '#wake'
import { SUPPORTED_WORKSPACE_MODES } from '#workspace'
import type { SwarmWorkspaceMode } from '#protocol'

export interface SwarmRuntimeScaffold {
  readonly protocol: SwarmProtocolDescriptor
  readonly board: BoardStoreDescriptor
  readonly wake: WakeEngineDescriptor
  readonly workspaceModes: readonly SwarmWorkspaceMode[]
}

export function buildSwarmRuntimeScaffold(): SwarmRuntimeScaffold {
  return {
    protocol: getSwarmProtocolDescriptor(),
    board: describeBoardStore(),
    wake: describeWakeEngine(),
    workspaceModes: SUPPORTED_WORKSPACE_MODES,
  }
}
