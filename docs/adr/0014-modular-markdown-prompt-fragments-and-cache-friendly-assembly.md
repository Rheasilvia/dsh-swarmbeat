# ADR-0014: Modular Markdown Prompt Fragments and Cache-Friendly Dual-Section Assembly

- Status: Accepted
- Date: 2026-12-11
- Supersedes: Inline JSON single-line prompt blobs in `src/shared/prompts/*.json` and legacy `worker` prepend overrides

## Context

Previously, `dsh-agy-swarm` stored all agent prompts as four single-line escaped JSON files (`coordinator.json`, `worker.json`, `monitor.json`, `narrator.json`) wired together in `src/shared/prompt-builders.ts` via `buildSystemPrompt`:

1. **Unreadable single-line JSON**: Editing or reviewing prompt copy required decoding escaped newlines inside JSON strings.
2. **Negation anti-pattern for `monitor` and `narrator`**: `buildSystemPrompt` prepended `WORKER_SECTION` in front of `MONITOR_SKILL` and `NARRATOR_SKILL`, leaving instructions that said _"Your `<swarm_worker>` instructions do not apply to you"_. Prepending unused worker rules inflated tokens and created contradictory behavioral framing.
3. **Antigravity runtime drift**: Prompts still referenced Antigravity-only tools and paths (`schedule{CronExpression}`, `manage_task`, `<appData>/brain/<conversation>/swarm_overview.html`, checking a `swarm_monitor`/`swarm_narrator` skill list) and `agy-swarm board ...` CLI commands where DSH provides interactive board/graph panels and host-managed monitor ticks.
4. **Prompt caching breaks**: Sibling workers received slightly different combined strings (`You are @{{name}}` embedded inside the shared manual), and narrator overview file paths were concatenated ad hoc inside `DshAgentComposer.composeMember`. That prevented sibling workers from sharing an identical KV-cache prefix across `systemPrompt.section` registrations.

## Decision

1. **Three-layer Markdown fragment layout under `src/shared/prompts/`**:
   - `shared/`: Single-source-of-truth invariants reused across roles (`board-tools.md`, `addressing.md`, `workspaces-and-quota.md`), containing zero per-instance `{{...}}` variables.
   - `roles/`: Standalone role instructions (`coordinator-core.md`, `coordinator-lifecycle.md`, `worker-core.md`, `worker-helpers.md`, `monitor-core.md`, `narrator-core.md`). Every role (`coordinator`, `worker`, `monitor`, `narrator`) is assembled directly without prepending another role's instructions.
   - `capabilities/`: Conditionally included static feature fragments (`channels.md`, `channels-observer.md`, `coordinator-monitor.md`, `coordinator-narrator.md`, `coordinator-open-board.md`).
   - `runtime/`: Trailing instance-specific templates (`member-runtime.md`, `workspace-runtime.md`, `narrator-runtime.md`) interpolated exclusively by a pure TypeScript template helper using `{{var}}` syntax.

2. **Explicit `PromptCapabilities` gating**:
   - `channels` (default `true`): `channel` create/bind/archive and `<swarm_channel>` guidance.
   - `monitor` (default `true`): host-managed monitor stall-watcher guidance for the coordinator.
   - `narrator` (default `false`): narrator overview guidance; DSH currently renders live board/graph UI directly without a narrator agent.
   - `openBoard` (default `true`; DSH host passes `false`): CLI `agy-swarm board --swarm <id>` command guidance when running outside DSH's native board view.

3. **Prompt Caching via dual cohesive DSH `systemPrompt.section` registrations**:
   - `agy-swarm:protocol` (`order: baseOrder + 0`, `interpolate: false`): Strictly static, invariant Markdown concatenation of shared + role + capability fragments with zero instance-specific placeholders. Sibling workers share byte-for-byte identical protocol prefixes.
   - `agy-swarm:runtime` (`order: baseOrder + 1`, `interpolate: false`, omitted when empty): Trailing instance identity (`@{{name}}`), effective role, non-inherit workspace descriptor (`{{workspaceKind}}`, `{{workspacePath}}`), and narrator `{{overviewFile}}`.

4. **Pure build-time `.md` loading & isomorphic boundary preservation**:
   - Lightweight `.md` text loader plugins in `tsdown.config.ts` and `vitest.config.ts` inline Markdown fragments as static string modules during bundling and testing, plus `src/markdown.d.ts` for TypeScript checking.
   - `src/shared/` keeps zero `node:*` or `react` dependencies.

5. **Deep module public API in `@shared/prompts`**:
   - Replace `COORDINATOR_MANUAL`, `WORKER_SECTION`, `MONITOR_SKILL`, `NARRATOR_SKILL`, and `buildWorkerSection` with `assembleSystemPrompt`, `buildSystemPrompt`, `buildMonitorTickPrompt`, `DEFAULT_PROMPT_CAPABILITIES`, and explicit option/result types (`PromptCapabilities`, `BuildSystemPromptOptions`, `AssembledPromptSection`, `AssembledSystemPrompt`, `PromptSectionRole`).

### Amendments

- Production builds of `lib/index.js` emit Brotli-compressed `lib/prompts.br` via `createHostPromptsPlugin` in `tsdown.config.ts` (normalizing globbed relative paths across POSIX and Windows before sorting, decompressing synchronously at host module load via `node:fs` and `node:zlib`), while keeping `createMarkdownTextPlugin` static inlining for development and test builds. `src/shared/` retains zero `node:*` imports, and `tests/integration/bundle.test.ts` verifies byte-for-byte parity plus runtime loading of `lib/index.js`.

## Consequences

- Prompt edits become standard Markdown PRs with readable diffs and zero JSON escaping.
- `monitor` and `narrator` no longer inherit or negate `worker` instructions.
- Sibling workers maximize LLM KV-cache reuse because `agy-swarm:protocol` is invariant across instances, while per-instance identity lives in `agy-swarm:runtime`.
- Host orchestration cleanly passes `openBoard: false` and `overviewFile` through `@shared/prompts` instead of string-concatenating prompt suffixes in `DshAgentComposer`.
