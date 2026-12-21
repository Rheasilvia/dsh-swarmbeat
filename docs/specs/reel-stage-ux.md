# Bounded Overview Reel, 3-Layer Stage Browser, and Stage Discovery Hardening (v0.2.1)

Status: implemented

Extends [Live Swarm Stage and Stage Artifacts](swarm-stage.md) and [ADR-0028](../adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md) (building on [ADR-0021](../adr/0021-client-deep-seams-feature-locality-and-zero-allowlist-testing.md), [ADR-0022](../adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md), and [ADR-0025](../adr/0025-css-modules-bundle-and-ci-optimization.md)). Interactive UI prototype captured on branch `prototype/reel-stage-ux` (`012afad`), winning variant **Variant D (`C+ Hybrid`)**.

## Problem Statement

When a creative or 3D swarm generates hundreds of intermediate renders and screenshots, both the **Board** Overview view and **Swarm Stage** break down in usability and accuracy:

1. **Unbounded text-only Reel in Overview**: The **Reel** renders every tracked **Stage Artifact** in an uncapped grid of text cards, burying Workstreams, Attention items, and Milestones under hundreds of repetitive entries. Despite representing a visual gallery, cards display no thumbnails, wrap raw paths aggressively, repeat oversized owner badges, truncate filenames heavily, clip right-column revision pills, and only allow clicking a 24 px title link rather than the full card.
2. **Flat unsearchable Stage navigation**: On **Swarm Stage**, rendering hundreds of horizontal tab buttons and a small unsearchable dropdown makes cross-folder lookup, deliverable filtering, and scrubbing through turntable render sequences slow and disorienting.
3. **Host passive-discovery noise and dead links**: Forensic inspection of a real Desktop Blender swarm session (774 tracked **Stage Artifacts**) showed only 2 explicit `stage_artifact` publications while 772 entries came from passive watching:
   - Watching a parent workspace root recursively captured 144 files from an unrelated sibling directory (including `.capture/` frames, video clips, and user-dropped reference input images).
   - 128 deleted temporary files under scratch work directories remained permanently in the manifest as 404 dead links, with no `missing` indicator.
   - Hot-reload `refresh` updates overwrote the original `publish` source field, erasing explicit deliverable provenance.
   - Missing dot-prefixed hidden and temporary/reference directory exclusions polluted the catalog, and concurrent `inherit`-mode writes defaulted attribution to `@coordinator`.

## Solution

Deliver a cohesive `v0.2.1` upgrade spanning three pillars:

1. **Host provenance, passive discovery hygiene, and dead-link self-healing**:
   - Preserve a durable explicit-deliverable flag when an explicitly published or **Narrator**-curated **Stage Artifact** is later hot-reloaded on disk, keeping `refresh` updates visible without erasing deliverable provenance.
   - Tighten passive watch filtering to skip dot-prefixed hidden directories, common input/reference/download/temporary directories, and placeholder/corrupt test artifacts, and gate passive new-file additions on active swarm member activity.
   - Automatically prune missing **Stage Artifacts** regardless of `explicit` provenance during live watching (across `inherit` and live isolated `share`/`branch` workspaces) and when loading or refreshing manifests, and prune unmerged released isolated-workspace entries once no root file exists.
   - Persist a monotonic `stageVersion` integer in `stage.json` and `StageSnapshot` so the client replaces snapshots authoritatively instead of merging additively, and emit empty SSE `stage` frames whenever `stageVersion > 0`.
2. **Bounded Overview Reel & 3-layer Stage Browser (`C+ Hybrid`)**:
   - Replace Overview's flat grid with a collapsible, single-row adaptive **Reel** shelf (`C+ Hybrid`): prioritize explicit deliverables newest-first, fall back to per-directory round-robin newest representatives only when zero explicit deliverables exist, show lazy-loaded `16:10` visual thumbnails with neutral inset outlines and calm missing/released/non-image fallback tiles, fit 5 slots on desktop (2 narrow) and omit the stacked-deck tail tile whenever total items already fit, and keep a clean 2-line card footer with full-card click through to **Swarm Stage**.
   - Replace Board Stage's duplicate flat tab strip with a 3-layer orthogonal **Stage Browser**: a collapsible slim left directory rail (`All / Delivered` segmented toggle, search, kind chips, collapsed folder accordions, per-folder pagination, lazy mini thumbnails, narrow-pane floating drawer with explicit close button); a calm top breadcrumb + `index / total` + `‹ ›` stepper + `Live` + `PiP` bar; and a docked bottom active-folder sibling filmstrip shown only when the folder contains multiple items, sharing identical sort order with the left rail, equal-height clamped tiles, and automatic scroll-into-view.
   - Upgrade compact PiP's switcher popover into a searchable, filterable, directory-grouped list with layered `Esc` handling.
   - Unify typography across Overview and Stage onto SwarmBeat's native 4-step UI sans-serif scale (`14px` / `12.5px` / `12px` / `11px`), isolating monospace strictly to pure file path code pills.
