import { existsSync, readdirSync, watch, type FSWatcher, type Stats } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { Board } from '@host/board'
import { canonicalizePath, isPathWithin, isSamePath } from '@host/platform'
import {
  createStageArtifactDedupeKey,
  deriveMemberState,
  getRoleCapabilities,
  inferStageArtifactKind,
  isCoordinatorMember,
  isPassiveWatchStageKind,
  memberWorkspacesOf,
  normalizeStageRelativePath,
  type StageSnapshot,
  type SwarmMemberRecord,
  type SwarmWorkspaceMode,
  type WorkspaceDescriptor,
} from '@shared'
import { memberWorkspaceIdOf, tryLstat, tryStat } from './stage-action.ts'

export const DEFAULT_STAGE_WATCH_DEBOUNCE_MS = 175
const MAX_WATCH_WALK_ENTRIES = 10_000

const IGNORED_STAGE_WATCH_SEGMENTS = new Set(
  '.git node_modules dist lib coverage .scratch tests .swarm-data .next .nuxt .turbo .cache .parcel-cache .vite build out target .venv venv __pycache__ .pytest_cache .dsh-dev'.split(
    ' ',
  ),
)

interface FileFingerprint {
  readonly size: number
  readonly mtimeMs: number
  readonly ctimeMs: number
  readonly ino: number
}

interface WatchedWorkspaceEntry {
  readonly entryKey: string
  readonly workspaceId: string
  readonly workspaceMode: SwarmWorkspaceMode
  readonly ownerLower: string | null
  readonly memberName: string | null
  readonly path: string
  readonly ignoreBoardDir: boolean
  readonly knownStats: Map<string, FileFingerprint>
  readonly timers: Map<string, ReturnType<typeof setTimeout>>
  startupTimer: ReturnType<typeof setTimeout> | null
  watcher: FSWatcher
  closed: boolean
}

export interface StageWorkspaceWatcherOptions {
  readonly board: Board
  readonly workspaceRoot: string
  readonly debounceMs?: number
  readonly isClosed: () => boolean
}

const toFingerprint = (stat: Stats): FileFingerprint => ({
  size: stat.size,
  mtimeMs: stat.mtimeMs,
  ctimeMs: stat.ctimeMs,
  ino: stat.ino,
})

const fingerprintsEqual = (left: FileFingerprint, right: FileFingerprint): boolean =>
  left.size === right.size &&
  left.mtimeMs === right.mtimeMs &&
  left.ctimeMs === right.ctimeMs &&
  left.ino === right.ino

function hasIgnoredSegment(relPosix: string): boolean {
  if (relPosix.length === 0) return false
  for (const segment of relPosix.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') return true
    if (IGNORED_STAGE_WATCH_SEGMENTS.has(segment)) return true
  }
  return false
}

