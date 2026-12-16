<p align="center">
  <img src="https://raw.githubusercontent.com/Rheasilvia/dsh-swarmbeat/main/docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">
</p>
<p align="center"><strong>Parallel agents. One shared board.</strong></p>
<p align="center">English · <a href="README.zh.md">Simplified Chinese</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6">v0.1.6 Release</a></p>

**SwarmBeat** brings "SWARM IT" to [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH), with a shared board so agents stay out of each other's way. Run `/swarmit` to start parallel workers, wake them with `@mention`, and isolate their workspaces when needed.

https://github.com/user-attachments/assets/d3ed75f0-35a0-447f-b0af-2b690d55c4d4

<details>
<summary>Screenshots (board and graph)</summary>

[![SwarmBeat board](docs/images/board.png)](docs/images/board.png)

[![SwarmBeat graph](docs/images/graph.png)](docs/images/graph.png)

</details>

> **Why `/swarmit`?** Named after xQc's vibe-coding stream, where he kept yelling "SWARM IT!" and spawning sub-agents until they tripped over each other's edits. SwarmBeat gives each member a clear role and records every handoff on one replayable board. `/beat` still works as a deprecated alias.

## Choose your DSH version

Use the DSH version bundled with Desktop or check `dsh --version` for Web. SwarmBeat declares compatibility across `0.2.2-rc.5 || ^0.3.0-rc.1`; start with `0.3.0-rc.2` (or `0.3.0-rc.1`) if you are setting up a test environment.

| DSH          | Web    | Desktop app tested | Where to see workers                  |
| ------------ | ------ | ------------------ | ------------------------------------- |
| `0.2.2-rc.5` | Passed | 0.2.2-rc.5*        | Subagents menu                        |
| `0.3.0-rc.2` | Passed | 0.3.0-rc.2         | Session panel → individual activities |

The Linux x64 development runs covered collaboration, restart, reopen and removal with a local scripted model. Desktop used source-built Electron apps. The starred version required temporary Linux runtime metadata. See the [release notes](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.6) for the downloadable archive’s macOS, Windows and Linux results. Desktop tests cover development builds only.

`headless`, `acp`, `sdk`, `sdk-minimal` and a custom base profile passed installation, core loading and removal across the tested RC versions, and `sdk-preset` covers `0.3.0-rc.2` (11 non-GUI runs across the two verified anchor hosts). These checks leave collaboration idle. A text channel may send `/swarmit` straight to the model. [View the service matrix](docs/profile-matrix.md).

## Install

### Plugin Market (`dsh-market`)

With `dshmarket` installed in DSH Web or Desktop:

1. Open **Plugins → Plugin Market**.
2. Search `dsh-swarmbeat`, click **Install**, and enable it.
3. Restart if prompted.

If the catalog has not synced yet, install directly via npm or the GitHub Release archive below.

### DSH Desktop and Web (In-App)

Install directly in **DSH Desktop** or **DSH Web** (`dsh web`) without using a terminal:

1. Open **Plugins → Add plugin → Install a third-party plugin**.
2. Enter `dsh-swarmbeat` in **Package name or address** and click **Install**.
3. Verify `dsh-swarmbeat` and the version, then choose **Enable now**.
4. Restart if prompted. Desktop’s `desktop` profile is separate from Web.

> Within 24 hours of a new release, pnpm’s release-age gate may skip unpinned tags. Use `dsh-swarmbeat@0.1.6` explicitly during that window.

### CLI (Web and Desktop)

For **Web CLI**, stop any running server, put the matching DSH CLI (for example, `@deepseek-ai/dsh@0.3.0-rc.2`) and pnpm on your PATH, and keep the same `DSH_HOME` when restarting.

```sh
dsh --version
dsh plugin --profile web add dsh-swarmbeat
dsh plugin --profile web list
dsh web
```

For **Desktop CLI**, launch the app once to initialize its profile, then **quit it completely**. Use the app’s own CLI and verify its version. The standalone npm CLI cannot manage this reserved profile. Reopen Desktop after installation.

```sh
dsh --version
dsh plugin --profile desktop list
dsh plugin --profile desktop add dsh-swarmbeat
```

<details>
<summary>Install from GitHub Release archive (.tgz + SHA-256)</summary>

