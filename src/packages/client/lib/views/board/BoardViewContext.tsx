import { createContext, useContext, type ReactNode } from 'react'
import type { DecoratedBoardMessage, SwarmMemberView, SwarmProjectionSnapshot } from '#protocol'
import type { AnnotatedBoardMessage } from '#client/domain/board-filter'
import type { BoardOverviewState, SwarmBoardViewTab } from '#client/state/board-sync-types'

export type BoardQuickFilterToken =
  '__all__' | '__milestones__' | '__checkpoint__' | '__done__' | `agent:${string}`

export interface BoardViewState {
  readonly swarmId: string
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly overview: BoardOverviewState
  readonly annotatedMessages: readonly AnnotatedBoardMessage[]
  readonly channels: readonly string[]
  readonly authors: readonly string[]
  readonly knownSeqs: ReadonlySet<number>
  readonly latestPostByAgent: ReadonlyMap<string, DecoratedBoardMessage>
  readonly activeTab: SwarmBoardViewTab
  readonly channelFilter: string
  readonly quickFilter: BoardQuickFilterToken
  readonly searchQuery: string
  readonly follow: boolean
  readonly highlightedSeq: number | null
  readonly expandedSeqs: ReadonlySet<number>
}

export interface BoardViewActions {
  readonly selectTab: (tab: SwarmBoardViewTab) => void
  readonly setChannelFilter: (next: string) => void
  readonly setQuickFilter: (next: BoardQuickFilterToken) => void
  readonly setSearchQuery: (next: string) => void
  readonly toggleFollow: () => void
  readonly toggleExpandedSeq: (seq: number) => void
  readonly jumpSeq: (seq: number) => void
  readonly filterAgent: (agent: string) => void
  readonly getInitialScrollOffset: () => number
  readonly setScrollOffset: (offset: number) => void
  readonly onRetry?: () => void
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
