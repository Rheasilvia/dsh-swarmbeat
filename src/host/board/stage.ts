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
  hasLiveArtifactTarget,
  inspectArtifactFingerprint,
  isArtifactReleased,
  loadStageManifestFromDisk,
  normalizeLiveArtifact,
  normalizeStageTitle,
  omitArtifactFlags,
  projectLiveArtifacts,
  reconcileArtifactDiskState,
  type ArtifactFileFingerprint,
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
  readonly invalidatedTaskIds?: readonly string[]
  readonly artifact: StageArtifactView
  readonly snapshot: StageSnapshot
}

export interface BoardStageStoreOptions {
  readonly swarmId: string
  readonly stageFile: string
  readonly workspaceRoot: string
  readonly boardDir?: string
  readonly readOnly?: boolean
  readonly assertWritable?: () => void
  readonly getHead: () => number
  readonly getMembersMap: () => ReadonlyMap<string, MutableMemberRecord>
  readonly onStage: (snapshot: StageSnapshot) => void
  readonly onArtifactMutated?: (event: ArtifactMutationEvent) => readonly string[]
  readonly getCheckpoint?: () => Readonly<Record<string, unknown>>
  readonly events?: BoardEventsLog
}

export class BoardStageStore {
  readonly #opts: BoardStageStoreOptions
  readonly #diskIds = new Set<string>()
  readonly #fps = new Map<string, ArtifactFileFingerprint>()
  #artifacts: StageArtifactView[]
  #ver: number

  constructor(options: BoardStageStoreOptions) {
    this.#opts = options
    const loaded = loadStageManifestFromDisk(options.stageFile)
    this.#ver = loaded.stageVersion
    const reconciled = reconcileArtifactDiskState(
      loaded.artifacts,
      options.workspaceRoot,
      options.getMembersMap(),
      options.boardDir,
    )
    this.#artifacts = reconciled.artifacts
    for (const item of this.#artifacts) this.#syncHash(item)
    if (options.readOnly !== true && reconciled.changed) {
      this.#ver += 1
      this.#persist()
      const survivingIds = new Set(reconciled.artifacts.map((entry) => entry.id))
      for (const old of loaded.artifacts) {
        if (!survivingIds.has(old.id)) {
          this.#opts.onArtifactMutated?.({ kind: 'removed', artifactId: old.id, actor: 'system' })
        }
      }
    }
  }

  #diskFp(item: StageArtifactView): ArtifactFileFingerprint | null {
    const o = this.#opts
    return item.kind === 'localhost'
      ? null
      : inspectArtifactFingerprint(item, o.workspaceRoot, o.getMembersMap(), o.boardDir)
  }

