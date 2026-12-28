export type BoardDiagnosticCode =
  | 'corrupt_json'
  | 'invalid_schema'
  | 'missing_required_file'
  | 'unreadable_file'
  | 'corrupt_extension'
  | 'unsupported_format'
  | 'migration_incomplete'
  | 'migration_failed'
  | 'board_locked'
  | 'incomplete_history'
  | 'channel_history_uncertain'
  | 'request_conflict'

export type BoardDiagnosticFileCategory =
  | 'members'
  | 'runtime'
  | 'board'
  | 'extensions'
  | 'lock'
  | 'seq_floor'
  | 'events'
  | 'tasks'
  | 'migration'

export interface BoardDiagnostic {
  readonly code: BoardDiagnosticCode
  readonly file: BoardDiagnosticFileCategory
  readonly hint: string
}

const DEFAULT_HINTS: Readonly<Record<BoardDiagnosticCode, string>> = {
  corrupt_json: 'Restore board backup before writing.',
  invalid_schema: 'Repair board file structure from backup.',
  missing_required_file: 'Restore missing metadata file from backup.',
  unreadable_file: 'Check directory permissions and disk health.',
  corrupt_extension: 'Restore runtime identity metadata before resuming.',
  unsupported_format: 'Update SwarmBeat to a release that supports this board format.',
  migration_incomplete: 'Reopen the board with write access to finish or restore the migration.',
  migration_failed: 'Inspect preserved migration recovery material before retrying.',
  board_locked: 'Close other writer or open read-only.',
  incomplete_history: 'Board log has corrupt or out-of-order entries.',
  channel_history_uncertain: 'Channel history uncertain; channel writes paused.',
  request_conflict: 'request_id already used with different content.',
}

export function buildBoardDiagnostic(
  code: BoardDiagnosticCode,
  file: BoardDiagnosticFileCategory,
  hint: string = DEFAULT_HINTS[code],
): BoardDiagnostic {
  return { code, file, hint }
}

export class BoardStorageError extends Error {
  readonly diagnostic: BoardDiagnostic

  constructor(
    code: BoardDiagnosticCode,
    file: BoardDiagnosticFileCategory,
    summary?: string,
    hint?: string,
  ) {
    const diagnostic = buildBoardDiagnostic(code, file, hint)
    super(summary ?? `Swarm board ${file} error (${code}): ${diagnostic.hint}`)
    this.name = 'BoardStorageError'
    this.diagnostic = diagnostic
  }
}

export function isBoardStorageError(error: unknown): error is BoardStorageError {
  return error instanceof BoardStorageError
}

export type SqliteDiagnosticCode =
  | 'unsupported_schema_version'
  | 'corrupt_schema'
  | 'migration_required'
  | 'migration_failed'
  | 'backup_failed'
  | 'unreadable_store'

export interface SqliteDiagnostic {
  readonly code: SqliteDiagnosticCode
  readonly component: string
  readonly version?: number
}

export class SqliteStorageError extends Error {
  readonly diagnostic: SqliteDiagnostic

  constructor(code: SqliteDiagnosticCode, component: string, summary: string, version?: number) {
    super(summary)
    this.name = 'SqliteStorageError'
    this.diagnostic = {
      code,
      component,
      ...(version !== undefined ? { version } : {}),
    }
  }
}

export function isSqliteStorageError(error: unknown): error is SqliteStorageError {
  return error instanceof SqliteStorageError
}
