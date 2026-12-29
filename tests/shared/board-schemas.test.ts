import { describe, expect, it } from 'vitest'
import {
  BoardMessagesResponseSchema,
  BoardOverviewResponseSchema,
  DecoratedBoardMessageSchema,
  NullableSwarmProjectionSnapshotSchema,
  parseSwarmOverviewView,
  SWARM_WORKSPACE_MODES,
  SwarmGraphSnapshotSchema,
  SwarmOverviewViewSchema,
  SwarmProjectionSnapshotSchema,
  SwarmMultiplexedSseFrameSchema,
  SwarmSseFrameSchema,
  SwarmStateEventRecordSchema,
  WorkspaceDescriptorSchema,
} from '@shared'

describe('board schemas', () => {
  it('requires version one even on an otherwise valid overview', () => {
    const validView = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 12,
      updated_at: '2026-12-10T04:00:00.000Z',
      headline: 'Two slices running in parallel',
      phase: { label: 'Build', index: 1, total: 3 },
      goal: { title: 'Implement protocol layer', line: 'Ship parser, board, and wake engine.' },
      running_summary: 'Parser finished; board tests running.',
      threads: [
        {
          id: 't-core',
          title: 'Core protocol',
          goal: 'Implement storage and wake',
          now: 'Verifier reviewing',
          workstreams: ['w-board'],
          attention: [],
        },
      ],
      workstreams: [
        {
          id: 'w-board',
          state: 'active',
          short: { title: 'Board store', line: 'Writing Tier 2 tests' },
          refs: ['#4', '@parser'],
        },
      ],
      attention: [],
      milestones: [],
      risks: [],
      now: { coordinator: 'Coordinating slices', parser: 'Waiting for review' },
    })
    expect(validView.version).toBe(1)
    expect(validView.as_of_seq).toBe(12)

    expect(() => parseSwarmOverviewView({ version: 2 })).toThrow()
    expect(() => parseSwarmOverviewView({ ...validView, version: 2 })).toThrow()
    expect(SwarmOverviewViewSchema.safeParse({ version: 2 }).success).toBe(false)
  })

  it('normalizes narrator references, risks and attention actions', () => {
    const narratorPayload = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 5,
      updated_at: '2026-12-10T07:42:12Z',
      goal: {
        title: 'calc.mjs swarm demo',
        line: 'Done: calc.mjs integrated, all 7 checks pass.',
      },
      headline: 'Done: calc.mjs with add and clamp is integrated into the root workspace.',
      phase: { label: 'Complete', index: 3, total: 3 },
      running_summary: 'Both steps finished.',
      now: {
        coordinator: 'Finished, posted done',
        math: 'Retired',
      },
      threads: [
        {
          id: 't-calc',
          title: 'calc.mjs demo',
          goal: 'Ship add and clamp module',
          now: 'Delivered calc.mjs',
          workstreams: ['ws-calc'],
          attention: ['att-review'],
        },
      ],
      workstreams: [
        {
          id: 'ws-calc',
          title: 'calc.mjs implementation',
          short: { title: 'Write calc.mjs', line: 'add and clamp pass all seven checks.' },
          owners: ['math'],
          state: 'done',
          note: 'Share workspace file verified.',
          refs: [{ seq: 3 }, { member: 'math' }],
        },
      ],
      milestones: [
        { id: 'm-brief', text: 'Math owns calc.mjs; coordinator integrates', refs: [{ seq: 1 }] },
      ],
      risks: [{ id: 'r-cost', text: 'Always-on member adds token cost', refs: [{ seq: 2 }] }],
      attention: [
        {
          id: 'att-review',
          kind: 'decision',
          severity: 'high',
          title: 'Review API signature',
          why: 'Need confirmation on clamp edge case',
          refs: [{ seq: 4 }],
          actions: [
            { type: 'open_conv', target: 'coordinator', label: 'Open coordinator' },
            { type: 'board_post', target: 3, label: 'Jump to #3' },
          ],
        },
      ],
    })
    expect(narratorPayload.workstreams[0]?.refs).toEqual(['#3', '@math'])
    expect(narratorPayload.milestones[0]?.title).toBe('Math owns calc.mjs; coordinator integrates')
    expect(narratorPayload.milestones[0]?.refs).toEqual(['#1'])
    expect(narratorPayload.risks[0]?.title).toBe('Always-on member adds token cost')
    expect(narratorPayload.risks[0]?.severity).toBe('med')
    expect(narratorPayload.attention[0]?.short).toEqual({
      title: 'Review API signature',
      line: 'Need confirmation on clamp edge case',
    })
    expect(narratorPayload.attention[0]?.actions).toEqual([
      { kind: 'open_conv', label: 'Open coordinator', target: 'coordinator' },
      { kind: 'board_post', label: 'Jump to #3', seq: 3 },
    ])
  })

  it('rejects a milestone without a title', () => {
    expect(() =>
      parseSwarmOverviewView({
        version: 1,
        as_of_seq: 1,
        updated_at: '2026-12-10T07:42:12Z',
        headline: 'Bad milestone',
        phase: { label: 'Build', index: 1, total: 2 },
        milestones: [{ id: 'm-empty' }],
      }),
    ).toThrow()
  })

  it('normalizes and preserves workstreams[].owners while omitting absent or empty owners', () => {
    const parsed = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 4,
      updated_at: '2026-12-10T07:42:12Z',
      headline: 'Workstreams with owners',
      phase: { label: 'Build', index: 1, total: 2 },
      workstreams: [
        {
          id: 'ws-normalized',
          state: 'active',
          owners: ['  @Alice ', 'alice', ' @Bob', '', '   ', '@', 'bob ', '@@KeepSecondAt'],
          short: { title: 'Normalized owners', line: 'Deduplicated and trimmed' },
          refs: ['#1'],
        },
        {
          id: 'ws-empty-owners',
          state: 'queued',
          owners: ['', '   ', '@'],
          short: { title: 'Empty owners', line: 'Omitted after normalization' },
          refs: ['#2'],
        },
        {
          id: 'ws-legacy',
          state: 'done',
          short: { title: 'Legacy workstream', line: 'No owners property' },
          refs: ['#3'],
        },
      ],
    })

    const normalizedWs = parsed.workstreams[0]!
    expect(normalizedWs.owners).toEqual(['Alice', 'Bob', '@KeepSecondAt'])

    const emptyOwnersWs = parsed.workstreams[1]!
    expect('owners' in emptyOwnersWs).toBe(false)
    expect(emptyOwnersWs.owners).toBeUndefined()

    const legacyWs = parsed.workstreams[2]!
    expect('owners' in legacyWs).toBe(false)
    expect(legacyWs.owners).toBeUndefined()
  })

  it('accepts stopped as a valid workstream state and rejects unknown states', () => {
    const parsed = parseSwarmOverviewView({
      version: 1,
      as_of_seq: 45,
      updated_at: '2026-12-19T12:38:06.698Z',
      headline: 'Swarm cancelled after reopen',
      phase: { label: 'Done', index: 2, total: 2 },
      workstreams: [
        {
          id: 'ws-stopped',
          state: 'stopped',
          owners: ['verifier'],
          short: { title: 'Verifier', line: 'Stopped on cancel' },
          refs: ['#40'],
        },
      ],
    })
    expect(parsed.workstreams[0]?.state).toBe('stopped')
    expect(() =>
      parseSwarmOverviewView({
        version: 1,
        as_of_seq: 1,
        updated_at: '2026-12-19T12:38:06.698Z',
        headline: 'Invalid workstream state',
        phase: { label: 'Build', index: 1, total: 2 },
        workstreams: [
          {
            id: 'ws-invalid',
            state: 'cancelled',
            short: { title: 'Bad', line: 'Unknown state' },
            refs: ['#1'],
          },
        ],
      }),
    ).toThrow()
  })

  const validMember = {
    name: 'api',
    role: 'worker' as const,
    state: 'working' as const,
    status: 'working' as const,
    paused: false,
    finished: false,
    parked_on: '',
    read: 3,
    last_post: '00:01',
    model: 'deepseek-chat',
    channels: ['main'],
    home_channel: 'main',
    workspace: {
      kind: 'share' as const,
      path: '/tmp/ws/api',
      owned: true,
      worktree: undefined,
      note: 'isolated',
      forked_from: '/tmp/ws/seed',
    },
    fork_of: null,
    killed: false,
    conversation_id: 'conv-api',
    dsh_session_id: 'sess-api',
  }
  const validSnapshot = {
    swarmId: 'swarm-1',
    title: 'Test Swarm',
    head: 4,
    finished: false,
    counts: { members: 1, live: 1, waiting: 0, working: 1, killed: 0 },
    members: [validMember],
    channels: [
      {
        name: 'main',
        topic: 'default',
        created_by: 'coordinator',
        archived: false,
        default: true,
        subscribers: undefined,
      },
    ],
    latest_post: {
      seq: 4,
      agent: 'api',
      channel: 'main',
      time: '2026-12-10T10:00:00Z',
      preview: 'Ready',
    },
  }

  const validMessage = {
    seq: 4,
    agent: 'api',
    text: '@all check #4',
    time: '2026-12-10T10:00:00Z',
    channel: 'main',
    mentions: ['coordinator'],
    all: true as const,
    channel_mentions: undefined,
    via_channel: ['main'],
  }

  it('projects native members and omits undefined workspace and channel fields', () => {
    const parsedSnapshot = SwarmProjectionSnapshotSchema.parse(validSnapshot)
    expect(parsedSnapshot.swarmId).toBe('swarm-1')
    expect(Object.hasOwn(parsedSnapshot.members[0]!.workspace!, 'worktree')).toBe(false)
    expect(parsedSnapshot.members[0]!.workspace?.forked_from).toBe('/tmp/ws/seed')
    expect(Object.hasOwn(parsedSnapshot.channels[0]!, 'subscribers')).toBe(false)
    expect(NullableSwarmProjectionSnapshotSchema.parse(null)).toBeNull()
    expect(
      SwarmProjectionSnapshotSchema.safeParse({ swarmId: 'swarm-1', members: [] }).success,
    ).toBe(false)
    expect(
      SwarmProjectionSnapshotSchema.safeParse({
        ...validSnapshot,
        members: [{ ...validMember, name: 'verifier', role: 'verifier' }],
      }).success,
    ).toBe(false)
  })

  it('validates decorated messages and distinguishes null notes from absent notes', () => {
    const parsedMessage = DecoratedBoardMessageSchema.parse(validMessage)
    expect(parsedMessage.all).toBe(true)
    expect(Object.hasOwn(parsedMessage, 'channel_mentions')).toBe(false)
    expect(DecoratedBoardMessageSchema.safeParse({ ...validMessage, all: false }).success).toBe(
      false,
    )
    expect(DecoratedBoardMessageSchema.safeParse({ ...validMessage, seq: 1.5 }).success).toBe(false)
    const withNote = BoardMessagesResponseSchema.parse({
      messages: [parsedMessage],
      head: 4,
      tail_from_seq: 4,
      trimmed: false,
      note: null,
    })
    expect(withNote.note).toBeNull()
    const withoutNote = BoardMessagesResponseSchema.parse({
      messages: [parsedMessage],
      head: 4,
      tail_from_seq: 4,
      trimmed: false,
    })
    expect(Object.hasOwn(withoutNote, 'note')).toBe(false)
  })

  it('accepts only native roles in graph nodes', () => {
    expect(
      SwarmGraphSnapshotSchema.safeParse({
        nodes: [{ id: 'api', role: 'worker', state: 'working' }],
        edges: [{ from: 'coordinator', to: 'api', weight: 2 }],
      }).success,
    ).toBe(true)
    expect(
      SwarmGraphSnapshotSchema.safeParse({
        nodes: [{ id: 'api', role: 'unknown', state: 'working' }],
        edges: [],
      }).success,
    ).toBe(false)
    expect(
      SwarmGraphSnapshotSchema.safeParse({
        nodes: [{ id: 'verifier', role: 'verifier', state: 'working' }],
        edges: [],
      }).success,
    ).toBe(false)
  })

  it('requires an error message on failed overview responses', () => {
    const okOverview = BoardOverviewResponseSchema.parse({
      ok: true,
      view: null,
      head: 4,
    })
    expect(okOverview).toEqual({ ok: true, view: null, head: 4 })
    const errOverview = BoardOverviewResponseSchema.parse({
      ok: false,
      error: 'Invalid view.json',
      view: null,
      head: 4,
    })
    expect(errOverview).toEqual({
      ok: false,
      error: 'Invalid view.json',
      view: null,
      head: 4,
    })
    expect(BoardOverviewResponseSchema.safeParse({ ok: false, view: null, head: 4 }).success).toBe(
      false,
    )
  })

  it('validates single-board SSE event types and payloads', () => {
    expect(SwarmSseFrameSchema.safeParse({ event: 'snapshot', data: validSnapshot }).success).toBe(
      true,
    )
    expect(SwarmSseFrameSchema.safeParse({ event: 'message', data: validMessage }).success).toBe(
      true,
    )
    expect(SwarmSseFrameSchema.safeParse({ event: 'ping', data: {} }).success).toBe(false)
  })

  it('requires a board ID and a valid event on multiplexed SSE frames', () => {
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'snapshot',
        swarmId: 'swarm-1',
        data: validSnapshot,
      }).success,
    ).toBe(true)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'message',
        swarmId: 'swarm-1',
        data: validMessage,
      }).success,
    ).toBe(true)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'message',
        swarmId: '',
        data: validMessage,
      }).success,
    ).toBe(false)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'message',
        data: validMessage,
      }).success,
    ).toBe(false)
    expect(
      SwarmMultiplexedSseFrameSchema.safeParse({
        event: 'ping',
        swarmId: 'swarm-1',
        data: {},
      }).success,
    ).toBe(false)
  })

  it('distinguishes a state record from a user message', () => {
    expect(
      SwarmStateEventRecordSchema.safeParse({
        type: 'plugin:agy-swarm/state',
        seq: 12,
        data: validSnapshot,
      }).success,
    ).toBe(true)
    expect(
      SwarmStateEventRecordSchema.safeParse({
        type: 'user/message',
        data: validSnapshot,
      }).success,
    ).toBe(false)
  })

  it('validates each native workspace mode and rejects retired modes', () => {
    for (const mode of SWARM_WORKSPACE_MODES) {
      expect(
        WorkspaceDescriptorSchema.parse({ kind: mode, path: '/tmp/ws', owned: mode !== 'inherit' })
          .kind,
      ).toBe(mode)
    }
    expect(
      WorkspaceDescriptorSchema.safeParse({ kind: 'isolated', path: '/tmp/ws', owned: true })
        .success,
    ).toBe(false)
  })

  it('preserves the round start when a board reopens', () => {
    const reopenedSnapshot = SwarmProjectionSnapshotSchema.parse({
      swarmId: 'swarm-1',
      title: 'Test Swarm',
      head: 9,
      round_start_seq: 6,
      finished: false,
      counts: { members: 1, live: 1, waiting: 0, working: 1, killed: 0 },
      members: [],
      channels: [],
    })
    expect(reopenedSnapshot.round_start_seq).toBe(6)
  })
})
