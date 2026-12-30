import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { DshProviderToolkit, PinnedWorkspace } from '@host/adapter'
import type { DshWorkingDirectoryHost } from '@host/compat'
import type { WorkspaceDescriptor } from '@shared'

export type { PinnedWorkspace }

export interface WorkingDirectoryAccessRequest {
  readonly agent: Agent
  readonly path: string | null
  readonly signal: AbortSignal
  readonly host?: DshWorkingDirectoryHost | null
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

export function installWorkingDirectoryAccessGuard(
  toolkit: DshProviderToolkit,
  ctx: Context,
  agent: Agent,
  readBoundary: () => IsolatedBoundaryView,
): () => void {
  if (typeof ctx.on !== 'function') return () => undefined
  const { isSamePath } = toolkit
  const { inspectPhysicalDirectory, isSameOrWithinAny, inspectAssignedWorkspace } =
    toolkit.isolation
  const guardError = (scope: string, detail: string): Error =>
    new Error(`SwarmBeat ${scope} guard: ${detail}`)
  return ctx.on(
    'working-directory/access',
    async (request: WorkingDirectoryAccessRequest, next) => {
      if (request.agent.session !== agent.session && request.agent.id !== agent.id) return next()
      const { memberName, isolated, assignedWorkspaces } = readBoundary()
      if (request.host != null) {
        throw guardError(
          'local execution',
          `refusing remote execution host ${JSON.stringify(request.host.id)} for @${memberName}`,
        )
      }
      if (!isolated) return next()
      const current =
        toolkit.lookupOptionalService(ctx, 'workingDirectory')?.get?.(agent.session) ?? ''
      if (request.path === null) {
        const currentCheck = inspectPhysicalDirectory(current, 'assigned isolated workspace')
        if (!currentCheck.ok || !isSameOrWithinAny(assignedWorkspaces, currentCheck.physicalPath)) {
          throw guardError(
            'isolation',
            `assigned workspace ${JSON.stringify(current)} is unavailable for @${memberName}; refusing fallback to ${JSON.stringify(agent.session.header.cwd ?? 'default directory')}`,
          )
        }
      }
      for (const ws of assignedWorkspaces) {
        const wsCheck = inspectAssignedWorkspace(ws.declaredPath, ws.gitWorktree)
        if (
          !wsCheck.ok ||
          wsCheck.identity !== ws.identity ||
          !isSamePath(wsCheck.physicalPath, ws.physicalPath)
        ) {
          throw guardError(
            'isolation',
            `assigned workspace ${JSON.stringify(ws.declaredPath)} is unavailable or changed for @${memberName}`,
          )
        }
      }
      if (request.path === null) return next()
      const candidate = request.path
        ? isAbsolute(request.path)
          ? request.path
          : resolve(current || '.', request.path)
        : ''
      const targetCheck = inspectPhysicalDirectory(candidate, 'requested working directory')
      if (!targetCheck.ok || !isSameOrWithinAny(assignedWorkspaces, targetCheck.physicalPath)) {
        throw guardError(
          'isolation',
          `refusing working directory move to ${JSON.stringify(request.path)} outside assigned workspaces for @${memberName}`,
        )
      }
      return next()
    },
  )
}
