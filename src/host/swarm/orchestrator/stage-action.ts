import { existsSync, lstatSync, statSync, type Stats } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Board } from '@host/board'
import { isPathWithin, isSamePath } from '@host/platform'
import type { WorkspaceManager } from '@host/workspace'
import {
  createStageArtifactDedupeKey,
  inferStageArtifactKind,
  memberWorkspacesOf,
  normalizeStageLoopbackUrl,
  normalizeStageRelativePath,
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
    const relPath = normalizeStageRelativePath(input.path ?? '')
    const inferred = inferStageArtifactKind(relPath, false)
    if (inferred === null) {
      throw new Error(
        'stage_artifact path must have a renderable extension (.png, .jpg, .webp, .gif, .svg, .mp3, .wav, .ogg, .mp4, .webm, .glb, .gltf, .html)',
      )
    }
    workspace = resolveMemberWorkspace(deps.workspaces, actor, relPath)
    if (checkWorkspaceFileContainment(workspace.path, relPath, false) === 'escape') {
      throw new Error('stage_artifact path escapes member workspace')
    }
    target = relPath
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

  return {
    ok: true,
    artifactId: artifact.id,
    revision: artifact.revision,
    hotReload: true,
  }
}
