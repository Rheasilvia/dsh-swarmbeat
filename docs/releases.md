<p align="center">
  <a href="../README.md"><img src="brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat"></a>
</p>
<p align="center"><strong>Release history and screenshots</strong></p>
<p align="center">English · <a href="releases.zh.md">简体中文</a> · <a href="../README.md">README</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases">GitHub Releases</a></p>

Release notes, ADRs, and screenshots for SwarmBeat versions. See [README](../README.md) for setup and usage.

## v0.3.7

[GitHub Release `v0.3.7`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.7) · [ADR-0036](adr/0036-explicit-board-delivery.md) · [ADR-0038](adr/0038-model-context-budget.md)

- **Choose who receives the message.** In the root chat, an `@` mention gives the coordinator context about a member. Use `/tell <member> <message>` to post directly to one worker or verifier on the shared board. The command starts no coordinator turn. An addressed reply can wake the coordinator.
- **Find the original text in both chats.** A successful delivery shows the recipient, text and post number in the root chat and opens the member's chat. Reopen it from a saved receipt without resending. A failed command shows the reason and leaves the sidebar alone.
- **Keep standby and review separate.** Members wait for messages addressed to them by default. After a restart, a coordinator responding to a board wake can revive a stopped verifier for a current independent submission assigned to that verifier. The host checks again when the coordinator sends the request. You can still ask directly for standby. Use `resume` for a manual pause.
- **Make handoffs easier to verify.** Assignments include the reply address. The tools distinguish progress updates from review submissions and tell owners when to refresh a task revision. Verifiers get additional checks on file paths and working directories.

## v0.3.6

[GitHub Release `v0.3.6`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.6) · [ADR-0042](adr/0042-dsh-04-session-lifecycle-stage-code-viewer-and-multidir-boundary.md)

- **Workspace session activity, bounded stop, and permanent deletion across DSH 0.3 and 0.4.** Normalized `workspace/session-activity`, `workspace/session-stop` (`{ sessionId }` on `0.3` and `{ sessionIds }` on `0.4`), and `workspace/session-deleted` (`0.4`) behind one runtime provider seam. Active work is reported only when an unfinished swarm has a working member (including `stopping`/`unconfirmed` manual pauses), a queued wakeup, or an active Monitor. Stopping a session aborts in-flight activations and releases child handles in parallel within DSH's 3-second budget without marking the Board Finished so Restart Recovery stays intact. Permanent deletion clears Board files, cold caches, and shared SQLite rows (`executor_root_preferences`, `turn_index`), reclaims clean or verified-handoff Private roots, and preserves dirty or unverified Private roots on disk with a warning log.
- **Explicit `code` Stage Artifacts with DSH 0.4 `code.viewer` and Variant D1 navigation.** Added a unified `code` artifact kind for 42 source and `.diff`/`.patch` extensions (explicit via `stage_artifact` only, excluded from passive directory watching, served as `text/plain; charset=utf-8` with `nosniff` and bounded 512 KB previews) plus a bilingual **Code** filter group in **Stage Browser**. Shared `StageDocumentRenderers.renderCode` across Board Stage, Stage PiP, and Playground for `code` artifacts, Markdown `Source`, and JSON raw fallbacks—delegating reactively to DSH 0.4's `code.viewer` with zero bundled CodeMirror bytes and falling back to a dependency-free line/diff viewer on DSH 0.3 or chunk failure. Ordinary code keeps a clean passthrough with `Wrap` in `StageMetaBar`; `.diff`/`.patch` files add a 28px diff bar (`+N`/`-M`, `~` truncation marker, hunk jump via `revealLine`), and multi-file diffs add a floating filterable file-index popover that adapts cleanly to compact PiP without shrinking code height.
- **Early multi-directory workspace preflight guard on DSH 0.4.** Rejects isolated `branch`/`share` worker allocation before creating worktrees or private copies when a DSH 0.4 `Multi-Directory Environment` mounts two or more directories (`multi_dir_workspace_unsupported`), guiding the Coordinator to `inherit` or a single-directory workspace while keeping `inherit` working and confinement fail-closed. Added a concise operational rule to `swarm-ops` within existing ADR-0038 model context budgets.