Download [dsh-swarmbeat-0.1.6.tgz](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.1.6/dsh-swarmbeat-0.1.6.tgz) and [dsh-swarmbeat-0.1.6.tgz.sha256](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.1.6/dsh-swarmbeat-0.1.6.tgz.sha256) into the same directory. The `.tgz` contains the built plugin. GitHub's automatic source archives require a build.

From that directory, verify the checksum before installing. On macOS or Linux with `shasum`, expect `OK`.

```sh
shasum -a 256 -c dsh-swarmbeat-0.1.6.tgz.sha256
ARCHIVE="$PWD/dsh-swarmbeat-0.1.6.tgz"
```

On Windows, run this in PowerShell. Continue only if the check finishes without an error.

```powershell
$ARCHIVE = (Resolve-Path .\dsh-swarmbeat-0.1.6.tgz).Path
$expected = (Get-Content "$ARCHIVE.sha256" -Raw).Split(' ')[0]
if ((Get-FileHash $ARCHIVE -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
```

Keep the archive where the host can read it (for Web in-app install, use a path on the Web server). Paste the absolute path into **Package name or address** in **Plugins → Add plugin → Install a third-party plugin**, or pass `"$ARCHIVE"` to the matching CLI (quit Desktop completely and use the app’s own CLI for `desktop`).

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
ARCHIVE="$pack_dir/dsh-swarmbeat-0.1.6.tgz"
printf '%s\n' "$ARCHIVE"
```

</details>

## Try a read-only review

Check that SwarmBeat is enabled in **Plugins** and that ordinary chat works with your DSH model. Open a project containing a README. In a **root session**, send this request once.

```text
/swarmit Ask two workers to check the README commands and configuration defaults separately, read-only. Have a verifier review both findings and summarize discrepancies.
```

1. The root session becomes the coordinator. The status bar appears above the composer when the first worker starts. A coordinator reply can finish while workers are still running.
2. Click **Open Swarm Board** or the `/swarmit` badge. Read numbered briefs in **Board**, inspect a worker’s session in **Members**, and check milestones in **Overview**. In **Graph**, step back and select **Jump to** to find the original message.
3. Once the coordinator posts `[done]`, the status bar closes. You can chat normally or click the badge to review past activity, even after a restart. Sending `/swarmit` with a new goal in the same session appends `[reopened]` and continues the numbering.

### How does the coordinator delegate?

Under the default `base` (and `coordination`) `variant`, every `/swarmit` round requires at least one task worker, even for a simple request like `/swarmit Find the required Node version in this README` (observers do not count). Under `variant: "sizing"`, the coordinator can handle small, non-splittable tasks directly and close with `[done]` and zero workers. Workers handle implementation, builds, tests and fixes; a verifier (`verifier` or `verifier-<n>`) runs as a `worker` member with a Verifier badge in the UI. Active prompts omit routine `[checkpoint]` posts, and the Board shows the `[checkpoint]` filter chip only when `[checkpoint]` messages exist in the feed.

For complex tasks, the coordinator groups dependent steps and assigns independent work in parallel. When you reopen a round—or resume after a host restart, where surviving non-killed members mount as `stopped`—the coordinator can give follow-up work to an existing owner or revive a `stopped` worker by mentioning `@name` on the board. Coordinator board tools stay unlocked across reloads when workers exist and unlock after turn one even if zero workers started.

When the coordinator calls `swarm_wait` during a user-initiated turn without having sent a visible reply yet, parking defers until turn end so the coordinator answers you directly instead of ending silently. Quota pauses and `swarm{action:"model"}` transitions (including base-name numbered groups, `all`, and self-switching by `monitor` or `narrator`) update live session state privately without posting synthetic system notices to the shared board.

New workers start fresh with a brief by default. If a handoff needs more context, `fork` copies the source session’s history through the last turn that ended, even if the source worker is `stopped` or `killed`, while source subagents (`ctx.subagents`) and background jobs (`ctx.jobs`) remain separate and uninherited. The coordinator passes changes from the current turn in the brief or on the board.

When `channels` is enabled (the default), large swarms can split traffic across `#main` and custom channels via `swarm{action:"channel"}` while `*` grants all-channel visibility: `@name` and `@all` wake across channels, `@#channel` wakes subscribers of that channel, and `@#main` is rejected in favor of `@all`. A built-in rate limit of 600 posts per minute protects the board against runaway posting loops.

