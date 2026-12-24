import { randomUUID } from 'node:crypto'
import { writeJsonAtomic } from '@host/platform'
import {
  defaultStageArtifactTitle,
  isExplicitStageArtifact,
  type StageArtifactKind,
  type StageArtifactSource,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmWorkspaceMode,
  type TaskEvidenceRef,
} from '@shared'
import type { BoardEventsLog } from './events-log.ts'
import { nowIso } from './fs-store.ts'
import type { ArtifactMutationEvent } from './task-verdicts.ts'
import {
  computeArtifactContentSha256,
  hasLiveArtifactTarget,
  isArtifactReleased,
  loadStageManifestFromDisk,
  normalizeLiveArtifact,
  normalizeStageTitle,
  omitArtifactFlags,
  projectLiveArtifacts,
  reconcileArtifactDiskState,
} from './stage-paths.ts'
import type { MutableMemberRecord } from './types.ts'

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
  readonly onArtifactMutated?: (event: ArtifactMutationEvent) => void
  readonly getCheckpoint?: () => Readonly<Record<string, unknown>>
  readonly events?: BoardEventsLog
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
  private readonly onArtifactMutated: ((event: ArtifactMutationEvent) => void) | undefined
  private readonly getCheckpoint: (() => Readonly<Record<string, unknown>>) | undefined
  private readonly events: BoardEventsLog | undefined
  private readonly diskBackedArtifactIds = new Set<string>()
  private readonly artifactContentHashes = new Map<string, string>()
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
    this.onArtifactMutated = options.onArtifactMutated
    this.getCheckpoint = options.getCheckpoint
    this.events = options.events
    const loaded = loadStageManifestFromDisk(this.stageFile)
    this.stageVersion = loaded.stageVersion
    const reconciled = reconcileArtifactDiskState(
      loaded.artifacts,
      this.workspaceRoot,
      this.getMembersMap(),
      this.boardDir,
    )
    this.artifacts = reconciled.artifacts
    for (const item of this.artifacts) this.syncArtifactDiskHash(item)
    if (!this.readOnly && reconciled.changed) {
      this.stageVersion += 1
      this.persist()
      const survivingIds = new Set(reconciled.artifacts.map((entry) => entry.id))
      for (const old of loaded.artifacts) {
        if (!survivingIds.has(old.id)) {
          this.onArtifactMutated?.({ kind: 'removed', artifactId: old.id, actor: 'system' })
        }
      }
    }
  }

  private diskHash(item: StageArtifactView): string | null {
    return item.kind === 'localhost'
      ? null
      : computeArtifactContentSha256(item, this.workspaceRoot, this.getMembersMap(), this.boardDir)
  }

  private hasTarget(item: StageArtifactView): boolean {
    return hasLiveArtifactTarget(item, this.workspaceRoot, this.getMembersMap(), this.boardDir)
  }

  private syncArtifactDiskHash(item: StageArtifactView): void {
    const hasTarget = item.kind !== 'localhost' && this.hasTarget(item)
    if (hasTarget) this.diskBackedArtifactIds.add(item.id)
    const hash = hasTarget ? this.diskHash(item) : null
    if (hash !== null) this.artifactContentHashes.set(item.id, hash)
    else this.artifactContentHashes.delete(item.id)
  }

  artifactContentSha256(id: string): string | null {
    const live = this.artifact(id)
    return live === null || live.fileMissing === true || live.workspaceReleased
      ? null
      : this.diskHash(live)
  }

  verifyEvidence(ref: TaskEvidenceRef): StageArtifactView | null {
    if (ref.artifact_id === undefined) return null
    const id = ref.artifact_id
    const live = this.artifact(id)
    if (live === null || live.fileMissing === true || live.workspaceReleased) {
      throw new Error(`evidence artifact ${id} missing or stale`)
    }
    if (
      this.diskBackedArtifactIds.has(live.id) &&
      live.kind !== 'localhost' &&
      !this.hasTarget(live)
    ) {
      throw new Error(`evidence artifact ${id} file missing on disk`)
    }
    if (
      ref.generation_id !== undefined &&
      live.generationId !== undefined &&
      live.generationId !== ref.generation_id
    ) {
      throw new Error(
        `stale evidence generation_id for ${id}: expected ${live.generationId}, got ${ref.generation_id}`,
      )
    }
    if (ref.revision !== undefined && live.revision !== ref.revision) {
      throw new Error(
        `stale evidence revision for ${id}: expected ${String(live.revision)}, got ${String(ref.revision)}`,
      )
    }
    const expectedHash = ref.content_sha256 ?? this.artifactContentHashes.get(live.id)
    if (expectedHash !== undefined && live.kind !== 'localhost') {
      const liveHash = this.diskHash(live)
      if (liveHash === null) throw new Error(`evidence artifact ${id} file missing on disk`)
      if (liveHash !== expectedHash) throw new Error(`stale evidence content hash for ${id}`)
    }
    return live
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

    this.syncArtifactDiskHash(saved)
    this.stageVersion += 1
    this.persist()
    const checkpoint = this.getCheckpoint?.()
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
      ...(checkpoint !== undefined ? { checkpoint } : {}),
    })
    if (existingIndex >= 0) {
      this.onArtifactMutated?.({
        kind: 'upserted',
        artifactId: saved.id,
        generationId: saved.generationId,
        revision: saved.revision,
        actor: input.member,
      })
    }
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
    this.onArtifactMutated?.({ kind: 'removed', artifactId: item.id, actor: 'system' })
    this.onStage(this.snapshot())
    return true
  }

  refreshReleaseState(): boolean {
    const prev = this.artifacts
    const { artifacts, changed } = reconcileArtifactDiskState(
      prev,
      this.workspaceRoot,
      this.getMembersMap(),
      this.boardDir,
    )
    if (!changed) return false
    this.artifacts = artifacts
    if (!this.readOnly) {
      const nextIds = new Set(artifacts.map((entry) => entry.id))
      for (const old of prev) {
        if (!nextIds.has(old.id)) {
          this.onArtifactMutated?.({ kind: 'removed', artifactId: old.id, actor: 'system' })
        }
      }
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
