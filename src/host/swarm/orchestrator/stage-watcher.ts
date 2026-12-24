import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Board } from '@host/board'
import { canonicalizePath, inspectWorkspaceFile, isPathWithin } from '@host/platform'
import type { WakeLogger } from '@host/wake'
import {
  createStageArtifactDedupeKey,
  deriveMemberState,
  getRoleCapabilities,
  inferStageArtifactKind,
  isExplicitStageArtifact,
  isPassiveWatchStageKind,
  memberWorkspacesOf,
  normalizeStageRelativePath,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmMemberRecord,
  type WorkspaceDescriptor,
} from '@shared'
import { memberWorkspaceIdOf, tryLstat, tryStat } from './stage-action.ts'
import {
  createWatchedWorkspaceEntry,
  directoryDepthOf,
  disposeWatchedEntry,
  fingerprintsEqual,
  hasActiveStageMember,
  isAllowedWatchTarget,
  isIgnoredWatchPath,
  MAX_WATCH_WALK_DEPTH,
  normalizeWatchEventPath,
  openWorkspaceFsWatcher,
  resolveInheritMemberName,
  scanWorkspaceDirectoryAsync,
  seedExplicitTargets,
  toFingerprint,
  walkWorkspaceBaselineAsync,
  type WatchedWorkspaceEntry,
} from './stage-watch-scan.ts'

export const DEFAULT_STAGE_WATCH_DEBOUNCE_MS = 175

export interface StageWorkspaceWatcherOptions {
  readonly board: Board
  readonly workspaceRoot: string
  readonly debounceMs?: number
  readonly logger?: WakeLogger
  readonly isClosed: () => boolean
}

export class StageWorkspaceWatcher {
  private readonly opts: StageWorkspaceWatcherOptions
  private readonly root: string
  private readonly bDir: string
  private readonly ms: number
  private readonly scanMs: number
  private readonly entries = new Map<string, WatchedWorkspaceEntry>()
  private readonly seenRevs = new Map<string, string>()
  private inUpsert = false
  private closed = false

  constructor(options: StageWorkspaceWatcherOptions) {
    this.opts = options
    this.root = resolve(options.workspaceRoot)
    this.bDir = resolve(options.board.dir)
    const raw = options.debounceMs ?? DEFAULT_STAGE_WATCH_DEBOUNCE_MS
    this.ms = Number.isFinite(raw) ? Math.max(1, Math.trunc(raw)) : DEFAULT_STAGE_WATCH_DEBOUNCE_MS
    this.scanMs = Math.min(50, Math.max(10, Math.floor(this.ms / 2)))
  }

  private warn(context: string, error: unknown): void {
    this.opts.logger?.warn(`${context}: ${error instanceof Error ? error.message : String(error)}`)
  }

  private stopped(entry?: WatchedWorkspaceEntry): boolean {
    return this.closed || entry?.closed === true || this.opts.isClosed() || this.opts.board.finished
  }

  startAllActive(): void {
    if (this.stopped()) return
    void this.watchWorkspace({ kind: 'inherit', path: this.root, owned: false }, null)
    for (const member of this.opts.board.allMembers()) void this.watchMember(member)
  }

  watchMember(member: SwarmMemberRecord): Promise<void> {
    if (this.stopped()) return Promise.resolve()
    const state = deriveMemberState(member)
    if (
      state === 'killed' ||
      state === 'stopped' ||
      !getRoleCapabilities(member).canStageArtifact
    ) {
      return Promise.resolve()
    }
    const pending = memberWorkspacesOf(member).map((ws) =>
      this.watchWorkspace(ws, ws.kind === 'inherit' ? null : member.name),
    )
    return pending.length === 0 ? Promise.resolve() : Promise.all(pending).then(() => undefined)
  }

  stopMember(memberName: string): void {
    const ownerLower = memberName.toLowerCase()
    for (const [entryKey, entry] of [...this.entries.entries()]) {
      if (entry.ownerLower === ownerLower) {
        this.entries.delete(entryKey)
        disposeWatchedEntry(entry)
      }
    }
  }

  stopAll(): void {
    for (const entry of this.entries.values()) disposeWatchedEntry(entry)
    this.entries.clear()
  }

  close(): void {
    this.closed = true
    this.stopAll()
  }

