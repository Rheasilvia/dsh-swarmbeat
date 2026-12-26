export {
  loadValidatedBoardMetadata,
  validateMembersFileShape,
  validateRuntimeFileShape,
} from './codecs/board-metadata.ts'
export {
  isControlRecord,
  parseBoardLogFile,
  postsFromMessages,
  type BoardLogCorruptReason,
  type BoardLogCorruptSegment,
  type ParsedBoardLog,
} from './codecs/log-parser.ts'
export { BoardLog, lastPostOfMember, type BoardLogDiagnostics } from './repositories/board-log.ts'
export {
  hasPersistedBoardData,
  inspectPersistedSwarmMemberBySession,
  inspectPersistedSwarmStatus,
  readBoardFilesStamp,
  readPersistedSwarmStatus,
  type PersistedSwarmMemberLookup,
  type PersistedSwarmStatus,
  type PersistedSwarmStatusReport,
} from './repositories/board-reader.ts'
export {
  BoardEventsLog,
  EVENTS_CHECKPOINT_INTERVAL,
  type AppendBoardEventInput,
  type BoardEventsPage,
} from './repositories/events-log.ts'
export {
  createSessionExecutorRepository,
  EMPTY_EXECUTOR_CONFIG,
  type PersistedSessionExecutorRecord,
  type SaveSessionExecutorCasInput,
  type SessionExecutorRepository,
} from './repositories/session-executor.ts'
export {
  BoardStorageError,
  buildBoardDiagnostic,
  isBoardStorageError,
  type BoardDiagnostic,
  type BoardDiagnosticCode,
  type BoardDiagnosticFileCategory,
} from './runtime/diagnostics.ts'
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
} from './runtime/file-io.ts'
export {
  createHostIo,
  HostIoService,
  resolveHostIo,
  runSqliteTx,
  type HostIo,
  type SqliteWriteOptions,
} from './runtime/io.ts'
export {
  BoardWriterLease,
  readSeqFloorState,
  writeSeqFloorState,
  type SeqFloorState,
} from './runtime/writer-lock.ts'
