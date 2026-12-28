import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { lookupOptionalService } from '@host/compat'
import { isPathWithin, isSamePath } from '@host/platform'
import { assertWorkspaceOwnership, hasWorktreeLink, type WorkspaceLocation } from '@host/workspace'
import { memberWorkspacesOf, type SwarmMemberRecord, type WorkspaceDescriptor } from '@shared'

export interface WorkspaceAuthority {
  readonly workspaces: WorkspaceLocation
  readonly members: () => readonly SwarmMemberRecord[]
}

function sameAssignment(
  left: WorkspaceDescriptor,
  right: WorkspaceDescriptor | null | undefined,
): boolean {
  return (
    !!right &&
    left.id === right.id &&
    left.path === right.path &&
    left.kind === right.kind &&
    left.owned === right.owned &&
    left.worktree === right.worktree &&
    left.baseline_id === right.baseline_id
  )
}

export async function authorizeWorkspaces(
  authority: WorkspaceAuthority | undefined,
  memberName: string,
  assignment: {
    readonly workspace: WorkspaceDescriptor | null
    readonly workspaces?: readonly WorkspaceDescriptor[]
  },
): Promise<void> {
  const roots = memberWorkspacesOf(assignment)
  const members = authority?.members() ?? []
  const owner = members.find((member) => member.name === memberName)
  if (owner) {
    const declared = memberWorkspacesOf(owner)
    if (
      declared.length !== roots.length ||
      declared.some((ws, index) => !sameAssignment(ws, roots[index]))
    )
      throw new Error('Workspace assignment changed')
  }
  if (roots.length && !sameAssignment(roots[0]!, assignment.workspace))
    throw new Error('Inconsistent primary workspace')
  for (const [index, ws] of roots.entries()) {
    const managed =
      ws.id !== undefined || ws.baseline_id !== undefined || ws.source_id !== undefined
    if (ws.kind === 'inherit') {
      if (ws.owned || managed || roots.length !== 1)
        throw new Error('Inconsistent inherited workspace')
      continue
    }
    if (!ws.owned || (ws.kind !== 'share' && ws.kind !== 'branch'))
      throw new Error('Invalid private workspace assignment')
    if (managed) {
      if (!authority || !owner)
        throw new Error('Cannot verify workspace ownership without board authority')
      await assertWorkspaceOwnership(authority.workspaces, ws)
    } else if (owner && authority) {
      const container = join(authority.workspaces.baseDir, 'workspaces')
      if (
        dirname(resolve(ws.path)) !== container ||
        !lstatSync(container).isDirectory() ||
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(basename(ws.path))
      )
        throw new Error('Cannot verify legacy workspace ownership')
    }
    if (!owner) continue
    for (const member of members) {
      for (const [otherIndex, other] of memberWorkspacesOf(member).entries()) {
        if (member === owner && index === otherIndex) continue
        if (
          (other.id && other.id === ws.id) ||
          (other.kind !== 'inherit' &&
            (isSamePath(ws.path, other.path) ||
              isPathWithin(ws.path, other.path) ||
              isPathWithin(other.path, ws.path)))
        )
          throw new Error(`Overlapping workspace assignment for @${member.name}`)
      }
    }
  }
}

export interface PinnedWorkspace {
  readonly identity: string
  readonly declaredPath: string
  readonly physicalPath: string
  readonly gitWorktree: boolean
}

export type DirectoryInspection =
  | { readonly ok: true; readonly physicalPath: string; readonly identity: string }
  | {
      readonly ok: false
      readonly code: 'missing_worktree' | 'symlink_escape'
      readonly reason: string
    }

export type IsolationFailureCode =
  | 'missing_worktree'
  | 'symlink_escape'
  | 'unrestricted_mode'
  | 'workspace_root_mismatch'
  | 'extra_root_unreadable'
  | 'unauthorized_extra_root'
  | 'unprovable_boundary'

export type IsolationCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: IsolationFailureCode; readonly reason: string }

export function inspectPhysicalDirectory(targetPath: string, label: string): DirectoryInspection {
  const unavailable = (
    detail: string,
    code: 'missing_worktree' | 'symlink_escape' = 'missing_worktree',
  ): DirectoryInspection => ({
    ok: false,
    code,
    reason: `${label} ${detail}: ${JSON.stringify(targetPath)}`,
  })
  if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
    return unavailable('path is empty')
  }
  const resolved = resolve(targetPath)
  try {
    const stat = lstatSync(resolved, { bigint: true })
    if (stat.isSymbolicLink()) return unavailable('is a symbolic link', 'symlink_escape')
    if (!stat.isDirectory()) return unavailable('is not a directory')
    return {
      ok: true,
      physicalPath: realpathSync.native(resolved),
      identity: [stat.dev, stat.ino, stat.birthtimeNs].join(':'),
    }
  } catch {
    return unavailable('does not exist or is unreadable')
  }
}

