import { describe, expect, it } from 'vitest'
import type { DecoratedBoardMessage, SwarmProjectionSnapshot } from '@shared'
import {
  computeReplayStepDelayMs,
  deriveGraphTimeline,
  formatDurationSpan,
} from '@client/domain/graph-timeline'

function createSnapshot(): SwarmProjectionSnapshot {
  const baseMember = {
    status: 'waiting' as const,
    paused: false,
    finished: false,
    parked_on: 'mentions',
    read: 0,
    last_post: '—',
    model: 'mock-fast',
    channels: [],
    home_channel: 'main',
    workspace: { kind: 'inherit' as const, path: '/ws', owned: false },
    fork_of: null,
    killed: false,
    conversation_id: null,
  }
  return {
    swarmId: 's-graph',
    title: 'Graph Replay',
    head: 4,
    finished: false,
    counts: { members: 5, live: 4, waiting: 4, working: 0, killed: 1 },
    channels: [],
    members: [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
      { ...baseMember, name: 'alpha', role: 'worker', state: 'working' },
      { ...baseMember, name: 'beta', role: 'worker', state: 'killed', killed: true },
      { ...baseMember, name: 'narrator', role: 'narrator', state: 'waiting' },
      { ...baseMember, name: 'monitor', role: 'monitor', state: 'waiting' },
    ],
  }
}

const MESSAGES: readonly DecoratedBoardMessage[] = [
  {
    seq: 1,
    agent: 'coordinator',
    text: '@alpha implement lexer',
    time: '2026-12-10T10:00:00.000Z',
    channel: 'main',
    mentions: ['alpha'],
  },
  {
    seq: 2,
    agent: 'alpha',
    text: '@all interface is ready',
    time: '2026-12-10T10:01:30.000Z',
    channel: 'main',
    mentions: [],
    all: true,
  },
  {
    seq: 3,
    agent: 'beta',
    text: 'notes posted without mentions',
    time: '2026-12-10T10:02:00.000Z',
    channel: 'main',
    mentions: [],
  },
  {
    seq: 4,
    agent: 'system',
    text: '@beta killed by @coordinator; the name cannot be reused.',
    time: '2026-12-10T10:03:00.000Z',
    channel: 'main',
    mentions: ['beta', 'coordinator'],
  },
]

describe('graph timeline engine', () => {
  it('excludes narrator/monitor, retains killed workers, and scrubs stepwise', () => {
    const snapshot = createSnapshot()

    const step1 = deriveGraphTimeline({
      snapshot,
      messages: MESSAGES,
      fallbackGraph: { nodes: [], edges: [] },
      cursorIndex: 1,
      hideInactive: true,
      expandAll: false,
    })

    expect(step1.visiblePostCount).toBe(1)
    expect(step1.nodes.map((n) => n.id)).toEqual(['coordinator', 'alpha'])
    expect(step1.edges).toEqual([
      { from: 'coordinator', to: 'alpha', kind: 'mention', count: 1, latestSeq: 1 },
    ])

    const fullHidden = deriveGraphTimeline({
      snapshot,
      messages: MESSAGES,
      fallbackGraph: { nodes: [], edges: [] },
      cursorIndex: MESSAGES.length,
      hideInactive: true,
      expandAll: true,
    })

    expect(fullHidden.nodes.some((n) => n.id === 'narrator' || n.id === 'monitor')).toBe(false)
    expect(fullHidden.nodes.find((n) => n.id === 'beta')?.killed).toBe(true)
    expect(fullHidden.nodes.find((n) => n.id === 'beta')?.postedWithoutMention).toBe(true)
    expect(fullHidden.allBroadcastCount).toBe(1)
    expect(
      fullHidden.edges.filter((edge) => edge.kind === 'all' && edge.from === 'alpha'),
    ).toHaveLength(2)
    expect(fullHidden.spanMs).toBe(180000)
  })

  it('hides @all dashed edges unless expandAll is enabled', () => {
    const snapshot = createSnapshot()
    const collapsed = deriveGraphTimeline({
      snapshot,
      messages: MESSAGES,
      fallbackGraph: { nodes: [], edges: [] },
      cursorIndex: MESSAGES.length,
      hideInactive: false,
      expandAll: false,
    })

    expect(collapsed.allBroadcastCount).toBe(1)
    expect(collapsed.edges.some((edge) => edge.kind === 'all')).toBe(false)
    expect(collapsed.nodes.find((n) => n.id === 'alpha')?.postedWithoutMention).toBe(false)
  })

  it('formats duration spans and pacing step delays accurately', () => {
    expect(formatDurationSpan(42000)).toBe('42s')
    expect(formatDurationSpan(389000)).toBe('6m 29s')
    expect(formatDurationSpan(3660000)).toBe('1h 1m')

    expect(computeReplayStepDelayMs(MESSAGES, 1, 'even', 2)).toBe(450)
    expect(computeReplayStepDelayMs(MESSAGES, 1, 'realtime', 2)).toBe(2000)
  })
})
