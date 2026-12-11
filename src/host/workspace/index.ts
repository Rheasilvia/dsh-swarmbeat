import {
  getSwarmProtocolDescriptor,
  type SwarmWorkspaceMode,
  type WorkspaceDescriptor,
} from '@shared'
import {
  WorkspaceManager,
  type CreateWorkspaceOptions,
  type WorkspaceManagerOptions,
} from './manager.ts'

export { WorkspaceManager }
export type { CreateWorkspaceOptions, WorkspaceDescriptor, WorkspaceManagerOptions }

export const SUPPORTED_WORKSPACE_MODES: readonly SwarmWorkspaceMode[] =
  getSwarmProtocolDescriptor().workspaceModes

export function isSwarmWorkspaceMode(value: string): value is SwarmWorkspaceMode {
  return SUPPORTED_WORKSPACE_MODES.some((mode) => mode === value)
}
