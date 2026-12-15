# 0020. Host deep seams, single authorities, and zero-allowlist adapter testing

- **Status**: Accepted
- **Date**: 2026-12-15
- **Amends**: [ADR-0011](0011-gof-collaborators-lifecycle-state-and-async-board-lock.md), [ADR-0014](0014-modular-markdown-prompt-fragments-and-cache-friendly-assembly.md)
- **Related**: [ADR-0002](0002-subagent-backing-and-peer-fork-fallback.md), [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md), [ADR-0012](0012-dsh-three-domain-layout-at-aliases-and-strict-guardrails.md), [ADR-0017](0017-explicit-forks-and-transcript-boundaries.md), [ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md)

## Context

Following [ADR-0011](0011-gof-collaborators-lifecycle-state-and-async-board-lock.md) through [ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md), an architectural audit of `src/host/` and `src/shared/` surfaced six structural friction points:

1. **Wide orchestrator bag & validation drift**: `CommandRuntime` regressed to a 17-field mutable state bag spanning `orchestrator`, `commands`, `swarm-actions`, `add-preflight`, and `worker-spawn`. Member-name validation (`--` rejection) in `add-preflight.ts` already drifted from `@shared` (`isValidMemberName`) and `board/validation.ts`, while `worker-spawn.ts` and `adapter.ts` executed a redundant dual `initialAssignment` / `deliverTurn` handshake.
2. **Leaky `@host/adapter` seam & fragmented Fork pipeline**: Under [ADR-0017](0017-explicit-forks-and-transcript-boundaries.md), all explicit **Forks** unified onto seeded `agents.create`, leaving `DshAgentAdapterOptions.spawnStrategies` ([ADR-0011 §4](0011-gof-collaborators-lifecycle-state-and-async-board-lock.md)) as a single-adapter seam whose exported `DshSpawnContext` leaked the private `DshSessionRegistry` class through `@host/adapter` and `@host`. Meanwhile, `@host/adapter` exported three internal functions solely for unit tests while repeating contiguous-sequence checks across five fork files.
3. **Scattered DSH host compatibility & shallow `DelegatedBoundary`**: `@deepseek-ai/dsh-session-store` dynamic probing and optional Cordis service lookups were duplicated inconsistently across 12 host files (`projection.ts` and `src/host/adapter/*`). `delegated-permissions` leaked an internal `services` bag and a 3-step `setupInvoked` temporal protocol onto callers, and `src/host/adapter/helpers.ts` mixed single-caller utilities with dead Fork logic.
4. **Wide `Board` & `WakeEngine` interfaces**: `Board` sat at the 400-line ceiling carrying 12 dead or test-only pass-throughs (including a falsely `async createBoard`), and `WakeEngine` publicly exposed 6 internal methods with zero external callers.
5. **Circular adapter back-channel & unwired config**: `DshAgentAdapter.attachOrchestrator` gave the adapter direct access to `SwarmOrchestrator`, splitting prompt assembly across three modules and mutating `Board` directly during `stopSession`. Tool definitions duplicated action/channel/workspace enums from `command-schemas.ts` with untyped `executeTool` returns, and `SwarmPluginConfig.defaultWorkspaceMode` was parsed at startup without being wired into `SwarmOrchestrator`.
6. **`@shared` pass-throughs & unused surface**: `@shared/prompts` forwarded through `prompt-builders.ts` and `prompts/template.ts` while exporting unlisted `renderPromptTemplate`, `@shared` exported ~15 unused symbols alongside DSH-specific `normalizeDshSubagentName`, and touched directories (`src/shared/prompts/runtime/*-runtime.md`, `src/host/plugins/*-plugin.ts`) carried redundant directory-name suffixes.

## Decisions

### 1. Narrow `@host/adapter` and `@host` with zero host test allowlists (Amends ADR-0011 §4)

- Remove `createDefaultDshSpawnStrategies`, `DshMemberSpawnStrategy`, `DshSpawnContext`, `buildSessionHeaderFallback`, `checkSessionLogFallback`, and `normalizeCompletedTurnForkPrefix` from `@host/adapter` and `@host`.
- Consolidate the private **Fork** snapshot capture, reading, validation, and normalization pipeline under `src/host/adapter/fork/` (dropping `fork-` filename prefixes; recursively encapsulated by `host-adapter-entrypoint-boundary` in `.dependency-cruiser.cjs`).
- Provide a narrow compatibility injection hook on `DshAgentAdapterOptions` solely so tests can exercise the DSH `0.2.2-rc.5` log-validation fallback through `DshAgentAdapter.prepareForkSnapshot`. Rewrite `tests/host/fork-tail-normalization.test.ts` to drive every case through `DshAgentAdapter.prepareForkSnapshot` without introducing a `tests/host/unit/` exception in `.dependency-cruiser.cjs`.

### 2. Centralize DSH host compatibility and deepen `DelegatedBoundary`

