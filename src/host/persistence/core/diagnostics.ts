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
  corrupt_json: 'Restore board backup before writing.',
  invalid_schema: 'Repair board file structure from backup.',
  missing_required_file: 'Restore missing metadata file from backup.',
  unreadable_file: 'Check directory permissions and disk health.',
  corrupt_extension: 'Restore v2 runtime metadata before resuming.',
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
