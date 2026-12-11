import { describe, expect, it } from 'vitest'
import { graphReplayReducer } from '@client/features/graph/graph-replay-reducer'

describe('graphReplayReducer', () => {
  it('executes graphReplayReducer state transitions', () => {
    const startState = {
      playback: { kind: 'live' as const },
      selection: { kind: 'none' as const },
    }
    const atStart = graphReplayReducer(startState, { type: 'toStart' })
    expect(atStart.playback).toEqual({ kind: 'scrub', cursor: 0, playing: false })

    const playing = graphReplayReducer(atStart, { type: 'togglePlay', totalPosts: 2 })
    expect(playing.playback).toEqual({ kind: 'scrub', cursor: 0, playing: true })

    const advanced = graphReplayReducer(playing, { type: 'tickAdvance', totalPosts: 2 })
    expect(advanced.playback).toEqual({ kind: 'scrub', cursor: 1, playing: true })

    const completed = graphReplayReducer(advanced, { type: 'tickAdvance', totalPosts: 2 })
    expect(completed.playback).toEqual({ kind: 'live' })

    const steppedBack = graphReplayReducer(completed, { type: 'prevStep', totalPosts: 2 })
    expect(steppedBack.playback).toEqual({ kind: 'scrub', cursor: 1, playing: false })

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
