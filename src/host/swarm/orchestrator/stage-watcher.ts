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
  private readonly board: Board
  private readonly workspaceRoot: string
  private readonly boardDir: string
  private readonly debounceMs: number
  private readonly scanDebounceMs: number
  private readonly logger: WakeLogger | undefined
  private readonly isClosed: () => boolean
  private readonly entries = new Map<string, WatchedWorkspaceEntry>()
  private readonly lastSeenArtifactRevisions = new Map<string, string>()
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
    this.scanDebounceMs = Math.min(50, Math.max(10, Math.floor(this.debounceMs / 2)))
    this.logger = options.logger
    this.isClosed = options.isClosed
  }

  private logWarn(context: string, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error)
    this.logger?.warn(`${context}: ${detail}`)
  }

  private isEntryStopped(entry: WatchedWorkspaceEntry): boolean {
    return this.closed || entry.closed || this.isClosed() || this.board.finished
  }

  startAllActive(): void {
    if (this.closed || this.isClosed() || this.board.finished) return
    void this.watchWorkspace({ kind: 'inherit', path: this.workspaceRoot, owned: false }, null)
    for (const member of this.board.allMembers()) void this.watchMember(member)
  }

  watchMember(member: SwarmMemberRecord): Promise<void> {
    if (this.closed || this.isClosed() || this.board.finished) return Promise.resolve()
    const state = deriveMemberState(member)
    if (
      state === 'killed' ||
      state === 'stopped' ||
      !getRoleCapabilities(member).canStageArtifact
    ) {
      return Promise.resolve()
    }
    const pending: Promise<void>[] = []
    for (const ws of memberWorkspacesOf(member)) {
      pending.push(this.watchWorkspace(ws, ws.kind === 'inherit' ? null : member.name))
    }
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
    if (this.closed || this.isClosed()) return
    const activeIds = new Set(snapshot.artifacts.map((artifact) => artifact.id))
    for (const seenId of [...this.lastSeenArtifactRevisions.keys()]) {
      if (!activeIds.has(seenId)) this.lastSeenArtifactRevisions.delete(seenId)
    }
    const explicitKeys = new Set(
      snapshot.artifacts
        .filter((a) => a.kind !== 'localhost' && isExplicitStageArtifact(a))
        .map((a) => `${memberWorkspaceIdOf(a.member, a.workspaceMode)}\0${a.target}`),
    )
    for (const entry of this.entries.values()) {
      for (const target of [...entry.explicitTargets]) {
        if (!explicitKeys.has(`${entry.workspaceId}\0${target}`))
          entry.explicitTargets.delete(target)
      }
    }
    const changedArtifacts: StageArtifactView[] = []
    for (const artifact of snapshot.artifacts) {
      const marker = `${String(artifact.revision)}:${isExplicitStageArtifact(artifact) ? '1' : '0'}`
      if (this.lastSeenArtifactRevisions.get(artifact.id) === marker) continue
      this.lastSeenArtifactRevisions.set(artifact.id, marker)
      changedArtifacts.push(artifact)
    }
    if (this.internalUpsert) return

    for (const artifact of changedArtifacts) {
      if (artifact.kind === 'localhost' || artifact.workspaceReleased) continue
      const targetWorkspaceId = memberWorkspaceIdOf(artifact.member, artifact.workspaceMode)
      for (const entry of this.entries.values()) {
        if (entry.workspaceId !== targetWorkspaceId) continue
        if (isExplicitStageArtifact(artifact)) entry.explicitTargets.add(artifact.target)
        const excludeDirs = entry.ignoreBoardDir ? [this.boardDir] : []
        const inspected = inspectWorkspaceFile(entry.path, artifact.target, { excludeDirs })
        if (inspected.kind !== 'file' || inspected.size <= 0) continue
        const fileStat = tryStat(inspected.path)
        if (fileStat === null || !fileStat.isFile()) continue
        entry.knownStats.set(artifact.target, toFingerprint(fileStat))
        const pendingTimer = entry.timers.get(artifact.target)
        if (pendingTimer !== undefined) {
          clearTimeout(pendingTimer)
          entry.timers.delete(artifact.target)
        }
      }
    }
  }

  private watchWorkspace(ws: WorkspaceDescriptor, memberName: string | null): Promise<void> {
    if (this.closed || this.isClosed() || this.board.finished) return Promise.resolve()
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
    if (existing !== undefined) return existing.baselinePromise

    let entry!: WatchedWorkspaceEntry
    const watcher = openWorkspaceFsWatcher(
      ws.path,
      (rawFilename) => this.handleFsEvent(entry, rawFilename),
      (error) => {
        if (entry === undefined || entry.closed) return
        this.logWarn(`stage watcher error for ${entry.workspaceId}`, error)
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
      boardDir: this.boardDir,
      explicitTargets: seedExplicitTargets(this.board, workspaceId),
      watcher,
    })
    this.entries.set(entryKey, entry)
    entry.baselinePromise = this.runBaselineScan(entry)
    return entry.baselinePromise
  }

  private async runBaselineScan(entry: WatchedWorkspaceEntry): Promise<void> {
    if (this.isEntryStopped(entry)) return
    entry.inFlightScans.add(entry.path)
    try {
      await walkWorkspaceBaselineAsync(entry, entry.path, () => this.isEntryStopped(entry))
    } catch (error: unknown) {
      this.logWarn(`stage watcher baseline scan failed for ${entry.workspaceId}`, error)
    } finally {
      entry.inFlightScans.delete(entry.path)
    }
    if (this.isEntryStopped(entry)) return
    entry.baselineDone = true
    entry.pendingRescans.clear()
    this.scheduleDirectoryScan(entry, entry.path)
  }

  private handleFsEvent(entry: WatchedWorkspaceEntry, rawFilename: string | null): void {
    if (this.isEntryStopped(entry)) return
    const relPosix = normalizeWatchEventPath(rawFilename)
    if (relPosix.length === 0 || relPosix === '.') {
      this.scheduleDirectoryScan(entry, entry.path)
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
        this.scheduleDirectoryScan(entry, fullPath)
      }
      return
    }
    if (lstat === null) {
      const prefix = `${relPosix}/`
      if ([...entry.knownStats.keys()].some((key) => key.startsWith(prefix))) {
        this.scheduleDirectoryScan(entry, fullPath)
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
      !entry.explicitTargets.has(normalizedRel) &&
      directoryDepthOf(normalizedRel, false) > MAX_WATCH_WALK_DEPTH
    ) {
      return
    }
    if (!isAllowedWatchTarget(normalizedRel, entry.explicitTargets)) return
    this.scheduleFileSettle(entry, normalizedRel)
  }

  private scheduleDirectoryScan(entry: WatchedWorkspaceEntry, dirPath: string): void {
    const targetDir = resolve(dirPath)
    if (!entry.baselineDone || entry.inFlightScans.has(targetDir)) {
      entry.pendingRescans.add(targetDir)
      return
    }
    const existing = entry.scanTimers.get(targetDir)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      entry.scanTimers.delete(targetDir)
      if (this.isEntryStopped(entry)) return
      void this.runDirectoryScan(entry, targetDir)
    }, this.scanDebounceMs)
    timer.unref?.()
    entry.scanTimers.set(targetDir, timer)
  }

  private reportTargetMissing(entry: WatchedWorkspaceEntry, relPath: string): void {
    const excludeDirs = entry.ignoreBoardDir ? [this.boardDir] : []
    if (inspectWorkspaceFile(entry.path, relPath, { excludeDirs }).kind === 'file') return
    const removed = this.board.handleStageTargetMissing(
      createStageArtifactDedupeKey(entry.workspaceId, relPath),
    )
    if (removed) entry.explicitTargets.delete(relPath)
  }

  private async runDirectoryScan(entry: WatchedWorkspaceEntry, dirPath: string): Promise<void> {
    if (this.isEntryStopped(entry)) return
    entry.inFlightScans.add(dirPath)
    try {
      await scanWorkspaceDirectoryAsync(
        entry,
        dirPath,
        () => this.isEntryStopped(entry),
        (relPath) => this.scheduleFileSettle(entry, relPath),
        (relPath) => this.reportTargetMissing(entry, relPath),
      )
    } catch (error: unknown) {
      this.logWarn(`stage watcher directory scan failed for ${entry.workspaceId}`, error)
    } finally {
      entry.inFlightScans.delete(dirPath)
    }
    if (!this.isEntryStopped(entry) && entry.pendingRescans.delete(dirPath)) {
      this.scheduleDirectoryScan(entry, dirPath)
    }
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
    try {
      if (this.isEntryStopped(entry)) return
      if (!entry.baselineDone) {
        this.scheduleFileSettle(entry, relPath)
        return
      }
      const fullPath = resolve(entry.path, relPath)
      if (isIgnoredWatchPath(entry, relPath, fullPath)) return
      const kind = inferStageArtifactKind(relPath, false)
      const isExplicit = entry.explicitTargets.has(relPath)
      if (kind === null || (!isPassiveWatchStageKind(kind) && !isExplicit)) return
      if (!isExplicit && directoryDepthOf(relPath, false) > MAX_WATCH_WALK_DEPTH) return
      const excludeDirs = entry.ignoreBoardDir ? [this.boardDir] : []
      const inspected = inspectWorkspaceFile(entry.path, relPath, { excludeDirs })
      if (inspected.kind !== 'file') {
        entry.knownStats.delete(relPath)
        const removed = this.board.handleStageTargetMissing(
          createStageArtifactDedupeKey(entry.workspaceId, relPath),
        )
        if (removed) entry.explicitTargets.delete(relPath)
        return
      }
      if (inspected.size <= 0) return
      const fileStat = tryStat(inspected.path)
      if (fileStat === null || !fileStat.isFile()) return
      const nextFingerprint = toFingerprint(fileStat)
      const prevFingerprint = entry.knownStats.get(relPath)
      if (prevFingerprint !== undefined && fingerprintsEqual(prevFingerprint, nextFingerprint)) {
        return
      }
      entry.knownStats.set(relPath, nextFingerprint)
      if (!isExplicit && !hasActiveStageMember(this.board)) return

      const member = entry.memberName ?? resolveInheritMemberName(this.board)
      this.internalUpsert = true
      try {
        this.board.upsertStageArtifact({
          source: 'refresh',
          member,
          workspaceMode: entry.workspaceMode,
          dedupeKey: createStageArtifactDedupeKey(entry.workspaceId, relPath),
          target: relPath,
          kind,
        })
      } finally {
        this.internalUpsert = false
      }
    } catch (error: unknown) {
      this.logWarn(`stage watcher flush failed for ${relPath}`, error)
    }
  }
}
