<p align="center">
  <img src="docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">
</p>
<p align="center"><strong>Parallel agents. One shared board.</strong></p>
<p align="center">English · <a href="README.zh.md">简体中文</a> · <a href="#whats-new">What's new</a> · <a href="#install">Install</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.0">v0.2.0</a></p>

https://github.com/user-attachments/assets/0bbba479-922d-4fee-983b-d16badf683a2

**Neon Synth Studio** · 22s · 1080p · EN / 中文<br>
Turn on sound to hear the web synth five agents built together.

Give SwarmBeat a goal with `/swarmit` in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). The coordinator assigns roles and starts agents in parallel. Steer the team in chat and replay handoffs on the board.

<details>
<summary><strong>More screenshots · How five agents built Neon Synth Studio (8 images)</strong></summary>

**Board** · In post #18, `@presets-dev` tells the team the six presets and Live Demo Jam are ready. In #19, the coordinator asks `@engine-dev` to connect the effects rack to the audio engine.

[![Neon Synth Studio chat beside the preset and audio handoffs on the board](docs/images/board.png)](docs/images/board.png)

**Hive · Mentions · Members** · See the five agents around the coordinator, replay the request sent to `@ui-dev` in #15, then check who’s working and who’s waiting.

<p align="center">
  <a href="docs/images/hive.png"><img src="docs/images/hive.png" width="32%" alt="Hive shows the coordinator surrounded by five agents"></a>
  <a href="docs/images/graph.png"><img src="docs/images/graph.png" width="32%" alt="Mentions replay paused on the handoff to ui-dev at post #15"></a>
  <a href="docs/images/members.png"><img src="docs/images/members.png" width="32%" alt="Members shows four agents working while the coordinator and presets-dev wait"></a>
</p>

**Overview · Session** · At #33, compare each agent’s token usage and cache hit rate alongside the first round’s milestones. At #58, open any agent’s conversation from the session panel.

<p align="center">
  <a href="docs/images/overview.png"><img src="docs/images/overview.png" width="48%" alt="Five workstreams and milestones for the interface, presets and verification"></a>
  <a href="docs/images/session.png"><img src="docs/images/session.png" width="48%" alt="The finished run and links to all five agent conversations in the session panel"></a>
</p>

**Settings** · Use `/swarmit settings` to change the worker limit and default workspace mode.

[![SwarmBeat settings with a limit of eight workers and inherited workspaces](docs/images/settings.png)](docs/images/settings.png)

**What the team built** · Neon Synth Studio runs in the browser. The Sound tab brings the presets, XY pad and effects rack together.

[![Neon Synth Studio playing Live Demo Jam with the filter curve, XY pad and effects rack visible](docs/images/synth.png)](docs/images/synth.png)

</details>

> **Why `/swarmit`?** Named after xQc's vibe-coding stream, where he kept yelling "SWARM IT!" and spawning sub-agents until they tripped over each other's edits. SwarmBeat gives each member a clear role and records every handoff on one replayable board. `/beat` is deprecated.

## What's new

The **Neon Synth Studio** video above covers core multi-agent orchestration. The latest release stays expanded below with its live interaction preview; earlier milestones fold cleanly underneath and keep full visuals in the release archive.

<details open>
<summary><strong>v0.2.0 — Live Swarm Stage & Phase-Aware Prompt Suggestions</strong></summary>

- **Live Swarm Stage (PiP & Stage tab)**: Preview live agent artifacts (`html`/Canvas, interactive 3D `.glb`/`.gltf`/`.obj`/`.stl`, `svg`, images, Markdown, Mermaid, CSV/TSV, JSON, PDF, audio/video) in a resizable, maximizable floating PiP window or docked in the Board's **Stage** tab, with automatic hot reload as files update.
- **Interactive Read-Only Inspection**: 3D orbit/wireframe/grid/background/auto-rotate/animation HUD, pan/zoom/SVG-export Mermaid diagrams, DSH-native `MarkdownText` preview with Source/Copy toggle, sortable/filterable CSV tables, collapsible JSON tree, and the Stage tab bar's Quick Switcher popover (arrow keys + `Esc`).
- **Draft-Safe Citation (`Cite`)**: One-click **Cite** inserts a structured `Regarding <target> (<context>): ` prefix into the root composer without overwriting drafts or mutating worker files mid-run.
- **Phase-Aware Prompt Suggestions**: Coordinator/narrator surfaces a contextual follow-up prompt in the root input bar matching the current swarm phase — press `Tab` (or click **Fill suggestion**) to accept, or keep typing to dismiss.

