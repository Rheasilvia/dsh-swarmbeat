---
name: dsh-integration-test
description: Verify a packed SwarmBeat candidate in isolated DSH Web and Electron Desktop profiles after changes to installation, activation, live updates, session history or the client.
---

# DSH Web and Desktop integration test

Use a trusted prebuilt local archive, its build revision, an absolute path to a pinned DSH executable, and Chrome or Chromium. Start with DSH 0.3.0-rc.1. Run from the plugin repository using the Node and pnpm versions in `package.json`. Keep one archive across all comparisons. Browser results cover Web only. Desktop requires its own application and profile.

## Run Web

Set `CLI`, `ARCHIVE`, and `REVISION` to the inputs above. The runner uses the installed Chrome channel by default. Set `CHROME_BIN` to override the executable. On Windows pass the CLI’s `@deepseek-ai/dsh/lib/bin.js` file to launch it through Node. The CLI calls pnpm and may need package registry access. Never pass a personal profile, model key, session, task, or real workspace.

```sh
pnpm install --frozen-lockfile --ignore-scripts
results=$(mktemp -d)
pnpm run test:web "$CLI" "$ARCHIVE" "$results/web" "$REVISION"
cat "$results/web/report.json"
```

The runner creates its own temporary home, DSH_HOME, agents directory and Review workspace. A synthetic loopback `SSH_CONNECTION` selects the in-app folder picker without opening an SSH connection. The scenario selects Review from the isolated home directory, waits for its row to become current, then confirms the workspace button shows Review before sending the first message. It runs `dsh plugin --profile web add` on the archive and binds Web and the scripted HTTP model to separate loopback ports chosen by the OS. Only the model replies are scripted. Chrome uses a fresh browser context and the genuine DSH Loader, composer, tools, sessions, connection and plugin manager. The review text is a fixture. This exercise verifies delivery and lifecycle. It does not evaluate model judgment.

## Check the evidence

Require exit code zero, a passing report, the expected CLI and plugin versions, matching archive SHA-256, and all of these observations in order.

1. The plugin switch is on. An ordinary prompt retains the built-in subagent tool. One root `/swarmit` goal (with `/beat` also verified as a deprecated alias) reaches the coordinator before any status bar appears.
2. The commands worker reads #1 and parks. Defaults and the verifier join. Progress #4 leaves the worker waiting. Mention #5 wakes it once with both messages. The session activity count changes from two to three.
3. Check the read-only Board, Graph replay from #5 to highlighted #4, Overview milestones, Members and the worker conversation. The verifier reports to the coordinator, which closes the round at #8. The bar disappears and an ordinary follow-up works.
4. Disabling removes the command. Enabling restores one suggestion. Restarting the host retains #1–8. The existing stream shows #9 `[reopened]` and the second round reaches #10. After removal and another restart, a new session has its ordinary tools and no command.

Keep the JSON report and relevant PNGs with the local issue. Check screenshots for paths, authentication data and private text before sharing. Never save the launch URL, model payloads or the temporary home. Do not edit the host checkout, publish anything or change an existing user's profile.

## Diagnose failures

Use the last successful step, sanitized error and `failure.png` when available. If startup fails, check executable paths, archive integrity, pnpm and version compatibility. For a blank page during concurrent installs, retry with an isolated CLI installed using pnpm’s `--package-import-method=copy`. Shared hard link metadata changes can trigger DSH’s bundle watcher. For an activity failure, compare the session panel count with the board and check which registration service the host exposes. For stale history run `pnpm exec vitest run tests/host/host.test.ts -t pre-rename` to verify that a historical event stream follows the activated board. Rerun with a new output directory after a fix.

To check the activity assertion on the baseline, pack a disposable checkout with the `sessionActivities.registerSource` registration omitted and mark that archive as a fault fixture. Run the same command in a separate output directory. It should fail after parking when two active workers are absent from the session panel, even though the board has #4. An earlier install or startup failure leaves that negative check unverified.

Normal exit, interruption and assertion failure close the browser, stop the owned CLI process and model listener, and remove the temporary home. After a forced kill, verify process ownership and the exact temporary directory before cleaning up. Retain the output directory for review. Report blocked or failed stages explicitly.

## Run Desktop on macOS, Windows and Linux