3. **v0.2.1 bilingual release showcase powered by Playground**:
   - Add a permanent, sanitized high-volume multi-directory showcase scenario in Playground rendered through the production **Swarm Board** and **Swarm Stage** UI with inline SVG studio artwork responses.
   - Capture the `v0.2.1` dark-theme `16:10` Animated WebP (`< 1 MiB`) and feature stills directly from that Playground scenario — avoiding costly live LLM runs and eliminating personal paths or credentials — and update `README.md`, `README.zh.md`, `docs/releases.md`, `docs/releases.zh.md`, `package.json` (`0.2.1`), and coupled docs contract tests.

## User Stories

1. As a user opening the **Overview** tab of a high-volume swarm, I want the **Reel** to stay strictly bounded to a single compact row beneath the Goal card so that Workstreams, Attention items, and Milestones remain visible above the fold.
2. As a user viewing a swarm with 5 or fewer tracked **Stage Artifacts**, I want the **Reel** shelf to display every card directly without a redundant overflow tail tile.
3. As a user viewing a swarm with both explicit deliverables and hundreds of passively discovered intermediate files, I want the **Reel** to prioritize explicit deliverables newest-first and display how many deliverables and folders remain behind the stacked tail tile.
4. As a user viewing a swarm with zero explicit deliverables, I want the **Reel** to fall back to directory-diverse newest representatives (round-robin across parent folders) so that a single bursty turntable render folder does not monopolize the shelf.
5. As a user browsing the **Reel**, I want image, SVG, and supported visual deliverables to render crisp lazy-loaded `16:10` thumbnails with neutral inset outlines, and non-image, released, or missing files to show clean icon-based fallback tiles without broken image icons.
6. As a user scanning **Reel** cards, I want the entire card to open that artifact on **Swarm Stage** while a sibling `#seq` pill jumps to the originating **Board** post, without nested interactive button violations.
7. As a user wanting maximum vertical space in **Overview**, I want to collapse and expand the **Reel** section header, seeing a `"View all N"` shortcut right in the collapsed header row.
8. As a user clicking the **Reel**'s overflow tail tile or collapsed `"View all"` shortcut, I want to switch straight to the **Stage** tab with the **Stage Browser** automatically expanded for searching.
9. As a user opening **Swarm Stage** in a wide Board pane with more than 12 artifacts, I want the slim left **Stage Browser** rail to open automatically while remaining collapsible for full-canvas inspection.
10. As a user opening **Swarm Stage** on a narrow viewport, I want the **Stage Browser** to auto-collapse and open as an overlay drawer featuring a dedicated header and explicit `×` close button that never traps interaction.
11. As a user hunting for a file among hundreds of artifacts, I want to search across titles, targets, member handles, and `#seq` references, toggle `All` vs `Delivered`, and filter by media kind chips.
12. As a user browsing nested directories with dozens of renders per folder, I want folders collapsed by default (expanding the active folder and first group automatically, or all matches when searching) with per-folder pagination (`Show N more`) and lazy mini thumbnails so DOM and network overhead stay low.
13. As a user inspecting **Swarm Stage**, I want the top bar to present a calm folder breadcrumb, bold filename, `index / total` counter, `‹ / ›` step buttons, `Live` toggle, and `PiP` button without duplicating a horizontal tab strip beside the bottom filmstrip.
14. As a user comparing turntable angles or UI screenshots in the same folder, I want a docked bottom sibling filmstrip (shown whenever the active folder has multiple items) that shares the exact same sort order as the left rail, keeps all tile heights flush, and automatically scrolls the active frame into view.
15. As a user viewing **Swarm Stage** in the compact floating PiP window, I want a single-column view with an upgraded searchable, filterable, directory-grouped switcher popover whose `Esc` handling closes the popover before affecting outer overlays.
16. As a user reading Chinese and English labels side by side, I want unified 4-step UI sans-serif typography across titles, tabs, Reel cards, folder headers, and sibling strip captions, with monospace restricted strictly to pure file path code pills and tabular numerals on counters.
17. As a user whose **Worker** explicitly calls `stage_artifact` and later modifies that file on disk, I want subsequent hot-reload refreshes to keep the artifact marked as an explicit deliverable while still showing its updated revision status.
18. As a user running a swarm inside a shared parent workspace directory, I want passive discovery to ignore dot-prefixed hidden folders (such as `.capture`), input/reference/download/temporary directories, and placeholder/corrupt test artifacts, and to skip passive additions when no swarm member is actively working.
19. As a user reopening a historical session or watching a live session whose files were deleted from disk or whose unmerged isolated workspace was released, I want removed entries pruned automatically on disk and in open browser tabs regardless of `explicit` provenance so the catalog reflects only real existing files and live loopback previews.
20. As a keyboard and screen-reader user, I want every interactive control, tab, drawer, popover, and filmstrip item to expose valid ARIA roles/labels, visible focus rings, `prefers-reduced-motion` support, and zero `axe-core` violations.
21. As a reader evaluating SwarmBeat `v0.2.1` on GitHub or the Plugin Market, I want updated English and Chinese READMEs and release archives showcasing the bounded **Reel** and 3-layer **Stage Browser** using crisp dark-theme `16:10` visuals captured from the sanitized Playground scenario.

