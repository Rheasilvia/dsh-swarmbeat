import { describe, expect, it } from 'vitest'
import { graphReplayReducer } from '@client/features/graph/graph-replay-reducer'

describe('graphReplayReducer', () => {
  it('executes graphReplayReducer state transitions', () => {
    const startState = {
      playback: { kind: 'live' as const },
      selection: { kind: 'none' as const },
    }
    const atStart = graphReplayReducer(startState, { type: 'toStart' })
    expect(atStart.playback).toEqual({ kind: 'scrub', cursor: 0, playing: false, paused: false })

    const playing = graphReplayReducer(atStart, { type: 'togglePlay', totalPosts: 2 })
    expect(playing.playback).toEqual({ kind: 'scrub', cursor: 0, playing: true, paused: false })

    const advanced = graphReplayReducer(playing, { type: 'tickAdvance', totalPosts: 2 })
    expect(advanced.playback).toEqual({ kind: 'scrub', cursor: 1, playing: true, paused: false })

    const paused = graphReplayReducer(advanced, { type: 'togglePlay', totalPosts: 2 })
    expect(paused.playback).toEqual({ kind: 'scrub', cursor: 1, playing: false, paused: true })

    const resumed = graphReplayReducer(paused, { type: 'togglePlay', totalPosts: 2 })
    expect(resumed.playback).toEqual({ kind: 'scrub', cursor: 1, playing: true, paused: false })

    const scrubbed = graphReplayReducer(resumed, { type: 'scrub', cursor: 1 })
    expect(scrubbed.playback).toEqual({ kind: 'scrub', cursor: 1, playing: false, paused: false })

    const completed = graphReplayReducer(resumed, { type: 'tickAdvance', totalPosts: 2 })
    expect(completed.playback).toEqual({ kind: 'live' })

    const steppedBack = graphReplayReducer(completed, { type: 'prevStep', totalPosts: 2 })
    expect(steppedBack.playback).toEqual({
      kind: 'scrub',
      cursor: 1,
      playing: false,
      paused: false,
    })

    const selectedNode = graphReplayReducer(steppedBack, { type: 'toggleNode', nodeId: 'api' })
    expect(selectedNode.selection).toEqual({ kind: 'node', nodeId: 'api' })
    expect(
      graphReplayReducer(selectedNode, { type: 'toggleNode', nodeId: 'api' }).selection,
    ).toEqual({ kind: 'none' })

    const edge = { from: 'coordinator', to: 'api', kind: 'mention' as const }
    const selectedEdge = graphReplayReducer(selectedNode, { type: 'toggleEdge', edge })
    expect(selectedEdge.selection).toEqual({ kind: 'edge', edge })
    expect(graphReplayReducer(selectedEdge, { type: 'toggleEdge', edge }).selection).toEqual({
      kind: 'none',
    })
  })
})