Use an isolated, trusted DSH checkout of the target tag with matching workspace dependencies, built Web, CLI, Desktop Host and Electron shell artifacts, and an installed native Electron distribution. Use the checkout's pinned pnpm to install its dependencies and run `pnpm run build:artifacts`. If Electron's lifecycle script did not run, run `node install.js` inside `apps/desktop/node_modules/electron` in that disposable checkout. On macOS use the native arm64 or x64 application. On Windows x64 use electron.exe and a short checkout path. Windows uses temporary user and application data folders and directory junctions. On Linux x64 require an X display and the system's root-owned Chrome sandbox helper at `/opt/google/chrome/chrome-sandbox` or `CHROME_DEVEL_SANDBOX`. Keep the sandbox enabled. A missing prerequisite blocks this check.

From the SwarmBeat repo, set `DSH_SOURCE` to the built DSH checkout root and use the same trusted archive and revision as Web.

```sh
results=$(mktemp -d)
pnpm run test:desktop "$DSH_SOURCE" "$ARCHIVE" "$results/desktop" "$REVISION"
cat "$results/desktop/report.json"
```

This runs the source-built Desktop application with its real Electron window, preload, Host, plugin loader and profile. On Linux it copies the Electron executable into a temporary directory and links the existing sandbox helper, libraries, bundled pnpm and Node launcher. The checkout's development project generator links its built packages into the temporary runtime. On `dsh-v0.2.2-rc.5`, upstream `start:desktop` rejects Linux. On Linux only, that tag uses the generator's `mac-x64` option solely to create the link tree, then sets `platform` to `linux` in the temporary development descriptor before launching Linux Electron. On `dsh-v0.3.0-rc.1` the generator accepts `linux-x64` directly. The report's `linuxTarget` records this distinction. These checks do not establish official Linux support on the older tag or qualify installers, packaged distributions or the optional Python payload.

The runner assigns a separate HOME, DSH_HOME, agents directory and Electron user-data directory. Electron and the scripted model use ephemeral loopback ports. A synthetic local SSH_CONNECTION makes DSH use its built-in directory browser for the temporary Review workspace. No SSH connection is made. The runner attaches to the Electron renderer at `dsh-app://app/` using CDP. It records only board route names, status codes and event types with sequence numbers. Inspect PNGs before sharing.

Require a nonzero Desktop CLI result with initialization guidance before startup. The Electron Plugins page must install the archive and enable a single SwarmBeat entry. Check the shared scenario above, including the host's activity surface, GET-only board traffic, the live mention at #5, a snapshot at #9 and completion at #10. After each full exit the runner uses the Desktop Host's own `runDesktopCli` with Electron RunAsNode and the matching pnpm. Verify the CLI's profile path, installed package name and version, archive source and manifest after each installation. Require the same installed version in `list --json --depth=0` and the corresponding `--lockfile-only` output. Keep the temporary home on the runner’s native path to avoid Windows short-path aliases. Use Playwright’s Electron launcher with Chromium sandboxing and wait for the application to quit with exit code zero before checking the CLI. Expand a collapsed Review workspace when opening saved sessions. Check removal, ordinary chat on restart, CLI reinstallation, one command suggestion on the next launch and unchanged Web package metadata. A standalone npm CLI cannot manage the reserved Desktop profile. For a failed check, retain the sanitized report and matching screenshots, verify version and runtime ownership, then rerun in a fresh output directory. Never retry against a user's existing Desktop profile.

## Supported host matrix and CI boundary

Full release verification exercises two pinned anchor RC DSH hosts (`rc`: `0.2.2-rc.5`, `rc3`: `0.3.0-rc.2`) across Linux, macOS and Windows for 12 GUI reports (4 Linux + 4 macOS + 4 Windows), plus 11 Linux non-GUI profile rows (including `sdk-preset` on `0.3.0-rc.2`), 12 install-source checks and the `0.4.0-rc.1` negative compatibility check matching `engines.dsh: 0.2.2-rc.5 || ^0.3.0-rc.1`. `0.3.x` requires the session-panel activity checks (`panel-waiting`, `panel-running`, `panel-done`, `panel-re-enabled`, `panel-history`).

CI keeps verification read-only in [candidate.yml](../../../.github/workflows/candidate.yml) (`permissions: contents: read`, supporting `workflow_dispatch` and `workflow_call`) and isolates npm provenance publishing (`NPM_TOKEN` in the `release` environment if present, otherwise npm OIDC Trusted Publishing) plus official GitHub Release creation in [release.yml](../../../.github/workflows/release.yml) behind the protected `release` deployment environment.
