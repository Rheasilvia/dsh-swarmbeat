import type { Stats } from 'node:fs'
import type { Board } from '@host/board'
import {
  deriveMemberState,
  getRoleCapabilities,
  isCoordinatorMember,
  memberWorkspacesOf,
} from '@shared'

const COARSE_CLOCK_SLACK_MS = process.platform === 'darwin' ? 0 : 25

export interface FileFingerprint {
  readonly baselineOnly?: true
  readonly size: number
  readonly mtimeMs: number
  readonly ino: number
}

export interface StageBaselineGuardEntry {
  readonly baseStartedAt: number
  readonly baseDoneAt: number
  readonly baseTruncated: boolean
  readonly seenDuringBase: Set<string>
  readonly stats: Map<string, FileFingerprint>
}

export function fingerprintsEqual(left: FileFingerprint, right: FileFingerprint): boolean {
  return left.size === right.size && left.mtimeMs === right.mtimeMs && left.ino === right.ino
}

export function nowWallMs(): number {
  const wall = Date.now()
  const perf = performance.timeOrigin + performance.now()
  return perf >= wall && perf < wall + 1.5 ? perf : wall
}

export function isBaselineCandidateMtime(mtimeMs: number, baseStartedAt: number): boolean {
  return mtimeMs >= baseStartedAt - COARSE_CLOCK_SLACK_MS && mtimeMs <= nowWallMs() + 1_000
}

export function isPreBaselineStat(
  fileStat: Pick<Stats, 'mtimeMs' | 'ctimeMs' | 'birthtimeMs'>,
  baseStartedAt: number,
): boolean {
  const cut = baseStartedAt - 25
  const birth = fileStat.birthtimeMs
  return (
    fileStat.mtimeMs < cut &&
    fileStat.ctimeMs < cut &&
    (birth <= 0 || !Number.isFinite(birth) || birth < cut)
  )
}

export function cachePreBaselineIfTruncated(
  target: Pick<StageBaselineGuardEntry, 'baseStartedAt' | 'baseTruncated' | 'stats'>,
  relPath: string,
  fileStat: Pick<Stats, 'mtimeMs' | 'ctimeMs' | 'birthtimeMs'>,
  next: FileFingerprint,
): boolean {
  if (!target.baseTruncated || !isPreBaselineStat(fileStat, target.baseStartedAt)) return false
  target.stats.set(relPath, next)
  return true
}

export function consumeStaleWatchFlush(
  entry: StageBaselineGuardEntry,
  relPath: string,
  fileStat: Pick<Stats, 'mtimeMs' | 'ctimeMs' | 'birthtimeMs'>,
  next: FileFingerprint,
  debounceMs: number,
): boolean {
  const inGrace =
    entry.baseDoneAt > 0 && nowWallMs() - entry.baseDoneAt <= Math.max(2_000, debounceMs * 4)
  if (!inGrace && entry.baseDoneAt > 0 && entry.seenDuringBase.size > 0) {
    entry.seenDuringBase.clear()
  }
  const saw = entry.seenDuringBase.delete(relPath)
  const prev = entry.stats.get(relPath)
  if (prev && fingerprintsEqual(prev, next)) {
    if (prev.baselineOnly && (saw || (inGrace && next.mtimeMs >= entry.baseStartedAt))) {
      return false
    }
    if (prev.baselineOnly) entry.stats.set(relPath, next)
    return true
  }
  return prev === undefined && cachePreBaselineIfTruncated(entry, relPath, fileStat, next)
}

export function completeBaselineScan(entry: {
  readonly path: string
  readonly rescans: Set<string>
  readonly baseTruncated: boolean
  baseDone: boolean
  baseDoneAt: number
}): readonly string[] {
  const dirs = entry.baseTruncated ? [...entry.rescans].filter((dir) => dir !== entry.path) : []
  entry.baseDone = true
  entry.baseDoneAt = nowWallMs()
  entry.rescans.clear()
  return [entry.path, ...dirs]
}

export function hasActiveStageMember(
  board: Board,
  entry: { readonly ownerLower: string | null },
): boolean {
  if (entry.ownerLower !== null) {
    const owner = board.member(entry.ownerLower)
    return (
      owner !== null &&
      !owner.killed &&
      !owner.finished &&
      !owner.paused &&
      owner.phase !== 'failed' &&
      deriveMemberState(owner) !== 'stopped' &&
      getRoleCapabilities(owner).canStageArtifact
    )
  }
  return board
    .allMembers()
    .some(
      (member) =>
        !member.killed &&
        getRoleCapabilities(member).canStageArtifact &&
        deriveMemberState(member) === 'working' &&
        (isCoordinatorMember(member) ||
          memberWorkspacesOf(member).some((ws) => ws.kind === 'inherit')),
    )
}
