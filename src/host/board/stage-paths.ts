import { statSync } from 'node:fs'
import { inspectWorkspaceFile, isPathWithin, isSamePath } from '@host/platform'
import {
  isExplicitStageArtifact,
  isPassiveIgnoredStageTarget,
  memberWorkspacesOf,
  type StageArtifactView,
} from '@shared'
import type { MutableMemberRecord } from './types.ts'

export function isExistingDirectory(dirPath: string): boolean {
  try {
    return dirPath.trim().length > 0 && statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

export function excludeDirsForRoot(
  workspaceRoot: string,
  boardDir: string | undefined,
): readonly string[] {
  return boardDir !== undefined &&
    !isSamePath(workspaceRoot, boardDir) &&
    !isPathWithin(boardDir, workspaceRoot)
    ? [boardDir]
    : []
}

export function hasRegularArtifactFile(
  target: string,
  paths: readonly string[],
  boardDir: string | undefined,
): boolean {
  return paths.some(
    (root) =>
      inspectWorkspaceFile(root, target, { excludeDirs: excludeDirsForRoot(root, boardDir) })
        .kind === 'file',
  )
}

export function liveIsolatedWorkspacePaths(
  member: MutableMemberRecord | undefined,
  mode: StageArtifactView['workspaceMode'],
): readonly string[] | 'unknown' {
  if (member === undefined || member.killed) return []
  const isolated = memberWorkspacesOf(member).filter((ws) => ws.kind !== 'inherit')
  if (isolated.length === 0) return 'unknown'
  const matching = isolated.filter((ws) => ws.kind === mode)
  return matching.map((ws) => ws.path).filter(isExistingDirectory)
}

export function hasLiveArtifactTarget(
  item: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): boolean {
  if (item.workspaceMode === 'inherit') {
    if (!isExistingDirectory(workspaceRoot)) return false
    return hasRegularArtifactFile(item.target, [workspaceRoot], boardDir)
  }
  const member = membersMap.get(item.member.toLowerCase())
  if (member === undefined || member.killed) return false
  const matching = memberWorkspacesOf(member).filter((ws) => ws.kind === item.workspaceMode)
  if (matching.length === 0) return false
  const livePaths = matching.map((ws) => ws.path).filter(isExistingDirectory)
  if (livePaths.length === 0) return false
  return hasRegularArtifactFile(item.target, livePaths, boardDir)
}

export function isArtifactReleased(
  artifact: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): boolean {
  if (artifact.kind === 'localhost' || artifact.workspaceMode === 'inherit') return false
  const livePaths = liveIsolatedWorkspacePaths(
    membersMap.get(artifact.member.toLowerCase()),
    artifact.workspaceMode,
  )
  if (livePaths === 'unknown' || livePaths.length > 0) return false
  if (workspaceRoot.trim().length === 0) return true
  return (
    inspectWorkspaceFile(workspaceRoot, artifact.target, {
      excludeDirs: excludeDirsForRoot(workspaceRoot, boardDir),
    }).kind !== 'file'
  )
}

export function omitArtifactFlags(
  item: StageArtifactView,
  stripExplicit = false,
): StageArtifactView {
  const copy = { ...item }
  Reflect.deleteProperty(copy, 'fileMissing')
  if (stripExplicit) Reflect.deleteProperty(copy, 'explicit')
  return copy
}

export function normalizeLiveArtifact(item: StageArtifactView): {
  readonly artifact: StageArtifactView
  readonly changed: boolean
} {
  return item.fileMissing === undefined && !item.workspaceReleased
    ? { artifact: item, changed: false }
    : { artifact: { ...omitArtifactFlags(item), workspaceReleased: false }, changed: true }
}

export function projectLiveArtifacts(
  items: readonly StageArtifactView[],
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): StageArtifactView[] {
  return items
    .filter((item) => !isArtifactReleased(item, workspaceRoot, membersMap, boardDir))
    .map((item) => normalizeLiveArtifact(item).artifact)
}

function reconcileArtifactPaths(
  item: StageArtifactView,
  paths: readonly string[],
  boardDir: string | undefined,
): { readonly artifact: StageArtifactView | null; readonly changed: boolean } {
  return hasRegularArtifactFile(item.target, paths, boardDir)
    ? normalizeLiveArtifact(item)
    : { artifact: null, changed: true }
}

export function reconcileArtifactDiskState(
  items: readonly StageArtifactView[],
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): { readonly artifacts: StageArtifactView[]; readonly changed: boolean } {
  const canInspectRoot = isExistingDirectory(workspaceRoot)
  let changed = false
  const artifacts: StageArtifactView[] = []
  for (const item of items) {
    let res: { readonly artifact: StageArtifactView | null; readonly changed: boolean }
    if (item.kind === 'localhost') {
      res = normalizeLiveArtifact(item)
    } else if (!isExplicitStageArtifact(item) && isPassiveIgnoredStageTarget(item.target)) {
      res = { artifact: null, changed: true }
    } else if (item.workspaceMode === 'inherit') {
      res = canInspectRoot
        ? reconcileArtifactPaths(item, [workspaceRoot], boardDir)
        : normalizeLiveArtifact(item)
    } else {
      const livePaths = liveIsolatedWorkspacePaths(
        membersMap.get(item.member.toLowerCase()),
        item.workspaceMode,
      )
      res =
        livePaths !== 'unknown' && livePaths.length > 0
          ? reconcileArtifactPaths(item, livePaths, boardDir)
          : livePaths !== 'unknown' && isArtifactReleased(item, workspaceRoot, membersMap, boardDir)
            ? { artifact: null, changed: true }
            : normalizeLiveArtifact(item)
    }
    if (res.changed) changed = true
    if (res.artifact !== null) artifacts.push(res.artifact)
  }
  return { artifacts, changed }
}