## Implementation Decisions

### Shared schema and Host discovery provenance/pruning

- Extend the shared **Stage Artifact** view schema with backwards-compatible optional boolean metadata for explicit deliverable provenance (`explicit`) and retain optional `fileMissing` and `workspaceReleased: boolean` strictly for legacy manifest/wire deserialization, keeping existing `source` values (`publish`, `refresh`, `discovery`) intact so existing `Updated` indicators continue working unchanged. Existing manifests without these fields remain valid and derive initial provenance cleanly (`source === 'publish'` implies explicit; `discovery` or `refresh` without explicit remains non-explicit). The Host never emits `fileMissing` and always emits `workspaceReleased: false`.
- Add an optional persisted, monotonically increasing integer `stageVersion` (**Stage Snapshot Version**) to `stage.json` and `StageSnapshot` (defaulting to `0` for legacy manifests). Increment `stageVersion` before persisting and broadcasting every manifest mutation (`upsert`, `promoteExplicit`, `handleTargetMissing`, `refreshReleaseState`, and writable startup pruning). Emit the initial SSE `event: stage` frame whenever `artifacts.length > 0 || stageVersion > 0` so clients reconnecting after the final artifact is deleted converge to `artifacts: []`.
- Update **Board Sync Store** (`stream_stage`, `full_load_ok`, and `catch_up_ok`) to replace snapshots authoritatively when `stageVersion` is present (`incoming < current` discarded as stale, `incoming >= current` replaces the entire artifact list), while keeping legacy union fallback only when neither snapshot carries `stageVersion`.
- When a `stage_artifact` call registers or updates an artifact, set explicit provenance permanently so subsequent watcher `refresh` hot-reloads increment `revision` and update `source` to `refresh` without clearing `explicit`. Reconciled **Narrator** `reel.frames` entries only backfill `localhost` previews or existing on-disk files.
- Expand passive watch ignore rules to reject any dot-prefixed hidden directory segment (excluding the current workspace root `.`), common input/reference/download/cache/scratch/temporary directory names (`tmp`, `temp`, `reference`, `references`, `download`, `downloads`, `cache`, `caches`, `scratch`, plus `*_tmp`, `*-tmp`, `*_cache`, `*-cache` suffixes), Chinese cache/temp directories (`缓存`, `临时`, `*缓存`, `临时*`, `*临时`, leaving business names such as `缓存架构设计` allowed), and obvious throwaway test directory or filename terms (`*placeholder*`, `*corrupt*`), while keeping explicit `stage_artifact` registrations able to stage any valid workspace-contained supported file regardless of segment name.
- Gate passive new-file `discovery` additions on the swarm having at least one active non-killed member (or active turn window), avoiding unrelated sibling project writes while idle. Keep explicit-target hot-reload active while the swarm runs.
- Enforce a live-only artifact invariant on live watch `missing` detection and when loading or refreshing manifest release state: automatically prune legacy non-explicit (`!explicit`) entries matching passive-ignored paths (even if still present on disk), remove any missing file regardless of `explicit` provenance across `inherit` and live isolated `share`/`branch` workspaces (also dropping it from watcher `explicitTargets`), and remove unmerged released isolated-workspace entries when no matching root file exists (persisting the cleaned manifest when writable, incrementing `stageVersion`, and emitting an updated stage snapshot). Apply the existing root-fallback and containment guarantees from ADR-0022 before pruning any isolated workspace artifact.

