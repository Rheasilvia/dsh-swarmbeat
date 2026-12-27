import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NativeMembersFile, RuntimeStateFile } from '@shared'
import { BoardStorageError } from '../core/diagnostics.ts'
import { isPlainObject, resolveVersionStepChain } from '../core/files.ts'

export const BOARD_MANAGED_FILES = [
  'members.json',
  'runtime.json',
  'board.jsonl',
  'seq-floor.json',
  'events.jsonl',
  'receipts.jsonl',
  'tasks.json',
  'stage.json',
  'swarm_view/view.json',
] as const

export type BoardManagedFileName = (typeof BOARD_MANAGED_FILES)[number]

export const BOARD_MANAGED_FILE_SET: ReadonlySet<string> = new Set(BOARD_MANAGED_FILES)

export const BOARD_MIGRATION_DIR = '.migration'
export const BOARD_MIGRATION_JOURNAL_REL = '.migration/journal.json'
export const BOARD_MIGRATION_LATEST_BACKUP_REL = '.migration/latest-backup.json'
export const DEFAULT_BOARD_FORMAT_VERSIONS = [1, 2] as const

const BOARD_INDICATOR_FILES = [
  'members.json',
  'runtime.json',
  'board.jsonl',
  'tasks.json',
  'events.jsonl',
  'receipts.jsonl',
  'seq-floor.json',
] as const

export interface BoardMetadataLoadInput {
  readonly dir: string
  readonly membersFile: string
  readonly runtimeFile: string
  readonly swarmId: string
  readonly defaultCreatedAt: string
}

export interface BoardMetadataReadResult {
  readonly roster: NativeMembersFile
  readonly runtime: RuntimeStateFile
  readonly existed: boolean
  readonly legacyVerifierNames: ReadonlySet<string>
}

export interface BoardFormatReader {
  readonly version: number
  readonly readMetadata: (input: BoardMetadataLoadInput) => BoardMetadataReadResult
}

export interface BoardConversionContext {
  readonly dir: string
  readonly swarmId: string
  readonly fromVersion: number
  readonly toVersion: number
  readonly files: Readonly<Record<string, Buffer>>
}

export interface BoardFormatConverter {
  readonly fromVersion: number
  readonly toVersion: number
  readonly affectedFiles: readonly BoardManagedFileName[]
  readonly convert: (ctx: BoardConversionContext) => Readonly<Record<string, Buffer | null>>
}

export interface BoardFormatPolicy {
  readonly readableVersions: ReadonlySet<number>
  readonly compatibleVersions: ReadonlySet<number>
  readonly readers: ReadonlyMap<number, BoardFormatReader>
  readonly converters: readonly BoardFormatConverter[]
}

export interface BoardFormatDetectionResult {
  readonly existed: boolean
  readonly version: number
  readonly explicitVersion: boolean
  readonly compatible: boolean
  readonly hasRuntime: boolean
}

export interface BoardBackupFileEntry {
  readonly existed: boolean
  readonly sha256?: string
  readonly size?: number
}

export interface BoardStagedFileEntry {
  readonly action: 'write' | 'delete'
  readonly sha256?: string
  readonly size?: number
}

export interface BoardMigrationJournal {
  readonly schemaVersion: 1
  readonly migrationId: string
  readonly swarmId: string
  readonly fromVersion: number
  readonly toVersion: number
  readonly steps: readonly { readonly from: number; readonly to: number }[]
  readonly sourceFinished: boolean
  readonly state: 'replacing' | 'restoring' | 'failed'
  readonly startedAt: string
  readonly backupDir: string
  readonly stagedDir: string
  readonly affectedFiles: readonly BoardManagedFileName[]
  readonly backupManifest: Readonly<Record<string, BoardBackupFileEntry>>
  readonly stagedManifest: Readonly<Record<string, BoardStagedFileEntry>>
  readonly sourceStageArtifactIds?: readonly string[]
  readonly error?: string
}

export const DEFAULT_BOARD_FORMAT_POLICY: BoardFormatPolicy = {
  readableVersions: new Set<number>(DEFAULT_BOARD_FORMAT_VERSIONS),
  compatibleVersions: new Set<number>(DEFAULT_BOARD_FORMAT_VERSIONS),
  readers: new Map<number, BoardFormatReader>(),
  converters: [],
}

export function boardMigrationJournalPath(dir: string): string {
  return join(dir, BOARD_MIGRATION_DIR, 'journal.json')
}

export function hasBoardMigrationJournal(dir: string): boolean {
  return existsSync(boardMigrationJournalPath(dir))
}

function isValidJournalFileEntry(value: unknown): value is BoardBackupFileEntry {
  if (!isPlainObject(value) || typeof value['existed'] !== 'boolean') return false
  if (!value['existed']) return true
  return (
    typeof value['sha256'] === 'string' &&
    /^[0-9a-f]{64}$/u.test(value['sha256']) &&
    typeof value['size'] === 'number' &&
    Number.isSafeInteger(value['size']) &&
    value['size'] >= 0
  )
}

function isValidStagedFileEntry(value: unknown): value is BoardStagedFileEntry {
  if (!isPlainObject(value)) return false
  if (value['action'] === 'delete') return true
  if (value['action'] !== 'write') return false
  return (
    typeof value['sha256'] === 'string' &&
    /^[0-9a-f]{64}$/u.test(value['sha256']) &&
    typeof value['size'] === 'number' &&
    Number.isSafeInteger(value['size']) &&
    value['size'] >= 0
  )
}

