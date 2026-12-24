export type BoardDiagnosticCode =
  | 'corrupt_json'
  | 'invalid_schema'
  | 'missing_required_file'
  | 'unreadable_file'
  | 'corrupt_extension'
  | 'board_locked'
  | 'incomplete_history'
  | 'channel_history_uncertain'
  | 'request_conflict'

export type BoardDiagnosticFileCategory =
  'members' | 'runtime' | 'board' | 'extensions' | 'lock' | 'seq_floor' | 'events' | 'tasks'

export interface BoardDiagnostic {
  readonly code: BoardDiagnosticCode
  readonly file: BoardDiagnosticFileCategory
  readonly hint: string
}

const DEFAULT_HINTS: Readonly<Record<BoardDiagnosticCode, string>> = {
  corrupt_json:
    'Restore a valid backup copy of this board directory before reopening it for writes.',
  invalid_schema:
    'Inspect and repair the file structure from a backup copy before reopening this board.',
  missing_required_file:
    'Restore the missing board metadata file from a consistent backup before mutating this board.',
  unreadable_file: 'Check directory permissions and disk health before retrying.',
  corrupt_extension:
    'Restore the version-2 runtime extension metadata before resuming affected members.',
  board_locked:
    'Close the other active writable instance holding this board, or open it read-only.',
  incomplete_history:
    'Earlier board log records contain corrupt or out-of-order entries; inspect the preserved log before relying on historical routing.',
  channel_history_uncertain:
    'Channel control history may be incomplete due to corrupt log entries; channel routing and mutations are conservatively paused.',
  request_conflict:
    'This request_id was already committed with different content; retry with a new request_id.',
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
