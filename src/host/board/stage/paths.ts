import { createHash } from 'node:crypto'
import { closeSync, fstatSync, readFileSync } from 'node:fs'
import {
  excludeDirsForRoot,
  inspectWorkspaceFile,
  isExistingDirectory,
  openContainedFile,
} from '@host/platform'
import {
  defaultStageArtifactTitle,
  isExplicitStageArtifact,
  isPassiveIgnoredStageTarget,
  SWARM_TITLE_MAX_CHARS,
  type StageArtifactView,
} from '@shared'
import { isPlainObject, readJson, StageManifestTargetSchema } from '@host/persistence'
import { pinLegacyStageOrigin, resolveStageOrigin } from './origin.ts'
import type { MutableMemberRecord } from '../types.ts'

export interface PersistedArtifactFingerprint {
  readonly generationId: string
  readonly sha256: string
  readonly identity: string
}

export interface LoadedStageManifest {
  readonly stageVersion: number
  readonly artifacts: StageArtifactView[]
  readonly fingerprints: Readonly<Record<string, PersistedArtifactFingerprint>>
}

export function resolveStageTitle(
  input: Pick<StageArtifactView, 'target' | 'kind'> & { readonly title?: string },
  source: StageArtifactView['source'],
  previous: StageArtifactView | undefined,
): string {
  const title = normalizeStageTitle(input.title)
  if (previous) return source === 'publish' && title ? title : previous.title
  return (
    title ||
    normalizeStageTitle(defaultStageArtifactTitle(input.target, input.kind === 'localhost')) ||
    input.kind
  )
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

export function loadStageManifestFromDisk(stageFile: string): LoadedStageManifest {
  const raw = readJson<unknown>(stageFile, null)
  if (raw === null) return { stageVersion: 0, artifacts: [], fingerprints: {} }
  const parsed = StageManifestTargetSchema.safeParse(raw)
  if (parsed.success) {
    return {
      stageVersion: parsed.data.stageVersion ?? 0,
      artifacts: [...parsed.data.artifacts],
      fingerprints: parsed.data.fingerprints ?? {},
    }
  }
  const sv = isPlainObject(raw) ? raw['stageVersion'] : undefined
  return {
    stageVersion: typeof sv === 'number' && Number.isInteger(sv) && sv >= 0 ? sv : 0,
    artifacts: [],
    fingerprints: {},
  }
}

function liveArtifactRoot(
  item: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
): string | null {
  return (
    resolveStageOrigin(item, workspaceRoot, membersMap.get(item.member.toLowerCase()))?.root ?? null
  )
}

export function hasLiveArtifactTarget(
  item: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): boolean {
  const root = liveArtifactRoot(item, workspaceRoot, membersMap)
  return (
    root !== null &&
    inspectWorkspaceFile(root, item.target, {
      excludeDirs: excludeDirsForRoot(root, boardDir),
    }).kind === 'file'
  )
}

export interface ArtifactFileFingerprint {
  readonly sha256: string
  readonly identity: string
}

export function inspectArtifactFingerprint(
  item: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): ArtifactFileFingerprint | null {
  if (item.kind === 'localhost') return null
  const root = liveArtifactRoot(item, workspaceRoot, membersMap)
  if (root === null) return null
  const opened = openContainedFile(root, item.target, {
    excludeDirs: excludeDirsForRoot(root, boardDir),
  })
  if (opened.kind !== 'open') return null
  try {
    const s = fstatSync(opened.fd, { bigint: true })
    if (!s.isFile()) return null
    return {
      sha256: createHash('sha256').update(readFileSync(opened.fd)).digest('hex'),
      identity: `${String(s.dev)}:${String(s.ino)}:${String(s.birthtimeNs)}`,
    }
  } catch {
    return null
  } finally {
    try {
      closeSync(opened.fd)
    } catch {
      void 0
    }
  }
}

export function isArtifactReleased(
  artifact: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): boolean {
  if (artifact.kind === 'localhost' || artifact.workspaceMode === 'inherit') return false
  return !hasLiveArtifactTarget(artifact, workspaceRoot, membersMap, boardDir)
}

export function omitArtifactFlags(
  item: StageArtifactView,
  stripExplicit = false,
): StageArtifactView {
  const copy = { ...item }
  Reflect.deleteProperty(copy, 'fileMissing')
  if (stripExplicit) Reflect.deleteProperty(copy, 'explicit')
  return copy
}

export function normalizeLiveArtifact(item: StageArtifactView): {
  readonly artifact: StageArtifactView
  readonly changed: boolean
} {
  return item.fileMissing === undefined && !item.workspaceReleased
    ? { artifact: item, changed: false }
    : { artifact: { ...omitArtifactFlags(item), workspaceReleased: false }, changed: true }
}

export function projectLiveArtifacts(
  items: readonly StageArtifactView[],
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): StageArtifactView[] {
  return items
    .filter((item) => !isArtifactReleased(item, workspaceRoot, membersMap, boardDir))
    .map((item) => normalizeLiveArtifact(item).artifact)
}

export function reconcileArtifactDiskState(
  items: readonly StageArtifactView[],
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): { readonly artifacts: StageArtifactView[]; readonly changed: boolean } {
  const canInspectRoot = isExistingDirectory(workspaceRoot)
  let changed = false
  const artifacts: StageArtifactView[] = []
  for (const item of items) {
    const inspect = item.workspaceMode !== 'inherit' || canInspectRoot
    if (
      item.kind !== 'localhost' &&
      ((!isExplicitStageArtifact(item) && isPassiveIgnoredStageTarget(item.target)) ||
        (inspect && !hasLiveArtifactTarget(item, workspaceRoot, membersMap, boardDir)))
    ) {
      changed = true
      continue
    }
    const pinned = pinLegacyStageOrigin(item, membersMap.get(item.member.toLowerCase()))
    const normalized = normalizeLiveArtifact(pinned)
    if (pinned !== item || normalized.changed) changed = true
    artifacts.push(normalized.artifact)
  }
  return { artifacts, changed }
}
