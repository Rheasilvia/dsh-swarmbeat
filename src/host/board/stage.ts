import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { z } from 'zod'
import { inspectWorkspaceFile, isPathWithin, isSamePath, writeJsonAtomic } from '@host/platform'
import {
  defaultStageArtifactTitle,
  isExplicitStageArtifact,
  isPassiveIgnoredStageTarget,
  memberWorkspacesOf,
  StageArtifactViewSchema,
  SWARM_TITLE_MAX_CHARS,
  type StageArtifactKind,
  type StageArtifactSource,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmWorkspaceMode,
} from '@shared'
import { nowIso, readJson } from './fs-store.ts'
import type { MutableMemberRecord } from './types.ts'

const StageManifestSchema = z.object({
  version: z.literal(1),
  stageVersion: z.number().int().min(0).optional(),
  artifacts: z.array(StageArtifactViewSchema),
})

interface LoadedStageManifest {
  readonly stageVersion: number
  readonly artifacts: StageArtifactView[]
}

export interface UpsertStageArtifactInput {
  readonly source?: StageArtifactSource
  readonly explicit?: boolean
  readonly member: string
  readonly workspaceMode: SwarmWorkspaceMode
  readonly dedupeKey: string
  readonly target: string
  readonly title?: string
  readonly kind: StageArtifactKind
  readonly seq?: number
  readonly updatedAt?: string
}

export interface UpsertStageArtifactResult {
  readonly artifact: StageArtifactView
  readonly snapshot: StageSnapshot
}

export interface BoardStageStoreOptions {
  readonly swarmId: string
  readonly stageFile: string
  readonly workspaceRoot: string
  readonly boardDir?: string
  readonly readOnly?: boolean
  readonly getHead: () => number
  readonly getMembersMap: () => ReadonlyMap<string, MutableMemberRecord>
  readonly onStage: (snapshot: StageSnapshot) => void
}

function normalizeStageTitle(raw: string | undefined): string {
  if (raw === undefined) return ''
  const singleLine = Array.from(raw, (ch) => {
    const c = ch.codePointAt(0) ?? 0
    return c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 ? ' ' : ch
  })
    .join('')
    .replace(/\s+/gu, ' ')
    .trim()
  return singleLine.slice(0, SWARM_TITLE_MAX_CHARS).trimEnd()
}

