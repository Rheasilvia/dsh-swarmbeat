# ADR 0011: GoF Collaborators, Protocol Lifecycle State Authority, and Async Board Serialization

- **Status**: Accepted
- **Date**: 2026-12-10
- **Deciders**: `dsh-agy-swarm` maintainers

## Context

Following the 400-line decomposition in commit `3d43d1b` and the client layering work in ADR-0008–ADR-0010, a full-repository deep-module and GoF audit exposed five cross-package structural friction points:

1. **Scattered Lifecycle Patches & Role Drift**: Seven coupled lifecycle fields on `SwarmMemberRecord` were mutated via 14 raw `updateMember` calls across `#wake`, `#swarm`, and `#board`, causing `WakeEngine` to leave `phase` stale on `park`/`wake`/`settleAfterTurn`, `setBoardMemberPaused` to skip `'change'` emission, `[done]`/`reopen` to split across unrelated modules, and role checks (`role === 'narrator' || isNarratorName(name)`) to drift in `wake-engine.ts` and `scripted-adapter.ts`.
2. **Wide Mutable State Bags & Unlocked Channel Control Records**: `BoardMutableState` (14 fields + 4 closures), `OrchestratorToolContext` (12 fields + 5 closures), `DshLifecycleContext` (11 fields with a stale `composedAgents` snapshot hazard), and `InternalSwarmEntry` (21 fields mutated via 17 callbacks across store/loader/stream) turned internal decompositions into shallow pass-throughs. In `Board`, channel control records wrote synchronously to `board.jsonl` outside `withLock`, and `DshAgentAdapter` omitted previously allocated DSH subagent names when calling `normalizeDshSubagentName`.
3. **Ad-hoc Tool Switches, Coupled Spawn Paths, & Horizontal Scripted State**: `SwarmOrchestrator` nested 14 tool/action branches across 3 `switch` statements with manual casts and duplicated `added_by` checks; `createDshMemberSession` fused two distinct spawn mechanisms into one 112-line `if/else`; and `ScriptedSwarmAdapter` smeared 4 scenarios across 5 role files sharing one global `ScriptedSimulationState` flag bag.
4. **Client State & View Duplication**: `board-sync-stream` reset `error -> loading` on reconnect without clearing cursors/generation; 4 callers duplicated `useOptionalUiPreferences` fallback state; `useBoardController` relied on 8 `useState` hooks + `followRef` + stringly-typed `BoardQuickFilterToken`; and 10 DSH trigger fallbacks + 4 Swarm tool titles lived inline in TSX views.

## Decisions

1. **Pure Leaf Authorities in `#protocol` (`SwarmMemberPhase`, `member-lifecycle.ts`, `role-policy.ts`, `SWARM_TOOL_NAMES`)**:
   - Define `SWARM_MEMBER_PHASES`, `SWARM_TOOL_NAMES`, `ROLE_CAPABILITIES` + `resolveEffectiveRole` / `getRoleCapabilities` / `isAuxiliaryMember` / `isNarratorMember` / `isMonitorMember`, and the pure member lifecycle state machine (`applyMemberLifecycleTransition`, `deriveMemberState`, `formatMemberParkedOn`, `isMemberWakeBlocked`, `evaluateMemberPostWake`) in `#protocol`.
   - Enforce terminal `killed` invariants and keep `phase` synchronized on every transition across `#board`, `#wake`, `#swarm`, and `#host`.

2. **`Board` Facade Collaborators & Unified Async Write Lock (`#board`)**:
   - Replace `BoardMutableState` and `board-members.ts` with three stateful collaborators (`BoardLog`, `BoardRoster`, `ChannelRegistry`) and readonly `BoardReadView` queries/snapshots while keeping Tier 2 disk parity (ADR-0003: 15-field `members.json`, `runtime.json`, `board.jsonl`, no `channels.json`).
   - Narrow `Board`'s interface: expose readonly `messages` / `head` getters, replace `updateMember` with `transitionMember` / `transitionMemberDetailed` / `updateMemberMetadata`, and convert `createChannel`, `archiveChannel`, `subscribe`, and `unsubscribe` to `async` serialized through `BoardLog.runSerialized(...)` alongside `Board.append`.

3. **Zod-Validated Declarative Command Registry, `SwarmLifecycle`, & Scenario Strategies (`#swarm`)**:
   - Replace `OrchestratorToolContext` and nested tool/action `switch` blocks with `SwarmLifecycle` (co-locating `ensureCoordinator`, `finishSwarm`, `reopenSwarm`, `onTurnStart`, `handleTurnError`), Zod schemas (`orchestrator-command-schemas.ts`), and declarative command tables (`orchestrator-commands.ts`, `orchestrator-swarm-actions.ts`) sharing `requireMemberControl` and automatic `emitStateChanged()` / `open_board` decoration.
   - Transpose `ScriptedSwarmAdapter` policies into 4 vertical, private-state `ScriptedScenarioPolicy` strategies (`default`, `fork`, `quota`, `stall`), deleting `ScriptedSimulationState`.

4. **`DshAgentAdapter` Collaborators & Injectable `DshMemberSpawnStrategy` Seam (`#host`)**:
   - Replace `DshLifecycleContext` with `DshSessionRegistry` (encapsulating bidirectional maps, allocated DSH subagent name tracking to prevent `foo_bar` vs `foo-bar` collisions, `composedAgents`, cleanups, timers, and disposers) and `DshAgentComposer`.
   - Expose `DshMemberSpawnStrategy` via `DshAgentAdapterOptions.spawnStrategies` (defaulting to `[SubagentActivationSpawnStrategy, SeededAgentSpawnStrategy]` per ADR-0002) and move Cordis runtime lookup helpers out of `dsh-model-catalog.ts`.

5. **Client State Machine, Non-Null Prefs Fallback, `boardViewReducer`, & Domain Lookup Tables (`#client`)**:
   - Encapsulate per-swarm sync behind `SwarmSyncSession` running a pure `(state, event) -> { state, effects }` reducer (`board-sync-machine.ts` / `board-sync-transitions.ts`) with separate `streamGeneration` and `requestGeneration` so reconnect from `error` cleanly resets cursors/messages without invalidating the active SSE stream, while preserving the 5-method `BoardSyncStore` and 2-method `BoardTransport` seams (ADR-0008).
   - Replace `useOptionalUiPreferences` with `useResolvedUiPreferencesStore` / `useResolvedUiPreferences` (internal `createMemoryStorageAdapter()` fallback preserving per-`swarmId` isolation).
   - Consolidate board UI commands into pure `boardViewReducer` + domain `BoardQuickFilter` (deleting `BoardQuickFilterToken` and `followRef`), and extract `resolveTurnTriggerViewModel` and `TOOL_CARD_DESCRIPTORS` (keyed by `SWARM_TOOL_NAMES`) into framework-free `#client/domain/*` modules.

## Consequences

- Cross-package invariants (`phase` synchronization, `'change'` emission, `board.jsonl` monotonic serialization, DSH subagent name collision avoidance, and SSE reconnect reset) hold by construction at narrow module seams.
- Every internal package module remains under the 400-line ceiling with zero comments and strict `dependency-cruiser` layering intact.
- Callers of `Board` channel operations (`createChannel`, `archiveChannel`, `subscribe`, `unsubscribe`) and `Board` member updates (`transitionMember` / `updateMemberMetadata`) use async/semantic methods rather than synchronous or raw field-bag mutations.
