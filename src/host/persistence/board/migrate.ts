import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeBytesAtomic, writeJsonAtomic } from '@host/platform'
import { BoardStorageError, isBoardStorageError } from '../core/diagnostics.ts'
import { nowIso } from '../core/files.ts'
import { fileMatchesHash, recordFailedBoardRun, sha256Hex, verifyManifestFiles } from './backup.ts'
import {
  BOARD_MANAGED_FILES,
  BOARD_MIGRATION_DIR,
  boardMigrationJournalPath,
  DEFAULT_BOARD_FORMAT_POLICY,
  detectBoardFormat,
  parseRuntimeVersionHeader,
  resolveBoardConversionChain,
  type BoardBackupFileEntry,
  type BoardFormatConverter,
  type BoardFormatPolicy,
  type BoardManagedFileName,
  type BoardMigrationJournal,
  type BoardStagedFileEntry,
} from './format.ts'
import type { BoardWriterLease } from './lock.ts'
import {
  backupWorkspaceManifests,
  verifyWorkspaceManifests,
  type WorkspaceManifestIndex,
} from './manifests.ts'
import {
  applyBoardFileReplacements,
  finalizeBoardMigration,
  recoverInterruptedBoardMigration,
  resolveLiveBoardFile,
  restoreBoardFromJournalBackup,
  type BoardMigrationFaultHooks,
  type BoardMigrationOutcome,
} from './recovery.ts'
import { readStageArtifactIdsFromPath, validateBoardTargetSet } from './validate.ts'

export type { BoardMigrationFaultHooks, BoardMigrationOutcome }

function stageConversionChain(options: {
  readonly dir: string
  readonly swarmId: string
  readonly migrationId: string
  readonly fromVersion: number
  readonly targetVersion: number
  readonly chain: readonly BoardFormatConverter[]
  readonly affectedFiles: readonly BoardManagedFileName[]
  readonly workingFiles: Readonly<Record<string, Buffer>>
  readonly stagedDir: string
  readonly policy: BoardFormatPolicy
  readonly sourceStageArtifactIds: readonly string[]
}): Readonly<Record<string, BoardStagedFileEntry>> {
  const {
    dir,
    swarmId,
    migrationId,
    fromVersion,
    targetVersion,
    chain,
    affectedFiles,
    workingFiles,
    stagedDir,
    policy,
    sourceStageArtifactIds,
  } = options
  mkdirSync(stagedDir, { recursive: true })
  const currentBuffers: Record<string, Buffer> = { ...workingFiles }
  for (const step of chain) {
    const produced = step.convert({
      dir,
      swarmId,
      fromVersion: step.fromVersion,
      toVersion: step.toVersion,
      files: { ...currentBuffers },
    })
    for (const fileName of step.affectedFiles) {
      if (!Object.prototype.hasOwnProperty.call(produced, fileName)) continue
      const nextBytes = produced[fileName]
      if (nextBytes === null || nextBytes === undefined) delete currentBuffers[fileName]
      else
        currentBuffers[fileName] = Buffer.isBuffer(nextBytes) ? nextBytes : Buffer.from(nextBytes)
    }
  }
  const stagedManifest: Record<string, BoardStagedFileEntry> = {}
  for (const fileName of affectedFiles) {
    const bytes = currentBuffers[fileName]
    if (bytes === undefined) {
      stagedManifest[fileName] = { action: 'delete' }
      continue
    }
    const hash = sha256Hex(bytes)
    const stagedPath = join(stagedDir, fileName)
    writeBytesAtomic(stagedPath, bytes)
    if (!fileMatchesHash(stagedPath, hash, bytes.length)) {
      throw new BoardStorageError(
        'migration_failed',
        'migration',
        'Staged file verification failed.',
      )
    }
    stagedManifest[fileName] = { action: 'write', sha256: hash, size: bytes.length }
  }
  writeJsonAtomic(join(stagedDir, 'manifest.json'), {
    schemaVersion: 1,
    migrationId,
    fromVersion,
    toVersion: targetVersion,
    files: stagedManifest,
  })
  validateBoardTargetSet({
    liveDir: dir,
    resolveFile: (name) => {
      const staged = stagedManifest[name]
      if (staged !== undefined) return staged.action === 'delete' ? null : join(stagedDir, name)
      const candidate = join(dir, name)
      return existsSync(candidate) ? candidate : null
    },
    expectedVersion: targetVersion,
    swarmId,
    policy,
    sourceStageArtifactIds,
  })
  return stagedManifest
}

