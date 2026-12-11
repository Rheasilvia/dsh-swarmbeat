import { describe, expect, it } from 'vitest'
import type { SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import {
  deriveWorkerSurfaceSummary,
  formatSessionActionsBadge,
  formatTurnDurationParts,
  resolveInputPlaceholderMode,
  resolveSwarmDisplayTitle,
  resolveTurnProcessPresentation,
  shouldRenderSwarmCommandCard,
} from '@client/domain/swarm-surface-state'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'

function makeMember(overrides: Partial<SwarmMemberView>): SwarmMemberView {
  return {
    name: 'worker-1',
    role: 'worker',
    state: 'working',
    status: 'working',
    paused: false,
    finished: false,
    parked_on: '',
    read: 0,
    last_post: '—',
    model: 'mock-fast',
    channels: ['main'],
    home_channel: 'main',
    workspace: { kind: 'inherit', path: '/tmp/ws', owned: false },
    fork_of: null,
    killed: false,
    conversation_id: 'conv-1',
    ...overrides,
  }
}

function makeSnapshot(overrides: Partial<SwarmProjectionSnapshot>): SwarmProjectionSnapshot {
  return {
    swarmId: 'session-uuid-1234',
    title: '',
    head: 0,
    finished: false,
    counts: { members: 1, live: 1, waiting: 0, working: 1, killed: 0 },
    members: [makeMember({ name: 'coordinator', role: 'coordinator', state: 'working' })],
    channels: [],
    latest_post: null,
    ...overrides,
  }
}

describe('swarm-surface-state pure helpers', () => {
  it('excludes coordinator and tracks 0-worker startup vs active vs finished vs reopened states', () => {
    expect(deriveWorkerSurfaceSummary(null)).toEqual({
      coordinator: null,
      allWorkers: [],
      liveWorkers: [],
      workingWorkers: [],
      waitingWorkers: [],
      pausedWorkers: [],
      counts: { total: 0, live: 0, working: 0, waiting: 0, paused: 0 },
      hasWorkersOrHistory: false,
      hasActiveLiveWorkers: false,
      coordinatorWaitingForWorkers: false,
    })

    const planningOnly = makeSnapshot({})
    const planningSummary = deriveWorkerSurfaceSummary(planningOnly)
    expect(planningSummary.counts).toEqual({
      total: 0,
      live: 0,
      working: 0,
      waiting: 0,
      paused: 0,
    })
    expect(planningSummary.hasWorkersOrHistory).toBe(false)
    expect(planningSummary.hasActiveLiveWorkers).toBe(false)
    expect(planningSummary.coordinatorWaitingForWorkers).toBe(false)

    const coordWorking = makeSnapshot({
      head: 2,
      members: [
        makeMember({ name: 'coordinator', role: 'coordinator', state: 'working' }),
        makeMember({ name: 'animator', role: 'worker', state: 'working' }),
        makeMember({ name: 'reviewer', role: 'verifier', state: 'waiting' }),
      ],
    })
    const cwSummary = deriveWorkerSurfaceSummary(coordWorking)
    expect(cwSummary.counts).toEqual({
      total: 2,
      live: 2,
      working: 1,
      waiting: 1,
      paused: 0,
    })
    expect(cwSummary.hasWorkersOrHistory).toBe(true)
    expect(cwSummary.hasActiveLiveWorkers).toBe(true)
    expect(cwSummary.coordinatorWaitingForWorkers).toBe(false)

    const coordWaiting = makeSnapshot({
      head: 3,
      members: [
        makeMember({ name: 'coordinator', role: 'coordinator', state: 'waiting' }),
        makeMember({ name: 'animator', role: 'worker', state: 'working' }),
        makeMember({
          name: 'paused-1',
          role: 'worker',
          state: 'waiting',
          paused: true,
        }),
      ],
    })
    const waitSummary = deriveWorkerSurfaceSummary(coordWaiting)
    expect(waitSummary.counts).toEqual({
      total: 2,
      live: 2,
      working: 1,
      waiting: 1,
      paused: 1,
    })
    expect(waitSummary.coordinatorWaitingForWorkers).toBe(true)

    const finishedKilled = makeSnapshot({
      head: 8,
      finished: true,
      members: [
        makeMember({ name: 'coordinator', role: 'coordinator', state: 'waiting', finished: true }),
        makeMember({
          name: 'animator',
          role: 'worker',
          state: 'killed',
          killed: true,
          finished: true,
        }),
      ],
    })
    const finSummary = deriveWorkerSurfaceSummary(finishedKilled)
    expect(finSummary.allWorkers).toHaveLength(1)
    expect(finSummary.liveWorkers).toHaveLength(0)
    expect(finSummary.hasWorkersOrHistory).toBe(true)
    expect(finSummary.hasActiveLiveWorkers).toBe(false)
    expect(finSummary.coordinatorWaitingForWorkers).toBe(false)

    const reopenedBeforeSpawn = makeSnapshot({
      head: 9,
      finished: false,
      members: [
        makeMember({ name: 'coordinator', role: 'coordinator', state: 'working' }),
        makeMember({ name: 'animator', role: 'worker', state: 'killed', killed: true }),
      ],
    })
    const reopenSummary = deriveWorkerSurfaceSummary(reopenedBeforeSpawn)
    expect(reopenSummary.hasWorkersOrHistory).toBe(true)
    expect(reopenSummary.hasActiveLiveWorkers).toBe(false)
    expect(reopenSummary.coordinatorWaitingForWorkers).toBe(false)

    const reopenedWithStoppedWorkers = makeSnapshot({
      head: 9,
      finished: false,
      members: [
        makeMember({ name: 'coordinator', role: 'coordinator', state: 'working' }),
        makeMember({
          name: 'animator',
          role: 'worker',
          state: 'stopped',
          status: 'stopped',
          killed: false,
        }),
      ],
    })
    const reopenStoppedSummary = deriveWorkerSurfaceSummary(reopenedWithStoppedWorkers)
    expect(reopenStoppedSummary.counts).toEqual({
      total: 1,
      live: 0,
      working: 0,
      waiting: 0,
      paused: 0,
    })
    expect(reopenStoppedSummary.hasWorkersOrHistory).toBe(true)
    expect(reopenStoppedSummary.hasActiveLiveWorkers).toBe(false)
    expect(reopenStoppedSummary.coordinatorWaitingForWorkers).toBe(false)
    expect(resolveInputPlaceholderMode(reopenedWithStoppedWorkers)).toBe('none')
    expect(formatSessionActionsBadge(reopenedWithStoppedWorkers)).toBe('#9')

    const defaultSummary = deriveWorkerSurfaceSummary(SWARM_SCENARIO_FIXTURES.default.snapshot)
    expect(defaultSummary.hasWorkersOrHistory).toBe(true)
    expect(defaultSummary.hasActiveLiveWorkers).toBe(false)
  })

  it('resolves display title without leaking raw swarmId', () => {
    expect(resolveSwarmDisplayTitle(null, 'Swarm')).toBe('Swarm')
    expect(resolveSwarmDisplayTitle(makeSnapshot({ title: '' }), 'Swarm')).toBe('Swarm')
    expect(resolveSwarmDisplayTitle(makeSnapshot({ title: '   ' }), 'Swarm 协同')).toBe(
      'Swarm 协同',
    )
    expect(
      resolveSwarmDisplayTitle(makeSnapshot({ title: '  Pelican Animation  ' }), 'Swarm'),
    ).toBe('Pelican Animation')
  })

  it('resolves input placeholder mode across phases', () => {
    expect(resolveInputPlaceholderMode(null)).toBe('none')
    expect(resolveInputPlaceholderMode(makeSnapshot({}))).toBe('none')
    expect(
      resolveInputPlaceholderMode(
        makeSnapshot({
          members: [
            makeMember({ name: 'coordinator', role: 'coordinator', state: 'working' }),
            makeMember({ name: 'animator', state: 'working' }),
          ],
        }),
      ),
    ).toBe('coordinator-working')
    expect(
      resolveInputPlaceholderMode(
        makeSnapshot({
          members: [
            makeMember({ name: 'coordinator', role: 'coordinator', state: 'waiting' }),
            makeMember({ name: 'animator', state: 'working' }),
          ],
        }),
      ),
    ).toBe('workers-running')
    expect(
      resolveInputPlaceholderMode(
        makeSnapshot({
          finished: true,
          members: [
            makeMember({ name: 'coordinator', role: 'coordinator', state: 'waiting' }),
            makeMember({ name: 'animator', state: 'working' }),
          ],
        }),
      ),
    ).toBe('none')
  })

  it('formats pure-worker session actions badge', () => {
    expect(formatSessionActionsBadge(null)).toBeNull()
    expect(formatSessionActionsBadge(makeSnapshot({}))).toBeNull()
    expect(
      formatSessionActionsBadge(
        makeSnapshot({
          head: 4,
          members: [
            makeMember({ name: 'coordinator', role: 'coordinator', state: 'working' }),
            makeMember({ name: 'a', state: 'working' }),
            makeMember({ name: 'b', state: 'waiting' }),
          ],
        }),
      ),
    ).toBe('1/2')
    expect(
      formatSessionActionsBadge(
        makeSnapshot({
          head: 12,
          finished: true,
          members: [
            makeMember({ name: 'coordinator', role: 'coordinator', state: 'waiting' }),
            makeMember({ name: 'a', state: 'stopped' }),
          ],
        }),
      ),
    ).toBe('#12')
    expect(
      formatSessionActionsBadge(
        makeSnapshot({
          head: 5,
          finished: false,
          members: [
            makeMember({ name: 'coordinator', role: 'coordinator', state: 'working' }),
            makeMember({ name: 'a', state: 'killed', killed: true }),
          ],
        }),
      ),
    ).toBe('#5')
  })

  it('decides SwarmCommandCard visibility for goal vs bare vs error', () => {
    expect(shouldRenderSwarmCommandCard({ args: 'Build animation', outcome: null })).toBe(false)
    expect(
      shouldRenderSwarmCommandCard({
        args: 'Build animation',
        outcome: { kind: 'success', text: 'Activated' },
      }),
    ).toBe(false)
    expect(
      shouldRenderSwarmCommandCard({
        args: 'Build animation',
        outcome: { kind: 'error', text: 'Failed' },
      }),
    ).toBe(true)
    expect(shouldRenderSwarmCommandCard({ args: null, outcome: null })).toBe(true)
    expect(shouldRenderSwarmCommandCard({ args: '   ', outcome: { kind: 'success' } })).toBe(true)
  })

  it('formats turn duration parts and resolves turn-process mode', () => {
    const enUnits = { hour: 'h ', minute: 'm ', second: 's' }
    expect(formatTurnDurationParts(200, enUnits)).toEqual([
      { text: '1', numeric: true },
      { text: 's', numeric: false },
    ])
    expect(formatTurnDurationParts(46_400, enUnits)).toEqual([
      { text: '46', numeric: true },
      { text: 's', numeric: false },
    ])
    expect(formatTurnDurationParts(65_000, enUnits)).toEqual([
      { text: '1', numeric: true },
      { text: 'm ', numeric: false },
      { text: '5', numeric: true },
      { text: 's', numeric: false },
    ])
    expect(formatTurnDurationParts(3_723_000, enUnits)).toEqual([
      { text: '1', numeric: true },
      { text: 'h ', numeric: false },
      { text: '2', numeric: true },
      { text: 'm ', numeric: false },
      { text: '3', numeric: true },
      { text: 's', numeric: false },
    ])

    expect(resolveTurnProcessPresentation(undefined, undefined)).toEqual({
      mode: 'native',
      statusKind: 'completed',
      alwaysOpen: false,
    })
    expect(resolveTurnProcessPresentation({ finished: false, hasWorkers: false })).toEqual({
      mode: 'native',
      statusKind: 'completed',
      alwaysOpen: false,
    })
    expect(resolveTurnProcessPresentation({ finished: false, hasWorkers: true })).toEqual({
      mode: 'swarm-coordinated',
      statusKind: 'coordinated',
      alwaysOpen: false,
    })
    expect(
      resolveTurnProcessPresentation({ finished: false, hasWorkers: true }, 'aborted'),
    ).toEqual({
      mode: 'native',
      statusKind: 'stopped',
      alwaysOpen: true,
    })
    expect(
      resolveTurnProcessPresentation({ finished: false, hasWorkers: true }, 'interrupted'),
    ).toEqual({
      mode: 'native',
      statusKind: 'stopped',
      alwaysOpen: true,
    })
    expect(resolveTurnProcessPresentation({ finished: false, hasWorkers: true }, 'error')).toEqual({
      mode: 'native',
      statusKind: 'failed',
      alwaysOpen: true,
    })
    expect(resolveTurnProcessPresentation({ finished: true, hasWorkers: true })).toEqual({
      mode: 'native',
      statusKind: 'completed',
      alwaysOpen: false,
    })
  })
})