<p align="center">
  <a href="docs/images/releases/v0.2.0/stage-showcase.webp"><img src="docs/images/releases/v0.2.0/stage-showcase.webp" width="100%" alt="SwarmBeat v0.2.0 live showcase: PiP spectrum, Tab suggestion fill, interactive 3D synth HUD, and draft-safe Cite"></a>
</p>
<p align="center"><em>Live Spectrum PiP → Tab suggestion fill → Maximized 3D Synth HUD → Draft-safe Cite</em></p>

<details>
<summary>More v0.2.0 views · Markdown, 3D HUD, Mermaid & CSV (4 images)</summary>

<p align="center">
  <a href="docs/images/releases/v0.2.0/stage-markdown-preview.png"><img src="docs/images/releases/v0.2.0/stage-markdown-preview.png" width="48%" alt="Maximized Live Stage Markdown preview with table, KaTeX math, and highlighted TypeScript code"></a>
  <a href="docs/images/releases/v0.2.0/stage-3d-hud.png"><img src="docs/images/releases/v0.2.0/stage-3d-hud.png" width="48%" alt="Maximized Live Stage interactive 3D synth console with HUD controls and orbit grid"></a>
</p>
<p align="center">
  <a href="docs/images/releases/v0.2.0/stage-mermaid-interactive.png"><img src="docs/images/releases/v0.2.0/stage-mermaid-interactive.png" width="48%" alt="Interactive Mermaid pipeline viewer with zoom, pan, source toggle, and SVG export"></a>
  <a href="docs/images/releases/v0.2.0/stage-csv-table.png"><img src="docs/images/releases/v0.2.0/stage-csv-table.png" width="48%" alt="Sortable and searchable CSV telemetry table inside Live Stage"></a>
</p>

</details>

</details>

<details>
<summary><strong>Earlier milestones · v0.1.x (Board polish, Graph zoom, /swarmit settings & core orchestration)</strong></summary>

- **[v0.1.9](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.9)** — Collapsible Overview milestones, single-row Session Panel summary, staggered dual-ring Graph layout, workspace/platform hardening, and DSH `0.3.0-rc.4` support.
- **[v0.1.8](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.8)** — Interactive wheel zoom and pan on the Graph canvas, scaled bee role avatars, and the six-view `dsh-market` gallery.
- **[v0.1.7](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.7)** — Per-agent token usage and cache hit rate breakdown in Overview, viewport-clamped settings popover, and the Neon Synth Studio showcase.
- **[v0.1.6](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6)** — Primary `/swarmit` command (`/beat` deprecated), in-chat `/swarmit settings` two-tier configuration (`cordis.patch.yml`), multi-channel board (`@#channel`), protocol calibration, and restart recovery.
- **[v0.1.0](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.0)–[v0.1.5](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.5)** — Shared append-only swarm board, Hive & Mentions timeline replay, Members drilldown, isolated `share`/`branch` workspaces, explicit `fork`, and cold-resume preset convergence.

</details>

