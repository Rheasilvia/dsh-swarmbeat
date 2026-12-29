import { watch, type FSWatcher, type Stats } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { Board, StageOrigin } from '@host/board'
import { isPathWithin, isSamePath, readErrorCode } from '@host/platform'
import {
  deriveMemberState,
  getRoleCapabilities,
  inferStageArtifactKind,
  isCoordinatorMember,
  isExplicitStageArtifact,
  isPassiveIgnoredStageTarget,
  isPassiveWatchStageKind,
  memberWorkspacesOf,
  normalizeStageRelativePath,
  type SwarmWorkspaceMode,
} from '@shared'
import {
  cachePreBaselineIfTruncated,
  fingerprintsEqual,
  isBaselineCandidateMtime,
  type FileFingerprint,
} from './guards.ts'

export { fingerprintsEqual, type FileFingerprint }

export const MAX_WATCH_WALK_ENTRIES = 10_000
export const MAX_WATCH_WALK_DEPTH = 16

const IGNORED_STAGE_WATCH_SEGMENTS = new Set(
  '.git node_modules dist lib coverage .scratch tests .swarm-data .next .nuxt .turbo .cache .parcel-cache .vite build out target .venv venv __pycache__ .pytest_cache .dsh-dev'.split(
    ' ',
  ),
)

export interface WatchScanTarget {
  readonly path: string
  readonly boardDir: string
  readonly ignDir: boolean
  readonly explicit: ReadonlySet<string>
  readonly stats: Map<string, FileFingerprint>
  readonly baseStartedAt: number
  baseTruncated: boolean
}

export interface WatchedWorkspaceEntry extends WatchScanTarget, StageOrigin {
  readonly workspaceMode: SwarmWorkspaceMode
  readonly ownerLower: string | null
  readonly memberName: string | null
  readonly explicit: Set<string>
  readonly timers: Map<string, ReturnType<typeof setTimeout>>
  readonly sTimers: Map<string, ReturnType<typeof setTimeout>>
  readonly inFlight: Set<string>
  readonly rescans: Set<string>
  readonly seenDuringBase: Set<string>
  watcher: FSWatcher
  baseDone: boolean
  baseDoneAt: number
  baseP: Promise<void>
  closed: boolean
}

export function createWatchedWorkspaceEntry(
  options: StageOrigin & {
    readonly workspaceMode: SwarmWorkspaceMode
    readonly ownerLower: string | null
    readonly memberName: string | null
    readonly path: string
    readonly boardDir: string
    readonly explicit: Set<string>
    readonly baseStartedAt: number
    readonly watcher: FSWatcher
  },
): WatchedWorkspaceEntry {
  return {
    ...options,
    ignDir: isPathWithin(options.path, options.boardDir),
    stats: new Map<string, FileFingerprint>(),
    timers: new Map<string, ReturnType<typeof setTimeout>>(),
    sTimers: new Map<string, ReturnType<typeof setTimeout>>(),
    inFlight: new Set<string>(),
    rescans: new Set<string>(),
    seenDuringBase: new Set<string>(),
    baseDone: false,
    baseDoneAt: 0,
    baseTruncated: false,
    baseP: Promise.resolve(),
    closed: false,
  }
}

export function disposeWatchedEntry(entry: WatchedWorkspaceEntry): void {
  entry.closed = true
  for (const timer of entry.sTimers.values()) clearTimeout(timer)
  entry.sTimers.clear()
  entry.rescans.clear()
  entry.seenDuringBase.clear()
  for (const timer of entry.timers.values()) clearTimeout(timer)
  entry.timers.clear()
  try {
    entry.watcher.close()
  } catch {
    return
  }
}

export function normalizeWatchEventPath(rawFilename: string | null): string {
  return rawFilename === null
    ? ''
    : rawFilename
        .replaceAll('\\', '/')
        .replace(/^\.\/+/u, '')
        .replace(/\/+$/u, '')
}

export function toFingerprint(fileStat: Stats): FileFingerprint {
  return {
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
    ino: fileStat.ino,
  }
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
  return isPassiveIgnoredStageTarget(relPosix, isDirectory)
}

