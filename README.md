<p align="center">
  <img src="docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">
</p>
<p align="center"><strong>Parallel agents. One shared board.</strong></p>
<p align="center">English · <a href="README.zh.md">简体中文</a> · <a href="#whats-new">What's new</a> · <a href="#install">Install</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.3.6">v0.3.6</a></p>

https://github.com/user-attachments/assets/0bbba479-922d-4fee-983b-d16badf683a2

**Neon Synth Studio** · 22s · 1080p · EN / 中文<br>
Turn on sound to hear the web synth five agents built together.

Give SwarmBeat a goal with `/swarmit` in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). The coordinator assigns roles and starts agents in parallel. Steer the team in chat and replay handoffs on the board.

> **Why `/swarmit`?** Named after xQc's vibe-coding stream, where he kept yelling "SWARM IT!" and spawning sub-agents until they tripped over each other's edits. SwarmBeat gives each member a clear role and records every handoff on one replayable board. `/beat` is retired from execution—use `/swarmit`.

## What's new

<details open>
<summary><strong>v0.3.6 · DSH 0.4 session lifecycle, Stage code viewer, and multi-directory guard</strong></summary>

- **Clean archive and session deletion across DSH 0.3 and 0.4.** Report active swarm work during archive admission, release child handles within DSH's 3-second stop window without marking boards finished, and purge board files, SQLite rows, and clean private roots on deletion while preserving dirty private roots with a warning.
- **Explicit code and diff previews in Stage.** Publish source files and `.diff`/`.patch` files explicitly via `stage_artifact` under a dedicated **Code** filter, reusing DSH 0.4's native `code.viewer` with a slim diff bar, hunk jumps, a floating multi-file index, and a dependency-free DSH 0.3 fallback.
- **Fail fast in multi-directory workspaces.** Reject isolated `branch`/`share` requests on DSH 0.4 before creating worktrees or copies, guiding coordinators to `inherit` or a single-directory workspace.