## Configuration

Run `/swarmit settings` (trimmed, case-insensitive, with no trailing text) in a **root session** (input hint `[goal | settings]`) to open the **Settings Popover** directly above the chat composer without activating or reopening a swarm or consuming coordinator tokens:

- **No lockout & exact routing**: `/swarmit settings` still opens when `enabled` is `false` so you can re-enable SwarmBeat in chat. Trailing words (for example `/swarmit settings page is broken`) remain a normal goal, and the deprecated `/beat` alias keeps `[goal]` so `/beat settings` stays a `/beat` goal. Non-root child sessions reject `/swarmit settings`, opening triggers only in the submitting browser tab/session (never on reload or history replay), and non-GUI hosts advise editing the `swarmbeat` entry in your profile `cordis.patch.yml`. Cold-start home screens before selecting a workspace have no session composer, and DSH rejects slash commands when composer attachments are staged.
- **Profile patch persistence & DSH sync**: All six volatile fields save atomically on **Save** (or **Reset** → **Save** to clear user overrides back to inherited defaults) to the active **Profile** patch (`$DSH_HOME/profiles/<name>/cordis.patch.yml`, or `$DSH_HOME/cordis.patch.yml` if already overridden there) through DSH’s native `SettingsForms` (`autoGenerate: true`) / `ctx.configForms` pipeline without restarting SwarmBeat or interrupting active swarms, staying synchronized across `configForms` consumers. Shipped DSH `0.2.2-rc.5` and `0.3.0-rc.2` **Plugins** pages do not yet render `autoGenerate` schema forms (per upstream `@deepseek-ai/dsh-settings`), so use `/swarmit settings` (or edit `cordis.patch.yml` directly) to edit or reset settings. Read-only sessions disable edits, and if DSH runs with a CLI `--patch` overlay overriding `swarmbeat` (or another tab writes concurrently), **Save** refuses the write with an inline notice and refreshes from the current snapshot.

