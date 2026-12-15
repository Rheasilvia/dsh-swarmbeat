export { useBoardSync } from './hooks/useBoardSync.ts'
export {
  createBoardSyncStore,
  createFetchBoardTransport,
  createStaticBoardSyncState,
  DEFAULT_BOARD_SYNC_MAX_SWARMS,
  IDLE_BOARD_SYNC_STATE,
  type BoardEndpoint,
  type BoardHttpResult,
  type BoardOverviewState,
  type BoardRequest,
  type BoardStreamObserver,
  type BoardSyncState,
  type BoardSyncStore,
  type BoardTransport,
  type EventSourceLike,
  type SwarmBoardViewTab,
} from './state/board-sync/index.ts'
