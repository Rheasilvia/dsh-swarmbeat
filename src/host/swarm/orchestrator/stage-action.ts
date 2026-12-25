import { existsSync, lstatSync, statSync, type Stats } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { Board } from '@host/board'
import {
  canonicalizeExistingAncestor,
  canonicalizePath,
  inspectWorkspaceFile,
  isPathWithin,
  isSamePath,
} from '@host/platform'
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
import { reviewAction } from './independent-review.ts'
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
  const canonicalTarget = canonicalizeExistingAncestor(trimmed)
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
  const { artifact, invalidatedTaskIds, unchanged } = deps.board.upsertStageArtifact({
    source: 'publish',
    member: actor.name,
    workspaceMode: workspace.kind,
    dedupeKey,
    target,
    ...(input.title !== undefined ? { title: input.title } : {}),
    kind,
  })

  const hotReload = kind !== 'localhost'
  if (unchanged) {
    return {
      ok: true,
      unchanged: true,
      artifactId: artifact.id,
      revision: artifact.revision,
      hotReload,
      note: `${target} is unchanged (rev ${String(artifact.revision)}); existing approvals preserved.`,
    }
  }
  let note = hotReload
    ? `Staged ${target} (rev ${String(artifact.revision)}). Disk edits hot-reload automatically without re-calling stage_artifact.`
    : `Loopback preview ${target} is live on Swarm Stage.`

  if (invalidatedTaskIds?.length) {
    const actions = invalidatedTaskIds.map((id) => {
      const task = deps.board.tasks.getTask(id)
      return id + ': ' + ((task && reviewAction(deps.board, task)) ?? 'Refresh this task.')
    })
    note += ' Republish invalidated prior approval. ' + actions.join(' ')
  }
  return {
    ok: true,
    ...(invalidatedTaskIds?.length ? { invalidatedTaskIds } : {}),
    artifactId: artifact.id,
    revision: artifact.revision,
    hotReload,
    note,
  }
}
