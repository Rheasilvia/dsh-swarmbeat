import { lstatSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { lookupOptionalService } from '@host/compat'
import { isPathWithin, isSamePath } from '@host/platform'
import { hasWorktreeLink } from '@host/workspace'

export interface PinnedWorkspace {
  readonly declaredPath: string
  readonly physicalPath: string
  readonly gitWorktree: boolean
}

export type DirectoryInspection =
  | { readonly ok: true; readonly physicalPath: string }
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
    const stat = lstatSync(resolved)
    if (stat.isSymbolicLink()) return unavailable('is a symbolic link', 'symlink_escape')
    if (!stat.isDirectory()) return unavailable('is not a directory')
    return { ok: true, physicalPath: realpathSync.native(resolved) }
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
    if (!isSamePath(checked.physicalPath, ws.physicalPath)) {
      return {
        ok: false,
        code: 'symlink_escape',
        reason: `assigned workspace ${JSON.stringify(ws.declaredPath)} now resolves to ${JSON.stringify(checked.physicalPath)} instead of pinned ${JSON.stringify(ws.physicalPath)}`,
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