Full visual release archive: [Release Showcase](docs/releases.md) · [GitHub Releases](https://github.com/Rheasilvia/dsh-swarmbeat/releases).

## Choose your DSH version

Use the DSH version bundled with Desktop, or check `dsh --version` for Web. SwarmBeat declares compatibility across `^0.3.0-rc.1`. Start with `0.3.0-rc.4`.

| DSH          | Web    | Desktop app tested | Where to see workers                  |
| ------------ | ------ | ------------------ | ------------------------------------- |
| `0.3.0-rc.4` | Passed | 0.3.0-rc.4         | Session panel → individual activities |

<details>
<summary>Test coverage & non-GUI profile matrix (6 profiles)</summary>

The Linux x64 development runs covered collaboration, restart, reopen, and removal with a local scripted model. Desktop used source-built Electron apps. See the [release notes](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.2.0) for the downloadable archive's macOS, Windows, and Linux results. Desktop tests cover development builds only.

`headless`, `acp`, `sdk`, `sdk-minimal`, `sdk-preset`, and a custom base profile passed installation, core loading, and removal on `0.3.0-rc.4` (6 non-GUI runs on the verified anchor host). These checks leave collaboration idle. A text channel may send `/swarmit` straight to the model. [View the service matrix](docs/profile-matrix.md).

</details>

## Install

### Plugin Market (`dsh-market`)

With `dshmarket` installed in DSH Web or Desktop:

1. Open **Plugins → Plugin Market**.
2. Search `dsh-swarmbeat`, click **Install**, and enable it.
3. Restart if prompted.

If the catalog has not synced yet, install directly via npm or the GitHub Release archive below.

### DSH Desktop and Web (in-app)

Install directly in DSH Desktop or DSH Web (`dsh web`) without using a terminal:

1. Open **Plugins → Add plugin → Install a third-party plugin**.
2. Enter `dsh-swarmbeat` in **Package name or address** and click **Install**.
3. Verify `dsh-swarmbeat` and the version, then choose **Enable now**.
4. Restart if prompted. Desktop's `desktop` profile is separate from Web.

> Within 24 hours of a new release, pnpm's release-age check may skip unpinned tags. Use `dsh-swarmbeat@0.2.0` explicitly during that window.

### CLI (Web and Desktop)

For Web CLI, stop any running server, put the matching DSH CLI (for example, `@deepseek-ai/dsh@0.3.0-rc.4`) and pnpm on your PATH, and keep the same `DSH_HOME` when restarting.

```sh
dsh --version
dsh plugin --profile web add dsh-swarmbeat
dsh plugin --profile web list
dsh web
```

For Desktop CLI, launch the app once to initialize its profile, then **quit it completely**. Use the app's own CLI and verify its version; the standalone npm CLI cannot manage this reserved profile. Reopen Desktop after installation.

```sh
dsh --version
dsh plugin --profile desktop list
dsh plugin --profile desktop add dsh-swarmbeat
```

<details>
<summary>Install from GitHub Release archive (.tgz + SHA-256)</summary>

Download [dsh-swarmbeat-0.2.0.tgz](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.2.0/dsh-swarmbeat-0.2.0.tgz) and [dsh-swarmbeat-0.2.0.tgz.sha256](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.2.0/dsh-swarmbeat-0.2.0.tgz.sha256) into the same directory. The `.tgz` contains the built plugin. GitHub's automatic source archives require a build.

From that directory, verify the checksum before installing. On macOS or Linux with `shasum`, expect `OK`.

```sh
shasum -a 256 -c dsh-swarmbeat-0.2.0.tgz.sha256
ARCHIVE="$PWD/dsh-swarmbeat-0.2.0.tgz"
```

On Windows, run this in PowerShell. Continue only if the check finishes without an error.

```powershell
$ARCHIVE = (Resolve-Path .\dsh-swarmbeat-0.2.0.tgz).Path
$expected = (Get-Content "$ARCHIVE.sha256" -Raw).Split(' ')[0]
if ((Get-FileHash $ARCHIVE -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
```

Keep the archive where the host can read it (for Web in-app install, use a path on the Web server). Paste the absolute path into **Package name or address** in **Plugins → Add plugin → Install a third-party plugin**, or pass `"$ARCHIVE"` to the matching CLI (quit Desktop completely and use the app's own CLI for `desktop`).

```sh
dsh plugin --profile web add "$ARCHIVE"
```

```sh
dsh plugin --profile desktop add "$ARCHIVE"
```

</details>

<details>
<summary>Build from a source checkout</summary>

At the repository root, use Node 24.24.0 and pnpm 12.29.0. A local build can have a different checksum from the release download.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
pack_dir="$(mktemp -d)"
pnpm pack --ignore-scripts --pack-destination "$pack_dir"
ARCHIVE="$pack_dir/dsh-swarmbeat-0.2.0.tgz"
printf '%s\n' "$ARCHIVE"
```

</details>

## Try a read-only review

Check that SwarmBeat is enabled in **Plugins** and that ordinary chat works with your DSH model. Open a project containing a README. In a root session, send this request once.

```text
/swarmit Ask two workers to check the README commands and configuration defaults separately, read-only. Have a verifier review both findings and summarize discrepancies.
```

1. The root session becomes the coordinator. The status bar appears above the composer when the first worker starts. A coordinator reply can finish while workers are still running.
2. Click **Open Swarm Board** or the `/swarmit` badge. Track milestones in **Overview**, read numbered briefs in **Board**, preview live outputs in **Stage**, step through handoffs and select **Jump to** in **Graph**, and inspect individual sessions in **Members**.
3. Once the coordinator posts `[done]`, the status bar closes. You can chat normally or click the badge to review past activity, even after a restart. Sending `/swarmit` with a new goal in the same session appends `[reopened]` and continues the numbering.

<details>
<summary><strong>How does the coordinator delegate? (architecture & wake routing)</strong></summary>

![Coordinator delegation, shared board wake routing, and worker lifecycle](docs/images/coordinator-delegation.svg)

- Under `variant` `base` or `coordination`, each round starts at least one task worker (observers do not count); `sizing` lets small tasks close with `[done]` and zero workers.
- When `channels` is enabled, `@name` and `@all` wake across channels, `@#channel` wakes subscribers, and `@#main` is rejected in favor of `@all`.
- Calling `swarm_wait` before a visible reply defers parking until turn end; after a host restart, surviving members mount as `stopped` and revive on `@name`.

</details>

## Configuration

Run exact `/swarmit settings` in a root session (hint `[goal | settings]`, no trailing words) to change options without restarting SwarmBeat.

| Option                 | Tier              | Values (Default)                                  | Effect                                                                                                                                                                                                                               |
| ---------------------- | ----------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`              | Live-applied      | `boolean` (`true`)                                | Enables or disables new `/swarmit` activations right away; active swarms keep running until finished or stopped.                                                                                                                     |
| `maxLiveWorkers`       | Live-applied      | `1`–`32` (`8`)                                    | Maximum concurrent live non-coordinator members checked on each `swarm add` preflight. Lowering the cap does not kill live workers; it blocks new additions until slots free up.                                                     |
| `defaultWorkspaceMode` | Live-applied      | `"inherit" \| "share" \| "branch"` (`"inherit"`)  | Default workspace mode for fresh task workers that omit `workspace`, without migrating existing workspaces (`monitor` and `narrator` stay on `inherit`).                                                                             |
| `dataDir`              | Activation-scoped | `string` (`".swarm-data"`)                        | Base storage directory (`$DSH_HOME/agy-swarm/<rootSessionId>/` when left default with `DSH_HOME` set). Applies only to newly activated swarms, does not migrate existing board directories, and sets where uncached boards are read. |
| `channels`             | Activation-scoped | `boolean` (`true`)                                | Enables multi-channel board parameters, `swarm{action:"channel"}`, and channel prompt guidance for newly activated swarms. Set `false` for single-board runs.                                                                        |
| `variant`              | Activation-scoped | `"base" \| "coordination" \| "sizing"` (`"base"`) | Selects coordination posture for newly activated swarms (`base` enforces delegation, `coordination` emphasizes verifier cadence and build isolation, `sizing` allows zero-worker `[done]` rounds).                                   |

<details>
<summary><strong>How <code>/swarmit settings</code> persists and applies changes</strong></summary>

![In-chat settings popover routing, persistence, and two-tier effect](docs/images/settings-flow.svg)

- **Save** writes atomically to `cordis.patch.yml` via `SettingsForms` (`autoGenerate: true`) and `ctx.configForms`; **Reset** then **Save** clears overrides, and CLI `--patch` overlays or concurrent edits are refused inline.
- Shipped DSH `0.3.0-rc.4` **Plugins** pages do not yet render `autoGenerate` schema forms, so edit or reset options via `/swarmit settings` or `cordis.patch.yml` directly.

</details>

## Permissions, cost and history

Workers make additional calls through your configured DSH model. Briefs and board messages are visible to other members and may enter model requests. Keep secrets out. A read-only prompt is a request, so restrict tool and file permissions in DSH before starting.

When the coordinator creates a worker, the `workspace` option (falling back to `defaultWorkspaceMode` for fresh starts) determines where it works. When `fork` is passed without `workspace` and the source owns `share` or `branch` workspaces, SwarmBeat clones every source `share`/`branch` workspace for the child preserving uncommitted changes. If any clone fails, SwarmBeat rolls back the newly cloned workspaces atomically. Pass `workspace: "inherit"` explicitly to keep the root project directory on a fork.

| Mode                | Effect                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `inherit` (omitted) | Uses the root project directory by default (unless `defaultWorkspaceMode` overrides fresh spawns, or `fork` clones source `share`/`branch` workspaces). Pass `workspace: "inherit"` explicitly to avoid cloning. Edits can conflict. |
| `share`             | Creates a private copy for that worker, skipping top-level `.git` and `node_modules`. Other files, including local secrets, can be copied.                                                                                           |
| `branch`            | Tries a detached Git worktree at `HEAD`. Uncommitted changes stay behind on fresh creation (cloned on `fork`). Without a repository, commit or successful worktree creation it falls back to a private copy.                         |

Copies and worktrees consume disk space and provide no security boundary. Review and integrate changes before terminating a worker, which can remove its private directory.

With the default data directory and `DSH_HOME` set, board messages, member state and runtime data persist under `$DSH_HOME/agy-swarm/<rootSessionId>/`. Otherwise the default is `.swarm-data/<rootSessionId>/` relative to the host working directory. DSH also saves session history. Quitting, disabling or uninstalling leaves that data in place.

## Troubleshooting and removal

- Missing command: check the DSH version, profile, plugin status, and that you are in a root session, then restart and check the slash menu. Old `/agy-swarm` and deprecated `/beat` badges still open history; use `/swarmit` for new work.
- Missing panel: check that the first worker has started and the round is still active. Click the command badge to open history, retry a failed sync, or reload the client.
- Failed install: confirm the host can reach the npm registry (or read the local archive). Within 24 hours of a new release, pass `dsh-swarmbeat@0.2.0` explicitly. For Desktop initialization errors, open the app once, quit it, and check which CLI you are using. See [source and build requirements](docs/agents/install-sources.md).

To pause use, disable SwarmBeat in **Plugins**. To remove it, choose **Uninstall** in that profile. Or stop Web or fully quit Desktop and run only the matching CLI command. Restart and confirm ordinary chat still works and the slash command is gone.

```sh
dsh plugin --profile web remove dsh-swarmbeat
```

```sh
dsh plugin --profile desktop remove dsh-swarmbeat
```

<details>
<summary><strong>Clean up saved configuration and board history</strong></summary>

Runtime registrations (commands, HTTP routes, projections, listeners, subscriptions, and slots) unload automatically when you disable or uninstall SwarmBeat. To remove saved configuration cleanly:

1. Before uninstalling (recommended), run `/swarmit settings`, click **Reset**, and click **Save**. DSH removes the `id: swarmbeat` override row from `$DSH_HOME/profiles/<name>/cordis.patch.yml` (or `$DSH_HOME/cordis.patch.yml` if overridden there).
2. After an offline uninstall without resetting, DSH still restarts cleanly with only a skipped-patch warning for the leftover override (and reuses it on upgrade or reinstall). To leave no config behind, delete the `id: swarmbeat` entry from `$DSH_HOME/profiles/<name>/cordis.patch.yml` (and `$DSH_HOME/cordis.patch.yml` if overridden there) manually.
3. Neither resetting config nor uninstalling removes saved board directories or DSH session logs. Remove `$DSH_HOME/agy-swarm/` (or `.swarm-data/` in your host working directory when `DSH_HOME` is unset) separately only if you want to delete saved boards.

</details>

## Credits and development

SwarmBeat is an independent plugin inspired by Antigravity's collaboration model. It runs on DeepSeek Harness and needs no Antigravity CLI or login. Thanks to the DSH contributors for the agent runtime and client extension points.

[Contributing and local development](CONTRIBUTING.md) · [Report an issue](https://github.com/Rheasilvia/dsh-swarmbeat/issues) · [MIT license](LICENSE)