## v0.3.5

[GitHub Release `v0.3.5`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.5) · [#28](https://github.com/Rheasilvia/dsh-swarmbeat/issues/28)

- **Keep existing files out of Stage while catching startup writes.** Stage records the start time before opening `fs.watch`. A follow-up scan and a short grace period let Stage pick up files written during startup even if the initial scan saw them first. Stale notifications expire after the grace period.
- **Handle incomplete scans and metadata changes.** If the initial scan reaches the 10,000-entry limit or a directory read fails with an error other than `ENOENT`, Stage rechecks queued subdirectories and uses timestamps to identify older files. For files it already tracks, the fingerprint includes the file ID (`ino`), size and modification time (`mtimeMs`). A change to `ctimeMs` alone leaves that fingerprint unchanged.
- **Scope passive discovery to active members in the same workspace.** Stage watchers check that an active member belongs to the watched workspace root before attributing passive file events, keeping edits in unrelated roots or idle shared directories off the Stage.
- **Clarify Chinese Overview Reel fallback labels.** When no explicit Stage delivery exists yet, Chinese UI labels display `自动发现预览卷` and `自动发现` instead of reusing the explicit delivery label (`交付预览卷`).

## v0.3.4

[GitHub Release `v0.3.4`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.4)

- **Check delivery by recipient.** The Board records the targets chosen at send time. A receipt distinguishes a wake attempt, admission and a read. The host rechecks pending deliveries after a pause or reassignment. Only an explicit resume can restart a manually paused member. See [ADR-0036](adr/0036-explicit-board-delivery.md).
- **Keep private work until handoff.** Each private copy has its own identity. Specify the input paths for a new copy. Before releasing it, reconcile changed files and deletions with the destination. Stage uses the source workspace to distinguish files with the same name. See [ADR-0037](adr/0037-private-workspace-ownership.md).
- **Verify the latest work.** Independent tasks reserve capacity for both roles. The owner submits evidence to the assigned Verifier. Changing the assignment invalidates that submission. The Coordinator decides when to close the board after acceptance. See [ADR-0039](adr/0039-independent-review.md).
- **Spend fewer turns on monitoring.** Passive mode reports diagnostics in memory. Active mode can call a separate Monitor once per unchanged incident. The host checks the work again before delivering an alert and drops stale wakeups. See [ADR-0040](adr/0040-monitor-decisions.md).
- **Use the same package on DSH 0.3 and 0.4.** Each adapter is checked against its own SDK. Both share delivery, review and workspace rules. The supported host range is unchanged. See [ADR-0041](adr/0041-dsh-adapter-contracts.md).

## v0.3.3

[GitHub Release `v0.3.3`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.3)

- **DSH 0.3 and 0.4 share one package.** On startup, SwarmBeat selects the adapter for the installed host. The 0.4 adapter supports `0.4.0-rc.1` and later `0.4.0` release candidates, plus stable `0.4.x`. Other preview builds such as `0.4.1-rc.1` remain inactive. Execution is local only.
- **Update scripts to use `/swarmit`.** The `/beat` alias no longer starts or reopens a swarm and has left the command menu. Verified historical commands can still open the original board. Board updates and turn labels no longer depend on writing private DSH session records.
- **Upgrade with the old host closed.** Install v0.3.3 on 0.3, quit the host, and reuse the data directory on 0.4. Open boards keep progress and manual pauses. Finished boards stay closed until you reopen them. For concurrent hosts, use separate data and board directories. Downgrades are unsupported.
- **Preserve each worker’s copy or Git worktree.** Forks retain their history and permission boundaries. If a worktree is missing or disconnected, restore the original files and Git link. If DSH grants an older worker extra write access to the original project, review the permissions before resuming.
- **Safer storage upgrades.** Read-only board visits leave files unchanged. A writable mount backs up and converts older formats when needed. SQLite writes queue by database path. Umzug runs migration steps and records versions in one transaction, with a separate lock protecting backup rotation. Both existing SQLite components remain at v1.
- **More accurate board feedback.** Expanded receipts refresh after a retry. Closing a round no longer wakes idle workers unnecessarily. Task changes that mix moving a task with updating its state are rejected without partial writes.
- **Stage catches the first write.** A file created while Stage is scanning the workspace now appears in the preview. Unchanged files that were already there stay hidden.

## v0.3.2

[GitHub Release `v0.3.2`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.2)

- Added per-root **Executor Model** and **Executor Effort** settings in `/swarmit settings` (`GET`/`POST /api/agy-swarm/executor`), persisted in `$DSH_HOME/swarmbeat/swarmbeat.sqlite` (WAL mode) through a serialized `HostIoService` while reading live models from DSH via read-only `GET /api/agy-swarm/models`. New members started with `swarm{action:"add"}` follow the saved root preference (or live root under **Follow Root**) and reject direct `provider`/`model` arguments.
- Split thread and task actions into role-pruned `swarm_thread` and `swarm_task` tools backed by per-tool JSON schemas, introduced role-scoped on-demand DSH `ctx.skills` references (with safe optional-service fallback), and slimmed static role prompts by moving tool mechanics into schema descriptions while keeping delegation and safety guardrails eager.
- Hardened host execution and protocol edge cases: bounded task reads, wake handoff, Stage file-identity verification, idle user-turn coordinator `swarm_wait` protection (`no_active_workers`), unaddressed worker `[done]` guard before `swarm_wait`, `set_goal` title fallback, sole-thread auto-binding on `swarm_task{action:"create"}`, cleared `omitted` wake receipts on `read_board` for `narrator` (`mentions_only: false`), denied `cua_run_code` on `narrator`/`monitor`, and clarified role-scoped task ownership errors and schema guidance.
- Improved client accessibility to WCAG 2.2 Level AA with single-source CSS tokens and shared layout primitives, layered host persistence and inverted service ports behind strict `dependency-cruiser` and guardrail checks, and retired the standalone Harbor evaluation suite.

## v0.3.1

[GitHub Release `v0.3.1`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.1) · [#21](https://github.com/Rheasilvia/dsh-swarmbeat/issues/21)

- Fixed worker startup with model IDs containing slashes. A caller using `magpie-gateway` with `group/cli-pool` can omit `model` or pass the full ID. Workers inherit the caller's provider and explicit reasoning effort, including on forks.
- `swarm{action:"models"}` now lists the provider for each model. Pass `provider` and `model` separately to choose between identical IDs. SwarmBeat checks the selection before posting an assignment and confirms a model switch before updating the board.

## v0.3.0

[GitHub Release `v0.3.0`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.0) · [ADR-0032](adr/0032-plan-c-reliability-tasks-and-explicit-roles.md)

- Added Host-authoritative tasks and threads (`GET /api/agy-swarm/tasks`) driving both **Overview** and live **Hive**, with unified top-level/`payload` verdict arguments (`task_id`, `thread_id`, `submission_id`, `decision`), generation-bound single terminal verdicts invalidated when accepted Stage artifacts change, and strict evidence checks.
- Redesigned the Plan C board UI across all five tabs: **Overview** adds Thread accordions (active expanded, 100%-done auto-collapsed), multi-segment progress bars, **Posts (N)** jump-to-Board links, collapsed **Narrator commentary** disclosure, and a compact header **Stall alert** capsule; **Board** adds inline Thread pills, active Thread focus bar with **Exit**, row-2 member direction switcher (`From / To / All`), and expandable per-recipient **Receipts** (`GET /api/agy-swarm/messages/delivery`); **Graph** adds Thread-grouped **Mentions** sectors with Verifier badges and dimmed retired nodes, **Hive** Thread hexes with **Filter thread**, and a single merged replay transport bar (`#N/M` + **Return to Live**, `GET /api/agy-swarm/history`); **Members** groups **Active / Retired / Terminated** with localized 5-role badges and unverified confinement warnings; **Stage** adds `generationId` revision tooltips and amber `Preview unavailable` badges.
- Hardened board reliability and lifecycle: strict metadata validation preserving damaged originals with HTTP `503` diagnostics, torn-log quarantine and missing-seq cursor caps, canonical single-writer lease, scoped `request_id` post idempotency preserving retry warnings, post-time directional `read_board` filtering, 5 explicit public roles on 4 native wire roles with Verifier read-only confinement, custom narrator feedback prefixes (`@<narrator-name> user feedback:`), and 3-mode stall monitoring (`off` / `passive` default / single-target `active`).
- Fixed `swarm{action:"retire"}` stop confirmation discovered in real DSH Desktop `0.3.0-rc.5` verification: replaced the hardcoded `turn: 0` synthetic pause with pause-free confirmation for idle and detached members while still checking running turns and active background jobs.

[![SwarmBeat v0.3.0 dark-theme DSH Desktop showcase: Overview Threads, Board Receipts, Hive replay, Mentions sectors, and Members roles](images/releases/v0.3.0/plan-c-showcase.webp)](images/releases/v0.3.0/plan-c-showcase.webp)

<p align="center">
  <a href="images/releases/v0.3.0/overview-threads.png"><img src="images/releases/v0.3.0/overview-threads.png" width="48%" alt="Overview tab with Host-tracked goal, multi-segment progress bar, collapsed done Thread, and expanded active Thread"></a>
  <a href="images/releases/v0.3.0/board-thread-receipts.png"><img src="images/releases/v0.3.0/board-thread-receipts.png" width="48%" alt="Board tab with row-2 direction switcher, Thread focus bar, inline Thread pills, and open delivery Receipts drawer"></a>
</p>
<p align="center">
  <a href="images/releases/v0.3.0/graph-hive-replay.png"><img src="images/releases/v0.3.0/graph-hive-replay.png" width="48%" alt="Hive Graph scrubbed to historical cut #8/9 with Return to Live and Filter thread inspector"></a>
  <a href="images/releases/v0.3.0/graph-mentions-sectors.png"><img src="images/releases/v0.3.0/graph-mentions-sectors.png" width="48%" alt="Mentions Graph with Thread-grouped sectors, Verifier badge, dimmed retired node, and Jump to #9"></a>
</p>
<p align="center">
  <a href="images/releases/v0.3.0/members-roles-retired.png"><img src="images/releases/v0.3.0/members-roles-retired.png" width="72%" alt="Members tab with Active localized role pills and dimmed Retired section"></a>
</p>

## v0.2.3

[GitHub Release `v0.2.3`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.3) · [Spec](specs/resilient-board-stream.md) · [ADR-0031](adr/0031-resilient-multiplexed-board-stream-and-host-nonblocking-io.md)

- Added resilient multiplexed Host SSE streaming at `GET /api/agy-swarm/events?swarmIds=...` (retaining `?swarmId=` legacy compatibility) with a shared `.unref()` `20s` `: keepalive` heartbeat timer, `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` headers, header-only `Last-Event-ID` vector resume with bounded inline replay (`<= 200` messages / `1 MiB` per swarm), and O(1) bounded backpressure handling (`desiredSize <= 0` drops heartbeats, coalesces snapshot/stage updates, and collapses stalled lag to a snapshot with `ctx.logger.warn` without force-closing slow clients).
- Replaced client native `EventSource` with a `fetch` + `ReadableStream` SSE transport and custom parser providing a `60s` byte-level watchdog, explicit-timer `15s` per-request HTTP timeouts, jittered exponential backoff (`500ms`→`15s`) honoring `Retry-After`, terminal `401`/`403` and initial-`404` pause, `document.baseURI` subpath resolution for Board API and Stage content URLs, zero-GET reconnect when caught up, and fixes for `full_load_error + connecting -> stream_open`, `catch_up_error`, and `page_error` recovery.
- Contained HTTP/1.1 6-connection-per-origin contention via a single-origin multiplexed coordinator, cross-tab `BroadcastChannel` leader-follower sharing, `4s` production `lingerMs` reuse, **Settled Swarm** (`finished && counts.working === 0`) zero-SSE loading with automatic **Reopen** upgrade through the `agySwarm` projection, HTML sibling asset concurrency reduction (`24 → 3`), projection refresh concurrency cap (`2`), two-wave staggered initial loads, and a `2s` transient reconnect banner grace window.
- Added a passive DSH `ctx.connection` bridge (`import type` only, never calling `reconnect()`) that pauses retries while offline/disconnected, wakes immediately on generation-ID advance, and probes on `visibilitychange`/`online` after `> 20s` silence.
- Converted heavy Host workspace copy/git/delete operations and **Stage** baseline directory scans to non-blocking async I/O, added active SSE teardown on `Board.close()` and route disposal, coalesced same-tick `onChange` snapshot broadcasts via `queueMicrotask`, and combined `BoardRoster.markRead` and `markSeen` into a single atomic persist via `markReadAndSeen`.
- Upgraded Desktop E2E verification (`tests/integration/desktop/stream-capture.ts`) to capture multiplexed `fetch`+`ReadableStream` SSE frames and quiet `: keepalive` heartbeats, and raised the `lib/client.js` bundle budget to `500,000 B` raw / `140,500 B` gzip with a `272,000 B` packed tarball cap.

## v0.2.2

[GitHub Release `v0.2.2`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.2) · [ADR-0029](adr/0029-authoritative-stage-version-and-live-only-artifacts.md) · [ADR-0030](adr/0030-post-finish-swarm-isolation-and-member-resume-guard.md)

- Added persisted monotonic `stageVersion` across **Stage** manifests, HTTP snapshots, and SSE streams with authoritative client replacement in `BoardSyncStore`, so deleted artifacts disappear instead of lingering through union merges while preserving legacy fallback when neither snapshot carries `stageVersion`.
- Enforced live-only **Stage** artifacts: pruned missing files across `inherit` and live `share`/`branch` workspaces on load/refresh, removed unmerged released isolated workspace entries, stopped Overview **Reel** from backfilling unlinked frames, and expanded Chinese and English passive cache/temporary directory filters.
- Added an external DSH subagent resume guard in `agent/created` that permanently blocks `killed` members and finished board members live and after restart (including offline nested helpers resolved via `sessionPersistence` ancestor lookup), while keeping SwarmBeat's internal `narrator` settle window working.
- Made coordinator teardown symmetric on `[done]` by unloading coordinator Swarm tools, protocol prompt sections, and built-in tool restrictions (restored cleanly on `/swarmit` reopen), added kernel `board.finished` freeze defense-in-depth with post-finish quota error pass-through, and normalized dirty historical finished boards to `stopped` on read-only projections without mutating disk files.

## v0.2.1

[GitHub Release `v0.2.1`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.1) · [Spec](specs/reel-stage-ux.md) · [ADR-0028](adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md)

- Replaced **Overview**'s unbounded text grid with a collapsible, single-row **Reel** shelf (`5` slots desktop, `2` narrow) that prioritizes explicit deliverables newest-first, falls back to directory-diverse round-robin representatives, renders lazy `16:10` visual thumbnails with calm fallback tiles, and omits the stacked `+N` tail tile whenever all items fit.
- Upgraded **Stage** to a 3-layer browser: a collapsible left rail (`All / Delivered`, search, kind chips, collapsed folder accordions, per-folder pagination, and a closeable narrow-viewport overlay drawer), a calm breadcrumb bar with `index / total` and `‹ ›` stepping, and a docked bottom sibling filmstrip sharing identical sort order.
- Upgraded compact PiP's switcher popover to searchable, filterable, directory-grouped rows with layered `Esc` dismissal, harmonized typography across the board onto the 4-step sans-serif scale, and added clear file-not-found canvas notices for missing explicit deliverables.
- Hardened Host passive discovery to retain durable explicit deliverable provenance across `refresh` hot-reloads, skip dot-prefixed hidden, reference, download, temporary, and placeholder/corrupt paths, gate passive additions on active swarm members, and prune deleted discovery entries and legacy passive-ignored noise on reload while keeping removed explicit deliverables flagged as `missing`.
- Aligned derived **Overview** workstreams, **Narrator** reconciliation, and **Hive** view on a shared `stopped` state with `[reopened]` round isolation so cancelled workers never inherit stale prior-round `[done]` status or fall back to `queued`.
- Added the sanitized 88-artifact `Atelier Showcase` scenario to Playground to power reproducible dark-theme `16:10` release media.

[![Bounded Overview Reel, wide 3-layer Stage Browser with sibling filmstrip, Delivered filter with missing-file notice, narrow drawer overlay, and compact PiP searchable switcher](images/releases/v0.2.1/stage-showcase.webp)](images/releases/v0.2.1/stage-showcase.webp)

<p align="center">
  <a href="images/releases/v0.2.1/reel-overview-shelf.png"><img src="images/releases/v0.2.1/reel-overview-shelf.png" width="48%" alt="Overview tab with the bounded single-row Reel shelf and adaptive +84 tail tile"></a>
  <a href="images/releases/v0.2.1/stage-browser-wide.png"><img src="images/releases/v0.2.1/stage-browser-wide.png" width="48%" alt="Wide 3-layer Stage Browser with left directory rail, breadcrumb top bar, preview canvas, and docked sibling filmstrip"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.1/stage-delivered-filter.png"><img src="images/releases/v0.2.1/stage-delivered-filter.png" width="48%" alt="Stage Browser filtered to Delivered items showing all 6 explicit deliverables and an explicit missing-file notice"></a>
  <a href="images/releases/v0.2.1/stage-browser-narrow-drawer.png"><img src="images/releases/v0.2.1/stage-browser-narrow-drawer.png" width="48%" alt="Narrow-pane Stage Browser overlay drawer with sticky header and explicit close button"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.1/stage-pip-switcher.png"><img src="images/releases/v0.2.1/stage-pip-switcher.png" width="72%" alt="Compact PiP Stage window with the open searchable, filterable, directory-grouped switcher popover"></a>
</p>

## v0.2.0

[GitHub Release `v0.2.0`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.0) · [ADR-0028](adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md)

- Agents can push HTML/Canvas pages, 3D models (`.glb`, `.gltf`, `.obj`, `.stl`), SVGs, images with checkerboard backdrop and dimensions, Markdown, Mermaid diagrams, CSV/TSV tables, JSON, PDFs, audio, and video to a floating PiP window or the Board's **Stage** tab. Views reload automatically and stay isolated per session.
- Read-only viewers match each file type: 3D orbit, wireframe, grid, background, auto-rotate, and animation controls (`three@0.170.0`); Mermaid pan, zoom, and SVG export (`mermaid@11.4.1`); DSH `MarkdownText` with Source and Copy controls; sortable, filterable CSV tables (`papaparse`); a collapsible JSON tree; and a Quick Switcher popover with layered `Esc` isolation.
- Clicking **Cite** appends `Regarding <target> (<context>): ` (or a backtick mention when the draft is non-empty) without overwriting existing text or mutating worker files mid-run.
- While workers run, the coordinator or narrator suggests a context-aware prompt in the root input bar. Press `Tab` or click **Fill suggestion** to accept it, or keep typing to dismiss it.

[![Live Stage PiP spectrum, Tab filling a prompt suggestion, the maximized 3D synth HUD, and Cite appending a file reference to a draft](images/releases/v0.2.0/stage-showcase.webp)](images/releases/v0.2.0/stage-showcase.webp)

<p align="center">
  <a href="images/releases/v0.2.0/stage-markdown-preview.png"><img src="images/releases/v0.2.0/stage-markdown-preview.png" width="48%" alt="Maximized Stage Markdown preview with GFM table, KaTeX equation, and TypeScript code"></a>
  <a href="images/releases/v0.2.0/stage-3d-hud.png"><img src="images/releases/v0.2.0/stage-3d-hud.png" width="48%" alt="Maximized Stage 3D synth console with floor grid and HUD controls"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.0/stage-mermaid-interactive.png"><img src="images/releases/v0.2.0/stage-mermaid-interactive.png" width="48%" alt="Dark-mode Mermaid pipeline viewer with zoom, pan, source toggle, and SVG export"></a>
  <a href="images/releases/v0.2.0/stage-csv-table.png"><img src="images/releases/v0.2.0/stage-csv-table.png" width="48%" alt="Sortable and searchable DSP benchmark CSV table in Stage"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.0/stage-quick-switcher.png"><img src="images/releases/v0.2.0/stage-quick-switcher.png" width="72%" alt="Collapsible JSON tree paired with the Stage Quick Switcher popover"></a>
</p>

## v0.1.9

[GitHub Release `v0.1.9`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.9) · [ADR-0026](adr/0026-drop-dsh-0-2-compatibility.md) · [ADR-0027](adr/0027-host-platform-layer-and-workspace-hardening.md)

- Added collapsible **Overview** milestones, removed duplicate hero copy, and merged Session Panel items into a single Swarm summary row.
- Capped Graph height, arranged nodes in two staggered rings, and standardized 14 px transport buttons.
- Moved OS/path helpers into `@host/platform`, tightened `share` and `branch` workspace cleanup, updated the compatibility target to DSH `0.3.0-rc.4`, and removed DSH `0.2.x` shims.

<p align="center">
  <a href="images/overview.png"><img src="images/market/overview.webp" width="72%" alt="Collapsible Overview milestones and token summary"></a>
</p>

## v0.1.8

[GitHub Release `v0.1.8`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.8)

- Added mouse-wheel zoom, pointer pan, and zoom reset to the **Graph** canvas, plus larger bee role avatars across the board.
- Added the six-view `dsh-market` screenshot gallery covering Hive, Graph, Board, Overview, Members, and Settings.

<p align="center">
  <a href="images/hive.png"><img src="images/market/hive.webp" width="48%" alt="Hive workstream honeycomb around coordinator"></a>
  <a href="images/graph.png"><img src="images/market/graph.webp" width="48%" alt="Mentions replay graph with step scrubber and Jump to link"></a>
</p>

## v0.1.7

[GitHub Release `v0.1.7`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.7) · [ADR-0025](adr/0025-css-modules-bundle-and-ci-optimization.md)

- Added per-agent token usage and cache hit rate breakdown to **Overview**, clamped settings popover height to the viewport, and consolidated CSS Modules to trim the client bundle.
- Added the five-agent **Neon Synth Studio** demo and screenshots (`board`, `session`, and the working web synth).

<p align="center">
  <a href="images/board.png"><img src="images/market/board.webp" width="48%" alt="Neon Synth Studio chat beside numbered board handoffs"></a>
  <a href="images/synth.png"><img src="images/market/synth.webp" width="48%" alt="Neon Synth Studio web synthesizer built by five coordinated agents"></a>
</p>

## v0.1.6

[GitHub Release `v0.1.6`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6) · [ADR-0023](adr/0023-swarmit-command-and-beat-compatibility.md) · [ADR-0024](adr/0024-in-chat-settings-and-volatile-profile-config.md)

- Switched the main command to `/swarmit` (with `/beat` deprecated) and added in-chat `/swarmit settings` with atomic `cordis.patch.yml` writes, `--patch` read-only refusal, and Live-applied vs Activation-scoped options.
- Ignored pre-swarm turn events on fresh mounts and tightened Desktop startup checks.

<p align="center">
  <a href="images/settings.png"><img src="images/market/settings.webp" width="72%" alt="SwarmBeat in-chat settings popover with worker cap and workspace defaults"></a>
</p>

## v0.1.0 to v0.1.5

[v0.1.0](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.0) · [v0.1.4](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.4) · [v0.1.5](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.5) · [ADR-0017](adr/0017-explicit-forks-and-transcript-boundaries.md) · [ADR-0022](adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md)

- Added the shared append-only board, `@name`, `@all`, and `@#channel` wake routing, `swarm_wait` park deferral, **Members** chat drilldown, Session sidebar entries, atomic `share` and `branch` workspace cloning on `fork`, cold-resume preset convergence, and restart/`[reopened]` continuity.

<p align="center">
  <a href="images/members.png"><img src="images/market/members.webp" width="48%" alt="Members panel displaying live worker models, workspaces, and read cursors"></a>
  <a href="images/session.png"><img src="images/market/session.webp" width="48%" alt="Session sidebar showing finished swarm and links to worker chats"></a>
</p>
