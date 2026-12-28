import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { BoardRecord, NativeMembersFile, RuntimeStateFile } from '@shared'
import { BoardStorageError } from '../core/diagnostics.ts'
import { isMigrationId, isPlainObject, resolveVersionStepChain } from '../core/files.ts'
import { WORKSPACE_MANIFEST_PATTERN, type WorkspaceManifestIndex } from './manifests.ts'
import { DEFAULT_BOARD_FORMAT_READERS } from './metadata.ts'
import { upgradeBoardDelivery } from './upgrade.ts'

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
export const DEFAULT_BOARD_FORMAT_VERSIONS = [1, 2, 3] as const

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
  readonly records?: readonly BoardRecord[]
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
  readonly workspaceManifests?: WorkspaceManifestIndex
  readonly sourceStageArtifactIds?: readonly string[]
  readonly error?: string
}

export const DEFAULT_BOARD_FORMAT_POLICY: BoardFormatPolicy = {
  readableVersions: new Set<number>(DEFAULT_BOARD_FORMAT_VERSIONS),
  compatibleVersions: new Set([3]),
  readers: new Map(DEFAULT_BOARD_FORMAT_READERS.map((reader) => [reader.version, reader])),
  converters: [1, 2].map((fromVersion) => ({
    fromVersion,
    toVersion: 3,
    affectedFiles: BOARD_MANAGED_FILES,
    convert: upgradeBoardDelivery,
  })),
}

export function boardMigrationJournalPath(dir: string): string {
  return join(dir, BOARD_MIGRATION_DIR, 'journal.json')
}

export function hasBoardMigrationJournal(dir: string): boolean {
  return existsSync(boardMigrationJournalPath(dir))
}

const SHA256_HEX_SCHEMA = z.string().regex(/^[0-9a-f]{64}$/u)
const NON_NEGATIVE_INT_SCHEMA = z.number().int().min(0)

const BoardBackupFileEntrySchema = z.discriminatedUnion('existed', [
  z.object({ existed: z.literal(false) }),
  z.object({
    existed: z.literal(true),
    sha256: SHA256_HEX_SCHEMA,
    size: NON_NEGATIVE_INT_SCHEMA,
  }),
])

const BoardStagedFileEntrySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('delete') }),
  z.object({
    action: z.literal('write'),
    sha256: SHA256_HEX_SCHEMA,
    size: NON_NEGATIVE_INT_SCHEMA,
  }),
])

const BoardMigrationJournalSchema = z.object({
  schemaVersion: z.literal(1),
  migrationId: z.string().refine(isMigrationId),
  swarmId: z.string().min(1),
  fromVersion: NON_NEGATIVE_INT_SCHEMA,
  toVersion: z.number().int().min(1),
  steps: z.array(
    z.object({
      from: NON_NEGATIVE_INT_SCHEMA,
      to: z.number().int().min(1),
    }),
  ),
  sourceFinished: z.boolean(),
  state: z.enum(['replacing', 'restoring', 'failed']),
  startedAt: z.string().min(1),
  backupDir: z.string().min(1),
  stagedDir: z.string().min(1),
  affectedFiles: z.array(z.enum(BOARD_MANAGED_FILES)).min(1),
  backupManifest: z.record(z.string(), BoardBackupFileEntrySchema),
  stagedManifest: z.record(z.string(), BoardStagedFileEntrySchema),
  workspaceManifests: z
    .record(
      z.string().regex(WORKSPACE_MANIFEST_PATTERN),
      z.object({
        existed: z.literal(true),
        sha256: SHA256_HEX_SCHEMA,
        size: NON_NEGATIVE_INT_SCHEMA,
      }),
    )
    .optional(),
  sourceStageArtifactIds: z.array(z.string()).optional(),
  error: z.string().optional(),
})

export function inspectInterruptedBoardMigration(dir: string): {
  readonly present: boolean
  readonly journal: BoardMigrationJournal | null
} {
  const journalPath = boardMigrationJournalPath(dir)
  if (!existsSync(journalPath)) return { present: false, journal: null }
  try {
    const parsed = BoardMigrationJournalSchema.safeParse(
      JSON.parse(readFileSync(journalPath, 'utf8')),
    )
    if (!parsed.success) return { present: true, journal: null }
    const data = parsed.data
    const files = new Set(data.affectedFiles)
    const run = `runs/${data.migrationId}`
    if (
      data.backupDir !== `${run}/backup` ||
      data.stagedDir !== `${run}/staged` ||
      files.size !== data.affectedFiles.length ||
      (data.toVersion === 3 && data.workspaceManifests === undefined) ||
      [data.backupManifest, data.stagedManifest].some(
        (manifest) =>
          Object.keys(manifest).length !== files.size ||
          data.affectedFiles.some((name) => !Object.hasOwn(manifest, name)),
      )
    )
      return { present: true, journal: null }
    const journal: BoardMigrationJournal = {
      schemaVersion: data.schemaVersion,
      migrationId: data.migrationId,
      swarmId: data.swarmId,
      fromVersion: data.fromVersion,
      toVersion: data.toVersion,
      steps: data.steps,
      sourceFinished: data.sourceFinished,
      state: data.state,
      startedAt: data.startedAt,
      backupDir: data.backupDir,
      stagedDir: data.stagedDir,
      affectedFiles: data.affectedFiles,
      backupManifest: data.backupManifest,
      stagedManifest: data.stagedManifest,
      ...(data.workspaceManifests ? { workspaceManifests: data.workspaceManifests } : {}),
      ...(data.sourceStageArtifactIds !== undefined
        ? { sourceStageArtifactIds: data.sourceStageArtifactIds }
        : {}),
      ...(data.error !== undefined ? { error: data.error } : {}),
    }
    return { present: true, journal }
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
