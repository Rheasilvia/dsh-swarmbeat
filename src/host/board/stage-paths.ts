import { createHash } from 'node:crypto'
import { closeSync, fstatSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import {
  excludeDirsForRoot,
  inspectWorkspaceFile,
  isExistingDirectory,
  openContainedFile,
} from '@host/platform'
import {
  isExplicitStageArtifact,
  isPassiveIgnoredStageTarget,
  memberWorkspacesOf,
  StageArtifactViewSchema,
  SWARM_TITLE_MAX_CHARS,
  type StageArtifactView,
} from '@shared'
import { isPlainObject, readJson } from './fs-store.ts'
import type { MutableMemberRecord } from './types.ts'

export interface PersistedArtifactFingerprint {
  readonly generationId: string
  readonly sha256: string
  readonly identity: string
}

const PersistedArtifactFingerprintSchema = z.object({
  generationId: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/iu),
  identity: z.string().min(1),
})

const StageManifestSchema = z.object({
  version: z.literal(1),
  stageVersion: z.number().int().min(0).optional(),
  artifacts: z.array(StageArtifactViewSchema),
  fingerprints: z.record(z.string().min(1), PersistedArtifactFingerprintSchema).optional(),
})

export interface LoadedStageManifest {
  readonly stageVersion: number
  readonly artifacts: StageArtifactView[]
  readonly fingerprints: Readonly<Record<string, PersistedArtifactFingerprint>>
}

export function normalizeStageTitle(raw: string | undefined): string {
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
  const parsed = StageManifestSchema.safeParse(raw)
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

export function hasRegularArtifactFile(
  target: string,
  paths: readonly string[],
  boardDir: string | undefined,
): boolean {
  return paths.some(
    (root) =>
      inspectWorkspaceFile(root, target, { excludeDirs: excludeDirsForRoot(root, boardDir) })
        .kind === 'file',
  )
}

export function liveIsolatedWorkspacePaths(
  member: MutableMemberRecord | undefined,
  mode: StageArtifactView['workspaceMode'],
): readonly string[] | 'unknown' {
  if (member === undefined || member.killed) return []
  const isolated = memberWorkspacesOf(member).filter((ws) => ws.kind !== 'inherit')
  if (isolated.length === 0) return 'unknown'
  const matching = isolated.filter((ws) => ws.kind === mode)
  return matching.map((ws) => ws.path).filter(isExistingDirectory)
}

function liveArtifactRoots(
  item: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
): readonly string[] {
  if (item.workspaceMode === 'inherit') {
    return isExistingDirectory(workspaceRoot) ? [workspaceRoot] : []
  }
  const member = membersMap.get(item.member.toLowerCase())
  if (member === undefined || member.killed) return []
  return memberWorkspacesOf(member)
    .filter((ws) => ws.kind === item.workspaceMode)
    .map((ws) => ws.path)
    .filter(isExistingDirectory)
}

export function hasLiveArtifactTarget(
  item: StageArtifactView,
  workspaceRoot: string,
  membersMap: ReadonlyMap<string, MutableMemberRecord>,
  boardDir: string | undefined,
): boolean {
  const roots = liveArtifactRoots(item, workspaceRoot, membersMap)
  return roots.length > 0 && hasRegularArtifactFile(item.target, roots, boardDir)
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
  for (const root of liveArtifactRoots(item, workspaceRoot, membersMap)) {
    const opened = openContainedFile(root, item.target, {
      excludeDirs: excludeDirsForRoot(root, boardDir),
    })
    if (opened.kind !== 'open') continue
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
  return null
}

export function isArtifactReleased(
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

function reconcileArtifactPaths(
  item: StageArtifactView,
  paths: readonly string[],
  boardDir: string | undefined,
): { readonly artifact: StageArtifactView | null; readonly changed: boolean } {
  return hasRegularArtifactFile(item.target, paths, boardDir)
    ? normalizeLiveArtifact(item)
    : { artifact: null, changed: true }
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
    let res: { readonly artifact: StageArtifactView | null; readonly changed: boolean }
    if (item.kind === 'localhost') {
      res = normalizeLiveArtifact(item)
    } else if (!isExplicitStageArtifact(item) && isPassiveIgnoredStageTarget(item.target)) {
      res = { artifact: null, changed: true }
    } else if (item.workspaceMode === 'inherit') {
      res = canInspectRoot
        ? reconcileArtifactPaths(item, [workspaceRoot], boardDir)
        : normalizeLiveArtifact(item)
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
