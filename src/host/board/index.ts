import { Board } from './board.ts'
import {
  BoardEventsLog,
  EVENTS_CHECKPOINT_INTERVAL,
  type BoardEventsPage,
} from './storage/events-log.ts'
import { BoardTaskStore } from './tasks/store.ts'
import {
  BoardStorageError,
  buildBoardDiagnostic,
  isBoardStorageError,
  type BoardDiagnostic,
  type BoardDiagnosticCode,
  type BoardDiagnosticFileCategory,
} from './diagnostics.ts'
import type { BoardLogDiagnostics } from './storage/log.ts'
import type { BoardLogCorruptReason, BoardLogCorruptSegment } from './storage/log-parser.ts'
import type { UpsertStageArtifactInput, UpsertStageArtifactResult } from './stage/store.ts'
import {
  RateLimiter,
  type BoardRateLimiter,
  type RateLimitDecision,
  type RateLimiterOptions,
} from './messaging/rate-limiter.ts'
import {
  inspectPersistedSwarmMemberBySession,
  inspectPersistedSwarmStatus,
  readPersistedSwarmStatus,
  type MountRecoveryReport,
  type PersistedSwarmMemberLookup,
  type PersistedSwarmStatusReport,
} from './storage/recovery.ts'
import {
  formatMonitorStatusMarkdown,
  formatSwarmStatusMarkdown,
  type StatusMemberRow,
  type StatusRenderOptions,
  type SwarmStatusRenderInput,
} from './status-format.ts'
import type {
  AddMemberInput,
  AppendPostInput,
  AppendPostResult,
  BoardOptions,
  BoardSnapshot,
  MemberMetadataPatch,
  PersistedSwarmStatus,
  ReadBoardOptions,
  ReadBoardResult,
} from './types.ts'

export {
  Board,
  BoardEventsLog,
  BoardStorageError,
  BoardTaskStore,
  buildBoardDiagnostic,
  EVENTS_CHECKPOINT_INTERVAL,
  formatMonitorStatusMarkdown,
  formatSwarmStatusMarkdown,
  inspectPersistedSwarmMemberBySession,
  inspectPersistedSwarmStatus,
  isBoardStorageError,
  RateLimiter,
  readPersistedSwarmStatus,
}
export type {
  AddMemberInput,
  AppendPostInput,
  AppendPostResult,
  BoardDiagnostic,
  BoardDiagnosticCode,
  BoardDiagnosticFileCategory,
  BoardEventsPage,
  BoardLogCorruptReason,
  BoardLogCorruptSegment,
  BoardLogDiagnostics,
  BoardOptions,
  BoardRateLimiter,
  BoardSnapshot,
  MemberMetadataPatch,
  MountRecoveryReport,
  PersistedSwarmMemberLookup,
  PersistedSwarmStatus,
  PersistedSwarmStatusReport,
  RateLimitDecision,
  RateLimiterOptions,
  ReadBoardOptions,
  ReadBoardResult,
  StatusMemberRow,
  StatusRenderOptions,
  SwarmStatusRenderInput,
  UpsertStageArtifactInput,
  UpsertStageArtifactResult,
}
