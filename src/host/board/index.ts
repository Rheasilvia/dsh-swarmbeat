import {
  BoardEventsLog,
  BoardStorageError,
  buildBoardDiagnostic,
  EVENTS_CHECKPOINT_INTERVAL,
  inspectPersistedSwarmMemberBySession,
  inspectPersistedSwarmStatus,
  isBoardStorageError,
  readPersistedSwarmStatus,
  type BoardDiagnostic,
  type BoardDiagnosticCode,
  type BoardDiagnosticFileCategory,
  type BoardEventsPage,
  type BoardLogCorruptReason,
  type BoardLogCorruptSegment,
  type BoardLogDiagnostics,
  type PersistedSwarmMemberLookup,
  type PersistedSwarmStatus,
  type PersistedSwarmStatusReport,
} from '@host/persistence'
import { Board } from './board.ts'
import { BoardTaskStore } from './tasks/store.ts'
import type { UpsertStageArtifactInput, UpsertStageArtifactResult } from './stage/store.ts'
import {
  RateLimiter,
  type BoardRateLimiter,
  type RateLimitDecision,
  type RateLimiterOptions,
} from './messaging/limiter.ts'
import type { MountRecoveryReport } from './roster/recovery.ts'
import {
  formatMonitorStatusMarkdown,
  formatSwarmStatusMarkdown,
  type StatusMemberRow,
  type StatusRenderOptions,
  type SwarmStatusRenderInput,
} from './status.ts'
import type {
  AddMemberInput,
  AppendPostInput,
  AppendPostResult,
  BoardOptions,
  BoardSnapshot,
  MemberMetadataPatch,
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
export { resolveStageOrigin, stageWorkspaceOrigin, type StageOrigin } from './stage/origin.ts'
export { buildWorkerMentionCardsContext, type WorkerMentionCardsContext } from './worker-card.ts'