function hasExplicitTargetAtOrUnder(relPosix: string, explicit: ReadonlySet<string>): boolean {
  const prefix = `${relPosix}/`
  for (const target of explicit) {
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
  target: Pick<WatchScanTarget, 'boardDir' | 'ignDir' | 'explicit'>,
  relPosix: string,
  fullPath: string,
  isDirectory = false,
): boolean {
  if (hasIgnoredStageWatchSegment(relPosix)) return true
  if (
    target.ignDir &&
    (isSamePath(fullPath, target.boardDir) || isPathWithin(target.boardDir, fullPath))
  ) {
    return true
  }
  return (
    hasPassiveIgnoredStageWatchPath(relPosix, isDirectory) &&
    !hasExplicitTargetAtOrUnder(relPosix, target.explicit)
  )
}

export function isAllowedWatchTarget(
  normalizedRel: string,
  explicit: ReadonlySet<string>,
): boolean {
  const kind = inferStageArtifactKind(normalizedRel, false)
  return kind !== null && (isPassiveWatchStageKind(kind) || explicit.has(normalizedRel))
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
  const explicit = new Set<string>()
  for (const artifact of board.stageSnapshot().artifacts) {
    if (
      artifact.kind === 'localhost' ||
      artifact.workspaceReleased ||
      !isExplicitStageArtifact(artifact)
    ) {
      continue
    }
    if ((artifact.workspaceId ?? 'inherit') === workspaceId) {
      explicit.add(artifact.target)
    }
  }
  return explicit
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

async function walkStageFilesAsync(
  target: WatchScanTarget,
  dirPath: string,
  isAborted: () => boolean,
  depth: number,
  budget: { remaining: number; exhausted?: boolean },
  onFile: (normalizedRel: string, fileStat: Stats) => void,
): Promise<void> {
  if (isAborted() || depth > MAX_WATCH_WALK_DEPTH) return
  if (budget.remaining <= 0) {
    budget.exhausted = true
    return
  }
  let dirEntries
  try {
    dirEntries = await readdir(dirPath, { withFileTypes: true })
  } catch (error: unknown) {
    if (readErrorCode(error) !== 'ENOENT') {
      budget.exhausted = true
    }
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
    const fullPath = join(dirPath, dirent.name)
    const relPosix = relative(target.path, fullPath).replaceAll('\\', '/')
    if (isIgnoredWatchPath(target, relPosix, fullPath, dirent.isDirectory())) continue
    if (dirent.isDirectory()) {
      if (depth < MAX_WATCH_WALK_DEPTH && isPathWithin(target.path, fullPath)) {
        await walkStageFilesAsync(target, fullPath, isAborted, depth + 1, budget, onFile)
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
    if (!isAllowedWatchTarget(normalizedRel, target.explicit)) continue
    let fileStat: Stats
    try {
      fileStat = await stat(fullPath)
    } catch {
      continue
    }
    if (isAborted() || !fileStat.isFile() || !isPathWithin(target.path, fullPath)) continue
    onFile(normalizedRel, fileStat)
  }
}

export async function walkWorkspaceBaselineAsync(
  target: WatchScanTarget,
  dirPath: string,
  isAborted: () => boolean,
  depth = 0,
  budget: { remaining: number; exhausted?: boolean } = { remaining: MAX_WATCH_WALK_ENTRIES },
): Promise<boolean> {
  await walkStageFilesAsync(
    target,
    dirPath,
    isAborted,
    depth,
    budget,
    (normalizedRel, fileStat) => {
      if (!target.stats.has(normalizedRel)) {
        const fp = toFingerprint(fileStat)
        target.stats.set(
          normalizedRel,
          isBaselineCandidateMtime(fileStat.mtimeMs, target.baseStartedAt)
            ? { ...fp, baselineOnly: true }
            : fp,
        )
      }
    },
  )
  return budget.exhausted === true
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
  await walkStageFilesAsync(
    target,
    dirPath,
    isAborted,
    initialDepth,
    budget,
    (normalizedRel, fileStat) => {
      seenRelPaths.add(normalizedRel)
      if (fileStat.size <= 0) return
      const prev = target.stats.get(normalizedRel)
      const next = toFingerprint(fileStat)
      if (prev === undefined) {
        if (cachePreBaselineIfTruncated(target, normalizedRel, fileStat, next)) return
        onChangedFile(normalizedRel)
        return
      }
      if (
        !fingerprintsEqual(prev, next) ||
        (prev.baselineOnly && next.mtimeMs >= target.baseStartedAt)
      ) {
        onChangedFile(normalizedRel)
      }
    },
  )
  if (isAborted() || budget.exhausted) return
  for (const existingKey of [...target.stats.keys()]) {
    if (
      (prunePrefix.length === 0 || existingKey === relDir || existingKey.startsWith(prunePrefix)) &&
      !seenRelPaths.has(existingKey)
    ) {
      target.stats.delete(existingKey)
      onMissingFile?.(existingKey)
    }
  }
}