export function migrateBoardUnderLease(options: {
  readonly dir: string
  readonly swarmId: string
  readonly lease: BoardWriterLease
  readonly policy?: BoardFormatPolicy
  readonly onInvalidated?: (dir: string) => void
  readonly faultHooks?: BoardMigrationFaultHooks
}): BoardMigrationOutcome {
  const { dir, swarmId, lease, onInvalidated, faultHooks } = options
  const policy = options.policy ?? DEFAULT_BOARD_FORMAT_POLICY
  lease.assertHeld()

  let recoveredRestored: BoardMigrationOutcome | null = null
  if (existsSync(boardMigrationJournalPath(dir))) {
    const recovered = recoverInterruptedBoardMigration({
      dir,
      swarmId,
      lease,
      policy,
      ...(onInvalidated !== undefined ? { onInvalidated } : {}),
      ...(faultHooks !== undefined ? { faultHooks } : {}),
    })
    if (recovered.status === 'recovered_finished') return recovered
    recoveredRestored = recovered
  }

  const detected = detectBoardFormat(dir, policy)
  if (!detected.existed || detected.compatible) {
    return recoveredRestored ?? { status: 'noop', version: detected.version }
  }

  const chain = resolveBoardConversionChain(detected.version, policy)
  if (chain === null || chain.length === 0) {
    throw new BoardStorageError(
      'unsupported_format',
      'runtime',
      `No validated board conversion path exists from format_version ${String(detected.version)}.`,
    )
  }

  const targetVersion = chain[chain.length - 1]!.toVersion
  const affectedFiles = [...new Set(chain.flatMap((step) => step.affectedFiles))]
  const migrationId = `${String(Date.now())}-${randomUUID().slice(0, 8)}`
  const migRoot = join(dir, BOARD_MIGRATION_DIR)
  const runRel = `runs/${migrationId}`
  const runDir = join(migRoot, runRel)
  const backupRel = `${runRel}/backup`
  const stagedRel = `${runRel}/staged`
  const backupDir = join(migRoot, backupRel)
  const stagedDir = join(migRoot, stagedRel)
  const runtime = parseRuntimeVersionHeader(join(dir, 'runtime.json')).raw
  const sourceFinished = runtime?.['finished'] === true
  const sourceStageArtifactIds = readStageArtifactIdsFromPath(join(dir, 'stage.json'))

  const backupManifest: Record<string, BoardBackupFileEntry> = {}
  const workingFiles: Record<string, Buffer> = {}
  let workspaceManifests: WorkspaceManifestIndex

  try {
    mkdirSync(backupDir, { recursive: true })
    for (const fileName of BOARD_MANAGED_FILES) {
      const livePath = join(dir, fileName)
      if (existsSync(livePath)) workingFiles[fileName] = readFileSync(livePath)
    }
    for (const fileName of affectedFiles) {
      lease.assertHeld()
      faultHooks?.onBeforeBackupFile?.(fileName)
      const original = workingFiles[fileName]
      if (original === undefined) {
        backupManifest[fileName] = { existed: false }
        continue
      }
      const origHash = sha256Hex(original)
      const backupFilePath = join(backupDir, fileName)
      writeBytesAtomic(backupFilePath, original)
      if (!fileMatchesHash(backupFilePath, origHash, original.length)) {
        throw new BoardStorageError(
          'migration_failed',
          'migration',
          'Pre-migration backup verification failed.',
        )
      }
      backupManifest[fileName] = { existed: true, sha256: origHash, size: original.length }
    }
    workspaceManifests = backupWorkspaceManifests(dir, backupDir, runtime)
    writeJsonAtomic(join(backupDir, 'manifest.json'), {
      schemaVersion: 1,
      migrationId,
      fromVersion: detected.version,
      toVersion: targetVersion,
      createdAt: nowIso(),
      files: { ...backupManifest, ...workspaceManifests },
    })
    faultHooks?.onAfterBackupVerified?.()
  } catch (error) {
    recordFailedBoardRun(runDir, migrationId, error)
    if (isBoardStorageError(error)) throw error
    throw new BoardStorageError('migration_failed', 'migration', 'Board migration backup failed.')
  }

  let stagedManifest: Readonly<Record<string, BoardStagedFileEntry>>
  try {
    stagedManifest = stageConversionChain({
      dir,
      swarmId,
      migrationId,
      fromVersion: detected.version,
      targetVersion,
      chain,
      affectedFiles,
      workingFiles,
      stagedDir,
      policy,
      sourceStageArtifactIds,
    })
  } catch (error) {
    recordFailedBoardRun(runDir, migrationId, error)
    if (isBoardStorageError(error)) throw error
    throw new BoardStorageError(
      'migration_failed',
      'migration',
      'Staged board target failed validation.',
    )
  }

  const journal: BoardMigrationJournal = {
    schemaVersion: 1,
    migrationId,
    swarmId,
    fromVersion: detected.version,
    toVersion: targetVersion,
    steps: chain.map((step) => ({ from: step.fromVersion, to: step.toVersion })),
    sourceFinished,
    state: 'replacing',
    startedAt: nowIso(),
    backupDir: backupRel,
    stagedDir: stagedRel,
    affectedFiles,
    backupManifest,
    workspaceManifests,
    stagedManifest,
    sourceStageArtifactIds,
  }

  lease.assertHeld()
  verifyWorkspaceManifests(dir, workspaceManifests)
  if (!verifyManifestFiles(dir, affectedFiles, backupManifest)) {
    throw new BoardStorageError('migration_failed', 'migration', 'Board changed during migration.')
  }
  writeJsonAtomic(boardMigrationJournalPath(dir), journal)
  faultHooks?.onAfterWriteJournal?.(journal)

  applyBoardFileReplacements({
    dir,
    lease,
    journal,
    ...(faultHooks !== undefined ? { faultHooks } : {}),
  })

  faultHooks?.onBeforeRevalidate?.()
  try {
    validateBoardTargetSet({
      liveDir: dir,
      resolveFile: resolveLiveBoardFile(dir),
      expectedVersion: targetVersion,
      swarmId,
      policy,
      sourceStageArtifactIds,
    })
  } catch (error) {
    restoreBoardFromJournalBackup({
      dir,
      lease,
      journal,
      swarmId,
      policy,
      ...(onInvalidated !== undefined ? { onInvalidated } : {}),
      reason: 'Post-replacement revalidation failed; restored pre-migration board.',
    })
    recordFailedBoardRun(runDir, migrationId, error)
    if (isBoardStorageError(error)) throw error
    throw new BoardStorageError(
      'migration_failed',
      'migration',
      'Post-migration revalidation failed.',
    )
  }

  finalizeBoardMigration({
    dir,
    lease,
    journal,
    ...(onInvalidated !== undefined ? { onInvalidated } : {}),
    ...(faultHooks !== undefined ? { faultHooks } : {}),
  })

  return {
    status: 'migrated',
    migrationId,
    fromVersion: detected.version,
    toVersion: targetVersion,
  }
}
