import { existsSync, lstatSync, statSync, type Stats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Board } from '@host/board'
import { canonicalizePath, inspectWorkspaceFile, isPathWithin, isSamePath } from '@host/platform'
import type { WorkspaceManager } from '@host/workspace'
import {
  createStageArtifactDedupeKey,
  inferStageArtifactKind,
  memberWorkspacesOf,
  normalizeStageLoopbackUrl,
  normalizeStageRelativePath,
  SUPPORTED_STAGE_EXTENSIONS,
  type StageArtifactKind,
  type SwarmMemberRecord,
  type SwarmWorkspaceMode,
  type WorkspaceDescriptor,
} from '@shared'
import type { StageArtifactArgs } from './command-schemas.ts'
import type { SwarmStageArtifactToolOutcome } from './tool-outcomes.ts'

export function tryLstat(targetPath: string): Stats | null {
  try {
    return lstatSync(targetPath)
  } catch {
    return null
  }
}

export function tryStat(targetPath: string): Stats | null {
  try {
    return statSync(targetPath)
  } catch {
    return null
  }
}

export function memberWorkspaceIdOf(memberName: string, mode: SwarmWorkspaceMode): string {
  return mode === 'inherit' ? 'inherit' : `${mode}:@${memberName.toLowerCase()}`
}

export function checkWorkspaceFileContainment(
  workspacePath: string,
  relativeTarget: string,
  requireExists = false,
): 'ok' | 'missing' | 'escape' {
  const resolvedTarget = resolve(workspacePath, relativeTarget)
  if (tryLstat(resolvedTarget) !== null) {
    if (!existsSync(resolvedTarget)) return 'escape'
    const stat = tryStat(resolvedTarget)
    if (stat === null || !isPathWithin(workspacePath, resolvedTarget)) return 'escape'
    if (requireExists && (!stat.isFile() || stat.size <= 0)) return 'missing'
    return stat.isFile() ? 'ok' : 'escape'
  }
  if (requireExists) return 'missing'
  let ancestor = dirname(resolvedTarget)
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor)
    if (parent === ancestor) break
    ancestor = parent
  }
  return isSamePath(workspacePath, ancestor) || isPathWithin(workspacePath, ancestor)
    ? 'ok'
    : 'escape'
}

function resolveMemberWorkspace(
  workspaces: WorkspaceManager,
  actor: SwarmMemberRecord,
  relativeTarget?: string,
): WorkspaceDescriptor {
  const candidates = memberWorkspacesOf(actor)
  if (relativeTarget !== undefined && candidates.length > 1) {
    for (const candidate of candidates) {
      if (existsSync(resolve(candidate.path, relativeTarget))) {
        return candidate
      }
    }
  }
  return (
    actor.workspace ??
    candidates[0] ?? {
      kind: 'inherit',
      path: workspaces.root,
      owned: false,
    }
  )
}

function canonicalizeThroughAncestor(targetPath: string): string {
  let current = resolve(targetPath)
  const tail: string[] = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    tail.push(basename(current))
    current = parent
  }
  const canonicalBase = canonicalizePath(current)
  return tail.length > 0 ? join(canonicalBase, ...tail.reverse()) : canonicalBase
}

function stageExcludeDirs(workspacePath: string, boardDir: string): readonly string[] {
  return isPathWithin(workspacePath, boardDir) ? [boardDir] : []
}

function assertInspectedStageFile(
  workspace: WorkspaceDescriptor,
  relPath: string,
  boardDir: string,
): void {
  const inspection = inspectWorkspaceFile(workspace.path, relPath, {
    excludeDirs: stageExcludeDirs(workspace.path, boardDir),
  })
  switch (inspection.kind) {
    case 'file':
      return
    case 'missing':
      throw new Error(
        `stage_artifact file ${JSON.stringify(relPath)} does not exist yet in member workspace (${workspace.path}); create it first`,
      )
    case 'not-file':
      throw new Error('stage_artifact path must be a regular file, not a directory')
    case 'escape':
    case 'excluded':
      throw new Error('stage_artifact path escapes member workspace')
  }
}