function resolveInheritMemberName(board: Board): string {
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

export class StageWorkspaceWatcher {
  private readonly board: Board
  private readonly workspaceRoot: string
  private readonly boardDir: string
  private readonly debounceMs: number
  private readonly isClosed: () => boolean
  private readonly entries = new Map<string, WatchedWorkspaceEntry>()
  private internalUpsert = false
  private closed = false

  constructor(options: StageWorkspaceWatcherOptions) {
    this.board = options.board
    this.workspaceRoot = resolve(options.workspaceRoot)
    this.boardDir = resolve(options.board.dir)
    const rawDebounce = options.debounceMs ?? DEFAULT_STAGE_WATCH_DEBOUNCE_MS
    this.debounceMs = Number.isFinite(rawDebounce)
      ? Math.max(1, Math.trunc(rawDebounce))
      : DEFAULT_STAGE_WATCH_DEBOUNCE_MS
    this.isClosed = options.isClosed
  }

  startAllActive(): void {
    if (this.closed || this.isClosed() || this.board.finished) return
    this.watchWorkspace({ kind: 'inherit', path: this.workspaceRoot, owned: false }, null)
    for (const member of this.board.allMembers()) this.watchMember(member)
  }

  watchMember(member: SwarmMemberRecord): void {
    if (this.closed || this.isClosed() || this.board.finished) return
    if (
      member.killed ||
      member.status === 'stopped' ||
      !getRoleCapabilities(member).canStageArtifact
    ) {
      return
    }
    for (const ws of memberWorkspacesOf(member)) {
      this.watchWorkspace(ws, ws.kind === 'inherit' ? null : member.name)
    }
  }

  stopMember(memberName: string): void {
    const ownerLower = memberName.toLowerCase()
    for (const [entryKey, entry] of [...this.entries.entries()]) {
      if (entry.ownerLower === ownerLower) {
        this.entries.delete(entryKey)
        this.disposeEntry(entry)
      }
    }
  }

  stopAll(): void {
    for (const entry of this.entries.values()) this.disposeEntry(entry)
    this.entries.clear()
  }

  close(): void {
    this.closed = true
    this.stopAll()
  }

  noteCommittedSnapshot(snapshot: StageSnapshot): void {
    if (this.internalUpsert || this.closed || this.isClosed()) return
    for (const artifact of snapshot.artifacts) {
      if (artifact.kind === 'localhost' || artifact.workspaceReleased) continue
      const targetWorkspaceId = memberWorkspaceIdOf(artifact.member, artifact.workspaceMode)
      for (const entry of this.entries.values()) {
        if (entry.workspaceId !== targetWorkspaceId) continue
        const fullPath = resolve(entry.path, artifact.target)
        const stat = tryStat(fullPath)
        if (stat === null || !stat.isFile() || stat.size <= 0) continue
        if (!isPathWithin(entry.path, fullPath)) continue
        entry.knownStats.set(artifact.target, toFingerprint(stat))
        const pendingTimer = entry.timers.get(artifact.target)
        if (pendingTimer !== undefined) {
          clearTimeout(pendingTimer)
          entry.timers.delete(artifact.target)
        }
      }
    }
  }

  private watchWorkspace(ws: WorkspaceDescriptor, memberName: string | null): void {
    if (this.closed || this.isClosed() || this.board.finished) return
    if (ws.path.trim().length === 0 || !existsSync(ws.path)) return
    const rootStat = tryStat(ws.path)
    if (rootStat === null || !rootStat.isDirectory()) return

    const ownerLower = memberName !== null ? memberName.toLowerCase() : null
    const workspaceId =
      ws.kind === 'inherit' || ownerLower === null ? 'inherit' : `${ws.kind}:@${ownerLower}`
    const canonicalRoot = canonicalizePath(resolve(ws.path))
    const entryKey =
      ws.kind === 'inherit' ? 'inherit' : `${workspaceId}:${canonicalRoot.toLowerCase()}`
    if (this.entries.has(entryKey)) return

    let entry!: WatchedWorkspaceEntry
    const watcher = this.openFsWatcher(ws.path, (rawFilename) => {
      this.handleFsEvent(entry, rawFilename)
    })
    if (watcher === null) return

    entry = {
      entryKey,
      workspaceId,
      workspaceMode: ws.kind,
      ownerLower,
      memberName,
      path: resolve(ws.path),
      ignoreBoardDir: isPathWithin(ws.path, this.boardDir),
      knownStats: new Map<string, FileFingerprint>(),
      timers: new Map<string, ReturnType<typeof setTimeout>>(),
      startupTimer: null,
      watcher,
      closed: false,
    }
    this.walkWorkspaceFiles(entry, entry.path, (relPath, stat) => {
      entry.knownStats.set(relPath, toFingerprint(stat))
    })
    this.entries.set(entryKey, entry)
    const startupDelayMs = Math.min(50, Math.max(10, Math.floor(this.debounceMs / 2)))
    entry.startupTimer = setTimeout(() => {
      entry.startupTimer = null
      if (this.closed || entry.closed || this.isClosed() || this.board.finished) return
      this.scanDirectoryForChanges(entry, entry.path)
    }, startupDelayMs)
    entry.startupTimer.unref?.()
  }

  private openFsWatcher(
    rootPath: string,
    onEvent: (rawFilename: string | null) => void,
  ): FSWatcher | null {
    const startWatch = (recursive: boolean): FSWatcher => {
      const watcher = watch(rootPath, { recursive }, (_eventType, filename) => {
        onEvent(filename === null || filename === undefined ? null : String(filename))
      })
      watcher.on('error', () => undefined)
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

  private disposeEntry(entry: WatchedWorkspaceEntry): void {
    entry.closed = true
    if (entry.startupTimer !== null) {
      clearTimeout(entry.startupTimer)
      entry.startupTimer = null
    }
    for (const timer of entry.timers.values()) clearTimeout(timer)
    entry.timers.clear()
    try {
      entry.watcher.close()
    } catch {
      return
    }
  }

  private isIgnoredPath(entry: WatchedWorkspaceEntry, relPosix: string, fullPath: string): boolean {
    if (hasIgnoredSegment(relPosix)) return true
    return (
      entry.ignoreBoardDir &&
      (isSamePath(fullPath, this.boardDir) || isPathWithin(this.boardDir, fullPath))
    )
  }

  private walkWorkspaceFiles(
    entry: WatchedWorkspaceEntry,
    dirPath: string,
    onFile: (relPath: string, stat: Stats) => void,
    budget = { remaining: MAX_WATCH_WALK_ENTRIES },
  ): void {
    if (budget.remaining <= 0) return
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
      const relPosix = relative(entry.path, fullPath).replaceAll('\\', '/')
      if (this.isIgnoredPath(entry, relPosix, fullPath)) continue
      if (dirent.isDirectory()) {
        if (isPathWithin(entry.path, fullPath)) {
          this.walkWorkspaceFiles(entry, fullPath, onFile, budget)
        }
        continue
      }
      if (!dirent.isFile() || !isPassiveWatchStageKind(inferStageArtifactKind(relPosix, false))) {
        continue
      }
      const stat = tryStat(fullPath)
      if (stat === null || !stat.isFile() || !isPathWithin(entry.path, fullPath)) continue
      try {
        onFile(normalizeStageRelativePath(relPosix), stat)
      } catch {
        continue
      }
    }
  }

  private handleFsEvent(entry: WatchedWorkspaceEntry, rawFilename: string | null): void {
    if (this.closed || entry.closed || this.isClosed() || this.board.finished) return
    const relPosix =
      rawFilename === null ? '' : rawFilename.replaceAll('\\', '/').replace(/^\.\/+/u, '')
    if (relPosix.length === 0 || relPosix === '.') {
      this.scanDirectoryForChanges(entry, entry.path)
      return
    }
    const fullPath = resolve(entry.path, relPosix)
    if (this.isIgnoredPath(entry, relPosix, fullPath)) return

    const lstat = tryLstat(fullPath)
    if (lstat !== null && lstat.isDirectory() && !lstat.isSymbolicLink()) {
      if (isPathWithin(entry.path, fullPath)) this.scanDirectoryForChanges(entry, fullPath)
      return
    }
    if (!isPassiveWatchStageKind(inferStageArtifactKind(relPosix, false))) return
    try {
      this.scheduleFileSettle(entry, normalizeStageRelativePath(relPosix))
    } catch {
      return
    }
  }

  private scanDirectoryForChanges(entry: WatchedWorkspaceEntry, dirPath: string): void {
    this.walkWorkspaceFiles(entry, dirPath, (relPath, stat) => {
      if (stat.size <= 0) return
      const prev = entry.knownStats.get(relPath)
      if (prev === undefined || !fingerprintsEqual(prev, toFingerprint(stat))) {
        this.scheduleFileSettle(entry, relPath)
      }
    })
  }

  private scheduleFileSettle(entry: WatchedWorkspaceEntry, relPath: string): void {
    const existingTimer = entry.timers.get(relPath)
    if (existingTimer !== undefined) clearTimeout(existingTimer)
    const timer = setTimeout(() => {
      entry.timers.delete(relPath)
      this.flushFile(entry, relPath)
    }, this.debounceMs)
    timer.unref?.()
    entry.timers.set(relPath, timer)
  }

  private flushFile(entry: WatchedWorkspaceEntry, relPath: string): void {
    if (this.closed || entry.closed || this.isClosed() || this.board.finished) return
    const fullPath = resolve(entry.path, relPath)
    if (this.isIgnoredPath(entry, relPath, fullPath)) return
    const kind = inferStageArtifactKind(relPath, false)
    if (kind === null || !isPassiveWatchStageKind(kind)) return

    const stat = tryStat(fullPath)
    if (stat === null) {
      entry.knownStats.delete(relPath)
      return
    }
    if (!stat.isFile() || stat.size <= 0 || !isPathWithin(entry.path, fullPath)) return

    const nextFingerprint = toFingerprint(stat)
    const prevFingerprint = entry.knownStats.get(relPath)
    if (prevFingerprint !== undefined && fingerprintsEqual(prevFingerprint, nextFingerprint)) return
    entry.knownStats.set(relPath, nextFingerprint)

    const member = entry.memberName ?? resolveInheritMemberName(this.board)
    this.internalUpsert = true
    try {
      this.board.upsertStageArtifact({
        member,
        workspaceMode: entry.workspaceMode,
        dedupeKey: createStageArtifactDedupeKey(entry.workspaceId, relPath),
        target: relPath,
        kind,
      })
    } finally {
      this.internalUpsert = false
    }
  }
}
