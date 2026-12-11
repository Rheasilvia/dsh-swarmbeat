import { describe, expect, it } from 'vitest'
import { createInitialSyncSessionState, reduceSyncSession } from '@client/state/board-sync/machine'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'

describe('board sync session machine', () => {
  it('resets cursors and bumps requestGeneration cleanly when reconnecting from error state', () => {
    const fixture = SWARM_SCENARIO_FIXTURES.default
    const initial = createInitialSyncSessionState('s-machine')
    const started = reduceSyncSession(initial, { type: 'start_sync', forceFull: true }, 50)
    expect(started.state.streamGeneration).toBe(1)
    expect(started.state.requestGeneration).toBe(1)

    const withStaleMsg = reduceSyncSession(
      started.state,
      { type: 'stream_message', message: fixture.messages[0]! },
      50,
    )
    expect(withStaleMsg.state.messagesBySeq.size).toBe(1)
    expect(withStaleMsg.state.highestLiveSeq).toBe(fixture.messages[0]!.seq)

    const errored = reduceSyncSession(
      withStaleMsg.state,
      {
        type: 'full_load_error',
        error: { kind: 'network', endpoint: 'snapshot', message: 'offline' },
      },
      50,
    )
    expect(errored.state.publicState.status).toBe('error')

    const reconnecting = reduceSyncSession(errored.state, { type: 'stream_error' }, 50)
    expect(reconnecting.state.stream.status).toBe('reconnecting')

    const reopened = reduceSyncSession(reconnecting.state, { type: 'stream_open' }, 50)
    expect(reopened.state.publicState.status).toBe('loading')
    expect(reopened.state.stream.status).toBe('live')
    expect(reopened.state.messagesBySeq.size).toBe(0)
    expect(reopened.state.contiguousSeq).toBe(0)
    expect(reopened.state.syncedHead).toBe(0)
    expect(reopened.state.highestLiveSeq).toBe(0)
    expect(reopened.state.streamGeneration).toBe(1)
    expect(reopened.state.requestGeneration).toBe(2)
    expect(reopened.effects).toEqual([
      { type: 'abort_http' },
      { type: 'notify' },
      { type: 'fetch_full_load', requestGeneration: 2 },
    ])
  })
})
