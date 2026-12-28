# Contributing to SwarmBeat

The [SwarmBeat repository](https://github.com/Rheasilvia/dsh-swarmbeat) and the installable package both use `dsh-swarmbeat`. Use `/swarmit` in new examples. Preserve existing preference keys, board storage and history routes when updating names so users can reopen earlier sessions. See [ADR-0035](docs/adr/0035-swarm-activation-and-session-history.md) (superseding [ADR-0023](docs/adr/0023-swarmit-command-and-beat-compatibility.md) for `/beat` execution).

Use Node 24.24.0 and pnpm 12.29.0 for the baseline. Keep changes in this checkout and use a disposable DSH profile. Never commit model credentials, real sessions or personally identifying screenshots.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm run test:pack-smoke
```

The first check verifies the zero-comment policy, dependency boundaries, lint, types, both builds and Vitest. The pack check installs the archive into a temporary Web profile and verifies the Cordis entries, client registration and both localized detail pages. It requires access to package dependencies. A successful config dump alone cannot prove that the application works.

## Branch naming

Choose the prefix by the purpose of the branch.

| Purpose                                                  | Pattern             | Example                  |
| -------------------------------------------------------- | ------------------- | ------------------------ |
| Development, including specifications and implementation | `dev/<topic>`       | `dev/fork-scheduling`    |
| Bug fixes                                                | `fix/<topic>`       | `fix/cold-resume-preset` |
| Dedicated testing, regression checks, or experiments     | `test/<topic>`      | `test/fork-scheduling`   |
| Release preparation and integration                      | `release/<version>` | `release/0.1.9`          |

Reusing the topic makes a related pair easy to find. Tests that accompany a feature can stay with the implementation on its development branch. Use `release/<version>` (without a leading `v`, not `dev/release-<version>`; Git tags remain `v<version>`) to collect same-version changes, bump the package version, and run candidate verification before merging into `main`.

## Verify a release candidate

Every pull request and `main` push runs [Check SwarmBeat](.github/workflows/check.yml), which classifies changed files via `changes` (non-packed doc edits run lightweight checks including `tests/integration/docs.test.ts`, while code and packed-doc edits run the parallel `check` and Ubuntu `host-smoke` jobs). Avoid bumping versions or iterating on candidate failures directly on `main`: verify unmerged branches beforehand with `gh workflow run candidate.yml --ref <branch>` or by applying the `verify-candidate` label to a pull request. The read-only [candidate workflow](.github/workflows/candidate.yml) freezes one archive on Linux and verifies the same bytes in Web and source-built Electron on macOS, Windows, and Linux for both pinned anchor DSH versions (`0.3.0-rc.5` and `0.4.0-rc.1`: 12 GUI runs across 12 split `web`/`desktop` matrix jobs) plus Linux profiles (12 rows), dual-SDK typecheck, compatibility (`0.2.2-rc.5` and `0.5.0` negative checks plus `0.4.1-rc.1` and `0.4.0-rc.1.preview` runtime-inactive gating), and 24 source reports. Official npm publishing with provenance and GitHub Release creation live in [release.yml](.github/workflows/release.yml), whose `preflight` job rejects non-`main` refs before running `candidate.yml` and waiting on the `release` environment approval gate. Only the archive, checksum, inventory, and test reports are retained for seven days. See the [release guide](.agents/skills/release/SKILL.md) for local verification.

Publishing requires a manual run. After merging the reviewed commit, open **Actions → Release SwarmBeat → Run workflow**, select `main`, and enter the exact `package.json` version without the `v` prefix. Review the new candidate results and archive digest before approving the `release` environment. Pushing a branch or merging a PR runs checks only.

## Develop against DSH

Use a clean shell without personal credentials. Choose one host and use the same environment in both terminals. The helper uses the npm CLI at `0.3.0-rc.5` unless overridden by `DSH_CLI_VERSION`, or `DSH_BIN` pointing directly to an existing `dsh` executable. For source integration, set `DSH_REPO_DIR` to a separate, built DSH checkout in both terminals. See [host preparation and installation sources](docs/agents/install-sources.md).

```sh
export DSH_HOME="$PWD/.dsh-dev"
pnpm run dev:dsh:link
pnpm run dev:watch
```

In the second terminal, repeat the environment settings and start the Web server.

```sh
export DSH_HOME="$PWD/.dsh-dev"
pnpm run dev:dsh:web
```

Open the local URL printed by DSH. Keep it private. Use a dedicated test model if you need interactive model calls. Rebuilds refresh the client. Restart the server after Host changes. In source mode, use `pnpm run dev:dsh:web -- --dev-web` for DSH frontend work. Use `pnpm run dev:playground` to inspect standalone views without a DSH model.

## Find the right checks

- The [explicit fork specification](docs/specs/explicit-forks.md) defines the handoff contract. Historical Harbor evaluation architecture and its retirement rationale are recorded in [ADR-0018](docs/adr/0018-harbor-evaluation-architecture-and-adoption-gates.md).
- [Architecture](AGENTS.md) and [domain terms](GLOSSARY.md) describe the shared protocol, Node Host, React client and fixtures. Read [ADR-0033](docs/adr/0033-dsh-host-admission-and-adapters.md), [ADR-0034](docs/adr/0034-swarmbeat-storage-migration.md), and [ADR-0035](docs/adr/0035-swarm-activation-and-session-history.md) (and historical [ADR-0023](docs/adr/0023-swarmit-command-and-beat-compatibility.md) / [ADR-0015](docs/adr/0015-beat-command-and-legacy-session-history.md)) before changing host adapters, storage migration, or historical records.
- For [delivery and workspace changes](docs/specs/delivery-and-workspaces.md), test the [stored recipients](docs/adr/0036-explicit-board-delivery.md) and [handoff checks](docs/adr/0037-private-workspace-ownership.md) under restart and failure.
- Follow the [model context budget](docs/adr/0038-model-context-budget.md). Enforce behavior in the host, put arguments in tool schemas and occasional procedures in role skills. Reserve system text for essential recurring decisions. For any increase, include the failing case, explain why those options fall short and report counts by role before and after. Run `pnpm exec vitest run tests/host/agent`.
- For [protocol](.agents/skills/swarm-protocol/SKILL.md) and [UI](.agents/skills/swarm-ui/SKILL.md) changes, exercise the public behavior, including failure cases.
- For adapter changes use the [two SDK contracts](docs/specs/dsh-adapters.md) and [ADR-0041](docs/adr/0041-dsh-adapter-contracts.md). The root tooling installation alone cannot verify compatibility.
- For host changes compare [version differences](.agents/skills/dsh-compatibility/SKILL.md), run the [real Web and Desktop flows](.agents/skills/dsh-integration-test/SKILL.md) with a scripted model and review [other profiles](docs/profile-matrix.md).
- For user-facing changes, follow [the bilingual docs checklist](.agents/skills/project-docs/SKILL.md). Include versions, reproduction steps, observed behavior and sanitized evidence in your report. Distinguish skipped cases from passing ones.

Thanks to the [Agent Teams](https://github.com/NanmiCoder/dsh-agent-teams/blob/main/README_ZH.md) and [Subagent AGY](https://github.com/ZEM17/dsh-subagent-agy/blob/main/README.zh.md) maintainers for examples of installation guides and troubleshooting organized around a first task.
