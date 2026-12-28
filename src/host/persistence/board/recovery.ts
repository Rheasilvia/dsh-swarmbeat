import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { removeTree, writeBytesAtomic, writeJsonAtomic } from '@host/platform'
import { BoardStorageError } from '../core/diagnostics.ts'
import { nowIso } from '../core/files.ts'
import {
  fileMatchesEntry,
  promoteVerifiedBoardBackup,
  readVerifiedFile,
  unlinkIfExists,
  verifyManifestFiles,
} from './backup.ts'
import {
  BOARD_MIGRATION_DIR,
  boardMigrationJournalPath,
  inspectInterruptedBoardMigration,
  type BoardFormatPolicy,
  type BoardManagedFileName,
  type BoardMigrationJournal,
} from './format.ts'
import type { BoardWriterLease } from './lock.ts'
import { verifyWorkspaceManifests } from './manifests.ts'
import { validateBoardTargetSet } from './validate.ts'

export interface BoardMigrationFaultHooks {
  readonly onBeforeBackupFile?: (fileName: BoardManagedFileName) => void
  readonly onAfterBackupVerified?: () => void
  readonly onAfterWriteJournal?: (journal: BoardMigrationJournal) => void
  readonly onBeforeReplaceFile?: (fileName: BoardManagedFileName, index: number) => void
  readonly onAfterReplaceFile?: (fileName: BoardManagedFileName, index: number) => void
  readonly onBeforeRevalidate?: () => void
  readonly onBeforeCommit?: () => void
}

export type BoardMigrationOutcome =
  | { readonly status: 'noop'; readonly version: number }
  | {
      readonly status: 'migrated' | 'recovered_finished'
      readonly migrationId: string
      readonly fromVersion: number
      readonly toVersion: number
    }
  | {
      readonly status: 'recovered_restored'
      readonly migrationId: string
      readonly fromVersion: number
    }

export function resolveLiveBoardFile(dir: string): (name: BoardManagedFileName) => string | null {
  return (name) => {
    const candidate = join(dir, name)
    return existsSync(candidate) ? candidate : null
  }
}

function changedDuringMigration(): never {
  throw new BoardStorageError(
    'migration_incomplete',
    'migration',
    'Board changed during migration. Recovery material preserved.',
  )
}

export function applyBoardFileReplacements(options: {
  readonly dir: string
  readonly lease: BoardWriterLease
  readonly journal: BoardMigrationJournal
  readonly faultHooks?: BoardMigrationFaultHooks
}): void {
  const { dir, lease, journal, faultHooks } = options
  const stagedBase = join(dir, BOARD_MIGRATION_DIR, journal.stagedDir)
  for (let i = 0; i < journal.affectedFiles.length; i += 1) {
    const fileName = journal.affectedFiles[i]!
    const spec = journal.stagedManifest[fileName]
    if (spec === undefined) {
      throw new BoardStorageError('migration_failed', 'migration', 'Missing staged descriptor.')
    }
    lease.assertHeld()
    faultHooks?.onBeforeReplaceFile?.(fileName, i)
    const targetPath = join(dir, fileName)
    if (!fileMatchesEntry(targetPath, spec)) {
      if (!fileMatchesEntry(targetPath, journal.backupManifest[fileName])) changedDuringMigration()
      if (spec.action === 'delete') {
        unlinkIfExists(targetPath, dir)
      } else {
        const bytes = readVerifiedFile(join(stagedBase, fileName), spec.sha256!, spec.size!)
        if (bytes === null) {
          throw new BoardStorageError(
            'migration_failed',
            'migration',
            'Staged migration file failed integrity verification during replacement.',
          )
        }
        writeBytesAtomic(targetPath, bytes)
      }
    }
    faultHooks?.onAfterReplaceFile?.(fileName, i)
  }
}

export function restoreBoardFromJournalBackup(options: {
  readonly dir: string
  readonly lease: BoardWriterLease
  readonly journal: BoardMigrationJournal
  readonly swarmId: string
  readonly policy: BoardFormatPolicy
  readonly onInvalidated?: (dir: string) => void
  readonly reason: string
}): void {
  const { dir, lease, journal, swarmId, policy, onInvalidated, reason } = options
  const backupBase = join(dir, BOARD_MIGRATION_DIR, journal.backupDir)
  if (!verifyManifestFiles(backupBase, journal.affectedFiles, journal.backupManifest)) {
    writeJsonAtomic(boardMigrationJournalPath(dir), {
      ...journal,
      state: 'failed',
      error: 'Backup verification failed during restore.',
    })
    throw new BoardStorageError(
      'migration_incomplete',
      'migration',
      'Interrupted board migration backup could not be verified; recovery material preserved.',
    )
  }

  lease.assertHeld()
  writeJsonAtomic(boardMigrationJournalPath(dir), {
    ...journal,
    state: 'restoring',
    error: reason,
  })

  for (const fileName of journal.affectedFiles) {
    const entry = journal.backupManifest[fileName]!
    lease.assertHeld()
    const targetPath = join(dir, fileName)
    if (fileMatchesEntry(targetPath, entry)) continue
    if (!fileMatchesEntry(targetPath, journal.stagedManifest[fileName])) changedDuringMigration()
    if (!entry.existed) {
      unlinkIfExists(targetPath, dir)
    } else {
      const bytes = readVerifiedFile(join(backupBase, fileName), entry.sha256!, entry.size!)
      if (bytes === null) {
        throw new BoardStorageError(
          'migration_incomplete',
          'migration',
          'Pre-migration backup file could not be read during restore.',
        )
      }
      writeBytesAtomic(targetPath, bytes)
    }
  }

  if (!verifyManifestFiles(dir, journal.affectedFiles, journal.backupManifest)) {
    throw new BoardStorageError(
      'migration_incomplete',
      'migration',
      'Restored file failed integrity check against pre-migration backup.',
    )
  }

  validateBoardTargetSet({
    liveDir: dir,
    resolveFile: resolveLiveBoardFile(dir),
    expectedVersion: journal.fromVersion,
    swarmId,
    policy,
  })

  writeJsonAtomic(join(dirname(backupBase), 'recovery-report.json'), {
    migrationId: journal.migrationId,
    outcome: 'restored',
    reason,
    completedAt: nowIso(),
  })
  unlinkIfExists(boardMigrationJournalPath(dir), dir)
  onInvalidated?.(dir)
}

