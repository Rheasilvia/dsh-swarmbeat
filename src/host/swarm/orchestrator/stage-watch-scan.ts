import { readdirSync, watch, type FSWatcher, type Stats } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { Board } from '@host/board'
import { isPathWithin, isSamePath } from '@host/platform'
import {
  deriveMemberState,
  getRoleCapabilities,
  inferStageArtifactKind,
  isCoordinatorMember,
  isExplicitStageArtifact,
  isPassiveWatchStageKind,
  memberWorkspacesOf,
  normalizeStageRelativePath,
  type SwarmWorkspaceMode,
} from '@shared'
import { memberWorkspaceIdOf, tryStat } from './stage-action.ts'

export const MAX_WATCH_WALK_ENTRIES = 10_000
export const MAX_WATCH_WALK_DEPTH = 16

const IGNORED_STAGE_WATCH_SEGMENTS = new Set(
  '.git node_modules dist lib coverage .scratch tests .swarm-data .next .nuxt .turbo .cache .parcel-cache .vite build out target .venv venv __pycache__ .pytest_cache .dsh-dev'.split(
    ' ',
  ),
)

const PASSIVE_IGNORED_DIR_SEGMENTS = new Set([
  'tmp',
  'temp',
  'reference',
  'references',
  'download',
  'downloads',
])

const PASSIVE_IGNORED_FILENAME_TERMS = ['placeholder', 'corrupt'] as const

export interface FileFingerprint {
  readonly size: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly ino: number
}

export interface WatchScanTarget {
  readonly path: string
  readonly boardDir: string
  readonly ignoreBoardDir: boolean
  readonly explicitTargets: ReadonlySet<string>
  readonly knownStats: Map<string, FileFingerprint>
}

export interface WatchedWorkspaceEntry extends WatchScanTarget {
  readonly entryKey: string
  readonly workspaceId: string
  readonly workspaceMode: SwarmWorkspaceMode
  readonly ownerLower: string | null
  readonly memberName: string | null
  readonly explicitTargets: Set<string>
  readonly timers: Map<string, ReturnType<typeof setTimeout>>
  readonly scanTimers: Map<string, ReturnType<typeof setTimeout>>
  readonly inFlightScans: Set<string>
  readonly pendingRescans: Set<string>
  watcher: FSWatcher
  closed: boolean
}

export function toFingerprint(fileStat: Stats): FileFingerprint {
  return {
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
    ctimeMs: fileStat.ctimeMs,
    ino: fileStat.ino,
  }
}

export function fingerprintsEqual(left: FileFingerprint, right: FileFingerprint): boolean {
  return (
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs &&
    left.ino === right.ino
  )
}

export function hasIgnoredStageWatchSegment(relPosix: string): boolean {
  if (relPosix.length === 0) return false
  for (const segment of relPosix.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') return true
    if (IGNORED_STAGE_WATCH_SEGMENTS.has(segment)) return true
  }
  return false
}

export function hasPassiveIgnoredStageWatchPath(relPosix: string, isDirectory = false): boolean {
  if (relPosix.length === 0) return false
  const segments = relPosix.split('/')
  const dirSegments = isDirectory ? segments : segments.slice(0, -1)
  for (const segment of dirSegments) {
    if (segment.startsWith('.')) return true
    if (PASSIVE_IGNORED_DIR_SEGMENTS.has(segment.toLowerCase())) return true
  }
  if (isDirectory) return false
  const fileName = segments[segments.length - 1] ?? ''
  if (fileName.startsWith('.')) return true
  const lowerName = fileName.toLowerCase()
  return PASSIVE_IGNORED_FILENAME_TERMS.some((term) => lowerName.includes(term))
}

function hasExplicitTargetAtOrUnder(
  relPosix: string,
  explicitTargets: ReadonlySet<string>,
): boolean {
  const prefix = `${relPosix}/`
  for (const target of explicitTargets) {
    if (target === relPosix || target.startsWith(prefix)) return true
  }
  return false
}

