# 0009. Client layers, versioned preferences, board virtualization, and shared UI primitives

- Status: Accepted
- Date: 2026-12-10
- Deciders: `dsh-agy-swarm` maintainers

## Context

After [ADR-0008](0008-client-board-sync-store-and-protocol-wire-schemas.md) centralized protocol validation and sidebar sync, four issues remained in `src/packages/client/` and `playground/`.

1. `client/lib/` had a flat layout with no internal dependency rules. The production build graph included `fixtures.ts` and `playground.*` translations. The playground entry `preview.tsx` also exported nearly 30 test helpers. Several slots in `mount.ts` repeated the same `useSessions` projection selection and wrapper logic.
2. Refreshing or changing tabs reset Graph filters and playback controls, Board follow mode, manual `SwarmRunPanel` expansion, and the playground theme, language, and scenario.
3. `SwarmBoardTab` (822 lines) and `SwarmGraphPanel` (693 lines) mixed derived data, layout, scrolling, and multiple views. Long boards mounted every row. Hovering over a node redrew the whole panel. Follow mode left a stale sequence highlight, member filtering was case sensitive, and inline code containing `[done]` or `@all` generated false matches.
4. Multiple views duplicated icons and Markdown styles. `SwarmTurnTriggerView` and `SwarmLegacyWakeBubble` interpreted wake notices differently. Six views disagreed on member state, including stale `finished` and `paused` states in the status bar and raw enum values in Overview. Slots lacked error boundaries. The graph lacked keyboard navigation for edges and styles lacked reduced-motion support. The unused `SwarmTurnTailCard` and obsolete translations remained.

## Decisions

### Separate client responsibilities

Organize `src/packages/client/lib/` into six directories. Use `.dependency-cruiser.cjs` to enforce dependency direction and keep files out of the top level of `lib/`.

- `domain/` contains pure derivations and dictionaries without React.
- `state/` contains in-memory sync and versioned preferences.
- `primitives/` contains `SwarmIcons`, `BoardMarkdown`, `BoardWakeNotice`, and `SlotErrorBoundary`.
- `views/` contains `board/`, `graph/`, and session cards.
- `dsh/` contains `mount.ts`, `slot-wrappers.ts`, `user-text-rules.ts`, and `swarm-run-definition.ts`.
- `playground/` holds isolated preview fixtures and translations. Both `dsh/` and `client/index.ts` must remain independent of it.

Keep `src/packages/client/index.ts` and `src/client.ts` limited to `inject` and `apply`. Limit `preview.tsx` to `SwarmPlaygroundWorkbench` and playground preferences. Move test imports to the unpublished `src/packages/client/testing.ts` and `src/packages/client/prefs.ts` entry points. Check in `tests/bundle.test.ts` that playground content stays out of `lib/client.js`.

### Store preferences separately

Use `createVersionedStorageStore` with an injectable `StorageAdapter`, a `version` envelope, Zod validation, stable snapshots under `Object.is`, and cross-tab `storage` events. Fall back safely on corruption, storage exceptions, and `QuotaExceededError`. Under ADR-0003, Board and Roster facts stay out of `localStorage`.

Keep two keys so the production bundle can exclude the playground schema.

- `dsh-agy-swarm:ui-prefs:v1` stores Graph controls (`hideInactive`, `expandAll`, `pacing`, `speed`), `board.follow`, and an LRU of at most 16 swarms keyed by `swarmId`. Each entry holds `activeTab` and the `SwarmRunPanel` override `{ phaseKey, open }`. Keep search terms, channel and quick filters, and expanded rows in memory so reopening a board cannot silently hide messages.
- `dsh-agy-swarm:playground-prefs:v1` stores `theme`, `locale`, `scenario`, `overviewMode`, `syncMode`, and `boardTab`. A null theme follows `prefers-color-scheme`. Synchronize `html[lang]` with the locale.

### Limit rendering work and correct three behaviors

Use `@tanstack/react-virtual` as a development dependency and externalize it through `PLATFORM_MODULES` in `tsdown.config.ts`. Virtualize `SwarmBoardFeed`, defer search with `useDeferredValue(searchQuery)`, memoize rows with `React.memo`, and scroll locally with `scrollToIndex`. Handle zero-height `observeElementRect` results in `jsdom`.

Extract pure functions into `board-filter.ts` and `graph-layout.ts`. Keep playback and selection in `graphReplayReducer` within `SwarmGraphPanel`. Keep `hoveredNodeId` local to `SwarmGraphCanvas`.

Clear `highlightedSeq` when enabling Follow. Match `Filter @agent` case insensitively while retaining display names. Reuse `stripCode` and `parseMentions` from `protocol` in `derived-overview` and `graph-timeline` to ignore inline and fenced code.

### Share rendering and isolate failures

Share `SwarmIcons`, `BoardMarkdown` with its own CSS Module and block or phrasing mode, and `BoardWakeNotice`. Use `resolveMemberDisplayState`, `canOpenWorkerChat`, and `workerChatResourceUri` for consistent states, translations, and navigation.

Wrap all DSH slots in `mount.ts` with `SlotErrorBoundary`. Preserve trigger text if the `priority: -10` override for `turn-trigger` crashes. Support `prefers-reduced-motion`, `:focus-visible`, accessible graph names through `aria-label` and `<title>`, and keyboard activation of edges. Remove `SwarmTurnTailCard` and all 13 obsolete translation entries found during cleanup.

## Consequences

Automated checks enforce dependency boundaries, playground isolation, and the zero-comment rule. Scrolling, hover updates, and frequent notices redraw smaller parts of the UI. Slot failures stay local and user preferences survive navigation and refreshes.