  #hasTarget(item: StageArtifactView): boolean {
    const o = this.#opts
    return hasLiveArtifactTarget(item, o.workspaceRoot, o.getMembersMap(), o.boardDir)
  }

  #syncHash(item: StageArtifactView): void {
    const hasTarget = item.kind !== 'localhost' && this.#hasTarget(item)
    if (hasTarget) this.#diskIds.add(item.id)
    const fp = hasTarget ? this.#diskFp(item) : null
    if (fp !== null) this.#fps.set(item.id, fp)
    else this.#fps.delete(item.id)
  }

  artifactFingerprint(id: string): ArtifactFileFingerprint | null {
    const live = this.artifact(id)
    return live === null || live.fileMissing === true || live.workspaceReleased
      ? null
      : this.#diskFp(live)
  }

  verifyEvidence(ref: TaskEvidenceRef): StageArtifactView | null {
    if (ref.artifact_id === undefined) return null
    const id = ref.artifact_id
    const live = this.artifact(id)
    if (live === null || live.fileMissing === true || live.workspaceReleased) {
      throw new Error(`evidence artifact ${id} missing or stale`)
    }
    if (this.#diskIds.has(live.id) && live.kind !== 'localhost' && !this.#hasTarget(live)) {
      throw new Error(`evidence artifact ${id} file missing`)
    }
    if (
      ref.generation_id !== undefined &&
      live.generationId !== undefined &&
      live.generationId !== ref.generation_id
    ) {
      throw new Error(`stale evidence generation_id for ${id}`)
    }
    if (ref.revision !== undefined && live.revision !== ref.revision) {
      throw new Error(`stale evidence revision for ${id}`)
    }
    const cached = this.#fps.get(live.id)
    const expectedHash = ref.content_sha256 ?? cached?.sha256
    const expectedIdentity = ref.file_identity ?? cached?.identity
    if (
      (expectedHash !== undefined || expectedIdentity !== undefined) &&
      live.kind !== 'localhost'
    ) {
      const liveFp = this.#diskFp(live)
      if (liveFp === null) throw new Error(`evidence artifact ${id} file missing`)
      if (
        (expectedHash !== undefined && liveFp.sha256 !== expectedHash) ||
        (expectedIdentity !== undefined && liveFp.identity !== expectedIdentity)
      ) {
        throw new Error(`stale evidence file for ${id}`)
      }
    }
    return live
  }

  artifact(id: string): StageArtifactView | null {
    const o = this.#opts
    const item = this.#artifacts.find((entry) => entry.id === id)
    if (item === undefined) return null
    if (o.readOnly === true) {
      return (
        reconcileArtifactDiskState([item], o.workspaceRoot, o.getMembersMap(), o.boardDir)
          .artifacts[0] ?? null
      )
    }
    if (isArtifactReleased(item, o.workspaceRoot, o.getMembersMap(), o.boardDir)) {
      return null
    }
    return normalizeLiveArtifact(item).artifact
  }

  snapshot(): StageSnapshot {
    const o = this.#opts
    const membersMap = o.getMembersMap()
    const artifacts =
      o.readOnly === true
        ? reconcileArtifactDiskState(this.#artifacts, o.workspaceRoot, membersMap, o.boardDir)
            .artifacts
        : projectLiveArtifacts(this.#artifacts, o.workspaceRoot, membersMap, o.boardDir)
    return {
      swarmId: o.swarmId,
      head: o.getHead(),
      stageVersion: this.#ver,
      artifacts,
    }
  }

  upsert(input: UpsertStageArtifactInput): UpsertStageArtifactResult {
    const o = this.#opts
    if (o.readOnly === true) throw new Error('read-only board')
    const seq = input.seq ?? o.getHead()
    const updatedAt = input.updatedAt ?? nowIso()
    const source = input.source ?? 'publish'
    const normalizedTitle = normalizeStageTitle(input.title)
    const existingIndex = this.#artifacts.findIndex((item) => item.dedupeKey === input.dedupeKey)
    const prev = existingIndex >= 0 ? this.#artifacts[existingIndex]! : undefined
    const resolvedSource = prev === undefined && source === 'refresh' ? 'discovery' : source
    const nextExplicit =
      input.explicit === true ||
      resolvedSource === 'publish' ||
      (prev !== undefined && isExplicitStageArtifact(prev))
    const title =
      prev !== undefined
        ? source === 'publish' && normalizedTitle.length > 0
          ? normalizedTitle
          : prev.title
        : normalizedTitle.length > 0
          ? normalizedTitle
          : normalizeStageTitle(
              defaultStageArtifactTitle(input.target, input.kind === 'localhost'),
            ) || input.kind
    const saved: StageArtifactView = {
      ...(prev !== undefined
        ? omitArtifactFlags(prev, true)
        : { id: `art-${randomUUID().slice(0, 8)}`, dedupeKey: input.dedupeKey }),
      source: resolvedSource,
      member: prev !== undefined && source !== 'publish' ? prev.member : input.member,
      workspaceMode: input.workspaceMode,
      target: input.target,
      title,
      kind: input.kind,
      revision: (prev?.revision ?? 0) + 1,
      generationId: randomUUID(),
      seq,
      updatedAt,
      workspaceReleased: false,
      ...(nextExplicit ? { explicit: true } : {}),
    }
    this.#artifacts =
      existingIndex >= 0
        ? this.#artifacts.map((item, idx) => (idx === existingIndex ? saved : item))
        : [...this.#artifacts, saved]

    this.#syncHash(saved)
    this.#ver += 1
    this.#persist()
    const checkpoint = o.getCheckpoint?.()
    o.events?.append({
      boardSeq: o.getHead(),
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
    let invalidatedTaskIds: readonly string[] | undefined
    if (existingIndex >= 0) {
      invalidatedTaskIds = o.onArtifactMutated?.({
        kind: 'upserted',
        artifactId: saved.id,
        generationId: saved.generationId,
        revision: saved.revision,
        actor: input.member,
      })
    }
    const snapshot = this.snapshot()
    o.onStage(snapshot)
    return {
      artifact: saved,
      snapshot,
      ...(invalidatedTaskIds?.length ? { invalidatedTaskIds } : {}),
    }
  }

  promoteExplicit(dedupeKey: string): boolean {
    if (this.#opts.readOnly === true) return false
    const index = this.#artifacts.findIndex((item) => item.dedupeKey === dedupeKey)
    if (index < 0 || isExplicitStageArtifact(this.#artifacts[index]!)) return false
    const updated: StageArtifactView = {
      ...normalizeLiveArtifact(this.#artifacts[index]!).artifact,
      explicit: true,
    }
    this.#artifacts = this.#artifacts.map((entry, idx) => (idx === index ? updated : entry))
    this.#ver += 1
    this.#persist()
    this.#opts.onStage(this.snapshot())
    return true
  }

  handleTargetMissing(dedupeKey: string): boolean {
    if (this.#opts.readOnly === true) return false
    const index = this.#artifacts.findIndex((item) => item.dedupeKey === dedupeKey)
    if (index < 0) return false
    const item = this.#artifacts[index]!
    if (item.kind === 'localhost' || this.#hasTarget(item)) return false
    this.#artifacts = this.#artifacts.filter((_, idx) => idx !== index)
    this.#ver += 1
    this.#persist()
    this.#opts.onArtifactMutated?.({ kind: 'removed', artifactId: item.id, actor: 'system' })
    this.#opts.onStage(this.snapshot())
    return true
  }

  refreshReleaseState(): boolean {
    const o = this.#opts
    const prev = this.#artifacts
    const { artifacts, changed } = reconcileArtifactDiskState(
      prev,
      o.workspaceRoot,
      o.getMembersMap(),
      o.boardDir,
    )
    if (!changed) return false
    this.#artifacts = artifacts
    if (o.readOnly !== true) {
      const nextIds = new Set(artifacts.map((entry) => entry.id))
      for (const old of prev) {
        if (!nextIds.has(old.id)) {
          o.onArtifactMutated?.({ kind: 'removed', artifactId: old.id, actor: 'system' })
        }
      }
      this.#ver += 1
      this.#persist()
      o.onStage(this.snapshot())
    }
    return true
  }

  #persist(): void {
    this.#opts.assertWritable?.()
    writeJsonAtomic(this.#opts.stageFile, {
      version: 1,
      stageVersion: this.#ver,
      artifacts: this.#artifacts,
    })
  }
}
