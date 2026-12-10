import { describeBoardStore, type BoardStoreDescriptor } from '../../board/index.ts'
import { getSwarmProtocolDescriptor, type SwarmProtocolDescriptor } from '../../protocol/index.ts'
import { describeWakeEngine, type WakeEngineDescriptor } from '../../wake/index.ts'
import { SUPPORTED_WORKSPACE_MODES } from '../../workspace/index.ts'
import type { SwarmWorkspaceMode } from '../../protocol/index.ts'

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
