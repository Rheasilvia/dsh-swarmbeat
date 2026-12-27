# SwarmBeat outside Web and Desktop

These checks cover installation, core service availability and the profile's original operation. They leave the Swarm idle. A command service can exist even if a text channel sends `/swarmit` directly to a model. No row establishes activation through that channel or a working graphical client.

## Release verification matrix

SwarmBeat declares `engines.dsh: ^0.3.0-rc.1 || ^0.4.0-rc.1`, and release qualification checks 12 non-GUI profile rows across the two pinned anchor hosts: `0.3.0-rc.5` (`42235f1263a2`) and `0.4.0-rc.1` (`a27af8b2726e`). [`scripts/release.ts`](../scripts/release.ts) validates all 12 rows (`profiles-rc3.jsonl` and `profiles-rc4.jsonl`) against the single packed archive's SHA-256 checksum. All 12/12 rows passed locally on macOS (`darwin-arm64`) for candidate `978fbf6` (SHA-256 `bdc61825b1362af1ebf76cc8fa72ef051a800b7dadb4566c7d4f0cc757a1e8f4`); Linux x64 CI matrix runs (Node 24.24.0 and pnpm 12) execute on GitHub Actions via [`.github/workflows/candidate.yml`](../.github/workflows/candidate.yml) prior to release publication. For a public download, verify the checksum attached to the [corresponding release](https://github.com/Rheasilvia/dsh-swarmbeat/releases).

| Profile       | `0.3.0-rc.5` (`darwin-arm64`) | `0.4.0-rc.1` (`darwin-arm64`) | Operation repeated after removal                                           |
| ------------- | ----------------------------- | ----------------------------- | -------------------------------------------------------------------------- |
| `headless`    | Passed                        | Passed                        | One ordinary task returned `profile-ok` from a loopback model              |
| `acp`         | Passed                        | Passed                        | ACP `initialize` returned protocol version 1 and the agent name            |
| `sdk`         | Passed                        | Passed                        | JSON-RPC `initialize` returned the SDK server identity                     |
| `sdk-minimal` | Passed                        | Passed                        | Same SDK handshake                                                         |
| `sdk-preset`  | Passed                        | Passed                        | Same SDK handshake                                                         |
| `custom`      | Passed                        | Passed                        | The base service returned an empty list from `sessionQuery.listSessions()` |

All 12 runs complete installation, startup, core discovery, the profile operation, exit, removal and a second launch on `0.3.0-rc.5` and `0.4.0-rc.1`, supplying session records through `@deepseek-ai/dsh-session-store`.

## Services observed at startup

These observations match across all passing rows. Every profile starts with the bundles below, prefixed with `@deepseek-ai/dsh-`. The custom sample uses only `@deepseek-ai/dsh-base`. The installer appends `dsh-swarmbeat` to each list.

| Profile       | Original bundles in order | Commands | Subagents | Sessions | Connection fetch registry |
| ------------- | ------------------------- | -------- | --------- | -------- | ------------------------- |
| `headless`    | base, headless            | Yes      | Yes       | Yes      | No                        |
| `acp`         | base, acp-app             | Yes      | Yes       | Yes      | No                        |
| `sdk`         | base, sdk-app             | Yes      | Yes       | Yes      | Yes                       |
| `sdk-minimal` | sdk-minimal               | No       | No        | Yes      | No                        |
| `sdk-preset`  | base, sdk-app, sdk-preset | Yes      | Yes       | Yes      | Yes                       |
| `custom`      | base                      | Yes      | Yes       | Yes      | No                        |

In `sdk-minimal`, DSH reported `swarmbeat-commands (dsh-swarmbeat/commands): pending (waiting for service: commands)`. The core still loaded and the SDK handshake succeeded. Profiles without subagents lack the service SwarmBeat uses to start workers. Without the connection registry, the read-only board routes stay inactive. Seeing a registry alone does not establish a browser transport.

## Reproduce one host version

Use Node 24.24.0, pnpm 12 on PATH, an executable from each pinned DSH installation (`0.3.0-rc.5` or `0.4.0-rc.1`) and the same prebuilt archive for both anchor runs. The installer may need registry access for dependencies. Run from the repository with development dependencies installed.

```sh
pnpm exec tsx tests/integration/dsh-profiles.ts "$DSH_CLI" "$ARCHIVE" > profiles-rc3.jsonl
pnpm exec tsx tests/integration/dsh-profiles.ts "$DSH04_CLI" "$ARCHIVE" > profiles-rc4.jsonl
```

The runner reads `dsh --version` and checks it against `engines.dsh` from `package.json`. It allocates a fresh working directory, HOME and DSH_HOME per profile, disables telemetry, supplies a local model fixture and passes no personal credentials. It removes its temporary tree on exit. Use a distinct output file per version.

A passing row requires the following checks.

1. `dsh plugin --profile "$PROFILE" add "$ARCHIVE"` succeeds. The template, local archive source, installed package identity and version are inspected.
2. The real CLI launches the profile. A temporary observer added via `--patch` waits for `appReady`, reads the services and calls `agySwarm.getSwarm()`. A fresh profile returns `null`. The observer supplies no services.
3. The operation in the table succeeds and the process exits with code 0.
4. `dsh plugin --profile "$PROFILE" remove dsh-swarmbeat` restores the original bundle list and removes the dependency and installed package. A second process repeats the operation with the core absent and exits with code 0.

Each JSON line records the archive hash and one profile. Inspect `loaded` for the installed launch and `restored` for the launch after removal. An omitted stage after an error remains untested. Any failed row causes a nonzero runner exit. Retain the output with the commit and package version for the candidate under test.
