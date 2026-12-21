<p align="center">
  <a href="../README.md"><img src="brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat"></a>
</p>
<p align="center"><strong>Release history and screenshots</strong></p>
<p align="center">English · <a href="releases.zh.md">简体中文</a> · <a href="../README.md">README</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases">GitHub Releases</a></p>

Release notes, ADRs, and screenshots for SwarmBeat versions. See [README](../README.md) for setup and usage.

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
