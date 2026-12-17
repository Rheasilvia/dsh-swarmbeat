import { realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'

export interface PathPlatformDeps {
  readonly platform?: NodeJS.Platform
}

export interface CanonicalizePathDeps {
  readonly realpathNative?: (targetPath: string) => string
}

export interface PathComparisonDeps extends PathPlatformDeps, CanonicalizePathDeps {}

function pathApiFor(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix
}

function isCaseInsensitivePlatform(platform: NodeJS.Platform): boolean {
  return platform === 'win32' || platform === 'darwin'
}

function stripTrailingSeparators(inputPath: string, platform: NodeJS.Platform): string {
  if (inputPath.length === 0) return ''
  const pathApi = pathApiFor(platform)
  const rootLength = pathApi.parse(inputPath).root.length
  let end = inputPath.length
  while (end > rootLength) {
    const ch = inputPath[end - 1]
    if (ch !== '/' && (platform !== 'win32' || ch !== '\\')) {
      break
    }
    end -= 1
  }
  return inputPath.slice(0, end)
}

export function canonicalizePath(inputPath: string, deps?: CanonicalizePathDeps): string {
  const resolveRealpath =
    deps?.realpathNative ?? ((targetPath: string) => realpathSync.native(targetPath))
  try {
    return resolveRealpath(inputPath)
  } catch (error) {
    void error
    return inputPath
  }
}

export function pathBasename(inputPath: string, deps?: PathPlatformDeps): string {
  const platform = deps?.platform ?? process.platform
  const stripped = stripTrailingSeparators(inputPath, platform)
  if (stripped.length === 0) return ''
  return pathApiFor(platform).basename(stripped)
}

function normalizeForComparison(
  inputPath: string,
  platform: NodeJS.Platform,
  deps?: CanonicalizePathDeps,
): string {
  const canonical = canonicalizePath(inputPath, deps)
  if (canonical.length === 0) return ''
  const pathApi = pathApiFor(platform)
  const normalized = stripTrailingSeparators(pathApi.normalize(canonical), platform)
  return isCaseInsensitivePlatform(platform) ? normalized.toLowerCase() : normalized
}

export function isSamePath(left: string, right: string, deps?: PathComparisonDeps): boolean {
  const platform = deps?.platform ?? process.platform
  const normalizedLeft = normalizeForComparison(left, platform, deps)
  const normalizedRight = normalizeForComparison(right, platform, deps)
  if (normalizedLeft.length === 0 || normalizedRight.length === 0) return false
  return normalizedLeft === normalizedRight
}

export function isPathWithin(
  parentPath: string,
  candidatePath: string,
  deps?: PathComparisonDeps,
): boolean {
  const platform = deps?.platform ?? process.platform
  const normalizedParent = normalizeForComparison(parentPath, platform, deps)
  const normalizedCandidate = normalizeForComparison(candidatePath, platform, deps)
  if (normalizedParent.length === 0 || normalizedCandidate.length === 0) {
    return false
  }
  const pathApi = pathApiFor(platform)
  if (pathApi.isAbsolute(normalizedParent) !== pathApi.isAbsolute(normalizedCandidate)) {
    return false
  }
  const rel = pathApi.relative(normalizedParent, normalizedCandidate)
  return (
    rel.length > 0 &&
    rel !== '..' &&
    !rel.startsWith(`..${pathApi.sep}`) &&
    !pathApi.isAbsolute(rel)
  )
}
