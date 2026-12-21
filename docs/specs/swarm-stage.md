# Live Swarm Stage and Stage Artifacts

Status: implemented

Design approved in [ADR-0028](../adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md) (building on [ADR-0021](../adr/0021-client-deep-seams-feature-locality-and-zero-allowlist-testing.md), [ADR-0022](../adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md), and [ADR-0025](../adr/0025-css-modules-bundle-and-ci-optimization.md)). Interactive UI prototype (`Variant AB`) captured on branch `test/prototype-stage-and-suggestions` (`322beaa`).

## Problem Statement

When **Workers** generate visual, interactive, or audiovisual deliverables — images, SVG animations, HTML5 `<canvas>` / WebGL scenes, 3D models (`.glb` / `.gltf`), audio/video clips, or `localhost` preview servers — those outputs live inside background subagent sessions or isolated `share` / `branch` working directories. In the root session, the user sees only waiting status indicators and text summaries on the **Board**, missing live visual progress until manually hunting through files or waiting for `[done]`.

Furthermore, **Workers** cannot use `post_message` mid-slice to announce an early `localhost` server or draft canvas without either mentioning `@coordinator` (prematurely waking a **Parked** **Coordinator** and burning tokens) or omitting mentions (triggering unaddressed-post warnings and polluting `board.jsonl`). Meanwhile, `view.json` already defines `reel.frames`, but the Overview view neither renders a **Reel** nor has a workspace-confined streaming route for media and sandboxed HTML assets.

## Solution

Introduce **Swarm Stage** — a single-instance, live sandboxed preview surface for **Stage Artifacts** that bridges host discovery and progressive browser presentation without waking the **Coordinator**, duplicating GPU contexts, or adding runtime npm dependencies:

1. **Silent mid-slice publishing + debounced file watching**: Expose a narrow fifth tool `stage_artifact` (`{ path?, url?, title? }`) exclusively to **Worker** and **Coordinator** toolsets (verifying existing regular files inside member workspaces via `inspectWorkspaceFile`, updating the persisted stage manifest, pushing `event: stage` over the existing SSE stream without writing to `board.jsonl` or waking `@coordinator`, and returning `{ ok, artifactId, revision, hotReload, note }`), paired with debounced host watching of newly created or modified rich media/HTML files, explicit-target hot-reload on any staged file, and fallback extraction from `view.json` `reel` and `[done]` posts.
2. **Main-pane top-right PiP <-> Board `Stage` Tab teleportation**: Present **Swarm Stage** by default as a 60fps draggable, zoomable Picture-in-Picture (`PiP`) floating window anchored to the top-right interior of `main.conversation` (below the session header and inset left of `sidebarRight`, colliding with neither **Swarm Board** nor the bottom composer), with seamless bidirectional switching into a native fifth **`Stage`** tab inside **Swarm Board** (`Overview | Board | Stage | Graph | Members`), multi-artifact deduplicated tabs with `Live` auto-follow and media-playback lock, linked **Reel** cards in Overview, and `ADR-0022`-compliant root-workspace fallback when isolated **Workers** are killed.

## User Stories

