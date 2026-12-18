import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { isPathWithin, writeJsonAtomic } from '@host/platform'
import {
  defaultStageArtifactTitle,
  StageArtifactViewSchema,
  type StageArtifactKind,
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
  readonly readOnly?: boolean
  readonly getHead: () => number
  readonly getMembersMap: () => ReadonlyMap<string, MutableMemberRecord>
  readonly onStage: (snapshot: StageSnapshot) => void
}

function loadArtifactsFromDisk(stageFile: string): StageArtifactView[] {
  const raw = readJson<unknown>(stageFile, null)
  if (raw === null) return []
  const parsed = StageManifestSchema.safeParse(raw)
  return parsed.success ? [...parsed.data.artifacts] : []
}

function isArtifactReleased(
  artifact: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
): boolean {
  if (artifact.kind === 'localhost' || artifact.workspaceMode === 'inherit') {
    return false
  }
  const member = membersMap.get(artifact.member.toLowerCase())
  if (member === undefined || !member.killed) {
    return false
  }
  const rootCandidate = resolve(workspaceRoot, artifact.target)
  return !(existsSync(rootCandidate) && isPathWithin(workspaceRoot, rootCandidate))
}

function applyArtifactReleaseFlags(
  items: readonly StageArtifactView[],
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
): { readonly artifacts: StageArtifactView[]; readonly changed: boolean } {
  let changed = false
  const artifacts = items.map((item) => {
    const released = isArtifactReleased(item, workspaceRoot, membersMap)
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
  private readonly readOnly: boolean
  private readonly getHead: () => number
  private readonly getMembersMap: () => ReadonlyMap<string, MutableMemberRecord>
  private readonly onStage: (snapshot: StageSnapshot) => void
  private artifacts: StageArtifactView[]

  constructor(options: BoardStageStoreOptions) {
    this.swarmId = options.swarmId
    this.stageFile = options.stageFile
    this.workspaceRoot = options.workspaceRoot
    this.readOnly = options.readOnly === true
    this.getHead = options.getHead
    this.getMembersMap = options.getMembersMap
    this.onStage = options.onStage
    this.artifacts = loadArtifactsFromDisk(this.stageFile)
  }

  snapshot(): StageSnapshot {
    const { artifacts } = applyArtifactReleaseFlags(
      this.artifacts,
      this.workspaceRoot,
      this.getMembersMap(),
    )
    return { swarmId: this.swarmId, head: this.getHead(), artifacts }
  }

  upsert(input: UpsertStageArtifactInput): UpsertStageArtifactResult {
    const seq = input.seq ?? this.getHead()
    const updatedAt = input.updatedAt ?? nowIso()
    const trimmedTitle = input.title?.trim() ?? ''
    const existingIndex = this.artifacts.findIndex((item) => item.dedupeKey === input.dedupeKey)
    let saved: StageArtifactView

    if (existingIndex >= 0) {
      const prev = this.artifacts[existingIndex]!
      saved = {
        ...prev,
        member: input.member,
        workspaceMode: input.workspaceMode,
        target: input.target,
        title: trimmedTitle.length > 0 ? trimmedTitle : prev.title,
        kind: input.kind,
        revision: prev.revision + 1,
        seq,
        updatedAt,
        workspaceReleased: false,
      }
      this.artifacts = this.artifacts.map((item, idx) => (idx === existingIndex ? saved : item))
    } else {
      const id = `art-${randomUUID().slice(0, 8)}`
      saved = {
        id,
        dedupeKey: input.dedupeKey,
        member: input.member,
        workspaceMode: input.workspaceMode,
        target: input.target,
        title:
          trimmedTitle.length > 0
            ? trimmedTitle
            : defaultStageArtifactTitle(input.target, input.kind === 'localhost'),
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
