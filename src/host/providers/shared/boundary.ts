import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { DshProviderToolkit } from '@host/adapter'
import type { WorkspaceDescriptor } from '@shared'

export interface PinnedWorkspace {
  readonly declaredPath: string
  readonly physicalPath: string
}

export type DirectoryInspection =
  | { readonly ok: true; readonly physicalPath: string }
  | {
      readonly ok: false
      readonly code: 'missing_worktree' | 'symlink_escape'
      readonly reason: string
    }

export interface WorkingDirectoryAccessRequest {
  readonly agent: Agent
  readonly path: string | null
  readonly signal: AbortSignal
  readonly host?: { readonly id: string; readonly cwd: string } | null
}

export interface IsolatedBoundaryView {
  readonly memberName: string
  readonly isolated: boolean
  readonly assignedWorkspaces: readonly PinnedWorkspace[]
}

export function inspectPhysicalDirectory(
  targetPath: string,
  label = 'directory',
): DirectoryInspection {
  if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
    return {
      ok: false,
      code: 'missing_worktree',
      reason: `${label} path is empty`,
    }
  }
  const resolved = resolve(targetPath)
  try {
    const stat = lstatSync(resolved)
    if (stat.isSymbolicLink()) {
      return {
        ok: false,
        code: 'symlink_escape',
        reason: `${label} ${JSON.stringify(targetPath)} is a symbolic link`,
      }
    }
    if (!stat.isDirectory()) {
      return {
        ok: false,
        code: 'missing_worktree',
        reason: `${label} ${JSON.stringify(targetPath)} is not a directory`,
      }
    }
    return { ok: true, physicalPath: realpathSync.native(resolved) }
  } catch {
    return {
      ok: false,
      code: 'missing_worktree',
      reason: `${label} ${JSON.stringify(targetPath)} does not exist or is unreadable`,
    }
  }
}

export function resolveIsolatedMemberWorkspaces(
  toolkit: DshProviderToolkit,
  input: {
    readonly workspace: WorkspaceDescriptor | null
    readonly workspaces?: readonly WorkspaceDescriptor[]
    readonly verifier: boolean
    readonly narrator: boolean
  },
): readonly WorkspaceDescriptor[] {
  if (input.verifier || input.narrator) return []
  const all = toolkit.memberWorkspacesOf({
    workspace: input.workspace,
    ...(input.workspaces !== undefined ? { workspaces: input.workspaces } : {}),
  })
  return all.filter((ws) => ws.kind !== 'inherit' || ws.owned)
}

export function pinAssignedWorkspaces(workspaces: readonly WorkspaceDescriptor[]):
  | { readonly ok: true; readonly pinned: readonly PinnedWorkspace[] }
  | {
      readonly ok: false
      readonly code: 'missing_worktree' | 'symlink_escape'
      readonly reason: string
    } {
  const pinned: PinnedWorkspace[] = []
  for (const ws of workspaces) {
    const checked = inspectPhysicalDirectory(ws.path, 'assigned isolated workspace')
    if (!checked.ok) return checked
    pinned.push({ declaredPath: resolve(ws.path), physicalPath: checked.physicalPath })
  }
  return { ok: true, pinned }
}

export function isSameOrWithinAny(
  toolkit: DshProviderToolkit,
  assigned: readonly PinnedWorkspace[],
  candidatePhysical: string,
): boolean {
  return assigned.some(
    (ws) =>
      toolkit.isSamePath(ws.physicalPath, candidatePhysical) ||
      toolkit.isPathWithin(ws.physicalPath, candidatePhysical),
  )
}

type WorkingDirectoryAccessSubscriber = (
  event: 'working-directory/access',
  listener: (
    request: WorkingDirectoryAccessRequest,
    next: () => Promise<string>,
  ) => Promise<string>,
) => () => void

export function installWorkingDirectoryAccessGuard(
  toolkit: DshProviderToolkit,
  ctx: Context,
  agent: Agent,
  readBoundary: () => IsolatedBoundaryView,
  options: { readonly rejectRemoteHost?: boolean } = {},
): () => void {
  if (typeof ctx.on !== 'function') return () => undefined
  const subscribe = ctx.on.bind(ctx) as unknown as WorkingDirectoryAccessSubscriber
  return subscribe('working-directory/access', async (request, next) => {
    if (request.agent.session !== agent.session && request.agent.id !== agent.id) {
      return next()
    }
    const boundary = readBoundary()
    if (options.rejectRemoteHost === true && request.host !== undefined && request.host !== null) {
      throw new Error(
        `SwarmBeat local execution guard: refusing remote execution host ${JSON.stringify(request.host.id)} for @${boundary.memberName}`,
      )
    }
    if (!boundary.isolated) {
      return next()
    }
    const wd = toolkit.lookupOptionalService(ctx, 'workingDirectory')
    const current = wd?.get?.(agent.session) ?? ''
    if (request.path === null) {
      const currentCheck = inspectPhysicalDirectory(current, 'assigned isolated workspace')
      if (
        !currentCheck.ok ||
        !isSameOrWithinAny(toolkit, boundary.assignedWorkspaces, currentCheck.physicalPath)
      ) {
        throw new Error(
          `SwarmBeat isolation guard: assigned workspace ${JSON.stringify(current)} is unavailable for @${boundary.memberName}; refusing fallback to ${JSON.stringify(agent.session.header.cwd ?? 'default directory')}`,
        )
      }
      for (const ws of boundary.assignedWorkspaces) {
        const wsCheck = inspectPhysicalDirectory(ws.declaredPath, 'assigned isolated workspace')
        if (!wsCheck.ok || !toolkit.isSamePath(wsCheck.physicalPath, ws.physicalPath)) {
          throw new Error(
            `SwarmBeat isolation guard: assigned workspace ${JSON.stringify(ws.declaredPath)} is unavailable or changed for @${boundary.memberName}`,
          )
        }
      }
      return next()
    }
    const candidate =
      request.path.length === 0
        ? ''
        : isAbsolute(request.path)
          ? request.path
          : resolve(current.length > 0 ? current : '.', request.path)
    const targetCheck = inspectPhysicalDirectory(candidate, 'requested working directory')
    if (
      !targetCheck.ok ||
      !isSameOrWithinAny(toolkit, boundary.assignedWorkspaces, targetCheck.physicalPath)
    ) {
      throw new Error(
        `SwarmBeat isolation guard: refusing working directory move to ${JSON.stringify(request.path)} outside assigned workspaces for @${boundary.memberName}`,
      )
    }
    return next()
  })
}