[Release notes for v0.3.6](docs/releases.md#v036)

</details>

<details>
<summary><strong>Earlier milestones in v0.3.x</strong></summary>

- [v0.3.5](docs/releases.md#v035) hardened passive Stage discovery during startup, metadata-only events, and large workspaces.

- [v0.3.4](docs/releases.md#v034) added explicit recipients, isolated private workspaces, independent review capacity and quieter monitoring.
- [v0.3.3](docs/releases.md#v033) brought in-place DSH 0.3 to 0.4 upgrades, workspace checks and the switch from `/beat` to `/swarmit`.
- [v0.3.2](docs/releases.md#v032) added per-session Executor settings, on-demand skills and keyboard navigation improvements.

</details>

<details>
<summary><strong>v0.3.0: Host-tracked tasks, explicit roles, delivery receipts, and redesigned Plan C board UI (5 views)</strong></summary>

- **Overview & governance** ([ADR-0032](docs/adr/0032-plan-c-reliability-tasks-and-explicit-roles.md)): Host-tracked tasks (`GET /api/agy-swarm/tasks`) with multi-segment progress bar, auto-collapsed 100%-done Thread accordions, **Posts (N)** jump-to-Board handoff, collapsed **Narrator commentary** disclosure, and a compact header **Stall alert** capsule for 3-mode monitoring (`off` / `passive` / single-target `active`).
- **Board & delivery**: inline Thread pills, active Thread focus bar with **Exit**, row-2 member direction switcher (`From / To / All`) scoped to post-time `addressed_members`, and expandable per-recipient **Receipts** drawer (`GET /api/agy-swarm/messages/delivery`).
- **Graph & replay**: **Mentions** Thread-grouped sectors with Verifier badges and dimmed retired nodes; **Hive** Thread hexes with inspector **Filter thread**; single merged replay transport bar (`#N/M` + **Return to Live**) backed by paginated checkpointed history (`GET /api/agy-swarm/history`).
- **Members, Stage & reliability**: localized 5-role badges with **Active / Retired / Terminated** groups (`swarm{action:"retire"}`, fixing idle/detached stop confirmation in DSH Desktop `0.3.0-rc.5`), unverified confinement warnings, generation-bound single terminal verdicts, `request_id` idempotency, single-writer lease, torn-log quarantine, and damaged-metadata HTTP `503` preservation.

<p align="center">
  <a href="docs/images/releases/v0.3.0/plan-c-showcase.webp"><img src="docs/images/releases/v0.3.0/plan-c-showcase.webp" width="100%" alt="SwarmBeat v0.3.0 dark-theme DSH Desktop showcase: Overview Threads, Board Receipts, Hive replay, Mentions sectors, and Members roles"></a>
</p>
<p align="center"><em>Captured in DSH Desktop <code>0.3.0-rc.5</code> (dark theme): Overview Thread accordions, Board focus and Receipts, Hive replay, Mentions sectors, and Members retired group.</em></p>
<p align="center">
  <a href="docs/images/releases/v0.3.0/overview-threads.png"><img src="docs/images/releases/v0.3.0/overview-threads.png" width="48%" alt="Overview tab with Host-tracked goal, multi-segment progress bar, collapsed done Thread, and expanded active Thread"></a>
  <a href="docs/images/releases/v0.3.0/board-thread-receipts.png"><img src="docs/images/releases/v0.3.0/board-thread-receipts.png" width="48%" alt="Board tab with row-2 direction switcher, Thread focus bar, inline Thread pills, and open delivery Receipts drawer"></a>
</p>
<p align="center">
  <a href="docs/images/releases/v0.3.0/graph-hive-replay.png"><img src="docs/images/releases/v0.3.0/graph-hive-replay.png" width="48%" alt="Hive Graph scrubbed to historical cut #8/9 with Return to Live and Filter thread inspector"></a>
  <a href="docs/images/releases/v0.3.0/members-roles-retired.png"><img src="docs/images/releases/v0.3.0/members-roles-retired.png" width="48%" alt="Members tab with Active localized role pills and dimmed Retired section"></a>
</p>

</details>

<details>
<summary><strong>v0.2.3: Resilient multiplexed board stream and non-blocking Host I/O</strong></summary>

Full notes live in [Release history (`v0.2.3`)](docs/releases.md#v023).

</details>

<details>
<summary><strong>v0.2.2: Authoritative live-only Stage sync and post-finish Swarm isolation</strong></summary>

Full notes live in [Release history (`v0.2.2`)](docs/releases.md#v022).

</details>

<details>
<summary><strong>v0.2.1: Bounded Overview Reel, 3-layer Stage Browser, and discovery hardening (5 views)</strong></summary>

Full notes and screenshots live in [Release history (`v0.2.1`)](docs/releases.md#v021).

</details>

<details>
<summary><strong>Earlier versions (v0.2.0 and v0.1.x): Live Stage, Board, Hive, Mentions, Overview, Settings, and Neon Synth Studio (8 views)</strong></summary>

- [v0.2.0](docs/releases.md#v020): Live Stage floating PiP and **Stage** tab with read-only viewers for HTML/Canvas, 3D (`three`), Mermaid, Markdown (`MarkdownText`), CSV/TSV, JSON, PDF, and media; **Cite** draft appending; and `Tab`-fillable coordinator/narrator prompt suggestions.
- [v0.1.9](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.9): collapsible Overview milestones, a single-row Swarm summary in the Session Panel, staggered dual-ring Graph layout, workspace cleanup fixes, and DSH `0.3.0-rc.4` support.
- [v0.1.8](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.8): mouse-wheel zoom and pan on the Graph canvas, larger bee role avatars, and the six-view `dsh-market` gallery.
- [v0.1.7](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.7): per-agent token usage and cache hit rate in Overview, a viewport-clamped settings popover, and the Neon Synth Studio demo.
- [v0.1.6](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6): `/swarmit` as the primary command (`/beat` deprecated), in-chat `/swarmit settings` saved to `cordis.patch.yml`, multi-channel boards (`@#channel`), wake calibration, and restart recovery.
- [v0.1.0](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.0) to [v0.1.5](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.5): shared append-only board, Hive and Mentions timeline replay, Members chat drilldown, `share` and `branch` workspaces, explicit `fork`, and cold-resume fixes.

<p align="center">
  <a href="docs/images/board.png"><img src="docs/images/market/board.webp" width="48%" alt="SwarmBeat Board view capturing the Neon Synth Studio handoff posts #18 and #19"></a>
  <a href="docs/images/synth.png"><img src="docs/images/market/synth.webp" width="48%" alt="Neon Synth Studio web synthesizer built by five agents"></a>
</p>
<p align="center">
  <a href="docs/images/hive.png"><img src="docs/images/market/hive.webp" width="48%" alt="Hive workstream honeycomb around the coordinator"></a>
  <a href="docs/images/graph.png"><img src="docs/images/market/graph.webp" width="48%" alt="Mentions replay graph paused at post #15 with Jump to link"></a>
</p>
<p align="center">
  <a href="docs/images/overview.png"><img src="docs/images/market/overview.webp" width="48%" alt="Overview workstreams, milestones, and per-agent token usage"></a>
  <a href="docs/images/members.png"><img src="docs/images/market/members.webp" width="48%" alt="Members panel showing worker models, workspaces, and read cursors"></a>
</p>
<p align="center">
  <a href="docs/images/session.png"><img src="docs/images/market/session.webp" width="48%" alt="Session sidebar showing the finished run and links to worker chats"></a>
  <a href="docs/images/settings.png"><img src="docs/images/market/settings.webp" width="48%" alt="In-chat /swarmit settings popover for worker limit and default workspace mode"></a>
</p>
<p align="center"><em>Views from <code>v0.1.x</code> and the Neon Synth Studio run. Click any card for the full PNG.</em></p>

</details>

Older release notes and full screenshots live in [Release history](docs/releases.md) and [GitHub Releases](https://github.com/Rheasilvia/dsh-swarmbeat/releases).

## Choose your DSH version

Use the DSH version bundled with Desktop, or check `dsh --version` for Web. One SwarmBeat archive runs on both DSH `0.3` and `0.4` by selecting the matching runtime adapter automatically.

- **Declared Compatibility Range**: `^0.3.0-rc.1 || ^0.4.0-rc.1`.
- **Runtime Compatibility**: activates the `0.3` adapter on DSH `0.3` within `^0.3.0-rc.1`, and the `0.4` adapter on `0.4.0-rc.N` (positive integer `N`) and stable `0.4.x`. Releases such as `0.4.1-rc.1` and `0.4.0-rc.1.preview` stay inactive at runtime even when installed, as do missing, malformed, or conflicting versions.
- **Verified Host Matrix** (exercised anchor builds only):

| DSH          | Host revision  | Web (`darwin-arm64`) | Desktop (`darwin-arm64`) | Where to see workers                  |
| ------------ | -------------- | -------------------- | ------------------------ | ------------------------------------- |
| `0.3.0-rc.5` | `42235f1263a2` | Passed               | Passed (source-built)    | Session panel → individual activities |
| `0.4.0-rc.1` | `a27af8b2726e` | Passed               | Passed (source-built)    | Session panel → individual activities |

<details>
<summary>Verification scope, in-place 0.3 → 0.4 upgrade, and non-GUI profiles (12)</summary>

Local macOS (`darwin-arm64`) verification exercised one frozen packed candidate archive on both pinned anchors (`0.3.0-rc.5` @ `42235f1263a2` and `0.4.0-rc.1` @ `a27af8b2726e`): Web, source-built Electron Desktop, compatibility gating, pack-smoke, and real dual-anchor Loader, Fork, OS execution-boundary, and in-place `0.3 → 0.4` upgrade checks with a local scripted model. Linux (`linux-x64`) and Windows (`win32-x64`) cross-platform matrix runs execute on GitHub Actions via [`.github/workflows/candidate.yml`](.github/workflows/candidate.yml) before release publication. Desktop tests cover development builds only.

**Upgrading DSH `0.3` → `0.4` in place**: exit DSH `0.3` completely, keep the installed SwarmBeat archive and existing data directories, and start DSH `0.4` without reinstalling SwarmBeat. No board format conversion is required for a DSH-only upgrade; open boards recover, manual pauses carry over, and finished boards keep their closing sequence until an explicit `/swarmit` reopen. Running `0.3` and `0.4` concurrently requires separate `DSH_HOME` and separate resolved board directories (distinct profile names alone can share data). Reading newer stored formats with older software (format downgrade) is not supported.

Keep each worker’s original `share` copy or `branch` worktree when upgrading. Both hosts preserve the member record and block execution if the copy is missing, the Git worktree link is broken, or the effective write permissions extend beyond the assigned workspaces. Restore the original files and Git linkage before retrying. If an older session also grants write access to the original project, inspect its permissions before continuing.

`headless`, `acp`, `sdk`, `sdk-minimal`, `sdk-preset`, and a custom base profile passed installation, core loading, and removal on `0.3.0-rc.5` and `0.4.0-rc.1` locally on `darwin-arm64` (12 non-GUI runs; Linux x64 CI matrix runs via `candidate.yml`). These checks leave collaboration idle. A text channel may send `/swarmit` straight to the model. [View the service matrix](docs/profile-matrix.md).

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

> Within 24 hours of a new release, pnpm's release-age check may skip unpinned tags. Use `dsh-swarmbeat@0.3.6` explicitly during that window.

### CLI (Web and Desktop)

For Web CLI, stop any running server, put the matching DSH CLI (for example, `@deepseek-ai/dsh@0.3.0-rc.5` or `@deepseek-ai/dsh@0.4.0-rc.1`) and pnpm on your PATH, and keep the same `DSH_HOME` when restarting.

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

Download [dsh-swarmbeat-0.3.6.tgz](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.3.6/dsh-swarmbeat-0.3.6.tgz) and [dsh-swarmbeat-0.3.6.tgz.sha256](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.3.6/dsh-swarmbeat-0.3.6.tgz.sha256) into the same directory. The `.tgz` contains the built plugin. GitHub's automatic source archives require a build.

From that directory, verify the checksum before installing. On macOS or Linux with `shasum`, expect `OK`.

```sh
shasum -a 256 -c dsh-swarmbeat-0.3.6.tgz.sha256
ARCHIVE="$PWD/dsh-swarmbeat-0.3.6.tgz"
```

On Windows, run this in PowerShell. Continue only if the check finishes without an error.

```powershell
$ARCHIVE = (Resolve-Path .\dsh-swarmbeat-0.3.6.tgz).Path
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
ARCHIVE="$pack_dir/dsh-swarmbeat-0.3.6.tgz"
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
<summary><strong>How the coordinator delegates and routes wakes</strong></summary>

![Coordinator delegation, shared board wake routing, and worker lifecycle](docs/images/coordinator-delegation.svg)

- Under `variant` `base` or `coordination`, each round starts at least one task worker (observers do not count); `sizing` lets small tasks close with `[done]` and zero workers.
- New `post_message` calls require `to`. For example, `{ to: ["@coordinator"], text: "Checked @dev and @dev-2" }` addresses only the coordinator. Names in text, quotes and briefs never add recipients. Missing `to` or unknown targets fail before posting. Keep recipients unchanged when retrying with the same `request_id`.
- Use `to: []` for a board note. It wakes subscribers to all activity (`mentions_only: false`). The Monitor always waits for addressed posts or a host Tick. The coordinator closes a round with `{ to: [], text: "[done] Verified" }`. Workers address completion reports to their recipient.
- `to: ["@dev"]` selects only dev. `to: ["group:dev"]` selects numbered workers such as dev-1 and dev-2. `@all` addresses everyone. With `channels` enabled, `@#review` addresses subscribers and `@#main` is rejected. Broadcasts use the roster at posting time, exclude later joiners and never restore `stopped` members.
- The coordinator can request a stopped member directly. A valid single-target monitor alert or a direct request from a current collaborator may also restore one. Collaborators are direct parents or children added this round, or the owner and reviewer of an open task. Manual pauses still apply. Restart preserves the round. Reopening starts a new one.
- Calling `swarm_wait` before replying defers parking until turn end. Read addressed posts in full before parking. Fetch truncated messages by sequence with `read_board`.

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
<summary><strong>How <code>/swarmit settings</code> saves and applies changes</strong></summary>

![In-chat settings popover routing, persistence, and two-tier effect](docs/images/settings-flow.svg)

- The **Coordinator** stays on DSH's native root model/effort selector. **Executor Model** and **Executor Effort** are per-root preferences saved independently via **Save Executor** (`GET`/`POST /api/agy-swarm/executor`) into `$DSH_HOME/swarmbeat/swarmbeat.sqlite` (WAL mode, guarded by `HostIoService`); live options always come from DSH via read-only `GET /api/agy-swarm/models` without creating a board or persisting model catalogs.
- Saving an Executor choice affects subsequent `swarm add` batches in that root session and initializes genuinely new root sessions across the same `DSH_HOME` without changing existing members, other existing roots, or DSH defaults; explicitly saving **Follow Root** resets both the current root and future new roots to follow their live root.
- **Save** writes the six general profile fields atomically to `cordis.patch.yml` via `SettingsForms` (`autoGenerate: true`) and `ctx.configForms`; **Reset** then **Save** unsets user overrides for those six fields without changing Executor preferences, and CLI `--patch` overlays or concurrent edits are refused inline.
- Shipped DSH `0.3.0-rc.5` **Plugins** pages do not yet render `autoGenerate` schema forms, so edit or reset the six general options via `/swarmit settings` or `cordis.patch.yml` directly.

</details>

## Permissions, cost and history

Workers make additional calls through your configured DSH model. Briefs and board messages are visible to other members and may enter model requests. Keep secrets out. A read-only prompt is a request, so restrict tool and file permissions in DSH before starting.

The coordinator uses DSH's native selector. New members added with `swarm{action:"add"}` follow that root session's **Executor Model** and **Executor Effort** from `/swarmit settings` (or follow the live root, including Worker helpers, when set to **Follow Root**); `add` rejects `provider`/`model` (`invalid_request`). For later authorized `swarm{action:"model"}` switches (and quota recovery), pass `provider` and the full `id` from `swarm{action:"models"}` (e.g. `provider: "magpie-gateway", model: "group/cli-pool"`, keeping all slashes); manual holds, status, and ownership checks remain enforced.

Fresh workers use `defaultWorkspaceMode` unless you set `workspace`. When a `fork` source has private roots, omit both `workspace` and `paths` to clone each current root, including pending edits and Git index state. Session history cannot reconstruct past files. Set `workspace: "inherit"` explicitly to work in the original project.

| Mode      | Effect                                                                                                                                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inherit` | Uses the original project under existing DSH permissions. Avoid overlapping edits.                                                                                                                                     |
| `share`   | Creates a separate copy for each worker. Even as the default, a fresh copy requires a nonempty list of relative inputs such as `paths: ["src", "package.json"]`. Use `paths: ["."]` only for the entire eligible tree. |
| `branch`  | Creates a detached Git worktree at `HEAD`, leaving uncommitted edits behind on fresh creation. If the repository or commit is missing or creation fails, the operation fails with a reason.                            |

Use `paths` only for fresh `share` copies. All workers in a batch use the same selection. Copies recursively exclude administrative directories, dependencies, plugin data and known sensitive defaults. Check reported exclusions before claiming complete coverage. Missing required or unsafe inputs fail creation. Private roots use disk space and still require DSH access controls.

Review and integrate changes, including deletions and permissions, before `retire`. A `kill` ends participation immediately. Cleanup requires stopped execution, verified ownership, completed handoff and no active references. Review any retained files at the reported locations and check the reasons.

Board format 3 applies on the first writable mount. Read-only browsing and a DSH-only upgrade leave the format unchanged. Keep older plugins from writing upgraded boards.

With the default data directory and `DSH_HOME` set, board messages, member state and runtime data persist under `$DSH_HOME/agy-swarm/<rootSessionId>/`. Otherwise the default is `.swarm-data/<rootSessionId>/` relative to the host working directory. DSH also saves session history. Quitting, disabling or uninstalling leaves that data in place.

## Troubleshooting and removal

- Missing command: check the DSH version, profile, plugin status, and that you are in a root session, then restart and check the slash menu. The `/beat` alias is retired from registration, execution, menus, and reopening (switch scripts to `/swarmit`; unclaimed `/beat` text is sent as ordinary chat). Verified historical `/beat` command rows show a nonexclusive **Command Pill** beside the original message, and the historical `/agy-swarm` display path remains preserved; historical pills open the board read-only and never reopen it.
- Missing panel: check that the first worker has started and the round is still active. Click the command badge to open history, retry a failed sync, or reload the client.
- Failed install: confirm the host can reach the npm registry (or read the local archive). Within 24 hours of a new release, pass `dsh-swarmbeat@0.3.6` explicitly. For Desktop initialization errors, open the app once, quit it, and check which CLI you are using. See [source and build requirements](docs/agents/install-sources.md).

To pause use, disable SwarmBeat in **Plugins**. To remove it, choose **Uninstall** in that profile. Or stop Web or fully quit Desktop and run only the matching CLI command. Restart and confirm ordinary chat still works and the slash command is gone.

```sh
dsh plugin --profile web remove dsh-swarmbeat
```

```sh
dsh plugin --profile desktop remove dsh-swarmbeat
```

<details>
<summary><strong>Clean up saved config and board history</strong></summary>

Runtime registrations (commands, HTTP routes, projections, listeners, subscriptions, and slots) unload automatically when you disable or uninstall SwarmBeat. To remove saved configuration cleanly:

1. Before uninstalling (recommended), run `/swarmit settings`, click **Reset**, and click **Save**. DSH removes the `id: swarmbeat` override row from `$DSH_HOME/profiles/<name>/cordis.patch.yml` (or `$DSH_HOME/cordis.patch.yml` if overridden there).
2. After an offline uninstall without resetting, DSH still restarts cleanly with only a skipped-patch warning for the leftover override (and reuses it on upgrade or reinstall). To leave no config behind, delete the `id: swarmbeat` entry from `$DSH_HOME/profiles/<name>/cordis.patch.yml` (and `$DSH_HOME/cordis.patch.yml` if overridden there) manually.
3. Neither resetting config nor uninstalling removes saved board directories or DSH session logs. Remove `$DSH_HOME/agy-swarm/` (or `.swarm-data/` in your host working directory when `DSH_HOME` is unset) separately only if you want to delete saved boards.

</details>

## Credits and development

SwarmBeat is an independent plugin inspired by Antigravity's collaboration model. It runs on DeepSeek Harness and needs no Antigravity CLI or login. Thanks to the DSH contributors for the agent runtime and client extension points.

[Contributing and local development](CONTRIBUTING.md) · [Report an issue](https://github.com/Rheasilvia/dsh-swarmbeat/issues) · [MIT license](LICENSE)
