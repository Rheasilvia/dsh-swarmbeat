import type { StageArtifactView, StageSnapshot, SwarmProjectionSnapshot } from '@shared'
import {
  createStaticBoardSyncState,
  type BoardOverviewState,
  type BoardSyncState,
} from '@client/sync'
import {
  resolveMemberSessionId,
  type SessionTokenUsageEntry,
  type SessionTokenUsageSnapshot,
  type TokenUsageBuckets,
} from '@client/ui'
import type { PreviewScenarioId, SwarmScenarioFixture } from '@fixtures/swarm-scenarios'
import { resolveAtelierMockAsset } from './atelier-artwork.ts'
import { buildAtelierStageSnapshot } from './atelier-stage.ts'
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

export function buildPreviewStageSnapshot(fixture: SwarmScenarioFixture): StageSnapshot {
  if (fixture.id === 'atelier') {
    return buildAtelierStageSnapshot(fixture)
  }
  const swarmId = fixture.snapshot.swarmId
  const head = fixture.snapshot.head
  const firstSeq = fixture.messages[0]?.seq ?? 1
  const lastSeq = fixture.messages[fixture.messages.length - 1]?.seq ?? firstSeq
  const firstWorker =
    fixture.snapshot.members.find((member) => member.role === 'worker')?.name ?? 'api'
  const secondWorker =
    fixture.snapshot.members.filter((member) => member.role === 'worker')[1]?.name ?? firstWorker

  const artifacts: readonly StageArtifactView[] = [
    {
      id: `art-${fixture.id}-report`,
      dedupeKey: `share:@${firstWorker}::dist/${fixture.id}-report.html`,
      member: firstWorker,
      workspaceMode: 'share',
      target: `dist/${fixture.id}-report.html`,
      title: 'Telemetry Report',
      kind: 'html',
      revision: 1,
      seq: firstSeq,
      updatedAt: '2026-12-10T12:01:00.000Z',
      workspaceReleased: false,
    },
    {
      id: `art-${fixture.id}-canvas`,
      dedupeKey: `share:@${secondWorker}::dist/${fixture.id}-canvas.html`,
      member: secondWorker,
      workspaceMode: 'share',
      target: `dist/${fixture.id}-canvas.html`,
      title: 'Live Canvas',
      kind: 'html',
      revision: 2,
      seq: lastSeq,
      updatedAt: '2026-12-10T12:04:00.000Z',
      workspaceReleased: false,
    },
  ]

  return { swarmId, head, artifacts }
}

function buildPlaygroundHtmlPreview(title: string, accent: string, subtitle: string): string {
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    `<style>body{margin:0;padding:16px;font-family:system-ui,sans-serif;background:#111520;color:#eef2ff}h3{margin:0 0 8px;font-size:14px;color:${accent}}p{margin:0;font-size:12px;opacity:.85}</style>`,
    `</head><body><h3>${title}</h3><p>${subtitle}</p></body></html>`,
  ].join('')
}

export function createPlaygroundStageFetch(): typeof fetch {
  return (input) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const parsed = new URL(rawUrl, 'http://localhost')
    const artifactId = parsed.searchParams.get('artifactId') ?? ''
    const atelierAsset = resolveAtelierMockAsset(artifactId)
    if (atelierAsset !== null) {
      return Promise.resolve(
        new Response(atelierAsset.body, {
          status: atelierAsset.status,
          headers: { 'Content-Type': atelierAsset.contentType },
        }),
      )
    }
    const isCanvas = artifactId.endsWith('-canvas')
    const html = isCanvas
      ? buildPlaygroundHtmlPreview('Live Canvas v2', '#6ea8fe', 'Interactive stage canvas preview')
      : buildPlaygroundHtmlPreview('Telemetry Report v1', '#4ade80', 'Swarm stage summary artifact')
    return Promise.resolve(
      new Response(html, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    )
  }
}

