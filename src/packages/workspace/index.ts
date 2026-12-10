import { checkWorkspaceMode, listSupportedWorkspaceModes } from './lib/modes.ts'
import {
  WorkspaceManager,
  type CreateWorkspaceOptions,
  type WorkspaceManagerOptions,
} from './lib/workspace-manager.ts'
import type { SwarmWorkspaceMode, WorkspaceDescriptor } from '../protocol/index.ts'

export { WorkspaceManager }
export type { CreateWorkspaceOptions, WorkspaceDescriptor, WorkspaceManagerOptions }

export const SUPPORTED_WORKSPACE_MODES = listSupportedWorkspaceModes()

export function isSwarmWorkspaceMode(value: string): value is SwarmWorkspaceMode {
  return checkWorkspaceMode(value)
}