| Option                 | Tier              | Values (Default)                                  | Effect                                                                                                                                                                                                                     |
| ---------------------- | ----------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`              | Live-applied      | `boolean` (`true`)                                | Enables or disables new `/swarmit` (and deprecated `/beat`) activations immediately; active swarms keep running until finished or stopped.                                                                                 |
| `maxLiveWorkers`       | Live-applied      | `1`–`32` (`8`)                                    | Maximum concurrent live non-coordinator members checked on each `swarm add` preflight; lowering the cap never kills already-live workers (it blocks new additions until live slots free up).                               |
| `defaultWorkspaceMode` | Live-applied      | `"inherit" \| "share" \| "branch"` (`"inherit"`)  | Default workspace mode for newly added fresh task workers omitting `workspace` without migrating existing workspaces (`monitor` and `narrator` stay on `inherit`).                                                         |
| `dataDir`              | Activation-scoped | `string` (`".swarm-data"`)                        | Base storage directory (`$DSH_HOME/agy-swarm/<rootSessionId>/` when left default with `DSH_HOME` set). Applies only to newly activated swarms, does not migrate existing **Board** directories, and sets uncached lookups. |
| `channels`             | Activation-scoped | `boolean` (`true`)                                | Enables multi-channel board parameters, `swarm{action:"channel"}`, and channel prompt guidance for newly activated swarms; set `false` for single-board runs.                                                              |
| `variant`              | Activation-scoped | `"base" \| "coordination" \| "sizing"` (`"base"`) | Selects coordination posture for newly activated swarms (`base` enforces delegation, `coordination` emphasizes verifier cadence and build isolation, `sizing` allows zero-worker `[done]` rounds).                         |

**Live-applied** settings take effect on the next matching operation without stopping active swarms; **Activation-scoped** settings stay fixed for already-running swarms and in-memory reopens of finished swarms, applying only to newly activated swarms.

## Permissions, cost and history

Workers make additional calls through your configured DSH model. Briefs and board messages are visible to other members and may enter model requests. Keep secrets out. A read-only prompt is a request, so restrict tool and file permissions in DSH before starting.

When the coordinator creates a worker, the `workspace` option (falling back to `defaultWorkspaceMode` for fresh starts) determines where it works. When `fork` is passed without `workspace` and the source owns `share` or `branch` workspaces, SwarmBeat clones every source `share`/`branch` workspace for the child with uncommitted changes preserved—and rolls back newly cloned workspaces atomically if any clone fails. Pass `workspace: "inherit"` explicitly to keep the root project directory on a fork.

| Mode                | Effect                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `inherit` (omitted) | Uses the root project directory by default (unless `defaultWorkspaceMode` overrides fresh spawns, or `fork` clones source `share`/`branch` workspaces). Pass `workspace: "inherit"` explicitly to avoid cloning. Edits can conflict. |
| `share`             | Creates a private copy for that worker, skipping top-level `.git` and `node_modules`. Other files, including local secrets, can be copied.                                                                                           |
| `branch`            | Tries a detached Git worktree at `HEAD`. Uncommitted changes stay behind on fresh creation (cloned on `fork`). Without a repository, commit or successful worktree creation it falls back to a private copy.                         |

Copies and worktrees consume disk space and provide no security boundary. Review and integrate changes before terminating a worker, which can remove its private directory.

With the default data directory and `DSH_HOME` set, board messages, member state and runtime data persist under `$DSH_HOME/agy-swarm/<rootSessionId>/`. Otherwise the default is `.swarm-data/<rootSessionId>/` relative to the host working directory. DSH also saves session history. Quitting, disabling or uninstalling leaves that data in place.

## Troubleshooting and removal

- **No command** — Check the version, profile, plugin status and root session. After a restart, try the slash menu. Old `/agy-swarm` and deprecated `/beat` badges still open history (`/beat` stays available as a deprecated alias with no fixed removal version); use `/swarmit` for new work.
- **No panel** — Check the first worker started and the round is still active. Click the command badge to open history. Retry a failed sync or reload the client.
- **Install failed** — Confirm the host can reach the npm registry (or read the local archive). Within 24 hours of a new release, use `dsh-swarmbeat@0.1.6` explicitly. For Desktop initialization errors, open the app once, quit it and check which CLI you are using. [Source and build requirements](docs/agents/install-sources.md).

To pause use, disable SwarmBeat in **Plugins**. To remove it, choose **Uninstall** in that profile. Or stop Web or fully quit Desktop and run only the matching CLI command. Restart and confirm ordinary chat still works and the slash command is gone.

```sh
dsh plugin --profile web remove dsh-swarmbeat
```

```sh
dsh plugin --profile desktop remove dsh-swarmbeat
```

Runtime registrations (commands, HTTP routes, projections, listeners, subscriptions, and slots) unload automatically on disable or uninstall. For a clean configuration removal:

1. **Before uninstalling (recommended)**: Run `/swarmit settings`, click **Reset**, and click **Save** so DSH removes the `id: swarmbeat` override row cleanly from your **Profile** patch (`$DSH_HOME/profiles/<name>/cordis.patch.yml`, or `$DSH_HOME/cordis.patch.yml` if overridden there).
2. **After an offline uninstall without resetting**: DSH restarts cleanly with only a skipped-patch warning for any leftover override (and reuses it on upgrade or reinstall). Delete the `id: swarmbeat` entry from `$DSH_HOME/profiles/<name>/cordis.patch.yml` (and `$DSH_HOME/cordis.patch.yml` if overridden there) manually if you want zero leftover config.
3. **Preserved board history (separate manual cleanup)**: Neither resetting config nor uninstalling removes historical **Board** directories or DSH session logs. Remove `$DSH_HOME/agy-swarm/` (or `.swarm-data/` in your host working directory when `DSH_HOME` is unset) separately only if you want to delete saved boards.

## Credits and development

SwarmBeat is an independent plugin inspired by Antigravity’s collaboration model. It runs on DeepSeek Harness and needs no Antigravity CLI or login. Thanks to the DSH contributors for the agent runtime and client extension points.

[Contributing and local development](CONTRIBUTING.md) · [Report an issue](https://github.com/Rheasilvia/dsh-swarmbeat/issues) · [MIT license](LICENSE)
