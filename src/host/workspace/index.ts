import type { WorkspaceDescriptor } from '@shared'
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

export { WorkspaceManager }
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
