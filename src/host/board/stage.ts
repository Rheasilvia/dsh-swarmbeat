import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { writeJsonAtomic } from '@host/platform'
import {
  defaultStageArtifactTitle,
  isExplicitStageArtifact,
  StageArtifactViewSchema,
  SWARM_TITLE_MAX_CHARS,
  type StageArtifactKind,
  type StageArtifactSource,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmWorkspaceMode,
} from '@shared'
import type { BoardEventsLog } from './events-log.ts'
import { nowIso, readJson } from './fs-store.ts'
import {
  hasLiveArtifactTarget,
  isArtifactReleased,
  normalizeLiveArtifact,
  omitArtifactFlags,
  projectLiveArtifacts,
  reconcileArtifactDiskState,
} from './stage-paths.ts'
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
  readonly events?: BoardEventsLog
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

export class BoardStageStore {
  private readonly swarmId: string
  private readonly stageFile: string
  private readonly workspaceRoot: string
  private readonly boardDir: string | undefined
  private readonly readOnly: boolean
  private readonly getHead: () => number
  private readonly getMembersMap: () => ReadonlyMap<string, MutableMemberRecord>
  private readonly onStage: (snapshot: StageSnapshot) => void
  private readonly events: BoardEventsLog | undefined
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
    this.events = options.events
    const loaded = loadManifestFromDisk(this.stageFile)
    this.stageVersion = loaded.stageVersion
    const reconciled = reconcileArtifactDiskState(
      loaded.artifacts,
      this.workspaceRoot,
      this.getMembersMap(),
      this.boardDir,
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
    if (this.readOnly) {
      const reconciled = reconcileArtifactDiskState(
        [item],
        this.workspaceRoot,
        this.getMembersMap(),
        this.boardDir,
      )
      return reconciled.artifacts[0] ?? null
    }
    if (isArtifactReleased(item, this.workspaceRoot, this.getMembersMap(), this.boardDir)) {
      return null
    }
    return normalizeLiveArtifact(item).artifact
  }

  snapshot(): StageSnapshot {
    const membersMap = this.getMembersMap()
    const artifacts = this.readOnly
      ? reconcileArtifactDiskState(this.artifacts, this.workspaceRoot, membersMap, this.boardDir)
          .artifacts
      : projectLiveArtifacts(this.artifacts, this.workspaceRoot, membersMap, this.boardDir)
    return {
      swarmId: this.swarmId,
      head: this.getHead(),
      stageVersion: this.stageVersion,
      artifacts,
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
        generationId: randomUUID(),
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
        generationId: randomUUID(),
        seq,
        updatedAt,
        workspaceReleased: false,
      }
      this.artifacts = [...this.artifacts, saved]
    }

    this.stageVersion += 1
    this.persist()
    this.events?.append({
      boardSeq: this.getHead(),
      cutPhase: 'between_posts',
      actor: input.member,
      type: 'stage_artifact',
      objectId: saved.id,
      data: {
        artifact_id: saved.id,
        revision: saved.revision,
        generation_id: saved.generationId,
        target: saved.target,
      },
    })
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
    if (hasLiveArtifactTarget(item, this.workspaceRoot, this.getMembersMap(), this.boardDir)) {
      return false
    }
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
