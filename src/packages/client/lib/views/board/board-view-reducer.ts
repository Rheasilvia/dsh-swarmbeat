import type { BoardQuickFilter } from '#client/domain/board-filter'

export interface BoardViewLocalState {
  readonly channelFilter: string
  readonly quickFilter: BoardQuickFilter
  readonly searchQuery: string
  readonly highlightedSeq: number | null
  readonly expandedSeqs: ReadonlySet<number>
}

export type BoardViewCommand =
  | { readonly type: 'setChannelFilter'; readonly channel: string }
  | { readonly type: 'setQuickFilter'; readonly quick: BoardQuickFilter }
  | { readonly type: 'toggleQuickFilter'; readonly quick: BoardQuickFilter }
  | { readonly type: 'setSearchQuery'; readonly query: string }
  | { readonly type: 'clearHighlight' }
  | { readonly type: 'toggleExpandedSeq'; readonly seq: number }
  | { readonly type: 'jumpSeq'; readonly seq: number }
  | { readonly type: 'filterAgent'; readonly agent: string }

export const INITIAL_BOARD_VIEW_STATE: BoardViewLocalState = {
  channelFilter: '__all__',
  quickFilter: { kind: 'all' },
  searchQuery: '',
  highlightedSeq: null,
  expandedSeqs: new Set<number>(),
}

export function isQuickFilterEqual(left: BoardQuickFilter, right: BoardQuickFilter): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'agent' && right.kind === 'agent') {
    return left.agent.toLowerCase() === right.agent.toLowerCase()
  }
  return true
}

export function boardViewReducer(
  state: BoardViewLocalState,
  command: BoardViewCommand,
): BoardViewLocalState {
  switch (command.type) {
    case 'setChannelFilter':
      return { ...state, channelFilter: command.channel }
    case 'setQuickFilter':
      return { ...state, quickFilter: command.quick }
    case 'toggleQuickFilter': {
      if (command.quick.kind === 'all') {
        return { ...state, quickFilter: { kind: 'all' } }
      }
      return {
        ...state,
        quickFilter: isQuickFilterEqual(state.quickFilter, command.quick)
          ? { kind: 'all' }
          : command.quick,
      }
    }
    case 'setSearchQuery':
      return { ...state, searchQuery: command.query, highlightedSeq: null }
    case 'clearHighlight':
      return state.highlightedSeq === null ? state : { ...state, highlightedSeq: null }
    case 'toggleExpandedSeq': {
      const next = new Set(state.expandedSeqs)
      if (next.has(command.seq)) next.delete(command.seq)
      else next.add(command.seq)
      return { ...state, expandedSeqs: next }
    }
    case 'jumpSeq':
      return {
        ...state,
        channelFilter: '__all__',
        quickFilter: { kind: 'all' },
        searchQuery: '',
        highlightedSeq: command.seq,
      }
    case 'filterAgent':
      return {
        ...state,
        channelFilter: '__all__',
        quickFilter: { kind: 'agent', agent: command.agent },
        searchQuery: '',
        highlightedSeq: null,
      }
  }
}
