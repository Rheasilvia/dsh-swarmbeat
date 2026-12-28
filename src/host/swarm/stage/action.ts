import { lstatSync, statSync, type Stats } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { stageWorkspaceOrigin, type Board } from '@host/board'
import {
  canonicalizeExistingAncestor,
  canonicalizePath,
  excludeDirsForRoot,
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
import type { StageArtifactArgs } from '../commands/schemas.ts'
import { reviewAction } from '../tasks/review.ts'
import type { SwarmStageArtifactToolOutcome } from '../commands/outcomes.ts'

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

export function loopbackWorkspaceId(memberName: string, mode: SwarmWorkspaceMode): string {
  return mode === 'inherit' ? 'inherit' : `${mode}:@${memberName.toLowerCase()}`
}

function resolveMemberWorkspace(
  workspaces: WorkspaceManager,
  actor: SwarmMemberRecord,
): WorkspaceDescriptor {
  const candidates = memberWorkspacesOf(actor)
  return (
    candidates[0] ?? {
      kind: 'inherit',
      path: workspaces.root,
      owned: false,
    }
  )
}

const ERR_AMBIGUOUS =
  'stage_artifact path is ambiguous across workspaces; provide an absolute path under one root'
const ERR_NOT_FILE = 'stage_artifact path must be a regular file, not a directory'
const ERR_ESCAPES = 'stage_artifact path escapes member workspace'

function inspectStageTarget(workspace: WorkspaceDescriptor, relPath: string, boardDir: string) {
  return inspectWorkspaceFile(workspace.path, relPath, {
    excludeDirs: excludeDirsForRoot(workspace.path, boardDir),
  })
}

function assertInspectedStageFile(
  workspace: WorkspaceDescriptor,
  relPath: string,
  boardDir: string,
): void {
  switch (inspectStageTarget(workspace, relPath, boardDir).kind) {
    case 'file':
      return
    case 'missing':
      throw new Error(
        `stage_artifact file ${JSON.stringify(relPath)} does not exist yet in member workspace (${workspace.path}); create it first`,
      )
    case 'not-file':
      throw new Error(ERR_NOT_FILE)
    case 'escape':
    case 'excluded':
      throw new Error(ERR_ESCAPES)
  }
}

function resolveStageFileInput(
  workspaces: WorkspaceManager,
  actor: SwarmMemberRecord,
  rawPath: string,
  boardDir: string,
): { readonly workspace: WorkspaceDescriptor; readonly relPath: string } {
  if (rawPath.includes('\0')) throw new Error('stage_artifact path must not contain NUL bytes')
  const trimmed = rawPath.trim()
  const isAbs = isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/u.test(trimmed)
  if (!isAbs) {
    const relPath = normalizeStageRelativePath(trimmed)
    const candidates = memberWorkspacesOf(actor)
    if (candidates.length > 1) {
      let matched: WorkspaceDescriptor | undefined
      let blockedReason: 'escape' | 'not-file' | null = null
      for (const candidate of candidates) {
        const kind = inspectStageTarget(candidate, relPath, boardDir).kind
        if (kind === 'file') {
          if (matched !== undefined) throw new Error(ERR_AMBIGUOUS)
          matched = candidate
        }
        if (kind === 'escape' || kind === 'excluded') blockedReason = 'escape'
        else if (kind === 'not-file' && blockedReason === null) blockedReason = 'not-file'
      }
      if (matched !== undefined) return { workspace: matched, relPath }
      if (blockedReason === 'escape') throw new Error(ERR_ESCAPES)
      if (blockedReason === 'not-file') throw new Error(ERR_NOT_FILE)
    }
    const workspace = resolveMemberWorkspace(workspaces, actor)
    assertInspectedStageFile(workspace, relPath, boardDir)
    return { workspace, relPath }
  }
  const canonicalTarget = canonicalizeExistingAncestor(trimmed)
  const memberCandidates = memberWorkspacesOf(actor)
  const candidates: readonly WorkspaceDescriptor[] =
    memberCandidates.length > 0
      ? memberCandidates
      : [{ kind: 'inherit', path: workspaces.root, owned: false }]
  let match: { workspace: WorkspaceDescriptor; relPath: string } | undefined
  for (const ws of candidates) {
    const canonicalWs = canonicalizePath(resolve(ws.path))
    if (isSamePath(canonicalWs, canonicalTarget)) throw new Error(ERR_NOT_FILE)
    if (!isPathWithin(canonicalWs, canonicalTarget)) continue
    const relPath = normalizeStageRelativePath(
      relative(canonicalWs, canonicalTarget).replaceAll('\\', '/'),
    )
    assertInspectedStageFile(ws, relPath, boardDir)
    if (match) throw new Error(ERR_AMBIGUOUS)
    match = { workspace: ws, relPath }
  }
  if (!match) throw new Error(ERR_ESCAPES)
  return match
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

  const origin =
    kind === 'localhost' ? undefined : stageWorkspaceOrigin(workspace, deps.board.workspaceRoot)
  if (origin === null) throw new Error('stage_artifact workspace origin is unavailable')
  const dedupeKey = createStageArtifactDedupeKey(
    origin?.workspaceId ?? loopbackWorkspaceId(actor.name, workspace.kind),
    target,
  )
  const { artifact, invalidatedTaskIds, unchanged } = deps.board.upsertStageArtifact({
    source: 'publish',
    ...origin,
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