export function inspectInterruptedBoardMigration(dir: string): {
  readonly present: boolean
  readonly journal: BoardMigrationJournal | null
} {
  const journalPath = boardMigrationJournalPath(dir)
  if (!existsSync(journalPath)) return { present: false, journal: null }
  try {
    const parsed: unknown = JSON.parse(readFileSync(journalPath, 'utf8'))
    if (!isPlainObject(parsed) || parsed['schemaVersion'] !== 1) {
      return { present: true, journal: null }
    }
    const state = parsed['state']
    if (state !== 'replacing' && state !== 'restoring' && state !== 'failed') {
      return { present: true, journal: null }
    }
    const affectedFiles = parsed['affectedFiles']
    const backupManifest = parsed['backupManifest']
    const stagedManifest = parsed['stagedManifest']
    if (
      typeof parsed['migrationId'] !== 'string' ||
      parsed['migrationId'].length === 0 ||
      typeof parsed['swarmId'] !== 'string' ||
      parsed['swarmId'].length === 0 ||
      typeof parsed['fromVersion'] !== 'number' ||
      !Number.isSafeInteger(parsed['fromVersion']) ||
      parsed['fromVersion'] < 0 ||
      typeof parsed['toVersion'] !== 'number' ||
      !Number.isSafeInteger(parsed['toVersion']) ||
      parsed['toVersion'] < 1 ||
      typeof parsed['sourceFinished'] !== 'boolean' ||
      typeof parsed['backupDir'] !== 'string' ||
      typeof parsed['stagedDir'] !== 'string' ||
      !Array.isArray(affectedFiles) ||
      !affectedFiles.every((f) => typeof f === 'string' && BOARD_MANAGED_FILE_SET.has(f)) ||
      !isPlainObject(backupManifest) ||
      !isPlainObject(stagedManifest) ||
      !Object.values(backupManifest).every(isValidJournalFileEntry) ||
      !Object.values(stagedManifest).every(isValidStagedFileEntry)
    ) {
      return { present: true, journal: null }
    }
    return { present: true, journal: parsed as unknown as BoardMigrationJournal }
  } catch {
    return { present: true, journal: null }
  }
}

export function parseRuntimeVersionHeader(runtimePath: string): {
  readonly found: boolean
  readonly version: number
  readonly explicitVersion: boolean
  readonly raw: Record<string, unknown> | null
} {
  if (!existsSync(runtimePath)) {
    return { found: false, version: 1, explicitVersion: false, raw: null }
  }
  let rawText: string
  try {
    rawText = readFileSync(runtimePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { found: false, version: 1, explicitVersion: false, raw: null }
    }
    throw new BoardStorageError('unreadable_file', 'runtime')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new BoardStorageError('corrupt_json', 'runtime')
  }
  if (!isPlainObject(parsed)) {
    throw new BoardStorageError('invalid_schema', 'runtime')
  }
  const rawVersion = parsed['format_version']
  if (rawVersion === undefined) {
    return { found: true, version: 1, explicitVersion: false, raw: parsed }
  }
  if (typeof rawVersion !== 'number' || !Number.isSafeInteger(rawVersion) || rawVersion < 0) {
    throw new BoardStorageError(
      'invalid_schema',
      'runtime',
      'Swarm board runtime metadata has an invalid format_version.',
    )
  }
  return { found: true, version: rawVersion, explicitVersion: true, raw: parsed }
}

export function detectBoardFormat(
  dir: string,
  policy: BoardFormatPolicy = DEFAULT_BOARD_FORMAT_POLICY,
  options: { readonly allowInterruptedJournal?: boolean } = {},
): BoardFormatDetectionResult {
  if (options.allowInterruptedJournal !== true && hasBoardMigrationJournal(dir)) {
    throw new BoardStorageError(
      'migration_incomplete',
      'migration',
      'Swarm board has an unfinished migration; read-only access is blocked until a writable mount recovers it.',
    )
  }

  const runtimeHeader = parseRuntimeVersionHeader(join(dir, 'runtime.json'))
  if (runtimeHeader.found) {
    if (!policy.readableVersions.has(runtimeHeader.version)) {
      throw new BoardStorageError(
        'unsupported_format',
        'runtime',
        `Swarm board format_version ${String(runtimeHeader.version)} is not supported by this SwarmBeat release.`,
      )
    }
    return {
      existed: true,
      version: runtimeHeader.version,
      explicitVersion: runtimeHeader.explicitVersion,
      compatible: policy.compatibleVersions.has(runtimeHeader.version),
      hasRuntime: true,
    }
  }

  const existed = BOARD_INDICATOR_FILES.some((name) => existsSync(join(dir, name)))
  if (existed && !policy.readableVersions.has(1)) {
    throw new BoardStorageError(
      'unsupported_format',
      'runtime',
      'Swarm board format_version 1 is not supported by this SwarmBeat release.',
    )
  }
  return {
    existed,
    version: 1,
    explicitVersion: false,
    compatible: !existed || policy.compatibleVersions.has(1),
    hasRuntime: false,
  }
}

export function resolveBoardConversionChain(
  fromVersion: number,
  policy: BoardFormatPolicy,
): readonly BoardFormatConverter[] | null {
  return resolveVersionStepChain(
    fromVersion,
    (v) => policy.compatibleVersions.has(v),
    policy.converters,
    (step) =>
      step.affectedFiles.length > 0 &&
      step.affectedFiles.every((f) => BOARD_MANAGED_FILE_SET.has(f)),
  )
}