  noteCommittedSnapshot(snapshot: StageSnapshot): void {
    if (this.closed || this.opts.isClosed()) return
    const activeIds = new Set(snapshot.artifacts.map((artifact) => artifact.id))
    for (const seenId of [...this.seenRevs.keys()]) {
      if (!activeIds.has(seenId)) this.seenRevs.delete(seenId)
    }
    const explicitKeys = new Set(
      snapshot.artifacts
        .filter((a) => a.kind !== 'localhost' && isExplicitStageArtifact(a))
        .map((a) => `${memberWorkspaceIdOf(a.member, a.workspaceMode)}\0${a.target}`),
    )
    for (const entry of this.entries.values()) {
      for (const target of [...entry.explicit]) {
        if (!explicitKeys.has(`${entry.workspaceId}\0${target}`)) entry.explicit.delete(target)
      }
    }
    const changedArtifacts: StageArtifactView[] = []
    for (const artifact of snapshot.artifacts) {
      const marker = `${String(artifact.revision)}:${isExplicitStageArtifact(artifact) ? '1' : '0'}`
      if (this.seenRevs.get(artifact.id) === marker) continue
      this.seenRevs.set(artifact.id, marker)
      changedArtifacts.push(artifact)
    }
    if (this.inUpsert) return

    for (const artifact of changedArtifacts) {
      if (artifact.kind === 'localhost' || artifact.workspaceReleased) continue
      const targetWorkspaceId = memberWorkspaceIdOf(artifact.member, artifact.workspaceMode)
      for (const entry of this.entries.values()) {
        if (entry.workspaceId !== targetWorkspaceId) continue
        if (isExplicitStageArtifact(artifact)) entry.explicit.add(artifact.target)
        const excludeDirs = entry.ignDir ? [this.bDir] : []
        const inspected = inspectWorkspaceFile(entry.path, artifact.target, { excludeDirs })
        if (inspected.kind !== 'file' || inspected.size <= 0) continue
        const fileStat = tryStat(inspected.path)
        if (fileStat === null || !fileStat.isFile()) continue
        entry.stats.set(artifact.target, toFingerprint(fileStat))
        const pendingTimer = entry.timers.get(artifact.target)
        if (pendingTimer !== undefined) {
          clearTimeout(pendingTimer)
          entry.timers.delete(artifact.target)
        }
      }
    }
  }

  private watchWorkspace(ws: WorkspaceDescriptor, memberName: string | null): Promise<void> {
    if (this.closed || this.opts.isClosed() || this.opts.board.finished) return Promise.resolve()
    if (ws.path.trim().length === 0 || !existsSync(ws.path)) return Promise.resolve()
    const rootStat = tryStat(ws.path)
    if (rootStat === null || !rootStat.isDirectory()) return Promise.resolve()

    const ownerLower = memberName !== null ? memberName.toLowerCase() : null
    const workspaceId =
      ws.kind === 'inherit' || memberName === null
        ? 'inherit'
        : memberWorkspaceIdOf(memberName, ws.kind)
    const canonicalRoot = canonicalizePath(resolve(ws.path))
    const entryKey =
      ws.kind === 'inherit' ? 'inherit' : `${workspaceId}:${canonicalRoot.toLowerCase()}`
    const existing = this.entries.get(entryKey)
    if (existing !== undefined) return existing.baseP

    let entry!: WatchedWorkspaceEntry
    const watcher = openWorkspaceFsWatcher(
      ws.path,
      (rawFilename) => this.handleFsEvent(entry, rawFilename),
      (error) => {
        if (entry === undefined || entry.closed) return
        this.warn(`stage watcher error for ${entry.workspaceId}`, error)
        if (this.entries.get(entry.entryKey) === entry) this.entries.delete(entry.entryKey)
        disposeWatchedEntry(entry)
      },
    )
    if (watcher === null) return Promise.resolve()

    entry = createWatchedWorkspaceEntry({
      entryKey,
      workspaceId,
      workspaceMode: ws.kind,
      ownerLower,
      memberName,
      path: resolve(ws.path),
      boardDir: this.bDir,
      explicit: seedExplicitTargets(this.opts.board, workspaceId),
      watcher,
    })
    this.entries.set(entryKey, entry)
    entry.baseP = this.scanBase(entry)
    return entry.baseP
  }

  private async scanBase(entry: WatchedWorkspaceEntry): Promise<void> {
    if (this.stopped(entry)) return
    entry.inFlight.add(entry.path)
    try {
      await walkWorkspaceBaselineAsync(entry, entry.path, () => this.stopped(entry))
    } catch (error: unknown) {
      this.warn(`stage watcher baseline scan failed for ${entry.workspaceId}`, error)
    } finally {
      entry.inFlight.delete(entry.path)
    }
    if (this.stopped(entry)) return
    entry.baseDone = true
    entry.rescans.clear()
    this.schedScan(entry, entry.path)
  }

  private handleFsEvent(entry: WatchedWorkspaceEntry, rawFilename: string | null): void {
    if (this.stopped(entry)) return
    const relPosix = normalizeWatchEventPath(rawFilename)
    if (relPosix.length === 0 || relPosix === '.') {
      this.schedScan(entry, entry.path)
      return
    }
    const fullPath = resolve(entry.path, relPosix)
    const lstat = tryLstat(fullPath)
    if (lstat !== null && lstat.isSymbolicLink()) return
    const isDir = lstat !== null && lstat.isDirectory()
    if (isIgnoredWatchPath(entry, relPosix, fullPath, isDir)) return
    if (isDir) {
      if (
        directoryDepthOf(relPosix, true) <= MAX_WATCH_WALK_DEPTH &&
        isPathWithin(entry.path, fullPath)
      ) {
        this.schedScan(entry, fullPath)
      }
      return
    }
    if (lstat === null) {
      const prefix = `${relPosix}/`
      if ([...entry.stats.keys()].some((key) => key.startsWith(prefix))) {
        this.schedScan(entry, fullPath)
        return
      }
    }

    let normalizedRel: string
    try {
      normalizedRel = normalizeStageRelativePath(relPosix)
    } catch {
      return
    }
    if (
      !entry.explicit.has(normalizedRel) &&
      directoryDepthOf(normalizedRel, false) > MAX_WATCH_WALK_DEPTH
    ) {
      return
    }
    if (!isAllowedWatchTarget(normalizedRel, entry.explicit)) return
    this.schedFile(entry, normalizedRel)
  }

