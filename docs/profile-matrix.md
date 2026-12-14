# SwarmBeat outside Web and Desktop

These checks cover installation, core service availability and the profile's original operation. They leave the Swarm idle. A command service can exist even if a text channel sends `/beat` directly to a model. No row establishes activation through that channel or a working graphical client.

## Release verification matrix

SwarmBeat declares `engines.dsh: 0.2.2-rc.5 || ^0.3.0-rc.1`, and each release archive is verified on Linux x64 (Node 24.24.0 and pnpm 12) across both pinned anchor RC DSH hosts (`0.2.2-rc.5` and `0.3.0-rc.2`). [`scripts/release.ts`](../scripts/release.ts) validates all 11 profile rows against the packed archive's SHA-256 checksum. For a public download, verify the checksum attached to the [corresponding release](https://github.com/Rheasilvia/dsh-swarmbeat/releases).

| Profile       | 0.2.2-rc.5  | 0.3.0-rc.2 | Operation repeated after removal                                           |
| ------------- | ----------- | ---------- | -------------------------------------------------------------------------- |
| `headless`    | Passed      | Pending CI | One ordinary task returned `profile-ok` from a loopback model              |
| `acp`         | Passed      | Pending CI | ACP `initialize` returned protocol version 1 and the agent name            |
| `sdk`         | Passed      | Pending CI | JSON-RPC `initialize` returned the SDK server identity                     |
| `sdk-minimal` | Passed      | Pending CI | Same SDK handshake                                                         |
| `sdk-preset`  | No template | Pending CI | Same SDK handshake                                                         |
| `custom`      | Passed      | Pending CI | The base service returned an empty list from `sessionQuery.listSessions()` |

All 11 runs complete installation, startup, core discovery, the profile operation, exit, removal and a second launch across both anchor RC hosts (`0.3.0-rc.2` pending full CI run). `0.2.2-rc.5` supplies session records through `@deepseek-ai/dsh-session`. `0.3.x` (`0.3.0-rc.2`) uses `@deepseek-ai/dsh-session-store` and provides `sdk-preset`, whereas `0.2.2-rc.5` omits `sdk-preset` from its shipped `@deepseek-ai/dsh-official-bundles` template list.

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

Use Node 24.24.0, pnpm 12 on PATH, an executable from the pinned DSH installation and the same prebuilt archive for both RC runs. The installer may need registry access for dependencies. Run from the repository with development dependencies installed.

```sh
pnpm exec tsx tests/integration/dsh-profiles.ts "$DSH_CLI" "$ARCHIVE" > profiles.jsonl
```

The runner reads `dsh --version` and checks it against `engines.dsh` from `package.json`. It allocates a fresh working directory, HOME and DSH_HOME per profile, disables telemetry, supplies a local model fixture and passes no personal credentials. It removes its temporary tree on exit. Use a distinct output file per version.

A passing row requires the following checks.

1. `dsh plugin --profile "$PROFILE" add "$ARCHIVE"` succeeds. The template, local archive source, installed package identity and version are inspected.
2. The real CLI launches the profile. A temporary observer added via `--patch` waits for `appReady`, reads the services and calls `agySwarm.getSwarm()`. A fresh profile returns `null`. The observer supplies no services.
3. The operation in the table succeeds and the process exits with code 0.
4. `dsh plugin --profile "$PROFILE" remove dsh-swarmbeat` restores the original bundle list and removes the dependency and installed package. A second process repeats the operation with the core absent and exits with code 0.

Each JSON line records the archive hash and one profile. Inspect `loaded` for the installed launch and `restored` for the launch after removal. An omitted stage after an error remains untested. Any failed row causes a nonzero runner exit. Retain the output with the commit and package version for the candidate under test.
