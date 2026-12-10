import { describe, expect, it } from 'vitest'
import type { DecoratedBoardMessage, SwarmProjectionSnapshot } from '../../protocol/index.ts'
import {
  annotateBoardMessages,
  boundaryIntersection,
  buildLatestPostByAgentMap,
  canOpenWorkerChat,
  computePillWidth,
  deriveGraphTimeline,
  deriveOverviewFromBoard,
  filterBoardMessages,
  formatEdgeGeometry,
  layoutNodes,
  resolveMemberDisplayState,
  workerChatResourceUri,
} from '../testing.ts'

function createSnapshot(overrides: Partial<SwarmProjectionSnapshot> = {}): SwarmProjectionSnapshot {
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
    swarmId: 's-domain',
    title: 'Domain Test',
    head: 4,
    finished: false,
    counts: { members: 3, live: 3, waiting: 2, working: 1, killed: 0 },
    channels: [],
    members: [
      { ...baseMember, name: 'coordinator', role: 'coordinator', state: 'waiting' },
      { ...baseMember, name: 'Alice', role: 'worker', state: 'working', dsh_session_id: 'sess-a' },
      { ...baseMember, name: 'bob', role: 'worker', state: 'waiting', paused: true },
    ],
    ...overrides,
  }
}

describe('client domain helpers', () => {
  it('resolves member display state precedence and worker chat eligibility uniformly', () => {
    expect(
      resolveMemberDisplayState({ finished: true, paused: true, killed: true, state: 'working' }),
    ).toBe('done')
    expect(
      resolveMemberDisplayState({ finished: false, paused: true, killed: true, state: 'working' }),
    ).toBe('paused')
    expect(
      resolveMemberDisplayState({
        finished: false,
        paused: false,
        killed: true,
        state: 'working',
      }),
    ).toBe('killed')
    expect(
      resolveMemberDisplayState({
        finished: false,
        paused: false,
        killed: false,
        state: 'working',
      }),
    ).toBe('working')

    expect(canOpenWorkerChat({ role: 'coordinator', dsh_session_id: 'sess-c' })).toBe(false)
    expect(canOpenWorkerChat({ role: 'worker' })).toBe(false)
    expect(canOpenWorkerChat({ role: 'worker', dsh_session_id: '' })).toBe(false)
    expect(canOpenWorkerChat({ role: 'worker', dsh_session_id: 'sess-w1' })).toBe(true)
    expect(workerChatResourceUri('sess-w1')).toBe('dsh-resource://subagentchat/session/sess-w1')
  })

  it('filters board messages case-insensitively by @agent and indexes latest posts', () => {
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'Alice',
        text: 'initial `status` note',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'Alice',
        text: '[checkpoint] api wired',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'review',
        mentions: ['coordinator'],
      },
      {
        seq: 3,
        agent: 'bob',
        text: '[done] tests green',
        time: '2026-12-10T10:02:00.000Z',
        channel: 'review',
        mentions: ['Alice'],
      },
    ]

    const annotated = annotateBoardMessages(messages)
    const aliceLowerFilter = filterBoardMessages(annotated, {
      channel: { kind: 'all' },
      quick: { kind: 'agent', agent: 'alice' },
      query: '',
    })
    expect(aliceLowerFilter.map((item) => item.message.seq)).toEqual([1, 2])

    const latestMap = buildLatestPostByAgentMap(messages)
    expect(latestMap.get('alice')?.seq).toBe(2)
    expect(latestMap.get('bob')?.seq).toBe(3)
  })

  it('ignores code-fenced or backticked [done], [checkpoint], and @all tokens', () => {
    const snapshot = createSnapshot()
    const messages: readonly DecoratedBoardMessage[] = [
      {
        seq: 1,
        agent: 'Alice',
        text: 'Documented `[done]`, `[checkpoint]`, and `@all` in inline code:\n```\n@all inside fence\n[done] inside fence\n```',
        time: '2026-12-10T10:00:00.000Z',
        channel: 'main',
        mentions: [],
      },
      {
        seq: 2,
        agent: 'bob',
        text: '@coordinator real update without tags',
        time: '2026-12-10T10:01:00.000Z',
        channel: 'main',
        mentions: ['coordinator'],
      },
    ]

    const overview = deriveOverviewFromBoard(snapshot, messages, 'Active work')
    expect(overview.milestones).toEqual([])
    const aliceWs = overview.workstreams.find((ws) => ws.short.title === '@Alice')
    expect(aliceWs?.state).toBe('active')
    const bobWs = overview.workstreams.find((ws) => ws.short.title === '@bob')
    expect(bobWs?.state).toBe('blocked')
    expect(overview.now['bob']).toBe('Paused')

    const graph = deriveGraphTimeline({
      snapshot,
      messages,
      fallbackGraph: { nodes: [], edges: [] },
      cursorIndex: messages.length,
      hideInactive: false,
      expandAll: true,
    })
    expect(graph.allBroadcastCount).toBe(0)
    expect(graph.nodes.find((n) => n.id === 'alice')?.displayName).toBe('Alice')
    expect(graph.nodes.find((n) => n.id === 'alice')?.postedWithoutMention).toBe(true)
  })

  it('computes deterministic SVG node layouts and reciprocal curved edge geometry', () => {
    expect(layoutNodes([]).size).toBe(0)
    expect(computePillWidth('a')).toBe(88)
    expect(computePillWidth('very-long-worker-identifier-name')).toBe(176)

    const base = {
      state: 'working' as const,
      paused: false,
      finished: false,
      killed: false,
      postCount: 1,
      active: true,
      postedWithoutMention: false,
    }
    const nodes = [
      { ...base, id: 'coordinator', displayName: 'coordinator', role: 'coordinator' as const },
      { ...base, id: 'api', displayName: 'api', role: 'worker' as const },
      { ...base, id: 'web', displayName: 'web', role: 'worker' as const },
    ]
    const positioned = layoutNodes(nodes)
    const coordPos = positioned.get('coordinator')
    const apiPos = positioned.get('api')
    expect(coordPos).toBeDefined()
    expect(apiPos).toBeDefined()
    if (coordPos !== undefined && apiPos !== undefined) {
      expect(coordPos.y).toBeLessThan(apiPos.y)
      const hit = boundaryIntersection(coordPos, { x: coordPos.x, y: coordPos.y })
      expect(hit).toEqual({ x: coordPos.x, y: coordPos.y })
      const single = formatEdgeGeometry(coordPos, apiPos, false)
      const reciprocal = formatEdgeGeometry(coordPos, apiPos, true)
      expect(single.path).toContain('M ')
      expect(single.path).not.toBe(reciprocal.path)
    }

    const fiveNodes = [
      ...nodes,
      { ...base, id: 'db', displayName: 'db', role: 'worker' as const },
      { ...base, id: 'verifier', displayName: 'verifier', role: 'verifier' as const },
    ]
    expect(layoutNodes(fiveNodes).size).toBe(5)
  })
})
