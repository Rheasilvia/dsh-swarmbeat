import { getSwarmProtocolDescriptor, type SwarmWorkspaceMode } from '../../protocol/index.ts'

export function listSupportedWorkspaceModes(): readonly SwarmWorkspaceMode[] {
  return getSwarmProtocolDescriptor().workspaceModes
}

export function checkWorkspaceMode(value: string): value is SwarmWorkspaceMode {
  return listSupportedWorkspaceModes().some((mode) => mode === value)
}
