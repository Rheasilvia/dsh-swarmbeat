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
import {
  SWARM_SCENARIO_FIXTURES,
  type PreviewScenarioId,
  type SwarmScenarioFixture,
} from '@fixtures/swarm-scenarios'
import previewCanvasHtml from './assets/preview-canvas.html?raw'
import previewReportHtml from './assets/preview-report.html?raw'
import { resolveAtelierMockAsset } from './atelier-assets.ts'
import { buildAtelierStageSnapshot } from './atelier-stage.ts'
import type { PlaygroundOverviewPresetMode, PlaygroundSyncPresetMode } from './preferences.ts'

const SAMPLE_HOOKS_TS = [
  "import type { Context } from '@deepseek-ai/cordis'",
  '',
  'export interface SessionLifecycleHandlers {',
  '  readonly reportActivity: (sessionId: string) => readonly string[]',
  '  readonly onSessionsStopped: (sessionIds: readonly string[]) => Promise<void>',
  '}',
  '',
  'export function registerLifecycleHooks(ctx: Context, handlers: SessionLifecycleHandlers) {',
  "  return ctx.on('workspace/session-stop', async ({ sessionIds }: { sessionIds: string[] }) => {",
  '    await handlers.onSessionsStopped(sessionIds)',
  '  })',
  '}',
].join('\n')

const SAMPLE_STAGE_DIFF = [
  'diff --git a/src/client/dsh/bridges/stage.ts b/src/client/dsh/bridges/stage.ts',
  'index 2c1a910..91f38ab 100644',
  '--- a/src/client/dsh/bridges/stage.ts',
  '+++ b/src/client/dsh/bridges/stage.ts',
  '@@ -10,4 +10,9 @@ export function createDshStageDocumentRenderers(',
  '   t: Translate<SwarmLocaleKey>,',
  '+  options?: DshStageDocumentRenderersOptions,',
  ' ): StageDocumentRenderers {',
  '+  const renderCode = resolveCodeViewerFactory(options)',
  '   return { renderMarkdown, renderJson, renderCode }',
  ' }',
  'diff --git a/src/client/features/stage/viewers/StageCodeViewer.tsx b/src/client/features/stage/viewers/StageCodeViewer.tsx',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/client/features/stage/viewers/StageCodeViewer.tsx',
  '@@ -0,0 +1,5 @@',
  '+export function StageCodeViewer(props: StageCodeViewerProps) {',
  '+  const diff = parseUnifiedDiff(props.code, props.path)',
  '+  return renderVariantD1(diff, props)',
  '+}',
].join('\n')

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

  const isPlanC = fixture.id === 'plan-c'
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
      ...(isPlanC ? { generationId: 'gen-planc-r1a9f3e2' } : {}),
      seq: firstSeq,
      updatedAt: '2026-12-10T12:01:00.000Z',
      workspaceReleased: false,
    },
    {
      id: `art-${fixture.id}-hooks`,
      dedupeKey: `branch:@${firstWorker}::src/host/adapter/hooks.ts`,
      member: firstWorker,
      workspaceMode: 'branch',
      target: 'src/host/adapter/hooks.ts',
      title: 'Lifecycle Hooks',
      kind: 'code',
      explicit: true,
      revision: 1,
      seq: firstSeq,
      updatedAt: '2026-12-10T12:02:00.000Z',
      workspaceReleased: false,
    },
    {
      id: `art-${fixture.id}-patch`,
      dedupeKey: `branch:@${secondWorker}::patches/stage-code-viewer.diff`,
      member: secondWorker,
      workspaceMode: 'branch',
      target: 'patches/stage-code-viewer.diff',
      title: 'Stage Code Patch',
      kind: 'code',
      explicit: true,
      revision: 2,
      seq: lastSeq,
      updatedAt: '2026-12-10T12:03:00.000Z',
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
      ...(isPlanC ? { generationId: 'gen-planc-c2f4b801' } : {}),
      seq: lastSeq,
      updatedAt: '2026-12-10T12:04:00.000Z',
      workspaceReleased: false,
    },
    ...(isPlanC
      ? [
          {
            id: 'art-plan-c-missing',
            dedupeKey: `inherit:@${firstWorker}::artifacts/stale-evidence.png`,
            member: firstWorker,
            workspaceMode: 'inherit' as const,
            target: 'artifacts/stale-evidence.png',
            title: 'Stale Evidence Snapshot',
            kind: 'image' as const,
            fileMissing: true,
            generationId: 'gen-missing-001',
            revision: 1,
            seq: firstSeq,
            updatedAt: '2026-12-23T12:03:00.000Z',
            workspaceReleased: false,
          },
        ]
      : []),
  ]

  return { swarmId, head, artifacts }
}