export function inspectAssignedWorkspace(path: string, gitWorktree: boolean): DirectoryInspection {
  const checked = inspectPhysicalDirectory(path, 'assigned isolated workspace')
  if (!checked.ok || !gitWorktree || hasWorktreeLink(checked.physicalPath)) return checked
  return {
    ok: false,
    code: 'missing_worktree',
    reason: `assigned Git worktree is missing or disconnected: ${JSON.stringify(path)}`,
  }
}

export function isSameOrWithinAny(
  assigned: readonly PinnedWorkspace[],
  candidatePhysical: string,
): boolean {
  return assigned.some(
    (ws) =>
      isSamePath(ws.physicalPath, candidatePhysical) ||
      isPathWithin(ws.physicalPath, candidatePhysical),
  )
}

export function verifyIsolatedBoundary(
  ctx: Context,
  session: Session,
  assignedWorkspaces: readonly PinnedWorkspace[],
): IsolationCheckResult {
  if (assignedWorkspaces.length === 0) {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'isolated worker has no assigned workspaces to verify',
    }
  }
  for (const ws of assignedWorkspaces) {
    const checked = inspectAssignedWorkspace(ws.declaredPath, ws.gitWorktree)
    if (!checked.ok) return checked
    if (checked.identity !== ws.identity || !isSamePath(checked.physicalPath, ws.physicalPath)) {
      return {
        ok: false,
        code: 'symlink_escape',
        reason: `assigned workspace ${JSON.stringify(ws.declaredPath)} changed and now resolves to ${JSON.stringify(checked.physicalPath)} instead of pinned ${JSON.stringify(ws.physicalPath)}`,
      }
    }
  }

  const wd = lookupOptionalService(ctx, 'workingDirectory')
  if (wd === undefined || typeof wd.get !== 'function') {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'workingDirectory service is unavailable to verify isolated worker cwd',
    }
  }
  if (wd.host?.(session) !== undefined)
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'isolated worker cannot use a remote execution host',
    }
  const cwd = wd.get(session)
  const cwdCheck = inspectPhysicalDirectory(cwd, 'working directory')
  if (!cwdCheck.ok) return cwdCheck
  if (!isSameOrWithinAny(assignedWorkspaces, cwdCheck.physicalPath)) {
    return {
      ok: false,
      code: 'workspace_root_mismatch',
      reason: `working directory ${JSON.stringify(cwdCheck.physicalPath)} is outside assigned isolated workspaces`,
    }
  }

  const sandboxPolicy = lookupOptionalService(ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined || typeof sandboxPolicy.resolve !== 'function') {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'sandboxPolicy.resolve is unavailable to verify isolated worker writable roots',
    }
  }
  const resolved = sandboxPolicy.resolve({ session })
  if (
    resolved === undefined ||
    typeof resolved.workspaceRoot !== 'string' ||
    resolved.workspaceRoot.length === 0
  ) {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'sandboxPolicy.resolve returned no workspaceRoot for isolated worker',
    }
  }
  if (resolved.mode === 'danger-full-access') {
    return {
      ok: false,
      code: 'unrestricted_mode',
      reason: 'isolated worker cannot run under danger-full-access sandbox mode',
    }
  }
  if (resolved.mode !== 'read-only' && resolved.mode !== 'workspace-write') {
    return {
      ok: false,
      code: 'unprovable_boundary',
      reason: 'Unknown sandbox mode for isolated worker',
    }
  }
  const rootCheck = inspectPhysicalDirectory(resolved.workspaceRoot, 'sandbox workspaceRoot')
  if (!rootCheck.ok) return rootCheck
  if (!isSameOrWithinAny(assignedWorkspaces, rootCheck.physicalPath)) {
    return {
      ok: false,
      code: 'workspace_root_mismatch',
      reason: `sandbox workspaceRoot ${JSON.stringify(rootCheck.physicalPath)} is outside assigned isolated workspaces`,
    }
  }

  for (const extra of resolved.additionalWritableRoots ?? []) {
    const extraCheck = inspectPhysicalDirectory(extra, 'additionalWritableRoot')
    if (!extraCheck.ok) {
      return {
        ok: false,
        code: extraCheck.code === 'symlink_escape' ? 'symlink_escape' : 'extra_root_unreadable',
        reason: extraCheck.reason,
      }
    }
    if (!isSameOrWithinAny(assignedWorkspaces, extraCheck.physicalPath)) {
      return {
        ok: false,
        code: 'unauthorized_extra_root',
        reason: `additionalWritableRoot ${JSON.stringify(extraCheck.physicalPath)} is outside assigned isolated workspaces`,
      }
    }
  }

  return { ok: true }
}