export function directoryDepthOf(relPosix: string, isDirectory: boolean): number {
  if (relPosix.length === 0 || relPosix === '.') return 0
  const segments = relPosix.split('/').filter((part) => part.length > 0 && part !== '.')
  return isDirectory ? segments.length : Math.max(0, segments.length - 1)
}

export function isIgnoredWatchPath(
  target: Pick<WatchScanTarget, 'boardDir' | 'ignoreBoardDir' | 'explicitTargets'>,
  relPosix: string,
  fullPath: string,
  isDirectory = false,
): boolean {
  if (hasIgnoredStageWatchSegment(relPosix)) return true
  if (
    target.ignoreBoardDir &&
    (isSamePath(fullPath, target.boardDir) || isPathWithin(target.boardDir, fullPath))
  ) {
    return true
  }
  return (
    hasPassiveIgnoredStageWatchPath(relPosix, isDirectory) &&
    !hasExplicitTargetAtOrUnder(relPosix, target.explicitTargets)
  )
}

export function hasActiveStageMember(board: Board): boolean {
  return board
    .allMembers()
    .some(
      (member) =>
        !member.killed &&
        getRoleCapabilities(member).canStageArtifact &&
        deriveMemberState(member) === 'working',
    )
}

export function isAllowedWatchTarget(
  normalizedRel: string,
  explicitTargets: ReadonlySet<string>,
): boolean {
  const kind = inferStageArtifactKind(normalizedRel, false)
  return kind !== null && (isPassiveWatchStageKind(kind) || explicitTargets.has(normalizedRel))
}

export function resolveInheritMemberName(board: Board): string {
  const working = board
    .allMembers()
    .filter(
      (member) =>
        !member.killed &&
        !isCoordinatorMember(member) &&
        getRoleCapabilities(member).canStageArtifact &&
        deriveMemberState(member) === 'working' &&
        memberWorkspacesOf(member).some((ws) => ws.kind === 'inherit'),
    )
  return working.length === 1 ? working[0]!.name : (board.coordinator()?.name ?? 'coordinator')
}

export function seedExplicitTargets(board: Board, workspaceId: string): Set<string> {
  const explicitTargets = new Set<string>()
  for (const artifact of board.stageSnapshot().artifacts) {
    if (
      artifact.kind === 'localhost' ||
      artifact.workspaceReleased ||
      !isExplicitStageArtifact(artifact)
    ) {
      continue
    }
    if (memberWorkspaceIdOf(artifact.member, artifact.workspaceMode) === workspaceId) {
      explicitTargets.add(artifact.target)
    }
  }
  return explicitTargets
}

export function openWorkspaceFsWatcher(
  rootPath: string,
  onEvent: (rawFilename: string | null) => void,
  onError: (error: unknown) => void,
): FSWatcher | null {
  const startWatch = (recursive: boolean): FSWatcher => {
    const watcher = watch(rootPath, { recursive }, (_eventType, filename) => {
      onEvent(filename === null || filename === undefined ? null : String(filename))
    })
    watcher.on('error', onError)
    watcher.unref?.()
    return watcher
  }
  try {
    return startWatch(true)
  } catch {
    try {
      return startWatch(false)
    } catch {
      return null
    }
  }
}

export function walkWorkspaceBaselineSync(
  target: WatchScanTarget,
  dirPath: string,
  depth = 0,
  budget = { remaining: MAX_WATCH_WALK_ENTRIES },
): void {
  if (depth > MAX_WATCH_WALK_DEPTH || budget.remaining <= 0) return
  let dirEntries
  try {
    dirEntries = readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return
  }
  for (const dirent of dirEntries) {
    if (budget.remaining <= 0) return
    budget.remaining -= 1
    if (dirent.isSymbolicLink()) continue
    const fullPath = join(dirPath, dirent.name)
    const relPosix = relative(target.path, fullPath).replaceAll('\\', '/')
    if (isIgnoredWatchPath(target, relPosix, fullPath, dirent.isDirectory())) continue
    if (dirent.isDirectory()) {
      if (depth < MAX_WATCH_WALK_DEPTH && isPathWithin(target.path, fullPath)) {
        walkWorkspaceBaselineSync(target, fullPath, depth + 1, budget)
      }
      continue
    }
    if (!dirent.isFile()) continue
    let normalizedRel: string
    try {
      normalizedRel = normalizeStageRelativePath(relPosix)
    } catch {
      continue
    }
    if (!isAllowedWatchTarget(normalizedRel, target.explicitTargets)) continue
    const fileStat = tryStat(fullPath)
    if (fileStat === null || !fileStat.isFile() || !isPathWithin(target.path, fullPath)) continue
    target.knownStats.set(normalizedRel, toFingerprint(fileStat))
  }
}

