<p align="center">
  <a href="../README.md"><img src="brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat"></a>
</p>
<p align="center"><strong>Release Showcase &amp; Feature Archive</strong></p>
<p align="center">English · <a href="releases.zh.md">简体中文</a> · <a href="../README.md">README</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases">GitHub Releases</a></p>

This archive preserves feature highlights, architecture notes, and captured visuals across SwarmBeat milestones. The main [README](../README.md) keeps a compact sliding window (the latest release expanded plus a folded summary of earlier milestones) so installation guides stay concise as new releases ship.

## v0.2.0

[GitHub Release `v0.2.0`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.0) · [ADR-0028](adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md)

- **Live Swarm Stage (floating PiP & Board Stage tab)**: Real-time preview for agent artifacts (`html`/Canvas, interactive 3D `.glb`/`.gltf`/`.obj`/`.stl`, `svg`, images with checkerboard + dimensions, Markdown, Mermaid, CSV/TSV, JSON, PDF, audio/video) with hot reload and per-session isolation.
- **Interactive Read-Only Inspection**: 3D orbit/wireframe/grid/background/auto-rotate/animation HUD (`three@0.170.0`), zoom/pan/SVG-export Mermaid diagrams (`mermaid@11.4.1`), DSH-native `MarkdownText` with Preview/Source/Copy toggle, sortable and filterable CSV tables (`papaparse`), collapsible JSON tree, and the horizontal tab bar's Quick Switcher popover (`Esc` layered isolation).
- **Draft-Safe Citation (`Cite`)**: One-click **Cite** appends `Regarding <target> (<context>): ` (or an inline backtick mention if a draft already exists) without overwriting user input or mutating worker files mid-run.
- **Phase-Aware Prompt Suggestions**: Coordinator/narrator surfaces contextual next-step prompts matching the active swarm phase (`Tab` or **Fill suggestion** to accept; keep typing to dismiss).

[![SwarmBeat v0.2.0 live showcase: PiP spectrum, Tab suggestion fill, interactive 3D synth HUD, and draft-safe Cite](images/releases/v0.2.0/stage-showcase.webp)](images/releases/v0.2.0/stage-showcase.webp)

<p align="center">
  <a href="images/releases/v0.2.0/stage-markdown-preview.png"><img src="images/releases/v0.2.0/stage-markdown-preview.png" width="48%" alt="Maximized Live Stage Markdown preview with GFM table, KaTeX equation, and TypeScript block"></a>
  <a href="images/releases/v0.2.0/stage-3d-hud.png"><img src="images/releases/v0.2.0/stage-3d-hud.png" width="48%" alt="Maximized Live Stage interactive 3D synth console with HUD controls and orbit grid"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.0/stage-mermaid-interactive.png"><img src="images/releases/v0.2.0/stage-mermaid-interactive.png" width="48%" alt="Interactive dark-mode Mermaid pipeline viewer with zoom, pan, source toggle, and SVG export"></a>
  <a href="images/releases/v0.2.0/stage-csv-table.png"><img src="images/releases/v0.2.0/stage-csv-table.png" width="48%" alt="Sortable and searchable DSP benchmark CSV table inside Live Stage"></a>
</p>
<p align="center">
  <a href="images/releases/v0.2.0/stage-quick-switcher.png"><img src="images/releases/v0.2.0/stage-quick-switcher.png" width="72%" alt="Collapsible JSON tree paired with the Stage Quick Switcher popover"></a>
</p>

## v0.1.9

[GitHub Release `v0.1.9`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.9) · [ADR-0026](adr/0026-drop-dsh-0-2-compatibility.md) · [ADR-0027](adr/0027-host-platform-layer-and-workspace-hardening.md)

- Collapsible **Overview** milestones timeline, deduplicated hero card, and single-row Swarm summary inside the DSH Session Panel.
- Capped Graph height with staggered dual-ring node placement and unified 14 px transport controls.
- Extracted leaf `@host/platform` boundary, hardened `share`/`branch` workspace cleanup, and advanced the anchor compatibility target to DSH `0.3.0-rc.4` (dropping DSH `0.2.x` shims).

[![Collapsible Overview milestones and token summary](images/overview.png)](images/overview.png)

## v0.1.8

[GitHub Release `v0.1.8`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.8)

- Added interactive wheel zoom, pointer pan, and zoom reset controls to the **Graph** canvas alongside larger bee role avatars across the board.
- Curated the six-view `dsh-market` gallery matching the Hive, Graph, Board, Overview, Members, and Settings workflows.

<p align="center">
  <a href="images/hive.png"><img src="images/hive.png" width="48%" alt="Hive workstream honeycomb around coordinator"></a>
  <a href="images/graph.png"><img src="images/graph.png" width="48%" alt="Mentions replay graph with step scrubber and Jump to link"></a>
</p>

## v0.1.7

[GitHub Release `v0.1.7`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.7) · [ADR-0025](adr/0025-css-modules-bundle-and-ci-optimization.md)

- Added per-agent token usage and cache hit rate breakdown to **Overview**, viewport-clamped in-chat settings popovers, and the CSS Modules / client bundle slimming pass.
- Introduced the five-agent **Neon Synth Studio** collaboration showcase (`board`, `session`, and resulting web synthesizer).

<p align="center">
  <a href="images/board.png"><img src="images/board.png" width="48%" alt="Neon Synth Studio chat beside numbered board handoffs"></a>
  <a href="images/synth.png"><img src="images/synth.png" width="48%" alt="Neon Synth Studio web synthesizer built by five coordinated agents"></a>
</p>

## v0.1.6

[GitHub Release `v0.1.6`](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6) · [ADR-0023](adr/0023-swarmit-command-and-beat-compatibility.md) · [ADR-0024](adr/0024-in-chat-settings-and-volatile-profile-config.md)

- Promoted `/swarmit` as the primary command (marking `/beat` deprecated) and added in-chat `/swarmit settings` with atomic `cordis.patch.yml` persistence, `--patch` read-only conflict detection, and two-tier (`Live-applied` / `Activation-scoped`) options.
- Landed pre-swarm turn event guardrails and Electron Desktop startup hardening.

[![SwarmBeat in-chat settings popover with worker cap and workspace defaults](images/settings.png)](images/settings.png)

## v0.1.0 – v0.1.5

[v0.1.0](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.0) · [v0.1.4](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.4) · [v0.1.5](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.5) · [ADR-0017](adr/0017-explicit-forks-and-transcript-boundaries.md) · [ADR-0022](adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md)

- Established SwarmBeat's shared append-only board, `@name` / `@all` / `@#channel` wake routing, `swarm_wait` park deferral, **Members** drilldown, **Session** activity entries, explicit `fork` with atomic workspace cloning, cold-resume preset convergence, and restart/`[reopened]` continuity.

<p align="center">
  <a href="images/members.png"><img src="images/members.png" width="48%" alt="Members panel displaying live worker models, workspaces, and read cursors"></a>
  <a href="images/session.png"><img src="images/session.png" width="48%" alt="Session sidebar showing finished swarm and links to worker chats"></a>
</p>