- Consolidate `@deepseek-ai/dsh-session-store` dynamic probing, `dsh-session` fallback validation, and typed optional Cordis lookups into `src/host/dsh-compat.ts` (peer of `projection.ts` and `service.ts` in the outer host layer).
- Hide Cordis handles and the `setupInvoked` compatibility fallback behind a deeper `DelegatedBoundary` module so spawn paths interact with one scoped capture-and-verify interface.
- Dissolve `src/host/adapter/helpers.ts` into its owning modules, removing dead rollback duplication and the dead Fork branch in `formatInitialAssignmentPrompt`.

### 3. Single authorities for Worker spawning, member-name validation, and `defaultWorkspaceMode`

- Replace `CommandRuntime` with a stateful `WorkerSpawner` collaborator inside `src/host/swarm/orchestrator/` that privately owns `reservedWorkerNames`, `pendingAdds`, and `missedMentions` while keeping reservation acquire and release in one scope; move `finishPending` into `SwarmLifecycle` and return explicit initial-delivery state so `worker-spawn.ts` skips redundant `initialAssignment` + `deliverTurn` calls.
- Move `--` rejection into `@shared` `isValidMemberName` as the single member-name authority, and delete zero-production-caller `Board.validateName` and `Board.validateAdd`.
- Prune dead and test-only pass-throughs on `Board` (including `stateOf`, `parkedOn`, `hasChannel`, `isPaused`, `persistMembers`, `persistRuntime`, `setPaused`, and falsely `async createBoard`) and narrow `WakeEngine` from 12 public methods to its 5-method interface (`park`, `checkStop`, `settleAfterTurn`, `unreadMentions`, `close`), preserving [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md) Tier 2 disk parity and existing seam-level tests.
- Wire `SwarmPluginConfig.defaultWorkspaceMode` from `AgySwarmService` into `SwarmOrchestrator`: when `swarm add` omits `workspace`, ordinary **Workers** (including **Verifiers**) inherit `defaultWorkspaceMode`, while read-only auxiliary roles (**Monitor** and **Narrator**) continue to force `inherit`. Update Harbor documentation ([docs/harbor-evaluation.md](../harbor-evaluation.md) and [docs/specs/harbor-evaluation-infrastructure.md](../specs/harbor-evaluation-infrastructure.md)) to reflect that `defaultWorkspaceMode` is wired, without relaxing Harbor's pinned experiment config schema.

### 4. Eliminate the circular adapter back-channel, share tool enums, and tighten `@shared` (Amends ADR-0014 §5)

- Remove `DshAgentAdapter.attachOrchestrator` so `SwarmOrchestrator` owns all member system-prompt assembly (including cold resume) and records `dsh_last_turn_end` from narrow return values or callbacks rather than letting `DshAgentAdapter` mutate `Board` directly.
- Share canonical `SWARM_ACTION_NAMES`, `SWARM_CHANNEL_OPS`, and `SWARM_WORKSPACE_MODES` between `src/host/plugins/` and `src/host/swarm/orchestrator/`, and type `executeTool` results so tool handlers avoid blind `result['parked']` property probing.
- Collapse `src/shared/prompt-builders.ts` and `src/shared/prompts/template.ts` into `src/shared/prompts.ts`, dropping unlisted `renderPromptTemplate` from `@shared/prompts` while preserving the public [ADR-0014 §5](0014-modular-markdown-prompt-fragments-and-cache-friendly-assembly.md) interface (`assembleSystemPrompt`, `buildSystemPrompt`, `buildMonitorTickPrompt`, `DEFAULT_PROMPT_CAPABILITIES`).
- Move DSH-specific `normalizeDshSubagentName` from `src/shared/mentions.ts` into `src/host/adapter/`, prune zero-caller exports from `@shared`, and remove directory-name stuttering in touched directories (`src/shared/prompts/runtime/{member,narrator,workspace}.md`, `src/host/plugins/{commands,tools}.ts`).

## Considered options

- **Add a `tests/host/unit/` allowlist in `.dependency-cruiser.cjs` and keep direct internal Fork imports**: Rejected so host tests obey the same strict `@host/*` entry-point discipline as production callers and prove `DshAgentAdapter.prepareForkSnapshot` is testable without exposing normalization internals.
- **Use `vi.mock` module mocking instead of a narrow compat hook on `DshAgentAdapterOptions`**: Rejected to avoid brittle module-loader mocks for `@deepseek-ai/dsh-session` across Vitest workers while keeping the compatibility override explicitly typed and narrowly scoped.
- **Leave `defaultWorkspaceMode` unwired, apply it to Monitor/Narrator, or relax Harbor's config schema**: Rejected because an ignored config field silently misleads operators, read-only auxiliary roles must never allocate detached git worktrees by default, and Harbor's pinned matrix explicitly treats `defaultWorkspaceMode` as out of bounds for initial config experiments.

## Consequences

- Host and Shared deepening executes on the dedicated `dev/host-deepening` branch without modifying `GLOSSARY.md` or historical ADR text.
- Client-side deepening (`src/client/`, `playground/`, `tests/client/unit/`) remains out of scope for this branch and is deferred to its own `dev/client-deepening` branch.
