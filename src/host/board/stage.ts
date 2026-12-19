import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { z } from 'zod'
import { inspectWorkspaceFile, isSamePath, writeJsonAtomic } from '@host/platform'
import {
  defaultStageArtifactTitle,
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
  artifacts: z.array(StageArtifactViewSchema),
})

export interface UpsertStageArtifactInput {
  readonly source?: StageArtifactSource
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

function replaceControlCharsWithSpace(raw: string): string {
  let out = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    const isControl =
      code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029
    out += isControl ? ' ' : ch
  }
  return out
}

function normalizeStageTitle(raw: string | undefined): string {
  if (raw === undefined) return ''
  const singleLine = replaceControlCharsWithSpace(raw).replace(/\s+/gu, ' ').trim()
  if (singleLine.length === 0) return ''
  return singleLine.slice(0, SWARM_TITLE_MAX_CHARS).trimEnd()
}

function loadArtifactsFromDisk(stageFile: string): StageArtifactView[] {
  const raw = readJson<unknown>(stageFile, null)
  if (raw === null) return []
  const parsed = StageManifestSchema.safeParse(raw)
  return parsed.success ? [...parsed.data.artifacts] : []
}

function isExistingDirectory(dirPath: string): boolean {
  if (dirPath.trim().length === 0) return false
  try {
    return statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

function hasLiveIsolatedWorkspace(
  member: MutableMemberRecord | undefined,
  mode: StageArtifactView['workspaceMode'],
): boolean {
  if (member === undefined || member.killed) return false
  const isolated = memberWorkspacesOf(member).filter((ws) => ws.kind !== 'inherit')
  if (isolated.length === 0) return true
  const matching = isolated.filter((ws) => ws.kind === mode)
  const candidates = matching.length > 0 ? matching : isolated
  return candidates.some((ws) => isExistingDirectory(ws.path))
}

function isArtifactReleased(
  artifact: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): boolean {
  if (artifact.kind === 'localhost' || artifact.workspaceMode === 'inherit') {
    return false
  }
  const member = membersMap.get(artifact.member.toLowerCase())
  if (hasLiveIsolatedWorkspace(member, artifact.workspaceMode)) {
    return false
  }
  if (workspaceRoot.trim().length === 0) {
    return true
  }
  const excludeDirs =
    boardDir !== undefined && !isSamePath(workspaceRoot, boardDir) ? [boardDir] : []
  return (
    inspectWorkspaceFile(workspaceRoot, artifact.target, {
      excludeDirs,
    }).kind !== 'file'
  )
}

function applyArtifactReleaseFlags(
  items: readonly StageArtifactView[],
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): { readonly artifacts: StageArtifactView[]; readonly changed: boolean } {
  let changed = false
  const artifacts = items.map((item) => {
    const released = isArtifactReleased(item, workspaceRoot, membersMap, boardDir)
    if (released === item.workspaceReleased) return item
    changed = true
    return { ...item, workspaceReleased: released }
  })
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

  constructor(options: BoardStageStoreOptions) {
    this.swarmId = options.swarmId
    this.stageFile = options.stageFile
    this.workspaceRoot = options.workspaceRoot
    this.boardDir = options.boardDir
    this.readOnly = options.readOnly === true
    this.getHead = options.getHead
    this.getMembersMap = options.getMembersMap
    this.onStage = options.onStage
    this.artifacts = loadArtifactsFromDisk(this.stageFile)
  }

  artifact(id: string): StageArtifactView | null {
    const item = this.artifacts.find((entry) => entry.id === id)
    if (item === undefined) return null
    const released = isArtifactReleased(
      item,
      this.workspaceRoot,
      this.getMembersMap(),
      this.boardDir,
    )
    return released === item.workspaceReleased ? item : { ...item, workspaceReleased: released }
  }

  snapshot(): StageSnapshot {
    const { artifacts } = applyArtifactReleaseFlags(
      this.artifacts,
      this.workspaceRoot,
      this.getMembersMap(),
      this.boardDir,
    )
    return { swarmId: this.swarmId, head: this.getHead(), artifacts }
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
      saved = {
        ...prev,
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
      }
      this.artifacts = this.artifacts.map((item, idx) => (idx === existingIndex ? saved : item))
    } else {
      const id = `art-${randomUUID().slice(0, 8)}`
      const fallbackTitle = normalizeStageTitle(
        defaultStageArtifactTitle(input.target, input.kind === 'localhost'),
      )
      saved = {
        id,
        source: source === 'refresh' ? 'discovery' : source,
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

    this.persist()
    const snapshot = this.snapshot()
    this.onStage(snapshot)
    return { artifact: saved, snapshot }
  }

  refreshReleaseState(): boolean {
    const { artifacts, changed } = applyArtifactReleaseFlags(
      this.artifacts,
      this.workspaceRoot,
      this.getMembersMap(),
      this.boardDir,
    )
    if (!changed) return false
    this.artifacts = artifacts
    if (!this.readOnly) {
      this.persist()
      this.onStage(this.snapshot())
    }
    return true
  }

  private persist(): void {
    writeJsonAtomic(this.stageFile, {
      version: 1,
      artifacts: this.artifacts,
    })
  }
}
