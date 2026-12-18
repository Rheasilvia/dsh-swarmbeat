import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { canonicalizePath, isPathWithin, isSamePath } from '@host/platform'

export function copyWorkspaceTree(
  from: string,
  to: string,
  excludedNames: readonly string[],
  platform: NodeJS.Platform,
): void {
  const resolvedFrom = resolve(from)
  const resolvedTo = resolve(to)
  const canonicalFrom = canonicalizePath(resolvedFrom)
  const platformDeps = { platform }
  const excluded = excludedNames.map((entry) => resolve(canonicalFrom, entry))
  const isExcludedPath = (candidatePath: string): boolean =>
    excluded.some(
      (excludedPath) =>
        isSamePath(candidatePath, excludedPath, platformDeps) ||
        isPathWithin(excludedPath, candidatePath, platformDeps),
    )

  mkdirSync(resolvedTo, { recursive: true })
  for (const entry of readdirSync(resolvedFrom, { withFileTypes: true })) {
    const srcPath = join(resolvedFrom, entry.name)
    const destPath = join(resolvedTo, entry.name)
    if (
      isExcludedPath(srcPath) ||
      isSamePath(srcPath, resolvedTo, platformDeps) ||
      isPathWithin(srcPath, resolvedTo, platformDeps)
    ) {
      continue
    }
    cpSync(srcPath, destPath, {
      recursive: true,
      dereference: false,
      filter: (src) => !isExcludedPath(resolve(src)),
    })
  }
}