export function finalizeBoardMigration(options: {
  readonly dir: string
  readonly lease: BoardWriterLease
  readonly journal: BoardMigrationJournal
  readonly onInvalidated?: (dir: string) => void
  readonly faultHooks?: BoardMigrationFaultHooks
}): void {
  const { dir, lease, journal, onInvalidated, faultHooks } = options
  lease.assertHeld()
  faultHooks?.onBeforeCommit?.()
  if (!verifyManifestFiles(dir, journal.affectedFiles, journal.stagedManifest))
    changedDuringMigration()
  if (journal.workspaceManifests) verifyWorkspaceManifests(dir, journal.workspaceManifests)
  promoteVerifiedBoardBackup(dir, journal)
  unlinkIfExists(boardMigrationJournalPath(dir), dir)
  const runDir = dirname(join(dir, BOARD_MIGRATION_DIR, journal.backupDir))
  if (existsSync(runDir)) removeTree(runDir)
  onInvalidated?.(dir)
}

export function recoverInterruptedBoardMigration(options: {
  readonly dir: string
  readonly swarmId: string
  readonly lease: BoardWriterLease
  readonly policy: BoardFormatPolicy
  readonly onInvalidated?: (dir: string) => void
  readonly faultHooks?: BoardMigrationFaultHooks
}): BoardMigrationOutcome {
  const { dir, swarmId, lease, policy, onInvalidated, faultHooks } = options
  const inspected = inspectInterruptedBoardMigration(dir)
  if (!inspected.present || inspected.journal === null) {
    throw new BoardStorageError(
      'migration_incomplete',
      'migration',
      'Board migration journal is unreadable or damaged; recovery material preserved.',
    )
  }
  const journal = inspected.journal
  if (
    journal.swarmId !== swarmId ||
    !journal.affectedFiles.every((name) => {
      const path = join(dir, name)
      return (
        fileMatchesEntry(path, journal.backupManifest[name]) ||
        fileMatchesEntry(path, journal.stagedManifest[name])
      )
    })
  ) {
    throw new BoardStorageError(
      'migration_incomplete',
      'migration',
      'Board migration journal does not match the current board. Recovery material preserved.',
    )
  }
  const migRoot = join(dir, BOARD_MIGRATION_DIR)
  if (journal.workspaceManifests) {
    verifyWorkspaceManifests(dir, journal.workspaceManifests)
    verifyWorkspaceManifests(join(migRoot, journal.backupDir), journal.workspaceManifests)
  }
  const canFinish =
    journal.state === 'replacing' &&
    policy.compatibleVersions.has(journal.toVersion) &&
    verifyManifestFiles(
      join(migRoot, journal.stagedDir),
      journal.affectedFiles,
      journal.stagedManifest,
    ) &&
    verifyManifestFiles(
      join(migRoot, journal.backupDir),
      journal.affectedFiles,
      journal.backupManifest,
    )

  if (canFinish) {
    applyBoardFileReplacements({
      dir,
      lease,
      journal,
      ...(faultHooks !== undefined ? { faultHooks } : {}),
    })
    faultHooks?.onBeforeRevalidate?.()
    let valid = true
    try {
      validateBoardTargetSet({
        liveDir: dir,
        resolveFile: resolveLiveBoardFile(dir),
        expectedVersion: journal.toVersion,
        swarmId,
        policy,
        ...(journal.sourceStageArtifactIds !== undefined
          ? { sourceStageArtifactIds: journal.sourceStageArtifactIds }
          : {}),
      })
    } catch {
      valid = false
    }
    if (valid) {
      finalizeBoardMigration({
        dir,
        lease,
        journal,
        ...(onInvalidated !== undefined ? { onInvalidated } : {}),
        ...(faultHooks !== undefined ? { faultHooks } : {}),
      })
      return {
        status: 'recovered_finished',
        migrationId: journal.migrationId,
        fromVersion: journal.fromVersion,
        toVersion: journal.toVersion,
      }
    }
  }

  restoreBoardFromJournalBackup({
    dir,
    lease,
    journal,
    swarmId,
    policy,
    ...(onInvalidated !== undefined ? { onInvalidated } : {}),
    reason: 'Interrupted migration could not finish safely; restored prior board files.',
  })
  return {
    status: 'recovered_restored',
    migrationId: journal.migrationId,
    fromVersion: journal.fromVersion,
  }
}