export async function scanWorkspaceDirectoryAsync(
  target: WatchScanTarget,
  dirPath: string,
  isAborted: () => boolean,
  onChangedFile: (relPath: string) => void,
  onMissingFile?: (relPath: string) => void,
): Promise<void> {
  if (isAborted()) return
  const rawRelDir = relative(target.path, dirPath).replaceAll('\\', '/')
  const relDir = rawRelDir === '.' ? '' : rawRelDir
  if (relDir === '..' || relDir.startsWith('../') || isAbsolute(relDir)) return
  if (relDir.length > 0 && isIgnoredWatchPath(target, relDir, dirPath, true)) return
  const initialDepth = relDir.length === 0 ? 0 : relDir.split('/').length
  if (initialDepth > MAX_WATCH_WALK_DEPTH) return

  const prunePrefix = relDir.length === 0 ? '' : `${relDir}/`
  const seenRelPaths = new Set<string>()
  const budget = { remaining: MAX_WATCH_WALK_ENTRIES, exhausted: false }

  const visit = async (currentDir: string, depth: number): Promise<void> => {
    if (isAborted() || depth > MAX_WATCH_WALK_DEPTH) return
    if (budget.remaining <= 0) {
      budget.exhausted = true
      return
    }
    let dirEntries
    try {
      dirEntries = await readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    if (isAborted()) return
    for (const dirent of dirEntries) {
      if (isAborted()) return
      if (budget.remaining <= 0) {
        budget.exhausted = true
        return
      }
      budget.remaining -= 1
      if (dirent.isSymbolicLink()) continue
      const fullPath = join(currentDir, dirent.name)
      const relPosix = relative(target.path, fullPath).replaceAll('\\', '/')
      if (isIgnoredWatchPath(target, relPosix, fullPath, dirent.isDirectory())) continue
      if (dirent.isDirectory()) {
        if (depth < MAX_WATCH_WALK_DEPTH && isPathWithin(target.path, fullPath)) {
          await visit(fullPath, depth + 1)
        }
        continue
      }
      if (!dirent.isFile()) continue
      let normalizedRel: string
      try {
        normalizedRel = normalizeStageRelativePath(relPosix)
      } catch {
        continue
      }
      if (!isAllowedWatchTarget(normalizedRel, target.explicitTargets)) continue
      let fileStat: Stats
      try {
        fileStat = await stat(fullPath)
      } catch {
        continue
      }
      if (isAborted() || !fileStat.isFile() || !isPathWithin(target.path, fullPath)) continue
      seenRelPaths.add(normalizedRel)
      if (fileStat.size <= 0) continue
      const prev = target.knownStats.get(normalizedRel)
      if (prev === undefined || !fingerprintsEqual(prev, toFingerprint(fileStat))) {
        onChangedFile(normalizedRel)
      }
    }
  }

  await visit(dirPath, initialDepth)
  if (isAborted() || budget.exhausted) return
  for (const existingKey of [...target.knownStats.keys()]) {
    if (
      (prunePrefix.length === 0 || existingKey.startsWith(prunePrefix)) &&
      !seenRelPaths.has(existingKey)
    ) {
      target.knownStats.delete(existingKey)
      onMissingFile?.(existingKey)
    }
  }
}
