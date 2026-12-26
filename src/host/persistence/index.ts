export {
  loadValidatedBoardMetadata,
  validateMembersFileShape,
  validateRuntimeFileShape,
} from './board/metadata.ts'
export {
  isControlRecord,
  parseBoardLogFile,
  postsFromMessages,
  type BoardLogCorruptReason,
  type BoardLogCorruptSegment,
  type ParsedBoardLog,
} from './board/parser.ts'
export { BoardLog, lastPostOfMember, type BoardLogDiagnostics } from './board/log.ts'
export {
  hasPersistedBoardData,
  inspectPersistedSwarmMemberBySession,
  inspectPersistedSwarmStatus,
  readBoardFilesStamp,
  readPersistedSwarmStatus,
  type PersistedSwarmMemberLookup,
  type PersistedSwarmStatus,
  type PersistedSwarmStatusReport,
} from './board/reader.ts'
export {
  BoardEventsLog,
  EVENTS_CHECKPOINT_INTERVAL,
  type AppendBoardEventInput,
  type BoardEventsPage,
} from './board/events.ts'
export {
  createSessionExecutorRepository,
  EMPTY_EXECUTOR_CONFIG,
  type PersistedSessionExecutorRecord,
  type SaveSessionExecutorCasInput,
  type SessionExecutorRepository,
} from './sqlite/executor.ts'
export {
  BoardStorageError,
  buildBoardDiagnostic,
  isBoardStorageError,
  type BoardDiagnostic,
  type BoardDiagnosticCode,
  type BoardDiagnosticFileCategory,
} from './core/diagnostics.ts'
export {
  appendJsonLine,
  byteLength,
  copyDefined,
  ensureDir,
  fileEndsWithNewline,
  fitMessages,
  fitMessagesNewest,
  isPlainObject,
  nowIso,
  readJson,
  readJsonLines,
  readJsonStrict,
  type FitMessagesResult,
  type StrictJsonReadResult,
} from './core/file-io.ts'
export {
  createHostIo,
  HostIoService,
  resolveHostIo,
  runSqliteTx,
  type HostIo,
  type SqliteWriteOptions,
} from './sqlite/io.ts'
export {
  BoardWriterLease,
  readSeqFloorState,
  writeSeqFloorState,
  type SeqFloorState,
} from './board/lock.ts'
