import {
  isAllowedStageLoopbackUrl,
  isExplicitStageArtifact,
  normalizeStageLoopbackUrl,
  normalizeStageRelativePath,
  type StageArtifactView,
} from '@shared'

export type ReelCurationMode = 'explicit' | 'fallback'

export interface CuratedReelEntry {
  readonly key: string
  readonly title: string
  readonly target: string
  readonly seq: number
  readonly explicit: boolean
  readonly artifact: StageArtifactView
}

export interface CuratedReelResult {
  readonly entries: readonly CuratedReelEntry[]
  readonly totalCount: number
  readonly explicitCount: number
  readonly folderCount: number
  readonly mode: ReelCurationMode
}

export const ROOT_DIRECTORY_LABEL = '(root)'

function normalizeReelTarget(raw: string): string {
  if (isAllowedStageLoopbackUrl(raw)) {
    return normalizeStageLoopbackUrl(raw)
  }
  try {
    return normalizeStageRelativePath(raw)
  } catch {
    return raw.trim().replaceAll('\\', '/')
  }
}

export function parentDirectoryOf(target: string): string {
  if (isAllowedStageLoopbackUrl(target)) {
    try {
      const parsed = new URL(normalizeStageLoopbackUrl(target))
      const lastSlash = parsed.pathname.lastIndexOf('/')
      const subDir = lastSlash > 0 ? parsed.pathname.slice(0, lastSlash) : ''
      return subDir.length > 0 ? `${parsed.host}${subDir}` : parsed.host
    } catch {
      return ROOT_DIRECTORY_LABEL
    }
  }
  const normalized = normalizeReelTarget(target)
  const lastSlash = normalized.lastIndexOf('/')
  return lastSlash >= 0 ? normalized.slice(0, lastSlash) : ROOT_DIRECTORY_LABEL
}

export function leafDirectoryLabel(target: string): string {
  const dir = parentDirectoryOf(target)
  if (dir === ROOT_DIRECTORY_LABEL) {
    return dir
  }
  const parts = dir.split('/').filter((part) => part.length > 0)
  return parts.length > 0 ? parts.slice(-2).join('/') : ROOT_DIRECTORY_LABEL
}

export function compareStageArtifactsNewestFirst(
  left: StageArtifactView,
  right: StageArtifactView,
): number {
  const leftTime = Date.parse(left.updatedAt)
  const rightTime = Date.parse(right.updatedAt)
  if (!Number.isNaN(leftTime) && !Number.isNaN(rightTime) && leftTime !== rightTime) {
    return rightTime - leftTime
  }
  const byIso = right.updatedAt.localeCompare(left.updatedAt)
  if (byIso !== 0) {
    return byIso
  }
  if (right.seq !== left.seq) {
    return right.seq - left.seq
  }
  return left.id.localeCompare(right.id)
}

function artifactToEntry(artifact: StageArtifactView, explicit: boolean): CuratedReelEntry {
  return {
    key: artifact.id,
    title: artifact.title,
    target: artifact.target,
    seq: artifact.seq,
    explicit,
    artifact,
  }
}

function roundRobinEntriesByDirectory(
  sortedArtifacts: readonly StageArtifactView[],
): CuratedReelEntry[] {
  const buckets = new Map<string, StageArtifactView[]>()
  for (const artifact of sortedArtifacts) {
    const dir = parentDirectoryOf(artifact.target)
    const bucket = buckets.get(dir)
    if (bucket !== undefined) {
      bucket.push(artifact)
    } else {
      buckets.set(dir, [artifact])
    }
  }

  const queues = [...buckets.values()]
  const roundRobin: CuratedReelEntry[] = []
  let round = 0
  while (roundRobin.length < sortedArtifacts.length) {
    let added = false
    for (const queue of queues) {
      const candidate = queue[round]
      if (candidate !== undefined) {
        roundRobin.push(artifactToEntry(candidate, false))
        added = true
      }
    }
    if (!added) {
      break
    }
    round += 1
  }
  return roundRobin
}

export function curateOverviewReelEntries(
  artifacts: readonly StageArtifactView[],
): CuratedReelResult {
  if (artifacts.length === 0) {
    return {
      entries: [],
      totalCount: 0,
      explicitCount: 0,
      folderCount: 0,
      mode: 'fallback',
    }
  }

  const folders = new Set<string>()
  for (const artifact of artifacts) {
    folders.add(parentDirectoryOf(artifact.target))
  }

  const sortedArtifacts = [...artifacts].sort(compareStageArtifactsNewestFirst)
  const explicitArtifacts = sortedArtifacts.filter((item) => isExplicitStageArtifact(item))
  const explicitCount = explicitArtifacts.length

  if (explicitCount > 0) {
    const discoveryArtifacts = sortedArtifacts.filter((item) => !isExplicitStageArtifact(item))
    return {
      entries: [
        ...explicitArtifacts.map((item) => artifactToEntry(item, true)),
        ...roundRobinEntriesByDirectory(discoveryArtifacts),
      ],
      totalCount: artifacts.length,
      explicitCount,
      folderCount: folders.size,
      mode: 'explicit',
    }
  }

  return {
    entries: roundRobinEntriesByDirectory(sortedArtifacts),
    totalCount: artifacts.length,
    explicitCount: 0,
    folderCount: folders.size,
    mode: 'fallback',
  }
}