function findFixtureBySwarmId(swarmId: string | null): SwarmScenarioFixture | null {
  if (swarmId === null) return null
  return (
    Object.values(SWARM_SCENARIO_FIXTURES).find((item) => item.snapshot.swarmId === swarmId) ?? null
  )
}

function jsonMockResponse(payload: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }),
  )
}

export function createPlaygroundStageFetch(): typeof fetch {
  return (input) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const parsed = new URL(rawUrl, 'http://localhost')
    const fixture = findFixtureBySwarmId(parsed.searchParams.get('swarmId'))
    if (parsed.pathname === '/api/agy-swarm/tasks') {
      return fixture?.tasks !== undefined
        ? jsonMockResponse(fixture.tasks)
        : jsonMockResponse({ error: 'no tasks' }, 404)
    }
    if (parsed.pathname === '/api/agy-swarm/messages/delivery') {
      const seq = Number(parsed.searchParams.get('seq') ?? '0')
      const detail = fixture?.deliveryBySeq?.[seq] ?? {
        seq,
        legacy: false,
        recipients: [],
        unresolved: [],
        warnings: [],
      }
      return jsonMockResponse(detail)
    }
    if (parsed.pathname === '/api/agy-swarm/history') {
      const after = Number(parsed.searchParams.get('afterEventSeq') ?? '0')
      const before = Number(
        parsed.searchParams.get('beforeBoardSeq') ?? String(Number.MAX_SAFE_INTEGER),
      )
      const events = (fixture?.events ?? []).filter(
        (ev) => ev.event_seq > after && ev.board_seq <= before,
      )
      const lastSeq = events[events.length - 1]?.event_seq ?? after
      return jsonMockResponse({
        events,
        hasMore: false,
        nextAfterEventSeq: lastSeq,
        incomplete: fixture?.events === undefined,
      })
    }
    const artifactId = parsed.searchParams.get('artifactId') ?? ''
    if (artifactId.endsWith('-missing')) {
      return Promise.resolve(new Response('not found', { status: 404 }))
    }
    if (artifactId.endsWith('-hooks')) {
      return Promise.resolve(
        new Response(SAMPLE_HOOKS_TS, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      )
    }
    if (artifactId.endsWith('-patch')) {
      return Promise.resolve(
        new Response(SAMPLE_STAGE_DIFF, {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      )
    }
    const atelierAsset = resolveAtelierMockAsset(artifactId)
    if (atelierAsset !== null) {
      return Promise.resolve(
        new Response(atelierAsset.body, {
          status: atelierAsset.status,
          headers: { 'Content-Type': atelierAsset.contentType },
        }),
      )
    }
    const html = artifactId.endsWith('-canvas') ? previewCanvasHtml : previewReportHtml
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
  'plan-c': {
    'conv-coord-planc': { status: 'ready', usage: makeBuckets(1_800, 10_200, 600, 1_100) },
    'sess-api-owner': { status: 'ready', usage: makeBuckets(2_600, 15_400, 800, 2_100) },
    'sess-api-reviewer': { status: 'cached', usage: makeBuckets(1_200, 7_600, 400, 900) },
    'sess-audit-check': { status: 'cached', usage: makeBuckets(500, 2_100, 100, 300) },
    'sess-reporter': { status: 'cached', usage: makeBuckets(900, 4_100, 200, 500) },
    'sess-worker-retired': { status: 'cached', usage: makeBuckets(700, 3_300, 100, 400) },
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
