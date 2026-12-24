import { createContext, useContext, type ReactNode } from 'react'
import type {
  BoardSearchDirection,
  DecoratedBoardMessage,
  StageSnapshot,
  SwarmMemberView,
  SwarmProjectionSnapshot,
} from '@shared'
import type { SessionTokenUsageSnapshot } from '@client/domain/token-usage'
import type { BoardOverviewState } from '@client/state/board-sync'
import type { AnnotatedBoardMessage, BoardChannelFilter, BoardQuickFilter } from './filter.ts'
import type { StageSelectionState } from './stage-state.ts'

export interface BoardViewState {
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly overview: BoardOverviewState
  readonly stage: StageSnapshot
  readonly stageSelection: StageSelectionState
  readonly annotatedMessages: readonly AnnotatedBoardMessage[]
  readonly channels: readonly string[]
  readonly authors: readonly string[]
  readonly knownSeqs: ReadonlySet<number>
  readonly latestPostByAgent: ReadonlyMap<string, DecoratedBoardMessage>
  readonly channelFilter: BoardChannelFilter
  readonly quickFilter: BoardQuickFilter
  readonly threadFilter: string | null
  readonly memberDirection: BoardSearchDirection
  readonly searchQuery: string
  readonly follow: boolean
  readonly highlightedSeq: number | null
  readonly expandedSeqs: ReadonlySet<number>
  readonly milestonesSectionCollapsed: boolean
  readonly expandedMilestoneIds: ReadonlySet<string>
  readonly stageBrowserOpenRequestNonce: number
  readonly stageBrowserOverride: { readonly swarmId: string; readonly open: boolean } | null
  readonly sessionUsage?: SessionTokenUsageSnapshot
}

export interface BoardViewActions {
  readonly setChannelFilter: (next: BoardChannelFilter) => void
  readonly toggleQuickFilter: (next: BoardQuickFilter) => void
  readonly setMemberDirection: (next: BoardSearchDirection) => void
  readonly setThreadFilter: (threadId: string | null) => void
  readonly focusThread: (threadId: string) => void
  readonly setSearchQuery: (next: string) => void
  readonly toggleFollow: () => void
  readonly toggleExpandedSeq: (seq: number) => void
  readonly toggleMilestonesSection: () => void
  readonly toggleExpandedMilestone: (id: string) => void
  readonly jumpSeq: (seq: number) => void
  readonly getInitialScrollOffset: () => number
  readonly setScrollOffset: (offset: number) => void
  readonly selectStageArtifact: (artifactId: string) => void
  readonly toggleStageLive: () => void
  readonly setStageMediaPlaying: (artifactId: string, playing: boolean) => void
  readonly openStageArtifact: (artifactId: string) => void
  readonly openStageBrowser: () => void
  readonly setStageBrowserOpen: (open: boolean) => void
  readonly popOutStageToPip: () => void
  readonly onOpenWorkerChat?: (member: SwarmMemberView) => void
}

const BoardStateContext = createContext<BoardViewState | null>(null)
const BoardActionsContext = createContext<BoardViewActions | null>(null)

export interface BoardViewProviderProps {
  readonly state: BoardViewState
  readonly actions: BoardViewActions
  readonly children: ReactNode
}

export function BoardViewProvider({ state, actions, children }: BoardViewProviderProps) {
  return (
    <BoardActionsContext.Provider value={actions}>
      <BoardStateContext.Provider value={state}>{children}</BoardStateContext.Provider>
    </BoardActionsContext.Provider>
  )
}

export function useOptionalBoardState(): BoardViewState | null {
  return useContext(BoardStateContext)
}

export function useOptionalBoardActions(): BoardViewActions | null {
  return useContext(BoardActionsContext)
}

export function useBoardState(): BoardViewState {
  const value = useContext(BoardStateContext)
  if (value === null) {
    throw new Error('useBoardState must be used within BoardViewProvider')
  }
  return value
}

export function useBoardActions(): BoardViewActions {
  const value = useContext(BoardActionsContext)
  if (value === null) {
    throw new Error('useBoardActions must be used within BoardViewProvider')
  }
  return value
}
