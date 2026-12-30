import type { WorkspaceDescriptor } from '@shared'
import { cleanGitEnv, hasWorktreeLink } from './git.ts'
import {
  WorkspaceManager,
  type CreateWorkspaceOptions,
  type ForkWorkspaceOptions,
  type WorkspaceGitRunner,
  type WorkspaceGitSpawnOptions,
  type WorkspaceGitSpawnResult,
  type WorkspaceManagerHooks,
  type WorkspaceManagerOptions,
} from './manager.ts'

export { cleanGitEnv, hasWorktreeLink, WorkspaceManager }
export type {
  CreateWorkspaceOptions,
  ForkWorkspaceOptions,
  WorkspaceDescriptor,
  WorkspaceGitRunner,
  WorkspaceGitSpawnOptions,
  WorkspaceGitSpawnResult,
  WorkspaceManagerHooks,
  WorkspaceManagerOptions,
}
export { assessHandoff } from './handoff.ts'
export { assertWorkspaceOwnership, type WorkspaceLocation } from './manifest.ts'
export {
  reclaimPrivateWorkspaces,
  type PreservedPrivateWorkspace,
  type ReclaimPrivateWorkspacesResult,
} from './reclaim.ts'
