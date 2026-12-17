import type { SwarmProjectionSnapshot } from '@shared'
import {
  createStaticBoardSyncState,
  type BoardOverviewState,
  type BoardSyncState,
} from '@client/sync'
import type { SwarmScenarioFixture } from '@fixtures/swarm-scenarios'
import type { PlaygroundOverviewPresetMode, PlaygroundSyncPresetMode } from './preferences.ts'

const PREVIEW_WAITING_ELAPSED_MS = 12_000

export const PREVIEW_TURN_PROCESS_NODE = {
  data: { turn: 2 },
  location: {
    kind: 'turn' as const,
    turn: {
      status: 'closed' as const,
      start: { time: 1_700_000_000_000 },
      end: {
        time: 1_700_000_046_000,
        data: { reason: { kind: 'end_turn' as const } },
      },
    },
  },
}

export function createPreviewWaitingSince(): number {
  return Date.now() - PREVIEW_WAITING_ELAPSED_MS
}

export function buildFixtureWakePayload(snapshot: SwarmProjectionSnapshot): string {
  const latestPost = snapshot.latest_post
  const seqLabel = String(latestPost?.seq ?? 1)
  const agent = latestPost?.agent ?? 'coordinator'
  const preview = latestPost?.preview ?? snapshot.title
  return [
    `[board] 1 message from ${agent} (#${seqLabel})`,
    '(wake mode: mentions)',
    `trigger: #${seqLabel}`,
    'You still get every message since your cursor; nothing is lost.',
    '',
    `**#${seqLabel} @${agent}**: ${preview}`,
    '',
    'Cursor: you have read up to #0. Use read_board{since:0} to page, then swarm_wait{since:<last seq you read>} when you are done.',
  ].join('\n')
}

export function createWaitingPreviewSnapshot(
  snapshot: SwarmProjectionSnapshot,
): SwarmProjectionSnapshot {
  let assignedWorkingWorker = false
  const members = snapshot.members.map((member) => {
    if (member.role === 'coordinator') {
      return { ...member, state: 'waiting' as const, status: 'waiting' as const }
    }
    if (!assignedWorkingWorker && !member.killed && member.state !== 'stopped') {
      assignedWorkingWorker = true
      return { ...member, state: 'working' as const, status: 'working' as const }
    }
    return member
  })
  return { ...snapshot, finished: false, members }
}

export function isSyncPresetMode(value: string): value is PlaygroundSyncPresetMode {
  return (
    value === 'ready' ||
    value === 'loading' ||
    value === 'error' ||
    value === 'reconnecting' ||
    value === 'degraded'
  )
}

export function isOverviewPresetMode(value: string): value is PlaygroundOverviewPresetMode {
  return value === 'live' || value === 'stale' || value === 'empty' || value === 'error'
}

export function buildPreviewOverviewState(
  fixture: SwarmScenarioFixture,
  overviewMode: PlaygroundOverviewPresetMode,
  sampleError: string,
): BoardOverviewState {
  if (overviewMode === 'empty') return { status: 'empty' }
  if (overviewMode === 'error') return { status: 'error', error: sampleError }
  const overviewView =
    overviewMode === 'live'
      ? fixture.overview
      : fixture.overview !== null
        ? { ...fixture.overview, as_of_seq: Math.max(0, fixture.snapshot.head - 2) }
        : null
  return overviewView !== null ? { status: 'ready', view: overviewView } : { status: 'empty' }
}

export function buildPreviewSyncState(
  fixture: SwarmScenarioFixture,
  overviewState: BoardOverviewState,
  syncMode: PlaygroundSyncPresetMode,
): BoardSyncState {
  if (syncMode === 'loading') {
    return {
      status: 'loading',
      swarmId: fixture.snapshot.swarmId,
      stream: { status: 'connecting', degraded: false, malformedFrameCount: 0 },
    }
  }
  if (syncMode === 'error') {
    return {
      status: 'error',
      swarmId: fixture.snapshot.swarmId,
      error: {
        kind: 'http',
        endpoint: 'snapshot',
        status: 503,
        message: 'HTTP 503 Service Unavailable',
      },
      stream: { status: 'idle', degraded: false, malformedFrameCount: 0 },
    }
  }
  return createStaticBoardSyncState({
    snapshot: fixture.snapshot,
    messages: fixture.messages,
    graph: fixture.graph,
    overview: overviewState,
    stream:
      syncMode === 'reconnecting'
        ? { status: 'reconnecting', degraded: false, malformedFrameCount: 0 }
        : syncMode === 'degraded'
          ? {
              status: 'live',
              degraded: true,
              malformedFrameCount: 1,
              lastMalformedReason: 'Malformed SSE frame',
            }
          : { status: 'live', degraded: false, malformedFrameCount: 0 },
  })
}
