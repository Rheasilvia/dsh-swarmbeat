import type { BoardSearchDirection } from '@shared'
import {
  isQuickFilterEqual,
  type BoardChannelFilter,
  type BoardQuickFilter,
} from './feed-filter.ts'

export interface MilestonesLocalState {
  readonly swarmId: string | null
  readonly sectionCollapsed: boolean
  readonly expandedIds: ReadonlySet<string>
}

export interface BoardViewLocalState {
  readonly channelFilter: BoardChannelFilter
  readonly quickFilter: BoardQuickFilter
  readonly threadFilter: string | null
  readonly memberDirection: BoardSearchDirection
  readonly searchQuery: string
  readonly highlightedSeq: number | null
  readonly expandedSeqs: ReadonlySet<number>
  readonly milestones: MilestonesLocalState
  readonly stageBrowserOpenRequestNonce: number
  readonly stageBrowserOverride: { readonly swarmId: string; readonly open: boolean } | null
}

export type BoardViewCommand =
  | { readonly type: 'setChannelFilter'; readonly channel: BoardChannelFilter }
  | { readonly type: 'toggleQuickFilter'; readonly quick: BoardQuickFilter }
  | { readonly type: 'setMemberDirection'; readonly direction: BoardSearchDirection }
  | { readonly type: 'setThreadFilter'; readonly threadId: string | null }
  | { readonly type: 'focusThread'; readonly threadId: string }
  | { readonly type: 'setSearchQuery'; readonly query: string }
  | { readonly type: 'clearHighlight' }
  | { readonly type: 'toggleExpandedSeq'; readonly seq: number }
  | { readonly type: 'toggleMilestonesSection'; readonly swarmId: string }
  | { readonly type: 'toggleExpandedMilestone'; readonly id: string; readonly swarmId: string }
  | { readonly type: 'resetMilestonesForSwarm'; readonly swarmId: string }
  | { readonly type: 'jumpSeq'; readonly seq: number }
  | { readonly type: 'filterAgent'; readonly agent: string }
  | { readonly type: 'requestStageBrowserOpen'; readonly swarmId: string }
  | { readonly type: 'setStageBrowserOpen'; readonly swarmId: string; readonly open: boolean }

export const ALL_QUICK_FILTER: BoardQuickFilter = { kind: 'all' }
const EMPTY_MILESTONE_IDS: ReadonlySet<string> = new Set<string>()

export const INITIAL_BOARD_VIEW_STATE: BoardViewLocalState = {
  channelFilter: { kind: 'all' },
  quickFilter: ALL_QUICK_FILTER,
  threadFilter: null,
  memberDirection: 'authored',
  searchQuery: '',
  highlightedSeq: null,
  expandedSeqs: new Set<number>(),
  milestones: {
    swarmId: null,
    sectionCollapsed: false,
    expandedIds: EMPTY_MILESTONE_IDS,
  },
  stageBrowserOpenRequestNonce: 0,
  stageBrowserOverride: null,
}

export function resolveMilestonesForSwarm(
  state: BoardViewLocalState,
  swarmId: string,
): MilestonesLocalState {
  if (state.milestones.swarmId === swarmId) {
    return state.milestones
  }
  return {
    swarmId,
    sectionCollapsed: false,
    expandedIds: EMPTY_MILESTONE_IDS,
  }
}

export function boardViewReducer(
  state: BoardViewLocalState,
  command: BoardViewCommand,
): BoardViewLocalState {
  switch (command.type) {
    case 'setChannelFilter':
      return { ...state, channelFilter: command.channel }
    case 'setMemberDirection':
      return { ...state, memberDirection: command.direction }
    case 'setThreadFilter':
      return { ...state, threadFilter: command.threadId, highlightedSeq: null }
    case 'focusThread':
      return {
        ...state,
        channelFilter: { kind: 'all' },
        quickFilter: { kind: 'all' },
        threadFilter: command.threadId,
        searchQuery: '',
        highlightedSeq: null,
      }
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
    case 'toggleMilestonesSection': {
      const current = resolveMilestonesForSwarm(state, command.swarmId)
      return {
        ...state,
        milestones: {
          ...current,
          sectionCollapsed: !current.sectionCollapsed,
        },
      }
    }
    case 'toggleExpandedMilestone': {
      const current = resolveMilestonesForSwarm(state, command.swarmId)
      const next = new Set(current.expandedIds)
      if (next.has(command.id)) next.delete(command.id)
      else next.add(command.id)
      return {
        ...state,
        milestones: {
          ...current,
          expandedIds: next,
        },
      }
    }
    case 'resetMilestonesForSwarm':
      return state.milestones.swarmId === command.swarmId
        ? state
        : {
            ...state,
            threadFilter: null,
            milestones: resolveMilestonesForSwarm(state, command.swarmId),
          }
    case 'jumpSeq':
      return {
        ...state,
        channelFilter: { kind: 'all' },
        quickFilter: { kind: 'all' },
        threadFilter: null,
        searchQuery: '',
        highlightedSeq: command.seq,
      }
    case 'filterAgent':
      return {
        ...state,
        channelFilter: { kind: 'all' },
        quickFilter: { kind: 'agent', agent: command.agent },
        threadFilter: null,
        searchQuery: '',
        highlightedSeq: null,
      }
    case 'requestStageBrowserOpen':
      return {
        ...state,
        stageBrowserOpenRequestNonce: state.stageBrowserOpenRequestNonce + 1,
        stageBrowserOverride: { swarmId: command.swarmId, open: true },
      }
    case 'setStageBrowserOpen':
      return {
        ...state,
        stageBrowserOverride: { swarmId: command.swarmId, open: command.open },
      }
  }
}

export function resolveRovingTabIndex(
  key: string,
  currentIndex: number,
  count: number,
): number | null {
  if (key === 'ArrowRight') return (currentIndex + 1) % count
  if (key === 'ArrowLeft') return (currentIndex - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}
