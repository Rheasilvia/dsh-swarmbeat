---
name: dsh-integration-test
description: Verify a packed SwarmBeat candidate in a real isolated DSH Web profile after changes to installation, activation, live updates, session history or the client.
---

# DSH Web integration test

Use a trusted prebuilt local archive, its build revision, an absolute path to a pinned DSH executable, and Chrome or Chromium. Start with DSH 0.2.3-alpha.4. Run from the plugin repository using the Node and pnpm versions in `package.json`. Keep one archive across all comparisons. Browser results cover Web only. Desktop requires its own application and profile.

## Run

Set `CLI`, `ARCHIVE`, and `REVISION` to the inputs above. Set `CHROME_BIN` if Chrome is outside `/usr/bin/google-chrome`. The CLI calls pnpm and may need package registry access. Never pass a personal profile, model key, session, task, or real workspace.

```sh
pnpm install --frozen-lockfile --ignore-scripts
results=$(mktemp -d)
pnpm run test:web "$CLI" "$ARCHIVE" "$results/web" "$REVISION"
cat "$results/web/report.json"
```

The runner creates its own temporary home, DSH_HOME, agents directory and Review workspace. It runs `dsh plugin --profile web add` on the archive and binds Web and the scripted HTTP model to separate loopback ports chosen by the OS. Only the model replies are scripted. Chrome uses a fresh browser context and the genuine DSH Loader, composer, tools, sessions, connection and plugin manager. The review text is a fixture. This exercise verifies delivery and lifecycle. It does not evaluate model judgment.

## Check the evidence

Require exit code zero, a passing report, the expected CLI and plugin versions, matching archive SHA-256, and all of these observations in order.

1. The plugin switch is on. An ordinary prompt retains the built-in subagent tool. One root `/beat` goal reaches the coordinator before any status bar appears.
2. The commands worker reads #1 and parks. Defaults and the verifier join. Progress #4 leaves the worker waiting. Mention #5 wakes it once with both messages. The session activity count changes from two to three.
3. Check the read-only Board, Graph replay from #5 to highlighted #4, Overview milestones, Members and the worker conversation. The verifier reports to the coordinator, which closes the round at #8. The bar disappears and an ordinary follow-up works.
4. Disabling removes the command. Enabling restores one suggestion. Restarting the host retains #1–8. The existing stream shows #9 `[reopened]` and the second round reaches #10. After removal and another restart, a new session has its ordinary tools and no command.

Keep the JSON report and relevant PNGs with the local issue. Check screenshots for paths, authentication data and private text before sharing. Never save the launch URL, model payloads or the temporary home. Do not edit the host checkout, publish anything or change an existing user's profile.

## Diagnose failures

Use the last successful step, sanitized error and `failure.png` when available. If startup fails, check executable paths, archive integrity, pnpm and version compatibility. For a blank page during concurrent installs, retry with an isolated CLI installed using pnpm’s `--package-import-method=copy`. Shared hard link metadata changes can trigger DSH’s bundle watcher. For an activity failure, compare the session panel count with the board and check which registration service the host exposes. For stale history run `pnpm exec vitest run tests/host/host.test.ts -t pre-rename` to verify that a historical event stream follows the activated board. Rerun with a new output directory after a fix.

To check the activity assertion on the baseline, pack a disposable checkout with the `sessionActivities.registerSource` registration omitted and mark that archive as a fault fixture. Run the same command in a separate output directory. It should fail after parking when two active workers are absent from the session panel, even though the board has #4. An earlier install or startup failure leaves that negative check unverified.

Normal exit, interruption and assertion failure close the browser, stop the owned CLI process and model listener, and remove the temporary home. After a forced kill, verify process ownership and the exact temporary directory before cleaning up. Retain the output directory for review. Report blocked or failed stages explicitly.