### Overview Reel adaptive tail-tile shelf

- Reuse **Board Sync Store** and **UI Preferences Store** directly without adding new global stores.
- Curate **Reel** entries in strict priority order:
  1. Explicit deliverables (`explicit === true`) currently present in `stage.artifacts`, sorted newest-first.
  2. Remaining non-explicit `discovery` artifacts ordered via per-directory round-robin newest representatives backfill open slots behind explicit deliverables (and serve as the full `fallback` shelf when zero explicit deliverables exist) so single-folder render bursts never crowd out other directories or leave open slots empty. Unlinked `reel.frames` absent from `stage.artifacts` are excluded so deleted files never appear in the **Reel**.
- Render a compact, collapsible single-row grid directly below the Goal summary card (5 columns on wide containers, 2 columns on narrow containers, zero horizontal scrollbar):
  - When total tracked artifacts fit within the available slots, display all items directly without a tail tile.
  - Otherwise display `slots - 1` cards plus a stacked-deck tail tile showing `+N`, folder count, and how many additional explicit deliverables are tucked behind Stage.
  - Show a `"View all N"` shortcut in the header when collapsed.
  - Clicking any card opens **Swarm Stage** focused on that artifact; clicking the tail tile or collapsed `"View all"` switches to the **Stage** tab and forces the **Stage Browser** open.
- Render crisp `16:10` lazy-loaded thumbnails (`loading="lazy"`, `decoding="async"`) for `image` and `svg` artifacts using the existing same-origin stage content URL with neutral black/white alpha inset outlines (`outline-offset: -1px`), falling back cleanly to icon-based category tiles on image load error, non-image kinds, or transient HTTP `404`/`410` responses. Keep no overlaid corner pills obscuring thumbnail content.
- Use a strict 2-line footer with a stretched full-card button and sibling `#seq` button on line 1, and a 16 px `MemberAvatar`, muted leaf directory, emerald delivered indicator dot (when explicit), and `rN` revision text (when `revision > 1`) on line 2.

### 3-layer Stage Browser and compact PiP switcher

