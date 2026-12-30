# 0042. DSH 0.4 session lifecycle, Stage code viewer, and multi-directory boundary

**Status** Proposed 2026-12-30 (Stage UI layout pending Playground prototype confirmation)

## Context

DeepSeek Harness `0.4.x` introduced three runtime capabilities that interact directly with SwarmBeat's host boundaries and preview surfaces: permanent session deletion with batched `workspace/session-stop` and `workspace/session-deleted` events, the host-provided `code.viewer` CodeMirror 6 Component Factory, and multi-directory workspace environments (`session-environment`) that grant sibling directories to `subagent` sessions at turn start.

## Decision

1. **Workspace session lifecycle (`0.3` and `0.4` behind one provider seam).**
   - Expose a single normalized `registerWorkspaceLifecycleHooks` seam on `DshRuntimeProvider`. The `0.3` adapter wraps `{ sessionId }` into a one-element list; the `0.4` adapter passes `{ sessionIds }` directly and subscribes to `workspace/session-deleted`.
   - Answer `workspace/session-activity` only when an unfinished swarm has active work (any `working` member, pending/queued **Wakeup Signal**, or an active **Monitor**). Fully parked or paused swarms may be archived without `stopActivity`.
   - On `workspace/session-stop`, halt timers and wakes, dispose all managed and direct child Agent handles in parallel within DSH's `deleteReleaseTimeoutMs` (`3_000ms`), and close the **Board** and **Swarm Stage** watcher without marking the **Board** **Finished**, so unarchived sessions keep **Restart Recovery**.
   - On `workspace/session-deleted`, permanently delete the root session's **Board** files, cold cache, and shared SQLite rows (`executor_root_preferences`, `turn_index`), and reclaim clean or verified-handoff **Private roots**. Preserve dirty or unverified-handoff **Private roots** on disk with a warning log, matching DSH's own non-force worktree policy and [ADR-0037](0037-private-workspace-ownership.md).

2. **Explicit `code` **Stage Artifact** reusing DSH `code.viewer`.**
   - Add one unified `code` kind to `StageArtifactKind` covering source files and `.diff`/`.patch` patches, published explicitly via `stage_artifact` only and excluded from passive directory watching. Add a dedicated `Code` filter group to **Stage Browser**.
   - Extend the shared `StageDocumentRenderers` seam with `renderCode`, consumed identically by Board **Swarm Stage**, Stage PiP, and Playground. On `0.4` hosts, `createDshStageDocumentRenderers` delegates `code` artifacts, Markdown `Source` view, and JSON raw fallback to DSH's `renderFactorySlot('code.viewer', ...)` with zero bundled CodeMirror bytes.
   - Verify structural compatibility against `@deepseek-ai/dsh-client-ui-code-viewer/client` in `types/dsh-04/contract-check.ts` while keeping `src/client/` free of `0.4`-only package imports so `typecheck:03` stays green.
   - On `0.3` hosts or chunk-load failure, fall back to a dependency-free monospace renderer with line numbers and `.diff`/`.patch` (`+`/`-`/`@@`) tinting within existing bundle limits.

3. **Multi-directory environment preflight guard.**
   - Keep [isolation.ts](../../src/host/adapter/isolation.ts) fail-closed against `additionalWritableRoots` outside assigned **Private roots**.
   - Detect a **Multi-Directory Environment** during `dsh-04` preflight before allocating any `share` or `branch` **Private root**, returning a structured error instructing the **Coordinator** and user to use an **Inherited workspace** (`inherit`) or a single-directory workspace. Add one concise rule to the `swarm-ops` skill prompt. Multi-directory concurrent **Private root** isolation remains out of scope until upstream `session-environment` supports opting isolated subagents out of inherited sibling roots.

## Considered options

- **Force-deleting dirty Private roots on `workspace/session-deleted`**: Rejected because permanent chat deletion should not silently destroy unmerged user code, and DSH's own `worktree` service avoids `--force` reclamation.
- **Marking the Board Finished on `workspace/session-stop`**: Rejected because DSH intentionally dispatches the same event for archive-with-stop and deletion; marking **Finished** would break **Restart Recovery** after unarchive.
- **Relaxing `verifyIsolatedBoundary` for `session-environment` roots**: Rejected because it would allow isolated `branch`/`share` workers to write sibling repositories directly.
- **Splitting `code` and `diff` into two wire kinds**: Rejected because `code.viewer` resolves language and unified-diff highlighting from `path`, so one `code` kind avoids duplicating viewer routing and wire schemas.

## Consequences

- Deleting an active or forked swarm session in DSH `0.4` releases child write locks within the 3-second deletion timeout and removes orphaned **Board** and SQLite records while protecting dirty **Private roots**.
- Code and diff artifacts render with CodeMirror 6 syntax highlighting, search, and copy on DSH `0.4` without expanding the client bundle past [ADR-0033](0033-dsh-host-admission-and-adapters.md) caps, and degrade cleanly on DSH `0.3`.
- Multi-directory workspace users receive an immediate preflight explanation instead of a late worktree creation + rollback + `unauthorized_extra_root` failure.
