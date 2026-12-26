export { isSettledSwarmSnapshot } from '@client/state/board-sync/transport/stream-multiplexer'
export { createBoardSyncStore } from './sync-store.ts'
export { resolveSwarmApiBasePath } from '@client/state/board-sync/transport/reconnect-backoff'
export { createFetchBoardTransport } from '@client/state/board-sync/transport/http-sse'
export {
  createEmptyStageSnapshot,
  createStaticBoardSyncState,
  DEFAULT_BOARD_SYNC_MAX_SWARMS,
  IDLE_BOARD_SYNC_STATE,
  SWARM_BOARD_VIEW_TABS,
  type BoardEndpoint,
  type BoardHttpResult,
  type BoardMultiplexObserver,
  type BoardOverviewState,
  type BoardRequest,
  type BoardStreamErrorInfo,
  type BoardStreamObserver,
  type BoardSyncState,
  type BoardSyncStore,
  type BoardTabRequest,
  type BoardTransport,
  type SwarmBoardViewTab,
} from './sync-types.ts'