- Board **Swarm Stage** (`compact={false}`) adopts the 3-layer orthogonal **C+ Hybrid** layout:
  1. **Left Stage Browser rail (`236px` wide)**: auto-expanded when `artifacts.length > 12` on wide containers (auto-collapsed on narrow containers, opening as a floating overlay drawer with a dedicated sticky header and explicit `×` close button). Contains a keyword search input (matching title, target, member, and `#seq`), segmented `All / Delivered` scope toggle with tabular counts, media kind chips (`All`, `Images`, `HTML`, `3D`, `Media`, `Docs`), collapsible parent-directory accordions (expanding only the active artifact's directory and the first group by default, or all matching groups while searching), per-folder pagination (`8` initially, `+12` per click), `32px` rows with lazy mini thumbnails, delivered dot, and revision text.
  2. **Top navigation bar**: `[Rail]` toggle button, crisp folder breadcrumb + bold filename, `index / total` tabular counter, `‹ / ›` step buttons wrapping cleanly through the filtered or full artifact list, `Live` auto-follow toggle, and `PiP` pop-out button — replacing the redundant flat horizontal tab strip.
  3. **Docked bottom sibling filmstrip**: rendered only when the active artifact's parent directory has `> 1` siblings, ordered identically to the left rail (explicit first, then newest-first), with `‹ / ›` scroll controls, equal-height clamped tile buttons (`overflow: hidden` so long localized titles never stretch heights), active selection ring, and automatic `scrollIntoView({ block: 'nearest', inline: 'nearest' })` synchronization whenever the active artifact changes.
- Compact PiP **Swarm Stage** (`compact={true}`) stays single-column without a side rail or bottom strip, upgrading its artifact switcher popover to support keyword search, `Delivered` / kind chips, and directory-grouped compact rows while preserving layered `Esc` closing behavior.
- Remove dead static `fileMissing` badge and `workspaceReleased` placeholder UI branches while retaining transient HTTP `404`/`410` preview fallback notices for the brief debounce window before a deletion frame arrives.
- Persist **Stage Browser** explicit user toggle preferences conservatively in **UI Preferences Store** (or scoped per swarm container without breaking existing PiP geometry persistence).

### Typography and visual craft

- Align all **Reel**, **Stage Browser**, breadcrumb, and sibling strip chrome strictly to SwarmBeat's native 4-step UI sans-serif scale: `14px` section/panel title, `12.5px` tab/canvas title, `12px` primary card titles/rows/body, and `11px` secondary labels/pills/folders/metadata/counters.
- Force `font-family: inherit` on native buttons, inputs, and selects inside new components; restrict monospace strictly to pure file path code pills (never mixing monospace with CJK labels or section headers).
- Apply `font-variant-numeric: tabular-nums` to all dynamic counts, revisions, `#seq` badges, and `index / total` counters, `box-sizing: border-box` and `overflow: hidden` on fixed-column grid cards and filmstrip tiles to prevent edge overflow, explicit `transition-property` declarations (never `transition: all`), and `@media (prefers-reduced-motion: reduce)` overrides.
- Follow existing repo architecture strictly: zero comments in all code/CSS/SVG files, `.css` modules `<= 300` lines, `.ts`/`.tsx` files `<= 400` lines, unidirectional DAG and explicit public entrypoint boundaries enforced by `dependency-cruiser`, naming hygiene, and WCAG AA accessibility (`expectNoA11yViolations`).

### v0.2.1 release docs and Playground showcase reuse

- Add a permanent, sanitized high-volume multi-directory showcase scenario to Playground rendered by the real production **Swarm Board** and **Swarm Stage** components (reusing rich inline SVG studio artwork served via Playground's mock stage fetch so thumbnails render crisply without external URLs, credentials, or personal paths).
- Capture the `v0.2.1` release media in DSH dark theme at uniform `16:10` framing directly from that Playground scenario: one tightly cropped Animated WebP (`< 1 MiB`, `RIFF` + `WEBP` + `ANIM`) plus 4–5 folded PNG stills covering the bounded **Reel** shelf, the 3-layer **Stage Browser** (wide + sibling filmstrip), narrow drawer mode, `All / Delivered` filtering, and compact PiP searchable switcher under `docs/images/releases/v0.2.1/`.
- Bump `package.json` version to `0.2.1` when preparing the release docs slice, keep `docs/images/releases/**` and `docs/releases*.md` outside `package.json#files`, move `v0.2.0` under the collapsed history block and promote `v0.2.1` to the `<details open>` head in both `README.md` and `README.zh.md`, archive `v0.2.1` permanently in `docs/releases.md` and `docs/releases.zh.md`, and update coupled doc contract assertions accordingly.

## Testing Decisions

Tests verify external behavior at four public seams (preferring existing seams, never testing internal helper trivia):

1. **Shared & Host Stage Seam** (extending existing host stage discovery and board hardening tests):
   - Explicit `stage_artifact` calls remain `explicit: true` after subsequent watcher `refresh` hot-reloads while preserving `source: 'refresh'`.
   - Passive watcher ignores `.capture/`, `reference/`, `downloads/`, `tmp/`, `cache/`, `caches/`, `scratch/`, `*_cache`/`*-cache`, Chinese `缓存`/`临时`/`*缓存`/`临时*`/`*临时`, `*placeholder*`, and `*corrupt*` files (without blocking business names like `缓存架构设计`), and skips passive additions while no member is active, while explicit `stage_artifact` calls continue succeeding.
   - Missing files on disk are automatically pruned regardless of `explicit` provenance across `inherit` and live isolated workspaces on live watch events and manifest reload/refresh, unmerged released isolated-workspace entries are pruned, and `reconcileOverviewReel` never backfills missing files.
   - **Board Sync Store** applies authoritative `stageVersion` replacement on `stream_stage`, `full_load_ok`, and `catch_up_ok` (dropping stale lower-version snapshots and propagating deletions down to `artifacts: []`), and SSE emits empty `stage` frames whenever `stageVersion > 0`.
2. **Client UI, Preferences & Accessibility Seam** (extending existing board-views, stage-pip, and stage-viewers-hardening tests via `@client/ui`, `@client/sync`, and `@client/prefs`):
   - **Reel** bounds visible cards to a single row, prioritizes explicit deliverables over discovery, omits the tail tile when `total <= slots`, falls back to per-directory round-robin representatives when zero explicit deliverables exist, supports collapse/expand, opens focused artifacts on **Swarm Stage**, jumps to `#seq` on **Board**, and opens the **Stage Browser** when clicking the tail tile or collapsed `"View all"`.
   - **Stage Browser** auto-opens for `> 12` artifacts on wide containers, collapses into a closeable drawer on narrow containers, filters by search / `All` vs `Delivered` / kind chips, paginates large folders, replaces the duplicate tab strip with breadcrumb + `‹ / ›` + `Live` + `PiP`, renders the docked bottom sibling filmstrip in matching sort order with `scrollIntoView` sync when a folder has multiple items, omits unlinked `reel.frames` absent from `stage.artifacts`, and displays transient HTTP `404`/`410` fallback notices cleanly.
   - Compact PiP popover supports search, scope/kind filtering, directory grouping, and layered `Esc` dismissal.
   - All rendered views pass `expectNoA11yViolations` (`axe-core`) with valid button/region/tab semantics and no nested buttons.
3. **Playground & Release Docs Contract Seam** (extending Playground tests and `tests/integration/docs.test.ts`):
   - The new high-volume Playground showcase scenario mounts through production `<SwarmBoardTab />` cleanly in EN/ZH and Light/Dark themes with zero console errors or `axe-core` violations.
   - Bilingual `README.md`, `README.zh.md`, `docs/releases.md`, and `docs/releases.zh.md` pass all relative-link, version-parity (`0.2.1`), Animated WebP (`RIFF`/`WEBP`/`ANIM`, `< 1 MiB`), and `PNG` header checks.
4. **Isolated DSH Web & Desktop E2E Smoke Seam** (`pnpm run test:pack-smoke`, `pnpm run test:web`, and `pnpm run test:desktop` against a packed candidate archive and the local built DSH checkout via `DSH_REPO_DIR`):
   - Verifies real plugin installation, activation, Board **Overview Reel**, **Stage Browser**, compact PiP, and **Cite** flows (`tests/integration/web/feedback.ts` preserving `data-testid="swarm-stage-artifact-tab"` across Board Stage and PiP) inside isolated temporary profiles without touching `~/.dsh`.

## Out of Scope

- Adding a server-side image thumbnail resizing or transcoding endpoint on the Host.
- OS-level syscall/process tracing to attribute arbitrary `bash` subprocess file writes back to specific **Workers**.
- Superseded in part by [ADR-0029](../adr/0029-authoritative-stage-version-and-live-only-artifacts.md) for persisted `stageVersion`, unified live-only artifact removal, and expanded passive cache directory filtering.
- Re-running live LLM Blender sessions to capture release media (the sanitized Playground showcase scenario provides deterministic, zero-cost visuals).
- Publishing packages to npm, creating GitHub Releases, or pushing remote branches.

## Further Notes

- **Prototype primary source**: branch `prototype/reel-stage-ux` at commit `012afad` (`Variant D / C+ Hybrid`). Variants A (horizontal scroll filmstrip + tree rail), B (spotlight hero + 2-column contact sheet), and C (dense rail + tail-tile shelf + duplicate tab strip) remain preserved on that throwaway branch for reference and are not merged into `dev/reel-stage-ux` or `main`.
- **Forensic motivation**: real DSH Desktop session inspection (`贴腰归背 · Atelier 复刻后腰与对比舞台`, 774 entries in `stage.json`) revealed 2 explicit `publish` artifacts vs 772 passive discoveries (`576` `discovery` + `196` `refresh`), including 144 unrelated sibling-project files (`SwarmBeat-Case/**`), 128 deleted `2Dto3D/work/**` dead links, and 2 user-provided reference inputs.
- **Suggested vertical-slice ticket order** (for `/to-tickets` confirmation):
  1. Host durable `explicit` provenance, stricter passive watch filters, active-member gating, and live/historical dead-link pruning (amended by [ADR-0029](../adr/0029-authoritative-stage-version-and-live-only-artifacts.md) to remove missing entries regardless of `explicit`).
  2. Overview **Reel** adaptive tail-tile shelf with lazy visual thumbnails, fallback curation, collapse toggle, and Stage Browser handoff.
  3. 3-layer **Stage Browser** (`Variant D / C+ Hybrid` rail, breadcrumb stepper, docked sibling filmstrip, transient HTTP `404`/`410` canvas notices, compact PiP searchable switcher, harmonized 4-step sans typography).
  4. Permanent Playground high-volume showcase scenario + `v0.2.1` dark-mode `16:10` WebP/PNG captures + bilingual README/releases/package version & docs contract test update.
