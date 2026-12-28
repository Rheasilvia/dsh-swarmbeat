import { randomUUID } from 'node:crypto'
import { writeJsonAtomic } from '@host/platform'
import {
  isExplicitStageArtifact,
  type StageArtifactKind,
  type StageArtifactSource,
  type StageArtifactView,
  type StageSnapshot,
  type SwarmWorkspaceMode,
  type TaskEvidenceRef,
} from '@shared'
import { nowIso, type BoardEventsLog } from '@host/persistence'
import type { ArtifactMutationEvent } from '../tasks/verdicts.ts'
import {
  hasLiveArtifactTarget,
  inspectArtifactFingerprint,
  isArtifactReleased,
  loadStageManifestFromDisk,
  normalizeLiveArtifact,
  resolveStageTitle,
  omitArtifactFlags,
  projectLiveArtifacts,
  reconcileArtifactDiskState,
  type ArtifactFileFingerprint,
  type PersistedArtifactFingerprint,
} from './paths.ts'
import { validateStageOrigin } from './origin.ts'
import type { MutableMemberRecord } from '../types.ts'

export interface UpsertStageArtifactInput extends Pick<
  StageArtifactView,
  'workspaceId' | 'workspaceIdentity'
> {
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
  readonly unchanged?: true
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
  readonly #trustedFps = new Map<string, PersistedArtifactFingerprint>()
  #artifacts: StageArtifactView[]
  #ver: number

  constructor(options: BoardStageStoreOptions) {
    this.#opts = options
    const loaded = loadStageManifestFromDisk(options.stageFile)
    this.#ver = loaded.stageVersion
    const reconciled = this.#reconcile(loaded.artifacts)
    this.#artifacts = reconciled.artifacts
    for (const item of this.#artifacts) {
      if (item.kind !== 'localhost' && this.#hasTarget(item)) this.#diskIds.add(item.id)
      const persisted = loaded.fingerprints[item.id]
      if (
        item.kind !== 'localhost' &&
        item.generationId !== undefined &&
        persisted !== undefined &&
        persisted.generationId === item.generationId
      ) {
        this.#trustedFps.set(item.id, persisted)
      }
    }
    if (options.readOnly !== true && reconciled.changed) {
      this.#pruneRemoved(loaded.artifacts, reconciled.artifacts)
      this.#commit(false)
    }
  }

  #replaceAt(index: number, next: StageArtifactView): void {
    this.#artifacts = this.#artifacts.map((entry, idx) => (idx === index ? next : entry))
  }

  #commit(notify = true): StageSnapshot | undefined {
    this.#ver += 1
    this.#persist()
    if (!notify) return undefined
    const snapshot = this.snapshot()
    this.#opts.onStage(snapshot)
    return snapshot
  }

  #pruneRemoved(prev: readonly StageArtifactView[], next: readonly StageArtifactView[]): void {
    const survivingIds = new Set(next.map((entry) => entry.id))
    for (const old of prev) {
      if (!survivingIds.has(old.id)) {
        this.#trustedFps.delete(old.id)
        this.#opts.onArtifactMutated?.({ kind: 'removed', artifactId: old.id, actor: 'system' })
      }
    }
  }

  #loc(): [string, ReadonlyMap<string, MutableMemberRecord>, string | undefined] {
    const o = this.#opts
    return [o.workspaceRoot, o.getMembersMap(), o.boardDir]
  }

  #diskFp(item: StageArtifactView): ArtifactFileFingerprint | null {
    return item.kind === 'localhost' ? null : inspectArtifactFingerprint(item, ...this.#loc())
  }

  #hasTarget(item: StageArtifactView): boolean {
    return hasLiveArtifactTarget(item, ...this.#loc())
  }

  #reconcile(items: readonly StageArtifactView[]) {
    return reconcileArtifactDiskState(items, ...this.#loc())
  }

  #recordTrustedFp(item: StageArtifactView, fp: ArtifactFileFingerprint | null): void {
    const hasTarget = item.kind !== 'localhost' && this.#hasTarget(item)
    if (hasTarget) this.#diskIds.add(item.id)
    if (fp !== null && item.generationId !== undefined) {
      this.#trustedFps.set(item.id, { generationId: item.generationId, ...fp })
    } else {
      this.#trustedFps.delete(item.id)
    }
  }

  artifactFingerprint(id: string): ArtifactFileFingerprint | null {
    const live = this.artifact(id)
    return live === null ? null : this.#diskFp(live)
  }

  verifyEvidence(ref: TaskEvidenceRef): StageArtifactView | null {
    if (ref.artifact_id === undefined) return null
    const id = ref.artifact_id
    const live = this.artifact(id)
    if (live === null) {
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
    const cached = this.#trustedFps.get(live.id)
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
      return this.#reconcile([item]).artifacts[0] ?? null
    }
    if (isArtifactReleased(item, ...this.#loc())) {
      return null
    }
    return normalizeLiveArtifact(item).artifact
  }

  snapshot(): StageSnapshot {
    const o = this.#opts
    const artifacts =
      o.readOnly === true
        ? this.#reconcile(this.#artifacts).artifacts
        : projectLiveArtifacts(this.#artifacts, ...this.#loc())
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
    const existingIndex = this.#artifacts.findIndex((item) => item.dedupeKey === input.dedupeKey)
    const prev = existingIndex >= 0 ? this.#artifacts[existingIndex]! : undefined
    validateStageOrigin(
      input,
      o.workspaceRoot,
      o.getMembersMap().get(input.member.toLowerCase()),
      prev,
    )
    const resolvedSource = prev === undefined && source === 'refresh' ? 'discovery' : source
    const nextExplicit =
      input.explicit === true ||
      resolvedSource === 'publish' ||
      (prev !== undefined && isExplicitStageArtifact(prev))
    const title = resolveStageTitle(input, source, prev)
    const canCompare =
      prev !== undefined &&
      source === 'publish' &&
      prev.source === 'publish' &&
      isExplicitStageArtifact(prev) &&
      input.kind !== 'localhost' &&
      prev.kind !== 'localhost' &&
      prev.workspaceReleased !== true &&
      prev.fileMissing !== true &&
      prev.generationId !== undefined &&
      (prev.workspaceId ?? 'inherit') === (input.workspaceId ?? 'inherit') &&
      prev.workspaceIdentity === input.workspaceIdentity &&
      prev.workspaceMode === input.workspaceMode &&
      prev.target === input.target &&
      prev.kind === input.kind
    const liveFp = canCompare ? this.#diskFp(prev) : null
    const trusted = canCompare ? this.#trustedFps.get(prev.id) : undefined
    const sameProvenFile =
      canCompare &&
      liveFp !== null &&
      trusted !== undefined &&
      trusted.generationId === prev.generationId &&
      trusted.sha256 === liveFp.sha256 &&
      trusted.identity === liveFp.identity
    if (sameProvenFile && prev !== undefined) {
      const titleChanged = title !== prev.title
      const promotedExplicit = !isExplicitStageArtifact(prev) && nextExplicit
      if (!titleChanged && !promotedExplicit) {
        return { artifact: prev, snapshot: this.snapshot(), unchanged: true }
      }
      const updated: StageArtifactView = {
        ...omitArtifactFlags(prev),
        title,
        ...(nextExplicit ? { explicit: true } : {}),
      }
      this.#replaceAt(existingIndex, updated)
      const snapshot = this.#commit()!
      return { artifact: updated, snapshot, unchanged: true }
    }
    const saved: StageArtifactView = {
      ...(prev !== undefined
        ? omitArtifactFlags(prev, true)
        : { id: `art-${randomUUID().slice(0, 8)}`, dedupeKey: input.dedupeKey }),
      source: resolvedSource,
      member: prev !== undefined && source !== 'publish' ? prev.member : input.member,
      workspaceMode: input.workspaceMode,
      workspaceId: input.workspaceId,
      workspaceIdentity: input.workspaceIdentity,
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
    if (existingIndex >= 0) this.#replaceAt(existingIndex, saved)
    else this.#artifacts = [...this.#artifacts, saved]

    const fingerprint = this.#diskFp(saved)
    this.#recordTrustedFp(saved, fingerprint)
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
        ...(saved.workspaceId ? { workspace_id: saved.workspaceId } : {}),
        ...(fingerprint
          ? { content_sha256: fingerprint.sha256, file_identity: fingerprint.identity }
          : {}),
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
    this.#replaceAt(index, updated)
    this.#commit()
    return true
  }

  handleTargetMissing(dedupeKey: string): boolean {
    if (this.#opts.readOnly === true) return false
    const index = this.#artifacts.findIndex((item) => item.dedupeKey === dedupeKey)
    if (index < 0) return false
    const item = this.#artifacts[index]!
    if (item.kind === 'localhost' || this.#hasTarget(item)) return false
    this.#artifacts = this.#artifacts.filter((_, idx) => idx !== index)
    this.#trustedFps.delete(item.id)
    this.#commit(false)
    this.#opts.onArtifactMutated?.({ kind: 'removed', artifactId: item.id, actor: 'system' })
    this.#opts.onStage(this.snapshot())
    return true
  }

  refreshReleaseState(): boolean {
    const o = this.#opts
    const prev = this.#artifacts
    const { artifacts, changed } = this.#reconcile(prev)
    if (!changed) return false
    this.#artifacts = artifacts
    if (o.readOnly !== true) {
      this.#pruneRemoved(prev, artifacts)
      this.#commit()
    }
    return true
  }

  #persist(): void {
    this.#opts.assertWritable?.()
    const surviving = new Set(this.#artifacts.map((item) => item.id))
    const fingerprints: Record<string, PersistedArtifactFingerprint> = {}
    for (const [id, fp] of this.#trustedFps.entries()) {
      if (surviving.has(id)) fingerprints[id] = fp
    }
    writeJsonAtomic(this.#opts.stageFile, {
      version: 1,
      stageVersion: this.#ver,
      artifacts: this.#artifacts,
      ...(Object.keys(fingerprints).length > 0 ? { fingerprints } : {}),
    })
  }
}