function resolveStageFileInput(
  workspaces: WorkspaceManager,
  actor: SwarmMemberRecord,
  rawPath: string,
  boardDir: string,
): { readonly workspace: WorkspaceDescriptor; readonly relPath: string } {
  if (rawPath.includes('\0')) {
    throw new Error('stage_artifact path must not contain NUL bytes')
  }
  const trimmed = rawPath.trim()
  const isAbs = isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/u.test(trimmed)
  if (!isAbs) {
    const relPath = normalizeStageRelativePath(trimmed)
    const candidates = memberWorkspacesOf(actor)
    if (candidates.length > 1) {
      let blockedReason: 'escape' | 'not-file' | null = null
      for (const candidate of candidates) {
        const inspection = inspectWorkspaceFile(candidate.path, relPath, {
          excludeDirs: stageExcludeDirs(candidate.path, boardDir),
        })
        if (inspection.kind === 'file') {
          return { workspace: candidate, relPath }
        }
        if (inspection.kind === 'escape' || inspection.kind === 'excluded') {
          blockedReason = 'escape'
        } else if (inspection.kind === 'not-file' && blockedReason === null) {
          blockedReason = 'not-file'
        }
      }
      if (blockedReason === 'escape') {
        throw new Error('stage_artifact path escapes member workspace')
      }
      if (blockedReason === 'not-file') {
        throw new Error('stage_artifact path must be a regular file, not a directory')
      }
    }
    const workspace = resolveMemberWorkspace(workspaces, actor, relPath)
    assertInspectedStageFile(workspace, relPath, boardDir)
    return { workspace, relPath }
  }
  const canonicalTarget = canonicalizeThroughAncestor(trimmed)
  const memberCandidates = memberWorkspacesOf(actor)
  const candidates: readonly WorkspaceDescriptor[] =
    memberCandidates.length > 0
      ? memberCandidates
      : [{ kind: 'inherit', path: workspaces.root, owned: false }]
  for (const ws of candidates) {
    const canonicalWs = canonicalizePath(resolve(ws.path))
    if (isSamePath(canonicalWs, canonicalTarget)) {
      throw new Error('stage_artifact path must be a regular file, not a directory')
    }
    if (!isPathWithin(canonicalWs, canonicalTarget)) continue
    const relPosix = relative(canonicalWs, canonicalTarget).replaceAll('\\', '/')
    const relPath = normalizeStageRelativePath(relPosix)
    assertInspectedStageFile(ws, relPath, boardDir)
    return { workspace: ws, relPath }
  }
  throw new Error('stage_artifact path escapes member workspace')
}

export function executeStageArtifact(
  deps: { readonly board: Board; readonly workspaces: WorkspaceManager },
  actor: SwarmMemberRecord,
  input: StageArtifactArgs,
): SwarmStageArtifactToolOutcome {
  let target: string
  let kind: StageArtifactKind
  let workspace: WorkspaceDescriptor

  if (input.url !== undefined) {
    target = normalizeStageLoopbackUrl(input.url)
    kind = 'localhost'
    workspace = resolveMemberWorkspace(deps.workspaces, actor)
  } else {
    const resolved = resolveStageFileInput(deps.workspaces, actor, input.path ?? '', deps.board.dir)
    const inferred = inferStageArtifactKind(resolved.relPath, false)
    if (inferred === null) {
      throw new Error(
        `stage_artifact path must have a supported extension (${SUPPORTED_STAGE_EXTENSIONS.join(', ')})`,
      )
    }
    workspace = resolved.workspace
    target = resolved.relPath
    kind = inferred
  }

  const dedupeKey = createStageArtifactDedupeKey(
    memberWorkspaceIdOf(actor.name, workspace.kind),
    target,
  )
  const { artifact } = deps.board.upsertStageArtifact({
    member: actor.name,
    workspaceMode: workspace.kind,
    dedupeKey,
    target,
    ...(input.title !== undefined ? { title: input.title } : {}),
    kind,
  })

  const hotReload = kind !== 'localhost'
  const note = hotReload
    ? `Staged ${target} (rev ${String(artifact.revision)}). Disk edits hot-reload automatically without re-calling stage_artifact.`
    : `Loopback preview ${target} is live on Swarm Stage.`

  return {
    ok: true,
    artifactId: artifact.id,
    revision: artifact.revision,
    hotReload,
    note,
  }
}
