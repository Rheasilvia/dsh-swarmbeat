import { existsSync, mkdirSync, readFileSync, rmdirSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { removeTree, writeBytesAtomic, writeJsonAtomic } from '@host/platform'
import { BoardStorageError } from '../core/diagnostics.ts'
import { isMigrationBackup, nowIso, recordFailedMigrationRun, sha256Hex } from '../core/files.ts'
import {
  BOARD_MIGRATION_DIR,
  BOARD_MIGRATION_LATEST_BACKUP_REL,
  type BoardBackupFileEntry,
  type BoardManagedFileName,
  type BoardMigrationJournal,
  type BoardStagedFileEntry,
} from './format.ts'

export { recordFailedMigrationRun as recordFailedBoardRun, sha256Hex }

export interface LatestBoardBackupPointer {
  readonly schemaVersion: 1
  readonly migrationId: string
  readonly fromVersion: number
  readonly toVersion: number
  readonly completedAt: string
  readonly backupPath: string
}

export function readVerifiedFile(
  filePath: string,
  expectedSha256: string,
  expectedSize: number,
): Buffer | null {
  if (!existsSync(filePath)) return null
  try {
    const data = readFileSync(filePath)
    if (data.length !== expectedSize || sha256Hex(data) !== expectedSha256) return null
    return data
  } catch {
    return null
  }
}

export function fileMatchesHash(filePath: string, sha256: string, size: number): boolean {
  if (!existsSync(filePath)) return false
  try {
    const st = statSync(filePath)
    return st.size === size && sha256Hex(readFileSync(filePath)) === sha256
  } catch {
    return false
  }
}

export function unlinkIfExists(filePath: string, rootDir: string): void {
  if (!existsSync(filePath)) return
  unlinkSync(filePath)
  const parent = dirname(filePath)
  if (parent !== rootDir) {
    try {
      rmdirSync(parent)
    } catch {
      return
    }
  }
}

const LatestBoardBackupPointerSchema = z.object({
  schemaVersion: z.literal(1),
  migrationId: z.string().min(1),
  fromVersion: z.number().int().min(0),
  toVersion: z.number().int().min(1),
  completedAt: z.string().min(1),
  backupPath: z.string().min(1),
})

export function readLatestBoardBackupPointer(dir: string): LatestBoardBackupPointer | null {
  const ptrPath = join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL)
  if (!existsSync(ptrPath)) return null
  try {
    const parsed = LatestBoardBackupPointerSchema.safeParse(
      JSON.parse(readFileSync(ptrPath, 'utf8')),
    )
    return parsed.success && isMigrationBackup(parsed.data) ? parsed.data : null
  } catch {
    return null
  }
}

export function fileMatchesEntry(
  path: string,
  entry: BoardBackupFileEntry | BoardStagedFileEntry | undefined,
): boolean {
  if (entry === undefined) return false
  const present = 'existed' in entry ? entry.existed : entry.action === 'write'
  if (!present) return !existsSync(path)
  return (
    entry.sha256 !== undefined &&
    entry.size !== undefined &&
    fileMatchesHash(path, entry.sha256, entry.size)
  )
}

export function verifyManifestFiles(
  baseDir: string,
  affectedFiles: readonly BoardManagedFileName[],
  manifest: Readonly<Record<string, BoardBackupFileEntry | BoardStagedFileEntry>>,
): boolean {
  return affectedFiles.every((name) => fileMatchesEntry(join(baseDir, name), manifest[name]))
}

export function promoteVerifiedBoardBackup(dir: string, journal: BoardMigrationJournal): void {
  const migRoot = join(dir, BOARD_MIGRATION_DIR)
  const srcBackupDir = join(migRoot, journal.backupDir)
  const targetRel = `backups/${journal.migrationId}`
  const targetBackupDir = join(migRoot, targetRel)
  const prevPointer = readLatestBoardBackupPointer(dir)

  mkdirSync(targetBackupDir, { recursive: true })
  const files = { ...journal.backupManifest, ...journal.workspaceManifests }
  for (const [fileName, entry] of Object.entries(files)) {
    if (entry === undefined || !entry.existed) continue
    const bytes = readVerifiedFile(join(srcBackupDir, fileName), entry.sha256!, entry.size!)
    if (bytes === null) {
      throw new BoardStorageError(
        'migration_failed',
        'migration',
        'Verified pre-migration backup failed integrity check before promotion.',
      )
    }
    const destPath = join(targetBackupDir, fileName)
    writeBytesAtomic(destPath, bytes)
    if (!fileMatchesHash(destPath, entry.sha256!, entry.size!)) {
      throw new BoardStorageError(
        'migration_failed',
        'migration',
        'Promoted pre-migration backup failed verification.',
      )
    }
  }
  writeJsonAtomic(join(targetBackupDir, 'manifest.json'), {
    schemaVersion: 1,
    migrationId: journal.migrationId,
    fromVersion: journal.fromVersion,
    toVersion: journal.toVersion,
    createdAt: journal.startedAt,
    files,
  })

  writeJsonAtomic(join(dir, BOARD_MIGRATION_LATEST_BACKUP_REL), {
    schemaVersion: 1,
    migrationId: journal.migrationId,
    fromVersion: journal.fromVersion,
    toVersion: journal.toVersion,
    completedAt: nowIso(),
    backupPath: targetRel,
  } satisfies LatestBoardBackupPointer)

  if (prevPointer !== null && prevPointer.backupPath !== targetRel) {
    const oldPath = join(migRoot, prevPointer.backupPath)
    if (existsSync(oldPath)) removeTree(oldPath)
  }
}