1. As a user running a creative or frontend `/swarmit` task, I want new visual or audiovisual outputs from **Workers** to appear automatically in a non-intrusive Picture-in-Picture window at the top-right of the main conversation pane, so that I see live progress immediately without losing access to either my bottom composer or an open **Swarm Board**.
2. As a **Worker** starting a local preview server (`http://localhost:5173`) or writing an initial canvas early in my **Slice**, I want to call `stage_artifact` to put it on the user's **Swarm Stage** immediately without waking the **Parked** **Coordinator** or adding noise to the **Board**.
3. As a user whose **Worker** saves iterative edits to an HTML canvas, SVG, or image file on disk without calling any tool again, I want the existing tab on **Swarm Stage** to hot-reload in place with an incremented revision indicator rather than spawning duplicate tabs.
4. As a user inspecting multiple **Stage Artifacts** across several **Workers**, I want a top tab bar on **Swarm Stage** that follows the latest artifact by default (`Live`), locks automatically when I manually select a tab or start playing audio/video (badging background updates with an unread dot), and lets me click `Live` to resume following newest updates.
5. As a user customizing my workspace layout, I want to drag the **Swarm Stage** PiP window smoothly or resize/zoom it via corner handles and `-` / `+` / expand controls — with my preferred geometry remembered across reloads — and have it degrade cleanly to a compact or minimized pill on narrow viewports.
6. As a user reading or organizing panels, I want a one-click control to dock the floating **Swarm Stage** PiP into a dedicated fifth **`Stage`** tab inside **Swarm Board** (and pop it back out to PiP anytime), without ever running two simultaneous copies of the same WebGL canvas or audio player.
7. As a user browsing the **Overview** tab of **Swarm Board**, I want to see a **Reel** gallery of sequence-linked **Stage Artifacts** where clicking any card opens and focuses that exact artifact on **Swarm Stage** (and `#seq` badges jump to the corresponding **Board** post).
8. As a user playing a long audio or video **Stage Artifact**, I want playback scrubbing (`seek`) to work smoothly without forcing the Node host to buffer entire multi-megabyte media files in memory.
9. As a security-conscious DSH user, I want **Worker**-authored HTML/Canvas/3D documents to execute inside an opaque-origin `sandbox="allow-scripts"` `iframe` (never `allow-same-origin`) enforcing strict anti-exfiltration CSP (`connect-src 'none'; form-action 'none'`) while still loading authorized workspace-relative assets and declared `localhost` / `127.0.0.1` ports, so that untrusted scripts cannot access DSH host storage, cookies, or authenticated IPC or exfiltrate data.
10. As a user whose isolated `share` or `branch` **Worker** is terminated via `kill`, I want **Stage Artifacts** that were integrated into the root workspace to continue rendering seamlessly from the root workspace path, and unmerged discarded artifacts to be pruned cleanly from the artifact list instead of lingering as dead entries.
11. As a user whose swarm finishes (`[done]`) or who reopens a historical session later, I want an open **Swarm Stage** to remain open when **Swarm Status Bar** closes and persisted workspace file artifacts to remain viewable from the **Board** `Stage` tab and Overview **Reel**.
12. As a keyboard and screen-reader user, I want the fifth `Stage` tab in **Swarm Board**, the artifact tablist, and all PiP zoom/dock/minimize controls to support standard WAI-ARIA tab keyboard navigation (`ArrowLeft`, `ArrowRight`, `Home`, `End`) and pass `axe-core` accessibility checks.

## Implementation Decisions

### Action space (`stage_artifact`) and hybrid host discovery

