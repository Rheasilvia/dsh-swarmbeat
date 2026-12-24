export interface SelectedGraphEdgeKey {
  readonly from: string
  readonly to: string
  readonly kind: 'mention' | 'all'
}

export interface SelectedHiveGroup {
  readonly groupId: string
  readonly title: string
  readonly memberIds: readonly string[]
  readonly threadId?: string | undefined
  readonly subtitle?: string | undefined
}

export type PlaybackState =
  | { readonly kind: 'live' }
  | {
      readonly kind: 'scrub'
      readonly cursor: number
      readonly playing: boolean
      readonly paused: boolean
    }

export type SelectionState =
  | { readonly kind: 'none' }
  | { readonly kind: 'node'; readonly nodeId: string }
  | { readonly kind: 'edge'; readonly edge: SelectedGraphEdgeKey }
  | { readonly kind: 'group'; readonly group: SelectedHiveGroup }

export interface GraphReplayState {
  readonly playback: PlaybackState
  readonly selection: SelectionState
}

export type GraphReplayAction =
  | { readonly type: 'toStart' }
  | { readonly type: 'prevStep'; readonly totalPosts: number }
  | { readonly type: 'nextStep'; readonly totalPosts: number }
  | { readonly type: 'togglePlay'; readonly totalPosts: number }
  | { readonly type: 'tickAdvance'; readonly totalPosts: number }
  | { readonly type: 'scrub'; readonly cursor: number }
  | { readonly type: 'goLive' }
  | { readonly type: 'toggleNode'; readonly nodeId: string }
  | { readonly type: 'toggleEdge'; readonly edge: SelectedGraphEdgeKey }
  | { readonly type: 'toggleGroup'; readonly group: SelectedHiveGroup }

export const INITIAL_REPLAY_STATE: GraphReplayState = {
  playback: { kind: 'live' },
  selection: { kind: 'none' },
}

export function clampCursor(value: number, totalPosts: number): number {
  return Math.max(0, Math.min(totalPosts, value))
}

export function graphReplayReducer(
  state: GraphReplayState,
  action: GraphReplayAction,
): GraphReplayState {
  switch (action.type) {
    case 'toStart':
      return {
        ...state,
        playback: { kind: 'scrub', cursor: 0, playing: false, paused: false },
      }
    case 'prevStep': {
      const current =
        state.playback.kind === 'live'
          ? action.totalPosts
          : clampCursor(state.playback.cursor, action.totalPosts)
      return {
        ...state,
        playback: {
          kind: 'scrub',
          cursor: Math.max(0, current - 1),
          playing: false,
          paused: false,
        },
      }
    }
    case 'nextStep': {
      if (action.totalPosts === 0 || state.playback.kind === 'live') {
        return state
      }
      const current = clampCursor(state.playback.cursor, action.totalPosts)
      if (current >= action.totalPosts) {
        return state
      }
      const nextCursor = current + 1
      if (nextCursor >= action.totalPosts) {
        return {
          ...state,
          playback: { kind: 'live' },
        }
      }
      return {
        ...state,
        playback: {
          kind: 'scrub',
          cursor: nextCursor,
          playing: false,
          paused: false,
        },
      }
    }
    case 'togglePlay': {
      if (action.totalPosts === 0) return state
      if (state.playback.kind === 'live') {
        return {
          ...state,
          playback: { kind: 'scrub', cursor: 0, playing: true, paused: false },
        }
      }
      const current = clampCursor(state.playback.cursor, action.totalPosts)
      if (state.playback.playing && current < action.totalPosts) {
        return {
          ...state,
          playback: { kind: 'scrub', cursor: current, playing: false, paused: true },
        }
      }
      return {
        ...state,
        playback: {
          kind: 'scrub',
          cursor: current >= action.totalPosts ? 0 : current,
          playing: true,
          paused: false,
        },
      }
    }
    case 'tickAdvance': {
      if (state.playback.kind !== 'scrub' || !state.playback.playing) return state
      const nextCursor = clampCursor(state.playback.cursor, action.totalPosts) + 1
      if (nextCursor >= action.totalPosts) {
        return {
          ...state,
          playback: { kind: 'live' },
        }
      }
      return {
        ...state,
        playback: { kind: 'scrub', cursor: nextCursor, playing: true, paused: false },
      }
    }
    case 'scrub':
      return {
        ...state,
        playback: { kind: 'scrub', cursor: action.cursor, playing: false, paused: false },
      }
    case 'goLive':
      return {
        ...state,
        playback: { kind: 'live' },
      }
    case 'toggleNode':
      return {
        ...state,
        selection:
          state.selection.kind === 'node' && state.selection.nodeId === action.nodeId
            ? { kind: 'none' }
            : { kind: 'node', nodeId: action.nodeId },
      }
    case 'toggleEdge':
      return {
        ...state,
        selection:
          state.selection.kind === 'edge' &&
          state.selection.edge.from === action.edge.from &&
          state.selection.edge.to === action.edge.to &&
          state.selection.edge.kind === action.edge.kind
            ? { kind: 'none' }
            : { kind: 'edge', edge: action.edge },
      }
    case 'toggleGroup':
      return {
        ...state,
        selection:
          state.selection.kind === 'group' && state.selection.group.groupId === action.group.groupId
            ? { kind: 'none' }
            : { kind: 'group', group: action.group },
      }
  }
}
