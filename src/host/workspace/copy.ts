import { cp, mkdir, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { canonicalizePath, isPathWithin, isSamePath } from '@host/platform'

export async function copyWorkspaceTree(
  from: string,
  to: string,
  excludedNames: readonly string[],
  platform: NodeJS.Platform,
): Promise<void> {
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

  await mkdir(resolvedTo, { recursive: true })
  const entries = await readdir(resolvedFrom, { withFileTypes: true })
  for (const entry of entries) {
    const srcPath = join(resolvedFrom, entry.name)
    const destPath = join(resolvedTo, entry.name)
    if (
      isExcludedPath(srcPath) ||
      isSamePath(srcPath, resolvedTo, platformDeps) ||
      isPathWithin(srcPath, resolvedTo, platformDeps)
    ) {
      continue
    }
    await cp(srcPath, destPath, {
      recursive: true,
      dereference: false,
      filter: (src) => !isExcludedPath(resolve(src)),
    })
  }
}