export function buildPreviewSyncState(
  fixture: SwarmScenarioFixture,
  overviewState: BoardOverviewState,
  syncMode: PlaygroundSyncPresetMode,
  stageSnapshot: StageSnapshot = buildPreviewStageSnapshot(fixture),
  tabRequest?: {
    readonly tab: 'board' | 'members' | 'graph' | 'overview' | 'stage'
    readonly nonce: number
    readonly artifactId?: string
  },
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
    stage: stageSnapshot,
    ...(tabRequest !== undefined ? { tabRequest } : {}),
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

function makeBuckets(
  uncachedInputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  outputTokens: number,
): TokenUsageBuckets {
  return {
    uncachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
  }
}

const PREVIEW_USAGE_BY_SCENARIO: Readonly<
  Record<PreviewScenarioId, Readonly<Record<string, SessionTokenUsageEntry>>>
> = {
  default: {
    'conv-coord-1': { status: 'ready', usage: makeBuckets(3_600, 18_400, 2_000, 1_800) },
    'sess-api-1': { status: 'ready', usage: makeBuckets(4_200, 24_800, 1_000, 3_200) },
    'sess-web-1': { status: 'ready', usage: makeBuckets(40, 99_960, 0, 12_000) },
    'sess-verifier-1': { status: 'cached', usage: makeBuckets(2_400, 11_600, 1_000, 1_400) },
    'sess-narrator-1': { status: 'cached', usage: makeBuckets(1_800, 6_200, 400, 900) },
  },
  fork: {
    'conv-coord-fork': { status: 'ready', usage: makeBuckets(1_200, 4_800, 0, 600) },
    'sess-seed-1': { status: 'ready', usage: makeBuckets(1_800, 7_200, 600, 1_100) },
    'sess-forkling-1': { status: 'cached', usage: makeBuckets(900, 14_100, 0, 1_200) },
    'sess-cold-1': { status: 'ready', usage: makeBuckets(0, 0, 0, 0) },
  },
  quota: {
    'conv-coord-quota': { status: 'ready', usage: makeBuckets(1_400, 6_600, 0, 800) },
    'sess-worker-a': { status: 'migration-required' },
  },
  stall: {
    'conv-coord-stall': { status: 'ready', usage: makeBuckets(1_500, 8_500, 0, 900) },
    'sess-stuck-1': { status: 'cached', usage: makeBuckets(2_800, 14_200, 1_000, 1_600) },
    'sess-monitor-1': { status: 'ready', usage: makeBuckets(600, 2_400, 0, 300) },
  },
  atelier: {
    'conv-coord-atelier': { status: 'ready', usage: makeBuckets(2_400, 16_200, 1_200, 1_400) },
    'sess-finisher-atelier': { status: 'ready', usage: makeBuckets(4_100, 42_900, 2_000, 6_800) },
    'sess-stage-maker-atelier': {
      status: 'ready',
      usage: makeBuckets(2_800, 29_400, 1_000, 5_100),
    },
    'sess-verifier-atelier': { status: 'cached', usage: makeBuckets(1_600, 12_400, 400, 1_800) },
  },
}

export function buildPreviewSessionUsage(
  fixture: SwarmScenarioFixture,
  syncMode: PlaygroundSyncPresetMode,
): SessionTokenUsageSnapshot {
  if (syncMode === 'loading' || syncMode === 'error') {
    const entries: Record<string, SessionTokenUsageEntry> = {}
    const status = syncMode === 'loading' ? 'loading' : 'unavailable'
    for (const member of fixture.snapshot.members) {
      const sessionId = resolveMemberSessionId(member, fixture.snapshot.swarmId)
      if (sessionId !== null) {
        entries[sessionId] = { status }
      }
    }
    return { available: true, entries }
  }

  const baseEntries = PREVIEW_USAGE_BY_SCENARIO[fixture.id]
  if (fixture.id === 'stall' && syncMode === 'degraded') {
    return {
      available: true,
      entries: {
        ...baseEntries,
        'sess-stuck-1': { status: 'migration-required' },
      },
    }
  }
  return { available: true, entries: baseEntries }
}
