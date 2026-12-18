import { existsSync } from 'node:fs'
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
  type WorkspaceDescriptor,
} from '@shared'
import type { StageArtifactArgs } from './command-schemas.ts'
import type { SwarmStageArtifactToolOutcome } from './tool-outcomes.ts'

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

function assertWorkspaceContainment(workspacePath: string, relativeTarget: string): void {
  const resolvedTarget = resolve(workspacePath, relativeTarget)
  if (existsSync(resolvedTarget)) {
    if (!isPathWithin(workspacePath, resolvedTarget)) {
      throw new Error('stage_artifact path escapes member workspace')
    }
    return
  }
  let ancestor = dirname(resolvedTarget)
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor)
    if (parent === ancestor) break
    ancestor = parent
  }
  if (!isSamePath(workspacePath, ancestor) && !isPathWithin(workspacePath, ancestor)) {
    throw new Error('stage_artifact path escapes member workspace')
  }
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
    assertWorkspaceContainment(workspace.path, relPath)
    target = relPath
    kind = inferred
  }

  const memberWorkspaceId =
    workspace.kind === 'inherit' ? 'inherit' : `${workspace.kind}:@${actor.name.toLowerCase()}`
  const dedupeKey = createStageArtifactDedupeKey(memberWorkspaceId, target)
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