- Add `stage_artifact` to author toolsets (**Worker** and **Coordinator** only in per-member tool construction; omitted from **Monitor** and **Narrator**, guarded in role policy via `canStageArtifact` with `resolveEffectiveRole` denial messages, and included in **Coordinator** Turn-1 locked tools).
- Keep `stage_artifact`'s input schema narrow: `{ path?: string, url?: string, title?: string }`, trimming whitespace-only optional strings to `undefined`, requiring either a workspace-relative (or workspace-contained) `path` or an `http://localhost:<port>` / `http://127.0.0.1:<port>` (or `http://[::1]:<port>`) preview `url` (rejecting arbitrary external internet URLs or `javascript:`/`data:` schemes as `url` targets). Verify target file existence, regular-file status, and symlink/directory containment via `inspectWorkspaceFile` (`@host/platform`), throwing distinct actionable errors for missing files (with workspace root hint), directories (`not-file`), workspace/excluded escapes, and unsupported extensions (listed dynamically from `SUPPORTED_STAGE_EXTENSIONS`). Return a deterministic observation (`{ ok: true, artifactId, revision, hotReload: kind !== 'localhost', note }`) where `note` instructs the caller that subsequent disk edits to `path` hot-reload automatically without repeat tool calls (or that loopback preview is live on Swarm Stage).
- **Zero wakeups & zero Board noise**: `stage_artifact` updates the swarm's persisted `stage.json` manifest (written atomically via `@host/platform`) and emits `event: stage` over `/api/agy-swarm/events`, never appending to `board.jsonl` and never waking parked members.
- **Debounced workspace media watcher & explicit-target hot-reload**: Watch active member workspaces (`inherit`, `share`, and `branch`) for files created or modified after swarm activation matching passively watchable renderable extensions (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.svg`, `.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.mp4`, `.webm`, `.mov`, `.m4v`, `.glb`, `.gltf`, `.obj`, `.stl`, `.html`, `.htm`, `.bmp`, `.avif`, `.ico`), excluding `.git`, `node_modules`, `dist`, `lib`, `coverage`, `.scratch`, and `tests`. Docs, PDFs, structured data, and Mermaid diagrams (`pdf`, `markdown`, `data`, `mermaid`) require an explicit first `stage_artifact` call, after which the watcher tracks explicit targets so subsequent disk edits hot-reload automatically in place. Coalesce per-path filesystem events with a `150–200 ms` settle debounce (verifying non-zero stable file stats before publishing) so half-written files do not trigger blank or broken `iframe` reloads.
- **Passive fallback extraction**: Reconcile `view.json` `reel.frames` entries and local paths / `localhost` URLs cited in `[done]` **Board** posts into the same deduplicated artifact manifest so historical or **Narrator**-curated frames appear automatically.

### Canonical deduplication, workspace confinement, and HTTP Range streaming

- Model each **Stage Artifact** and its deduplication identity using the normalized shape validated in the `test/prototype-stage-and-suggestions` prototype:

```ts
// Validated in prototype (test/prototype-stage-and-suggestions): deduplicated hot-reload & follow lock state
export type StageArtifactKind =
  | 'image'
  | 'svg'
  | 'audio'
  | 'video'
  | 'model3d'
  | 'html'
  | 'localhost'
  | 'pdf'
  | 'markdown'
  | 'data'
  | 'mermaid'

export interface StageArtifactView {
  readonly source?: 'publish' | 'refresh' | 'discovery' | undefined
  readonly id: string
  readonly dedupeKey: string
  readonly member: string
  readonly workspaceMode: 'inherit' | 'share' | 'branch'
  readonly target: string
  readonly title: string
  readonly kind: StageArtifactKind
  readonly revision: number
  readonly seq: number
  readonly updatedAt: string
  readonly workspaceReleased: boolean
}
```

- Key `dedupeKey` by canonical `(memberWorkspaceId, normalizedRelativePathOrLocalhostUrl)`. Repeat writes or `stage_artifact` calls matching an existing `dedupeKey` increment `revision`, update `updatedAt` / `seq` (using current `board.head`), and preserve the existing `id` and tab position.
- **`ADR-0022`-aligned workspace resolution on `Kill`**: Resolve file artifacts against the owning **Worker**'s canonical workspace root while live; if that isolated `share` or `branch` workspace has been released by `kill` (or across host restart), check the canonical root workspace at the same relative path (strictly verified via `@host/platform` canonical path containment so symlinks or `..` segments never escape the workspace root). If present in the root workspace, serve it seamlessly with `workspaceReleased: false`; otherwise prune the unmerged entry from `stage.artifacts` (retaining `workspaceReleased: boolean` only for backward-compatible wire/manifest deserialization and keeping transient HTTP `410 Gone` / `404 Not Found` viewer fallbacks for in-flight requests). See [ADR-0029](../adr/0029-authoritative-stage-version-and-live-only-artifacts.md).
- **Read-only streaming routes on `connection.fetch`**:
  - `GET /api/agy-swarm/stage?swarmId=...`: returns the current ordered `StageArtifactView[]` snapshot.
  - `GET /api/agy-swarm/stage/content?swarmId=...&artifactId=...&asset=...`: streams the target file (or a relative sibling asset requested by a staged HTML document) using Node `createReadStream` with strict MIME allowlisting, `ETag` (derived from `mtimeMs` + `size` + `revision`), `Cache-Control: no-cache`, and `HTTP Range` (`206 Partial Content`, `Accept-Ranges: bytes`, `416 Range Not Satisfiable` on invalid bounds).

### Sandboxed HTML/3D rendering and zero-dependency bundle discipline

- **Zero new runtime npm dependencies**: Preserve `package.json#dependencies` (keeping runtime dependencies to `zod`, with `papaparse` bundled from `devDependencies`) so `lib/client.js` (`451,000` raw / `126,500` gzip) and the packed tarball remain inside the calibrated `248,000`-byte (`248 KB`) `MAX_TARBALL_BYTES` ceiling (calibrated for `pnpm 12`, above `ADR-0025`'s `175,000`-byte baseline).
- Render raster images and SVGs with native image/SVG views enhanced by the shared pan-and-zoom viewport hook (`0.5x–3x` pointer-centered wheel zoom, pinch, and drag pan lifted from the graph feature into shared client primitives/hooks).
- Render audio and video with native `<audio controls>` / `<video controls>` backed by authorized blob/stream URLs fetched or proxied through `connection.fetch`, wiring `play` / `pause` / `ended` events into the `Live`-follow playback lock.
- Render HTML5 `<canvas>` / WebGL documents inside `<iframe sandbox="allow-scripts">` (strictly omitting `allow-same-origin` so the frame runs in an opaque `null` origin isolated from DSH host storage, cookies, and globals) with an injected strict anti-exfiltration CSP (`connect-src 'none'; form-action 'none'`), rewriting or bridging authorized workspace-relative asset references through `connection.fetch` blob/data URLs while allowing declared `localhost` / `127.0.0.1` preview frames in separate loopback frames.
- Render `.glb` / `.gltf` 3D models inside the same opaque-origin `sandbox="allow-scripts"` `iframe` using a minimal inline viewer shell that loads a standard WebGL viewer module on demand from HTTPS CDN (with a clear offline/download fallback state if the client environment has no internet access).

### Single-instance PiP <-> Board `Stage` Tab UI and store integration

- **Extend `BoardSyncStore` (zero new data stores)**: Add `stage` artifact state and `event: stage` SSE handling directly to **Board Sync Store**, and widen `SwarmBoardViewTab` from `'board' | 'members' | 'graph' | 'overview'` to include `'stage'`. Overview **Reel** cards, **Swarm Status Bar**, **Swarm Stage**, and **Prompt Suggestion** derivation read from this single store.
- **Extend `UiPreferencesStore`**: Persist versioned client display preferences for `stageHost` (`'pip' | 'board-tab'`), `pipGeometry` (`width`, `height`, `offsetX`, `offsetY`), `autoOpenStage` (default `true`), and `stageLiveFollow` (default `true`).
- **Single active renderer mount & tab virtualization**:
  - Extract one shared declarative `<SwarmStagePane />` view reused across the PiP shell, `SwarmBoardTab` (`activeTab === 'stage'`), and Playground, wrapped in `SlotErrorBoundary` and styled exclusively with `.swarmTokens` and `primitives.module.css` (`cx(...)`).
  - Enforce mutual exclusion between PiP and the **Board** `'stage'` tab: when `stageHost === 'pip'` (anchored to the top-right interior of `main.conversation`, below the conversation header and inset left of `sidebarRight`), clicking `Dock to Board Tab` (or selecting the `Stage` tab in **Swarm Board**) opens `sidebarRight` to the swarm board, activates the `'stage'` tab, and unmounts the PiP shell in the same commit; clicking `Pop out to PiP` inside the `'stage'` tab switches **Swarm Board** back to the prior tab and mounts the PiP shell.
  - Inside `<SwarmStagePane />`, mount only the currently selected artifact tab's heavy renderer (`iframe` / 3D / video), keeping at most one background `<audio>`/`<video>` element mounted while actively playing.
- **60fps zero-rerender PiP drag & resize**: During `pointerdown` -> `pointermove` on the PiP titlebar or bottom-left/bottom-right resize grips, place a transparent pointer-capture shield over any inner `iframe` (preventing `iframe` pointer swallowing) and mutate `--pip-x`, `--pip-y`, `--pip-w`, `--pip-h` CSS custom properties directly on the container ref with zero React state updates until `pointerup` commits the clamped rectangle to **UI Preferences Store**. Degrade automatically to compact or minimized chip presentation when `main.conversation` width falls below `640px`.
- **Swarm Status Bar & Overview Reel**: Add a compact single-line active-artifact indicator and quick PiP / Board `Stage` toggle to **Swarm Status Bar** while `!snapshot.finished` (keeping an open **Swarm Stage** mounted after `[done]`), and render sequence-linked **Reel** cards in `SwarmOverviewPane` that focus the corresponding artifact on **Swarm Stage** (or jump to `#seq` on the **Board**).

## Testing Decisions

- **Zero test allowlists**: Every test must consume exclusively public module entrypoints (`@shared`, `@host`, `@host/tools`, `@client`, `@client/sync`, `@client/prefs`, `@client/ui`) with zero test allowlists in `.dependency-cruiser.cjs`.
- **Good tests verify observable contracts, security boundaries, and accessibility**:
  - **Shared schema & pure deduplication tests** (via `@shared` and `@client/sync`, following `tests/shared/protocol.test.ts`): verify `StageArtifactView` wire schemas, canonical `(workspace, target)` deduplication with `revision` increments, `localhost` URL validation (rejecting external origins and `javascript:`/`data:` URLs), and `Live` vs `Pinned` / media-playing lock transitions.
  - **Host tool, watcher, Range streaming & workspace release seam tests** (via `@host` / `@host/tools` and `connection.fetch`, following `tests/host/host.test.ts` and `tests/host/workspace.test.ts`): verify `stage_artifact` is exposed only to `worker` and `coordinator`, validates file existence, regular-file status, and symlink containment via `inspectWorkspaceFile`, returns `{ ok, artifactId, revision, hotReload, note }` (`hotReload: kind !== 'localhost'`), emits `event: stage` without writing `board.jsonl` or waking a **Parked** `coordinator`, coalesces rapid disk writes via debounce (including explicit-target hot-reload), serves `200` and `206 Partial Content` (`Range`) / `416` / `304` (`ETag`) responses, blocks path/symlink traversal outside member workspaces with `403`, and falls back to the root workspace path (or removes unmerged released entries per [ADR-0029](../adr/0029-authoritative-stage-version-and-live-only-artifacts.md)) after `kill` releases an isolated `share` or `branch` workspace.
  - **Client UI, single-mount teleport, preferences & a11y seam tests** (via `@client` `apply(ctx)`, `@client/ui`, `@client/sync`, `@client/prefs`, following `tests/client/board-views.test.tsx` and `tests/client/client.test.tsx`): verify single `<SwarmStagePane />` mount invariance across PiP <-> **Board** `Stage` tab transitions, five-tab keyboard navigation (`ArrowRight`/`ArrowLeft`/`Home`/`End`) in `SwarmBoardTab`, in-place hot-reload tab updates, audio playback auto-locking `Live` follow, Overview **Reel** click-through to **Swarm Stage**, strict `sandbox="allow-scripts"` (no `allow-same-origin`) and `connect-src 'none'` CSP on rendered `srcDoc` `iframe`s, `UiPreferencesStore` geometry persistence on `pointerup`, and `expectNoA11yViolations` (`axe-core`).
  - **Bundle & tarball budget regression** (`tests/integration/bundle.test.ts` and `tests/integration/release.test.ts`): verify `lib/client.js` (`451,000` raw / `126,500` gzip), `lib/index.js` (`285,000` raw / `82,500` gzip), CSS Module ordering, and `MAX_TARBALL_BYTES` (`248,000` B) remain green.

## Out of Scope

- Bundling Three.js or heavy media transcoders inside `lib/client.js` or `package.json#dependencies`.
- Copying scratch media files out of isolated `share` / `branch` workspaces into `.swarm-data` prior to `kill` ([ADR-0022](../adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md)).
- Embedding arbitrary external internet websites inside **Swarm Stage** (`url` targets are strictly restricted to local loopback preview servers).
- Server-side configuration flags in `cordis.patch.yml` / `/swarmit settings` (display preferences live in **UI Preferences Store**).

## Further Notes

- Exposes latest **Stage Artifact** metadata (`seq`, `member`, `title`) through **Board Sync Store** so the optional Tier 2 (`artifact`) priority rule in [prompt-suggestions.md](prompt-suggestions.md) can suggest follow-up prompts about newly staged visuals without coupling host protocols.
