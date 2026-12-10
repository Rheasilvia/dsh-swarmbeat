export {
  annotateBoardMessages,
  buildLatestPostByAgentMap,
  deriveBoardAuthors,
  deriveBoardChannels,
  filterBoardMessages,
  isLongBoardMessage,
  type AnnotatedBoardMessage,
  type BoardChannelFilter,
  type BoardMessageFilterCriteria,
  type BoardQuickFilter,
} from './lib/domain/board-filter.ts'
export {
  colorForBoardAgent,
  extractLeadingBoardStatusTag,
  isStrictLegacyBoardWakeEnvelope,
  parseBoardWakePayload,
  type ParsedBoardWakeItem,
  type ParsedBoardWakePayload,
} from './lib/domain/board-wake-parser.ts'
export { deriveOverviewFromBoard } from './lib/domain/derived-overview.ts'
export {
  boundaryIntersection,
  computePillWidth,
  formatEdgeGeometry,
  GRAPH_PILL_HEIGHT,
  GRAPH_SVG_HEIGHT,
  GRAPH_SVG_WIDTH,
  layoutNodes,
  type GraphEdgeGeometry,
  type PositionedGraphNode,
} from './lib/domain/graph-layout.ts'
export {
  computeReplayStepDelayMs,
  deriveGraphTimeline,
  formatDurationSpan,
  type DeriveGraphTimelineInput,
  type GraphPacingMode,
  type GraphReplaySpeed,
  type GraphTimelineEdge,
  type GraphTimelineNode,
  type GraphTimelineSnapshot,
} from './lib/domain/graph-timeline.ts'
export { en, SWARM_LOCALE_NAMESPACE, zh, type SwarmLocaleKey } from './lib/domain/locales.ts'
export {
  canOpenWorkerChat,
  resolveMemberDisplayState,
  workerChatResourceUri,
  workstreamStateLocaleKey,
  type MemberDisplayState,
  type SwarmWorkstreamState,
} from './lib/domain/member-display.ts'
export {
  isSwarmToolName,
  resolveToolStateKey,
  resolveToolTitleKey,
  summarizeToolCardArgs,
  TOOL_CARD_DESCRIPTORS,
  type ToolCardState,
} from './lib/domain/tool-card-descriptors.ts'
export {
  resolveTurnTriggerViewModel,
  type TurnTriggerNodeData,
  type TurnTriggerViewModel,
} from './lib/domain/turn-trigger-view-model.ts'
export {
  SWARM_RUN_NODE_KIND,
  swarmRunConversationDefinition,
} from './lib/dsh/swarm-run-definition.ts'
export {
  SWARM_COMMAND_RULE_ID,
  SWARM_LEGACY_WAKE_RULE_ID,
  swarmCommandUserTextRule,
  swarmLegacyWakeUserTextRule,
} from './lib/dsh/user-text-rules.ts'
export {
  SWARM_SCENARIO_FIXTURES,
  type PreviewScenarioId,
  type SwarmScenarioFixture,
} from './lib/playground/fixtures.ts'
export { createClientTranslator } from './lib/playground/playground-locales.ts'
export { createStaticBoardSyncState } from './lib/state/useBoardSync.ts'
export {
  createInitialSyncSessionState,
  reduceSyncSession,
  type SyncTransitionResult,
} from './lib/state/board-sync-machine.ts'
export type {
  SyncSessionEffect,
  SyncSessionEvent,
  SyncSessionState,
} from './lib/state/board-sync-protocol.ts'
export type {
  BoardOverviewState,
  BoardSyncState,
  SwarmBoardViewTab,
} from './lib/state/board-sync-types.ts'
export {
  SlotErrorBoundary,
  type SlotErrorBoundaryProps,
} from './lib/primitives/SlotErrorBoundary.tsx'
export {
  boardViewReducer,
  INITIAL_BOARD_VIEW_STATE,
  isQuickFilterEqual,
  type BoardViewCommand,
  type BoardViewLocalState,
} from './lib/views/board/board-view-reducer.ts'
export {
  BoardViewProvider,
  useBoardActions,
  useBoardState,
  type BoardViewActions,
  type BoardViewState,
} from './lib/views/board/BoardViewContext.tsx'
export { SwarmBoardTab } from './lib/views/board/SwarmBoardTab.tsx'
export { useBoardController } from './lib/views/board/useBoardController.ts'
export { SwarmCommandCard, SwarmToolCard } from './lib/views/SwarmChatCards.tsx'
export { SwarmCommandPill } from './lib/views/SwarmCommandPill.tsx'
export { SwarmGraphPanel } from './lib/views/graph/SwarmGraphPanel.tsx'
export { graphReplayReducer } from './lib/views/graph/graph-replay-reducer.ts'
export { SwarmLegacyWakeBubble } from './lib/views/SwarmLegacyWakeBubble.tsx'
export { SwarmRunPanel } from './lib/views/SwarmRunPanel.tsx'
export { SwarmSessionSection } from './lib/views/SwarmSessionSection.tsx'
export { SwarmStatusBar } from './lib/views/SwarmStatusBar.tsx'
export { SwarmTurnTriggerView } from './lib/views/SwarmTurnTriggerView.tsx'