function loadManifestFromDisk(stageFile: string): LoadedStageManifest {
  const raw = readJson<unknown>(stageFile, null)
  if (raw === null) return { stageVersion: 0, artifacts: [] }
  const parsed = StageManifestSchema.safeParse(raw)
  if (parsed.success) {
    return { stageVersion: parsed.data.stageVersion ?? 0, artifacts: [...parsed.data.artifacts] }
  }
  const versionOnly = z.object({ stageVersion: z.number().int().min(0) }).safeParse(raw)
  return { stageVersion: versionOnly.success ? versionOnly.data.stageVersion : 0, artifacts: [] }
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return dirPath.trim().length > 0 && statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function liveIsolatedWorkspacePaths(
  member: MutableMemberRecord | undefined,
  mode: StageArtifactView['workspaceMode'],
): readonly string[] | 'unknown' {
  if (member === undefined || member.killed) return []
  const isolated = memberWorkspacesOf(member).filter((ws) => ws.kind !== 'inherit')
  if (isolated.length === 0) return 'unknown'
  const matching = isolated.filter((ws) => ws.kind === mode)
  const candidates = matching.length > 0 ? matching : isolated
  return candidates.map((ws) => ws.path).filter(isExistingDirectory)
}

function isArtifactReleased(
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

function omitArtifactFlags(item: StageArtifactView, stripExplicit = false): StageArtifactView {
  const copy = { ...item }
  Reflect.deleteProperty(copy, 'fileMissing')
  if (stripExplicit) Reflect.deleteProperty(copy, 'explicit')
  return copy
}

function excludeDirsForRoot(
  workspaceRoot: string,
  boardDir: string | undefined,
): readonly string[] {
  return boardDir !== undefined &&
    !isSamePath(workspaceRoot, boardDir) &&
    !isPathWithin(boardDir, workspaceRoot)
    ? [boardDir]
    : []
}

function normalizeLiveArtifact(item: StageArtifactView): {
  readonly artifact: StageArtifactView
  readonly changed: boolean
} {
  return item.fileMissing === undefined && !item.workspaceReleased
    ? { artifact: item, changed: false }
    : { artifact: { ...omitArtifactFlags(item), workspaceReleased: false }, changed: true }
}

function projectLiveArtifacts(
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
  const present = paths.some(
    (root) =>
      inspectWorkspaceFile(root, item.target, { excludeDirs: excludeDirsForRoot(root, boardDir) })
        .kind !== 'missing',
  )
  return present ? normalizeLiveArtifact(item) : { artifact: null, changed: true }
}

function reconcileArtifactDiskState(
  items: readonly StageArtifactView[],
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
  includeIsolatedRelease = true,
): { readonly artifacts: StageArtifactView[]; readonly changed: boolean } {
  const canInspectRoot = isExistingDirectory(workspaceRoot)
  let changed = false
  const artifacts: StageArtifactView[] = []
  for (const item of items) {
    let res: { readonly artifact: StageArtifactView | null; readonly changed: boolean }
    if (item.kind === 'localhost') {
      res = includeIsolatedRelease
        ? normalizeLiveArtifact(item)
        : { artifact: item, changed: false }
    } else if (!isExplicitStageArtifact(item) && isPassiveIgnoredStageTarget(item.target)) {
      res = { artifact: null, changed: true }
    } else if (item.workspaceMode === 'inherit') {
      res = canInspectRoot
        ? reconcileArtifactPaths(item, [workspaceRoot], boardDir)
        : includeIsolatedRelease
          ? normalizeLiveArtifact(item)
          : { artifact: item, changed: false }
    } else if (!includeIsolatedRelease) {
      res = { artifact: item, changed: false }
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

export class BoardStageStore {
  private readonly swarmId: string
  private readonly stageFile: string
  private readonly workspaceRoot: string
  private readonly boardDir: string | undefined
  private readonly readOnly: boolean
  private readonly getHead: () => number
  private readonly getMembersMap: () => ReadonlyMap<string, MutableMemberRecord>
  private readonly onStage: (snapshot: StageSnapshot) => void
  private artifacts: StageArtifactView[]
  private stageVersion: number

  constructor(options: BoardStageStoreOptions) {
    this.swarmId = options.swarmId
    this.stageFile = options.stageFile
    this.workspaceRoot = options.workspaceRoot
    this.boardDir = options.boardDir
    this.readOnly = options.readOnly === true
    this.getHead = options.getHead
    this.getMembersMap = options.getMembersMap
    this.onStage = options.onStage
    const loaded = loadManifestFromDisk(this.stageFile)
    this.stageVersion = loaded.stageVersion
    const reconciled = reconcileArtifactDiskState(
      loaded.artifacts,
      this.workspaceRoot,
      this.getMembersMap(),
      this.boardDir,
      !this.readOnly,
    )
    this.artifacts = reconciled.artifacts
    if (!this.readOnly && reconciled.changed) {
      this.stageVersion += 1
      this.persist()
    }
  }

  artifact(id: string): StageArtifactView | null {
    const item = this.artifacts.find((entry) => entry.id === id)
    if (item === undefined) return null
    if (isArtifactReleased(item, this.workspaceRoot, this.getMembersMap(), this.boardDir)) {
      return null
    }
    return normalizeLiveArtifact(item).artifact
  }

  snapshot(): StageSnapshot {
    return {
      swarmId: this.swarmId,
      head: this.getHead(),
      stageVersion: this.stageVersion,
      artifacts: projectLiveArtifacts(
        this.artifacts,
        this.workspaceRoot,
        this.getMembersMap(),
        this.boardDir,
      ),
    }
  }

  upsert(input: UpsertStageArtifactInput): UpsertStageArtifactResult {
    if (this.readOnly) {
      throw new Error('cannot modify stage artifacts on a read-only board')
    }
    const seq = input.seq ?? this.getHead()
    const updatedAt = input.updatedAt ?? nowIso()
    const source = input.source ?? 'publish'
    const normalizedTitle = normalizeStageTitle(input.title)
    const existingIndex = this.artifacts.findIndex((item) => item.dedupeKey === input.dedupeKey)
    let saved: StageArtifactView

    if (existingIndex >= 0) {
      const prev = this.artifacts[existingIndex]!
      const nextExplicit =
        input.explicit === true || source === 'publish' || isExplicitStageArtifact(prev)
      saved = {
        ...omitArtifactFlags(prev, true),
        source,
        member: source === 'publish' ? input.member : prev.member,
        workspaceMode: input.workspaceMode,
        target: input.target,
        title: source === 'publish' && normalizedTitle.length > 0 ? normalizedTitle : prev.title,
        kind: input.kind,
        revision: prev.revision + 1,
        seq,
        updatedAt,
        workspaceReleased: false,
        ...(nextExplicit ? { explicit: true } : {}),
      }
      this.artifacts = this.artifacts.map((item, idx) => (idx === existingIndex ? saved : item))
    } else {
      const id = `art-${randomUUID().slice(0, 8)}`
      const resolvedSource = source === 'refresh' ? 'discovery' : source
      const nextExplicit = input.explicit === true || resolvedSource === 'publish'
      const fallbackTitle = normalizeStageTitle(
        defaultStageArtifactTitle(input.target, input.kind === 'localhost'),
      )
      saved = {
        id,
        source: resolvedSource,
        ...(nextExplicit ? { explicit: true } : {}),
        dedupeKey: input.dedupeKey,
        member: input.member,
        workspaceMode: input.workspaceMode,
        target: input.target,
        title: normalizedTitle.length > 0 ? normalizedTitle : fallbackTitle || input.kind,
        kind: input.kind,
        revision: 1,
        seq,
        updatedAt,
        workspaceReleased: false,
      }
      this.artifacts = [...this.artifacts, saved]
    }

    this.stageVersion += 1
    this.persist()
    const snapshot = this.snapshot()
    this.onStage(snapshot)
    return { artifact: saved, snapshot }
  }

  promoteExplicit(dedupeKey: string): boolean {
    if (this.readOnly) return false
    const index = this.artifacts.findIndex((item) => item.dedupeKey === dedupeKey)
    if (index < 0 || isExplicitStageArtifact(this.artifacts[index]!)) return false
    const updated: StageArtifactView = {
      ...normalizeLiveArtifact(this.artifacts[index]!).artifact,
      explicit: true,
    }
    this.artifacts = this.artifacts.map((entry, idx) => (idx === index ? updated : entry))
    this.stageVersion += 1
    this.persist()
    this.onStage(this.snapshot())
    return true
  }

  handleTargetMissing(dedupeKey: string): boolean {
    if (this.readOnly) return false
    const index = this.artifacts.findIndex((item) => item.dedupeKey === dedupeKey)
    if (index < 0) return false
    const item = this.artifacts[index]!
    if (item.kind === 'localhost') return false
    this.artifacts = this.artifacts.filter((_, idx) => idx !== index)
    this.stageVersion += 1
    this.persist()
    this.onStage(this.snapshot())
    return true
  }

  refreshReleaseState(): boolean {
    const { artifacts, changed } = reconcileArtifactDiskState(
      this.artifacts,
      this.workspaceRoot,
      this.getMembersMap(),
      this.boardDir,
    )
    if (!changed) return false
    this.artifacts = artifacts
    if (!this.readOnly) {
      this.stageVersion += 1
      this.persist()
      this.onStage(this.snapshot())
    }
    return true
  }

  private persist(): void {
    writeJsonAtomic(this.stageFile, {
      version: 1,
      stageVersion: this.stageVersion,
      artifacts: this.artifacts,
    })
  }
}
