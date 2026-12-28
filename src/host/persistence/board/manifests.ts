import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeBytesAtomic } from '@host/platform'
import { BoardStorageError } from '../core/diagnostics.ts'
import { isPlainObject, sha256Hex } from '../core/files.ts'

export const WORKSPACE_MANIFEST_PATTERN =
  /^manifests\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.json$/u

export type WorkspaceManifestIndex = Readonly<
  Record<string, { readonly existed: true; readonly sha256: string; readonly size: number }>
>

function invalidManifest(): never {
  throw new BoardStorageError(
    'migration_incomplete',
    'migration',
    'Board migration cannot verify the original workspace manifests.',
  )
}

function manifestNames(dir: string): readonly string[] {
  const folder = join(dir, 'manifests')
  const stat = lstatSync(folder, { throwIfNoEntry: false })
  if (!stat) return []
  if (!stat.isDirectory()) invalidManifest()
  return readdirSync(folder, { withFileTypes: true }).map((entry) => {
    const name = `manifests/${entry.name}`
    if (!entry.isFile() || !WORKSPACE_MANIFEST_PATTERN.test(name)) invalidManifest()
    return name
  })
}

export function verifyWorkspaceManifests(dir: string, index: WorkspaceManifestIndex): void {
  const names = manifestNames(dir)
  if (names.length !== Object.keys(index).length) invalidManifest()
  for (const name of names) {
    const entry = index[name]
    const bytes = readFileSync(join(dir, name))
    if (entry?.size !== bytes.length || entry.sha256 !== sha256Hex(bytes)) invalidManifest()
  }
}

export function backupWorkspaceManifests(
  dir: string,
  backupDir: string,
  runtime: Record<string, unknown> | null,
): WorkspaceManifestIndex {
  const index: Record<string, WorkspaceManifestIndex[string]> = {}
  for (const name of manifestNames(dir)) {
    const bytes = readFileSync(join(dir, name))
    index[name] = { existed: true, sha256: sha256Hex(bytes), size: bytes.length }
    writeBytesAtomic(join(backupDir, name), bytes)
  }
  verifyWorkspaceManifests(backupDir, index)
  const members = runtime?.['members']
  if (isPlainObject(members)) {
    for (const member of Object.values(members)) {
      if (!isPlainObject(member)) continue
      const roots = member['workspaces']
      const additional: readonly unknown[] = Array.isArray(roots) ? roots : []
      for (const root of [member['workspace'], ...additional]) {
        if (!isPlainObject(root) || root['baseline_id'] === undefined) continue
        const id = root['id']
        if (typeof id !== 'string' || index[`manifests/${id}.json`]?.sha256 !== root['baseline_id'])
          invalidManifest()
      }
    }
  }
  return index
}
