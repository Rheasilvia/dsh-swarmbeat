# 0042. DSH 0.4 session lifecycle, Stage code viewer, and multi-directory boundary

**Status** Accepted 2026-12-30 (verified on `dev/dsh-04-enhancements` with full `pnpm run check` across DSH `0.3.0-rc.5` and `0.4.0-rc.1`)

## Context

DeepSeek Harness `0.4.x` introduced three runtime capabilities that interact directly with SwarmBeat's host boundaries and preview surfaces: permanent session deletion with batched `workspace/session-stop` and `workspace/session-deleted` events, the host-provided `code.viewer` CodeMirror 6 Component Factory, and multi-directory workspace environments (`session-environment`) that grant sibling directories to `subagent` sessions at turn start.

## Decision

1. **Workspace session lifecycle (`0.3` and `0.4` behind one provider seam).**
   - Expose a single normalized `registerWorkspaceLifecycleHooks` seam on `DshRuntimeProvider`. The `0.3` adapter wraps `{ sessionId }` into a one-element list; the `0.4` adapter passes `{ sessionIds }` directly and subscribes to `workspace/session-deleted`.
   - Answer `workspace/session-activity` only when an unfinished swarm has active work (any `working` member, pending/queued **Wakeup Signal**, or an active **Monitor**). Fully parked or paused swarms may be archived without `stopActivity`.
   - On `workspace/session-stop`, halt timers and wakes, dispose all managed and direct child Agent handles in parallel within DSH's `deleteReleaseTimeoutMs` (`3_000ms`), and close the **Board** and **Swarm Stage** watcher without marking the **Board** **Finished**, so unarchived sessions keep **Restart Recovery**.
   - On `workspace/session-deleted`, permanently delete the root session's **Board** files, cold cache, and shared SQLite rows (`executor_root_preferences`, `turn_index`), and reclaim clean or verified-handoff **Private roots**. Preserve dirty or unverified-handoff **Private roots** on disk with a warning log, matching DSH's own non-force worktree policy and [ADR-0037](0037-private-workspace-ownership.md).

2. **Explicit `code` **Stage Artifact** reusing DSH `code.viewer` (Variant D1 layout).**
   - Add one unified `code` kind to `StageArtifactKind` covering source files and `.diff`/`.patch` patches, published explicitly via `stage_artifact` only and excluded from passive directory watching. Add a dedicated `Code` filter group to **Stage Browser**.
   - Extend the shared `StageDocumentRenderers` seam with `renderCode`, consumed identically by Board **Swarm Stage**, Stage PiP, and Playground. On `0.4` hosts, `createDshStageDocumentRenderers` delegates `code` artifacts, Markdown `Source` view, and JSON raw fallback to DSH's `renderFactorySlot('code.viewer', ...)` with zero bundled CodeMirror bytes.
   - Adopt the Playground-confirmed **Variant D1 (A+ Hybrid with Floating File Index)** interaction model (captured on branch `prototype/stage-code-viewer`):
     - Non-diff code files, Markdown `Source`, and JSON raw fallback pass straight into `code.viewer` without stacked top toolbars; the `Wrap` toggle lives alongside `StageMetaBar` actions (plus `Copy` when running the `0.3` fallback).
     - `.diff` and `.patch` artifacts add a single slim 28px bar directly above `code.viewer` showing aggregate `+N`/`-M` counts (prefixed with `~` when truncated at the 512 KB preview cap), a green/red ratio bar (omitted in compact PiP), the active hunk badge (`@@ L<n> (i/k)` with hover header), `▲`/`▼` hunk navigation wired to `scrollportRef` (`revealLine`), and `Wrap` (plus `Copy` on `0.3` fallback).
     - When a unified diff modifies more than one file, the slim bar adds a left-side `N files ▾` toggle pill (omitted for single-file diffs) that opens an absolutely positioned floating file-index popover over the viewer without shrinking code height. The popover includes a filter input at 6+ files, per-file `M`/`A`/`D` status, path + bold filename, and colored `+N`/`-M` counts; clicking a file jumps via `revealLine` and closes the popover, and `Escape` or outside click dismisses it.
   - Verify structural compatibility against `@deepseek-ai/dsh-client-ui-code-viewer/client` in `types/dsh-04/contract-check.ts` while keeping `src/client/` free of `0.4`-only package imports so `typecheck:03` stays green.
   - On `0.3` hosts or chunk-load failure, fall back to a dependency-free monospace renderer with line numbers and `.diff`/`.patch` (`+`/`-`/`@@`) tinting, zero bundled CodeMirror bytes, and calibrated host/client/archive budgets.

