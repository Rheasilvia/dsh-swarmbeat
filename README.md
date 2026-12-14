<p align="center">
  <img src="https://raw.githubusercontent.com/Rheasilvia/dsh-swarmbeat/main/docs/brand/swarmbeat-banner.svg" width="720" alt="SwarmBeat">
</p>
<p align="center"><strong>Parallel agents. One shared board.</strong></p>
<p align="center">English · <a href="README.zh.md">Simplified Chinese</a> · <a href="https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.4">v0.1.4 Release</a></p>

Ask one agent to check the commands in a README, another to check the defaults, and a verifier to review both findings. **SwarmBeat** lets you follow all three in one [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) conversation.

[![A /beat review in DSH Web with three active workers and five messages on the shared board](docs/images/board.png)](docs/images/board.png)

In this DSH Web demo, message #4 reports progress. Message #5 mentions `@commands` and wakes the waiting worker. [See the handoff in Graph](docs/images/graph.png). The demo uses scripted model replies.

## Choose your DSH version

Use the DSH version bundled with Desktop or check `dsh --version` for Web. SwarmBeat declares compatibility across `0.2.2-rc.5 || ^0.3.0-rc.1`; start with `0.3.0-rc.2` (or `0.3.0-rc.1`) if you are setting up a test environment.

| DSH          | Web        | Desktop app tested | Where to see workers                  |
| ------------ | ---------- | ------------------ | ------------------------------------- |
| `0.2.2-rc.5` | Passed     | 0.2.2-rc.5*        | Subagents menu                        |
| `0.3.0-rc.2` | Pending CI | 0.3.0-rc.2 (local) | Session panel → individual activities |

The Linux x64 development runs covered collaboration, restart, reopen and removal with a local scripted model. Desktop used source-built Electron apps. The starred version required temporary Linux runtime metadata. See the [release notes](https://github.com/Rheasilvia/dsh-swarmbeat/releases/tag/v0.1.4) for the downloadable archive’s macOS, Windows and Linux results. Desktop tests cover development builds only.

`headless`, `acp`, `sdk`, `sdk-minimal` and a custom base profile passed installation, core loading and removal across the tested RC versions, and `sdk-preset` covers `0.3.0-rc.2` (11 non-GUI runs across the two verified anchor hosts). These checks leave collaboration idle. A text channel may send `/beat` straight to the model. [View the service matrix](docs/profile-matrix.md).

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

> Within 24 hours of a new release, pnpm’s release-age gate may skip unpinned tags. Use `dsh-swarmbeat@0.1.4` explicitly during that window.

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

Download [dsh-swarmbeat-0.1.4.tgz](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.1.4/dsh-swarmbeat-0.1.4.tgz) and [dsh-swarmbeat-0.1.4.tgz.sha256](https://github.com/Rheasilvia/dsh-swarmbeat/releases/download/v0.1.4/dsh-swarmbeat-0.1.4.tgz.sha256) into the same directory. The `.tgz` contains the built plugin. GitHub's automatic source archives require a build.

From that directory, verify the checksum before installing. On macOS or Linux with `shasum`, expect `OK`.

```sh
shasum -a 256 -c dsh-swarmbeat-0.1.4.tgz.sha256
ARCHIVE="$PWD/dsh-swarmbeat-0.1.4.tgz"
```

On Windows, run this in PowerShell. Continue only if the check finishes without an error.

```powershell
$ARCHIVE = (Resolve-Path .\dsh-swarmbeat-0.1.4.tgz).Path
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
ARCHIVE="$pack_dir/dsh-swarmbeat-0.1.4.tgz"
printf '%s\n' "$ARCHIVE"
```

</details>

## Try a read-only review

Check that SwarmBeat is enabled in **Plugins** and that ordinary chat works with your DSH model. Open a project containing a README. In a **root session**, send this request once.

```text
/beat Ask two workers to check the README commands and configuration defaults separately, read-only. Have a verifier review both findings and summarize discrepancies.
```

1. The root session becomes the coordinator. The status bar appears above the composer when the first worker starts. A coordinator reply can finish while workers are still running.
2. Click **Open Swarm Board** or the `/beat` badge. Read numbered briefs in **Board**, inspect a worker’s session in **Members**, and check milestones in **Overview**. In **Graph**, step back and select **Jump to** to find the original message.
3. Once the coordinator posts `[done]`, the status bar closes. You can chat normally or click the badge to review past activity, even after a restart. Sending `/beat` with a new goal in the same session appends `[reopened]` and continues the numbering.

### How does the coordinator delegate?

Every `/beat` round requires at least one worker, even for a simple request like `/beat Find the required Node version in this README`. Workers handle implementation, builds, tests and fixes. The coordinator assigns tasks, tracks progress, integrates completed changes, checks the combined result and reports back.

For complex tasks, the coordinator groups dependent steps and assigns independent work in parallel. When you reopen a round, the coordinator can give follow-up work to the original worker if its session can resume.

New workers start fresh with a brief by default. If a handoff needs more context, `fork` copies the source session’s history through the last turn that ended, even if the source worker was terminated. The coordinator passes changes from the current turn in the brief or on the board.

## Permissions, cost and history

Workers make additional calls through your configured DSH model. Briefs and board messages are visible to other members and may enter model requests. Keep secrets out. A read-only prompt is a request, so restrict tool and file permissions in DSH before starting.

When the coordinator creates a worker, the `workspace` option determines where it works.

| Mode                | Effect                                                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inherit` (omitted) | Uses the root project directory. Concurrent edits can conflict.                                                                                                         |
| `share`             | Creates a private copy for that worker, skipping top-level `.git` and `node_modules`. Other files, including local secrets, can be copied.                              |
| `branch`            | Tries a detached Git worktree at `HEAD`. Uncommitted changes stay behind. Without a repository, commit or successful worktree creation it falls back to a private copy. |

Copies and worktrees consume disk space and provide no security boundary. Review and integrate changes before terminating a worker, which can remove its private directory.

With the default data directory and `DSH_HOME` set, board messages, member state and runtime data persist under `$DSH_HOME/agy-swarm/<rootSessionId>/`. Otherwise the default is `.swarm-data/<rootSessionId>/` relative to the host working directory. DSH also saves session history. Quitting, disabling or uninstalling leaves that data in place.

## Troubleshooting and removal

- **No command** — Check the version, profile, plugin status and root session. After a restart, try the slash menu. Old `/agy-swarm` badges still open history. Use `/beat` for new work.
- **No panel** — Check the first worker started and the round is still active. Click the command badge to open history. Retry a failed sync or reload the client.
- **Install failed** — Confirm the host can reach the npm registry (or read the local archive). Within 24 hours of a new release, use `dsh-swarmbeat@0.1.4` explicitly. For Desktop initialization errors, open the app once, quit it and check which CLI you are using. [Source and build requirements](docs/agents/install-sources.md).

To pause use, disable SwarmBeat in **Plugins**. To remove it, choose **Uninstall** in that profile. Or stop Web or fully quit Desktop and run only the matching CLI command. Restart and confirm ordinary chat still works and the slash command is gone.

```sh
dsh plugin --profile web remove dsh-swarmbeat
```

```sh
dsh plugin --profile desktop remove dsh-swarmbeat
```

## Credits and development

SwarmBeat is an independent plugin inspired by Antigravity’s collaboration model. It runs on DeepSeek Harness and needs no Antigravity CLI or login. Thanks to the DSH contributors for the agent runtime and client extension points.

[Contributing and local development](CONTRIBUTING.md) · [Report an issue](https://github.com/Rheasilvia/dsh-swarmbeat/issues) · [MIT license](LICENSE)