  private schedScan(entry: WatchedWorkspaceEntry, dirPath: string): void {
    const targetDir = resolve(dirPath)
    if (!entry.baseDone || entry.inFlight.has(targetDir)) {
      entry.rescans.add(targetDir)
      return
    }
    const existing = entry.sTimers.get(targetDir)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      entry.sTimers.delete(targetDir)
      if (this.stopped(entry)) return
      void this.scanDir(entry, targetDir)
    }, this.scanMs)
    timer.unref?.()
    entry.sTimers.set(targetDir, timer)
  }

  private markMissing(entry: WatchedWorkspaceEntry, relPath: string): void {
    const excludeDirs = entry.ignDir ? [this.bDir] : []
    if (inspectWorkspaceFile(entry.path, relPath, { excludeDirs }).kind === 'file') return
    const removed = this.opts.board.handleStageTargetMissing(
      createStageArtifactDedupeKey(entry.workspaceId, relPath),
    )
    if (removed) entry.explicit.delete(relPath)
  }

  private async scanDir(entry: WatchedWorkspaceEntry, dirPath: string): Promise<void> {
    if (this.stopped(entry)) return
    entry.inFlight.add(dirPath)
    try {
      await scanWorkspaceDirectoryAsync(
        entry,
        dirPath,
        () => this.stopped(entry),
        (relPath) => this.schedFile(entry, relPath),
        (relPath) => this.markMissing(entry, relPath),
      )
    } catch (error: unknown) {
      this.warn(`stage watcher directory scan failed for ${entry.workspaceId}`, error)
    } finally {
      entry.inFlight.delete(dirPath)
    }
    if (!this.stopped(entry) && entry.rescans.delete(dirPath)) {
      this.schedScan(entry, dirPath)
    }
  }

  private schedFile(entry: WatchedWorkspaceEntry, relPath: string): void {
    const existingTimer = entry.timers.get(relPath)
    if (existingTimer !== undefined) clearTimeout(existingTimer)
    const timer = setTimeout(() => {
      entry.timers.delete(relPath)
      this.flushFile(entry, relPath)
    }, this.ms)
    timer.unref?.()
    entry.timers.set(relPath, timer)
  }

  private flushFile(entry: WatchedWorkspaceEntry, relPath: string): void {
    try {
      if (this.stopped(entry)) return
      if (!entry.baseDone) {
        this.schedFile(entry, relPath)
        return
      }
      const fullPath = resolve(entry.path, relPath)
      if (isIgnoredWatchPath(entry, relPath, fullPath)) return
      const kind = inferStageArtifactKind(relPath, false)
      const isExplicit = entry.explicit.has(relPath)
      if (kind === null || (!isPassiveWatchStageKind(kind) && !isExplicit)) return
      if (!isExplicit && directoryDepthOf(relPath, false) > MAX_WATCH_WALK_DEPTH) return
      const excludeDirs = entry.ignDir ? [this.bDir] : []
      const inspected = inspectWorkspaceFile(entry.path, relPath, { excludeDirs })
      if (inspected.kind !== 'file') {
        entry.stats.delete(relPath)
        const removed = this.opts.board.handleStageTargetMissing(
          createStageArtifactDedupeKey(entry.workspaceId, relPath),
        )
        if (removed) entry.explicit.delete(relPath)
        return
      }
      if (inspected.size <= 0) return
      const fileStat = tryStat(inspected.path)
      if (fileStat === null || !fileStat.isFile()) return
      const nextFingerprint = toFingerprint(fileStat)
      const prevFingerprint = entry.stats.get(relPath)
      if (prevFingerprint !== undefined && fingerprintsEqual(prevFingerprint, nextFingerprint)) {
        return
      }
      entry.stats.set(relPath, nextFingerprint)
      if (!isExplicit && !hasActiveStageMember(this.opts.board)) return

      const member = entry.memberName ?? resolveInheritMemberName(this.opts.board)
      this.inUpsert = true
      try {
        this.opts.board.upsertStageArtifact({
          source: 'refresh',
          member,
          workspaceMode: entry.workspaceMode,
          dedupeKey: createStageArtifactDedupeKey(entry.workspaceId, relPath),
          target: relPath,
          kind,
        })
      } finally {
        this.inUpsert = false
      }
    } catch (error: unknown) {
      this.warn(`stage watcher flush failed for ${relPath}`, error)
    }
  }
}
