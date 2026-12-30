import './components/tokens.module.css'
import './components/primitives.module.css'
export {
  MemberAvatar,
  MemberAvatarSvg,
  MemberIdentityTag,
  type MemberAvatarProps,
  type MemberAvatarSvgProps,
  type MemberIdentityTagProps,
} from './components/MemberAvatar.tsx'
export { SwarmGlyph } from './components/SwarmIcons.tsx'
export { SwarmBoardTab } from './features/board/SwarmBoardTab.tsx'
export type {
  StageCodeRendererInput,
  StageCodeScrollNavigation,
  StageDocumentRenderers,
} from './features/stage/SwarmStagePane.tsx'
export {
  classifyDiffLines,
  isUnifiedDiffPath,
  type DiffLineKind,
} from '@client/features/stage/viewers/diff'
export {
  SwarmStagePipWindow,
  type SwarmStagePipWindowProps,
} from '@client/features/stage/pip/SwarmStagePipWindow'
export {
  clampPipGeometry,
  computePipAnchorInset,
  DEFAULT_PIP_ANCHOR,
  NARROW_PANE_BREAKPOINT,
  type PipAnchorInset,
  type PipHostLayout,
} from '@client/features/stage/pip/geometry'
export {
  resolveMemberSessionId,
  type SessionTokenUsageEntry,
  type SessionTokenUsageSnapshot,
  type TokenUsageBuckets,
} from '@client/domain/usage'
export { SwarmGraphPanel } from './features/graph/SwarmGraphPanel.tsx'
export { deriveHiveSummary } from '@client/features/graph/layout/hive'
export { SwarmCommandCard, SwarmToolCard } from './features/chat/SwarmChatCards.tsx'
export { SwarmCommandPill } from './features/chat/SwarmCommandPill.tsx'
export {
  SwarmHistoricalCommandRow,
  type SwarmHistoricalCommandRowProps,
} from './features/chat/SwarmHistoricalCommandRow.tsx'
export { SwarmLegacyWakeBubble } from './features/chat/SwarmLegacyWakeBubble.tsx'
export { SwarmTurnTriggerView } from './features/chat/SwarmTurnTriggerView.tsx'
export { SwarmTurnProcessView } from './features/chat/SwarmTurnProcessView.tsx'
export { SwarmTurnTailWaiting } from './features/chat/SwarmTurnTailWaiting.tsx'
export {
  SwarmInputPlaceholder,
  type SwarmInputPlaceholderProps,
} from './features/session/SwarmInputPlaceholder.tsx'
export {
  SwarmPromptFillButton,
  type SwarmPromptFillButtonProps,
} from './features/session/SwarmPromptFillButton.tsx'
export {
  createPromptSuggestionDismissalStore,
  resolvePromptSuggestion,
  type PromptSuggestionDismissalStore,
  type PromptSuggestionOrigin,
  type PromptSuggestionSessionDismissal,
  type ResolvedPromptSuggestion,
  type ResolvePromptSuggestionContext,
} from '@client/domain/suggestions'
export { SwarmSessionSection } from './features/session/SwarmSessionSection.tsx'
export {
  SwarmSettingsPopover,
  type SwarmSettingsPopoverProps,
} from '@client/features/session/settings/SwarmSettingsPopover'
export {
  IDLE_SWARM_SESSION_EXECUTOR,
  IDLE_SWARM_SETTINGS_CATALOG,
  type SwarmExecutorSaveResult,
  type SwarmSessionExecutorState,
  type SwarmSettingsCatalogState,
} from '@client/features/session/settings/catalog'
export {
  assignSwarmSettingsField,
  DEFAULT_SWARM_SETTINGS_VALUES,
  type SwarmSettingsFormSnapshot,
  type SwarmSettingsMutationOp,
  type SwarmSettingsValues,
} from '@client/features/session/settings/draft'
export { SwarmStatusBar } from './features/session/SwarmStatusBar.tsx'
export {
  CanvasZoomControls,
  type CanvasZoomControlsProps,
} from './components/CanvasZoomControls.tsx'
export {
  CANVAS_ZOOM_MAX,
  CANVAS_ZOOM_MIN,
  IDENTITY_VIEWPORT,
  formatViewBox,
  type CanvasViewport,
  type CanvasZoomControlsState,
  type ViewBoxRect,
} from '@client/domain/viewport'
export {
  useCanvasLayoutState,
  useCanvasViewport,
  type CanvasLayoutState,
  type CanvasSvgHandlers,
  type UseCanvasViewportOptions,
  type UseCanvasViewportResult,
} from './hooks/useCanvasViewport.ts'
export { SlotErrorBoundary } from './components/SlotErrorBoundary.tsx'
export { en, zh, type SwarmLocaleKey } from './domain/locales/index.ts'