3. **Multi-directory environment preflight guard.**
   - Keep [isolation.ts](../../src/host/adapter/isolation.ts) fail-closed against `additionalWritableRoots` outside assigned **Private roots**.
   - Detect a **Multi-Directory Environment** during `dsh-04` preflight before allocating any `share` or `branch` **Private root**, returning a structured error instructing the **Coordinator** and user to use an **Inherited workspace** (`inherit`) or a single-directory workspace. Add one concise rule to the `swarm-ops` skill prompt. Multi-directory concurrent **Private root** isolation remains out of scope until upstream `session-environment` supports opting isolated subagents out of inherited sibling roots.

## Considered options

- **Force-deleting dirty Private roots on `workspace/session-deleted`**: Rejected because permanent chat deletion should not silently destroy unmerged user code, and DSH's own `worktree` service avoids `--force` reclamation.
- **Marking the Board Finished on `workspace/session-stop`**: Rejected because DSH intentionally dispatches the same event for archive-with-stop and deletion; marking **Finished** would break **Restart Recovery** after unarchive.
- **Relaxing `verifyIsolatedBoundary` for `session-environment` roots**: Rejected because it would allow isolated `branch`/`share` workers to write sibling repositories directly.
- **Splitting `code` and `diff` into two wire kinds**: Rejected because `code.viewer` resolves language and unified-diff highlighting from `path`, so one `code` kind avoids duplicating viewer routing and wire schemas.
- **Alternative Stage code/diff layouts prototyped on `prototype/stage-code-viewer` (Variants A, B, C, inline drawer, and D2 native `<select>`)**: Pure passthrough (A) omitted at-a-glance diff `+N`/`-M` stats; always-on top strip (B) and heavy review header (C) duplicated `StageMetaBar` or added stacked toolbars; an inline expanded file drawer compressed the code viewport vertically; native `<select>` (D2) lacked colored per-file stats, search filtering, and clean truncation in narrow PiP.

## Consequences

- Deleting an active or forked swarm session in DSH `0.4` releases child write locks within the 3-second deletion timeout and removes orphaned **Board** and SQLite records while protecting dirty **Private roots**.
- Code and diff artifacts render with CodeMirror 6 syntax highlighting, search, and copy on DSH `0.4` with zero bundled CodeMirror bytes under calibrated host, client, and archive budgets, scale smoothly from single-file patches to multi-file diffs, and degrade cleanly on DSH `0.3`.
- Multi-directory workspace users receive an immediate preflight explanation instead of a late worktree creation + rollback + `unauthorized_extra_root` failure.

## Bundle and archive budget amendment

This decision adds workspace session lifecycle hooks (`workspace/session-activity`, bounded `workspace/session-stop`, and `workspace/session-deleted` with safe **Private root** reclamation and SQLite purge), explicit `code` **Stage Artifact** routing with Variant D1 diff parsing and floating file-index UI, the DSH `0.4` `code.viewer` bridge, and the zero-dependency `0.3`/failure fallback renderer. It bundles zero CodeMirror bytes and adds no runtime dependencies. The shared host entry, client bundle, and packed archive exceed the [previous host/archive limits](0037-private-workspace-ownership.md) and [client bundle caps](0033-dsh-host-admission-and-adapters.md); all provider chunks (`lib/providers/dsh-03.js`, `lib/providers/dsh-04.js`, `lib/providers/shared.js`), `lib/commands.js`, `lib/tools.js`, and compressed prompt assets (`lib/prompts.br <= 7_000`) remain within their existing limits.

| Artifact in bytes         | Previous limit | Measured candidate |     Limit |
| ------------------------- | -------------: | -----------------: | --------: |
| `lib/index.js`            |      `435_000` |            445,885 | `448_000` |
| Host entry gzip level 9   |      `136_000` |            139,569 | `141_000` |
| `lib/client.js`           |      `532_000` |            548,916 | `552_000` |
| Client entry gzip level 9 |      `151_000` |            154,725 | `156_000` |
| Packed archive            |      `356_000` |            366,043 | `368_000` |

Reproduce with the same lockfile, Node, and pnpm on each revision by running `pnpm run build` and `pnpm --config.ignore-scripts=true pack`. The [bundle](../../tests/integration/bundle.test.ts) and [archive](../../tests/integration/release.test.ts) tests enforce these limits, and [model context](0038-model-context-budget.md) ceilings remain unchanged.
