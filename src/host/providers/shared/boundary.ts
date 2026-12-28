import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { DshProviderToolkit, PinnedWorkspace } from '@host/adapter'
import type { WorkspaceDescriptor } from '@shared'

export type { PinnedWorkspace }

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

export function pinAssignedWorkspaces(
  toolkit: DshProviderToolkit,
  workspaces: readonly WorkspaceDescriptor[],
):
  | { readonly ok: true; readonly pinned: readonly PinnedWorkspace[] }
  | {
      readonly ok: false
      readonly code: 'missing_worktree' | 'symlink_escape'
      readonly reason: string
    } {
  const pinned: PinnedWorkspace[] = []
  for (const ws of workspaces) {
    const gitWorktree = ws.kind === 'branch' && ws.worktree === true
    const checked = toolkit.isolation.inspectAssignedWorkspace(ws.path, gitWorktree)
    if (!checked.ok) return checked
    pinned.push({
      identity: checked.identity,
      declaredPath: resolve(ws.path),
      physicalPath: checked.physicalPath,
      gitWorktree,
    })
  }
  return { ok: true, pinned }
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
      const currentCheck = toolkit.isolation.inspectPhysicalDirectory(
        current,
        'assigned isolated workspace',
      )
      if (
        !currentCheck.ok ||
        !toolkit.isolation.isSameOrWithinAny(boundary.assignedWorkspaces, currentCheck.physicalPath)
      ) {
        throw new Error(
          `SwarmBeat isolation guard: assigned workspace ${JSON.stringify(current)} is unavailable for @${boundary.memberName}; refusing fallback to ${JSON.stringify(agent.session.header.cwd ?? 'default directory')}`,
        )
      }
    }
    for (const ws of boundary.assignedWorkspaces) {
      const wsCheck = toolkit.isolation.inspectAssignedWorkspace(ws.declaredPath, ws.gitWorktree)
      if (
        !wsCheck.ok ||
        wsCheck.identity !== ws.identity ||
        !toolkit.isSamePath(wsCheck.physicalPath, ws.physicalPath)
      ) {
        throw new Error(
          `SwarmBeat isolation guard: assigned workspace ${JSON.stringify(ws.declaredPath)} is unavailable or changed for @${boundary.memberName}`,
        )
      }
    }
    if (request.path === null) return next()
    const candidate =
      request.path.length === 0
        ? ''
        : isAbsolute(request.path)
          ? request.path
          : resolve(current.length > 0 ? current : '.', request.path)
    const targetCheck = toolkit.isolation.inspectPhysicalDirectory(
      candidate,
      'requested working directory',
    )
    if (
      !targetCheck.ok ||
      !toolkit.isolation.isSameOrWithinAny(boundary.assignedWorkspaces, targetCheck.physicalPath)
    ) {
      throw new Error(
        `SwarmBeat isolation guard: refusing working directory move to ${JSON.stringify(request.path)} outside assigned workspaces for @${boundary.memberName}`,
      )
    }
    return next()
  })
}
